import type { TrackSummariesRequest, TrackSummary } from '@squirmy/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TRACK_STORE_MAX_ENTRIES, TrackStore } from './tracks.js'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const summary = (n: number, albumId: string | null = null): TrackSummary => ({
  id: uuid(n),
  mbid: null,
  title: `Track ${n}`,
  artistCredit: 'Test',
  artists: [],
  durationMs: 1000,
  album: albumId ? { id: albumId, title: 'Album', artwork: null } : null,
  disc: null,
  position: null,
  availability: 'server',
  liked: false,
  explicit: null,
  hasLyrics: false,
  inLibrary: false,
  rating: null,
  blocked: false,
})

/** An answer of `POST /tracks/summaries` that names, for each summary, its own id as the one asked for. */
const answer = (tracks: TrackSummary[]) => ({ tracks, requestedIds: tracks.map(track => track.id) })

function fakeApi(lookup: (request: TrackSummariesRequest) => TrackSummary[] = request =>
  request.tracks.map((track, index) => summary(Number(track.id.slice(-12)) || index, track.albumId ?? null))) {
  return vi.fn(async (request: TrackSummariesRequest) => answer(lookup(request)))
}

describe('TrackStore', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('keeps a restored track usable while refreshing it and ignores a late copy from disk', async () => {
    const original = summary(1, uuid(3))
    const current = { ...original, liked: true, album: { ...original.album!, artwork: { id: uuid(4), thumbhash: null, color: null } } }
    const store = new TrackStore(fakeApi(() => [current]))
    store.prime([original])
    store.refresh(original.id, uuid(3))
    expect(store.get(original.id, uuid(3))).toBe(original)
    await vi.runAllTimersAsync()
    store.prime([original, summary(2)], { onlyMissing: true })
    expect(store.get(original.id, uuid(3))).toBe(current)
    expect(store.peek(uuid(2))).toEqual(summary(2))
  })

  it('batches and de-duplicates misses, then notifies', async () => {
    const api = fakeApi()
    const store = new TrackStore(api)
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.get(uuid(1))).toBeUndefined()
    store.get(uuid(1))
    store.get(uuid(2), uuid(9))
    await vi.runAllTimersAsync()
    expect(api).toHaveBeenCalledOnce()
    expect(api.mock.calls[0]![0].tracks).toEqual([{ id: uuid(1), albumId: null }, { id: uuid(2), albumId: uuid(9) }])
    expect(listener).toHaveBeenCalledOnce()
    const first = store.get(uuid(1))
    expect(first?.title).toBe('Track 1')
    expect(store.get(uuid(1))).toBe(first)
    expect(store.get(uuid(2), uuid(9))?.album?.id).toBe(uuid(9))
  })

  it('caches by track and album', async () => {
    const api = fakeApi()
    const store = new TrackStore(api)
    store.get(uuid(1), uuid(8))
    await vi.runAllTimersAsync()
    store.get(uuid(1), uuid(9))
    await vi.runAllTimersAsync()
    expect(api).toHaveBeenCalledTimes(2)
  })

  it('patches every cached copy of a track with what the server announces, and notifies once', () => {
    const store = new TrackStore(fakeApi())
    store.prime([summary(1, uuid(90)), summary(1, uuid(91)), summary(2, uuid(90))])
    const listener = vi.fn()
    store.subscribe(listener)
    const other = store.peek(uuid(2), uuid(90))
    store.patch(new Map([[uuid(1), { availability: 'none', liked: true }]]))
    expect(store.peek(uuid(1), uuid(90))).toMatchObject({ availability: 'none', liked: true })
    expect(store.peek(uuid(1), uuid(91))).toMatchObject({ availability: 'none', liked: true })
    expect(store.peek(uuid(2), uuid(90))).toBe(other)
    expect(listener).toHaveBeenCalledTimes(1)
    store.patch(new Map([[uuid(1), { availability: 'none' }]]))
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('splits requests at the contract limit', async () => {
    const api = fakeApi()
    const store = new TrackStore(api)
    for (let n = 1; n <= 501; n += 1) store.get(uuid(n))
    await vi.runAllTimersAsync()
    expect(api.mock.calls.map(([request]) => request.tracks.length)).toEqual([500, 1])
  })

  it('primes without fetching and falls back to any album the server chose', async () => {
    const api = fakeApi(() => [summary(3, uuid(7))])
    const store = new TrackStore(api)
    store.prime([summary(1, uuid(9))])
    expect(store.get(uuid(1), uuid(9))?.title).toBe('Track 1')
    store.get(uuid(3))
    await vi.runAllTimersAsync()
    expect(store.get(uuid(3))?.album?.id).toBe(uuid(7))
    expect(api).toHaveBeenCalledOnce()
  })

  it('peeks at the cache without fetching', async () => {
    const api = fakeApi(() => [summary(2)])
    const store = new TrackStore(api)
    store.prime([summary(1)])
    expect(store.peek(uuid(1))?.title).toBe('Track 1')
    expect(store.peek(uuid(2))).toBeUndefined()
    await vi.runAllTimersAsync()
    expect(api).not.toHaveBeenCalled()
  })

  it('reads a recording across albums without fetching or mistaking a credit for a recording', async () => {
    const api = fakeApi(() => [])
    const store = new TrackStore(api)
    store.get(uuid(1))
    await vi.runAllTimersAsync()
    expect(store.recording(uuid(1))).toBeUndefined()
    const track = { ...summary(1, uuid(9)), artists: [{ id: uuid(8), name: 'Artist' }] }
    store.prime([track])
    expect(store.recording(uuid(1))).toBe(track)
    expect(store.recording(uuid(9))).toBeUndefined()
    expect(store.recording(uuid(8))).toBeUndefined()
    expect(store.recording(uuid(2))).toBeUndefined()
    store.patch(new Map([[uuid(1), { inLibrary: true }]]))
    expect(store.recording(uuid(1))?.inLibrary).toBe(true)
    await vi.runAllTimersAsync()
    expect(api).toHaveBeenCalledOnce()
  })

  it('does not re-request missing tracks but retries failures', async () => {
    const api = vi.fn(async () => answer([]))
    const store = new TrackStore(api)
    store.get(uuid(1))
    await vi.runAllTimersAsync()
    store.get(uuid(1))
    await vi.runAllTimersAsync()
    expect(api).toHaveBeenCalledOnce()

    const failing = vi.fn(async () => { throw new Error('offline') })
    const retrying = new TrackStore(failing)
    retrying.get(uuid(2))
    await vi.runAllTimersAsync()
    retrying.get(uuid(2))
    await vi.runAllTimersAsync()
    expect(failing).toHaveBeenCalledTimes(2)
  })

  it('unlinks a missing key when its refresh fails and keeps other album variants indexed', async () => {
    const api = fakeApi(() => [])
    const store = new TrackStore(api)
    store.prime([summary(1, uuid(9))])
    store.get(uuid(1))
    await vi.runAllTimersAsync()
    expect(store['byTrack'].get(uuid(1))?.size).toBe(2)

    api.mockRejectedValueOnce(new Error('offline'))
    store.refresh(uuid(1))
    await vi.runAllTimersAsync()
    expect(store['byTrack'].get(uuid(1))).toEqual(new Set([`${uuid(1)}:${uuid(9)}`]))
    store.refreshTrack(uuid(1))
    await vi.runAllTimersAsync()
    expect(api).toHaveBeenLastCalledWith({ tracks: [{ id: uuid(1), albumId: uuid(9) }] })
  })

  it('files a summary answered under a merged id under the id it asked for', async () => {
    // The server follows the merge from 3 to 7 and says which requested id each summary is for.
    const api = vi.fn(async () => ({ tracks: [summary(7), summary(2)], requestedIds: [uuid(3), uuid(2)] }))
    const store = new TrackStore(api)
    store.get(uuid(3))
    store.get(uuid(2))
    await vi.runAllTimersAsync()
    expect(store.get(uuid(3))?.id).toBe(uuid(7))
    expect(store.recording(uuid(7))).toBe(store.get(uuid(3)))
    expect(store.get(uuid(2))?.id).toBe(uuid(2))
    await vi.runAllTimersAsync()
    expect(api).toHaveBeenCalledOnce()

  })

  it('refreshes a cached summary, keeping the old one until the new one arrives', async () => {
    // The first answer has no album; the second (after an on-demand fetch) has one.
    let fetched = false
    const api = vi.fn(async (request: TrackSummariesRequest) => answer(request.tracks.map(track => summary(Number(track.id.slice(-12)), fetched ? uuid(9) : null))))
    const store = new TrackStore(api)
    store.get(uuid(1))
    await vi.runAllTimersAsync()
    const before = store.get(uuid(1))
    expect(before?.album).toBeNull()

    fetched = true
    const listener = vi.fn()
    store.subscribe(listener)
    store.refresh(uuid(1))
    store.refresh(uuid(1))
    expect(store.get(uuid(1))).toBe(before)
    await vi.runAllTimersAsync()
    expect(api).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenCalledOnce()
    expect(store.get(uuid(1))?.album?.id).toBe(uuid(9))
  })

  it('asks again for a track the server had no summary for when refreshed', async () => {
    let known = false
    const api = vi.fn(async (request: TrackSummariesRequest) => answer(known ? request.tracks.map(track => summary(Number(track.id.slice(-12)))) : []))
    const store = new TrackStore(api)
    store.get(uuid(4))
    await vi.runAllTimersAsync()
    expect(store.get(uuid(4))).toBeUndefined()
    known = true
    store.refresh(uuid(4))
    await vi.runAllTimersAsync()
    expect(store.get(uuid(4))?.id).toBe(uuid(4))
  })

  it('asks again after an answer that was on its way when refreshed, which may predate the change', async () => {
    let release!: () => void
    let calls = 0
    const api = vi.fn(async (request: TrackSummariesRequest) => {
      calls += 1
      if (calls === 1) await new Promise<void>(resolve => { release = resolve })
      return answer(request.tracks.map(track => summary(Number(track.id.slice(-12)), calls > 1 ? uuid(9) : null)))
    })
    const store = new TrackStore(api)
    store.get(uuid(1))
    await vi.advanceTimersByTimeAsync(20)
    store.refresh(uuid(1))
    release()
    await vi.runAllTimersAsync()
    expect(api).toHaveBeenCalledTimes(2)
    expect(store.get(uuid(1))?.album?.id).toBe(uuid(9))
  })

  it('refreshes every album a track is cached under, and the tracks an invalidation names', async () => {
    const api = fakeApi()
    const store = new TrackStore(api)
    store.get(uuid(1))
    store.get(uuid(1), uuid(8))
    store.get(uuid(2))
    await vi.runAllTimersAsync()
    api.mockClear()
    store.refreshInvalidated([['track', uuid(1)], ['album', uuid(8)], ['search']])
    await vi.runAllTimersAsync()
    expect(api).toHaveBeenCalledOnce()
    expect(api.mock.calls[0]![0].tracks).toEqual([{ id: uuid(1), albumId: null }, { id: uuid(1), albumId: uuid(8) }])
  })

  it('does not notify when priming identical track objects and patches tracks via nested album/artist ids', () => {
    const store = new TrackStore(fakeApi())
    const track = { ...summary(1, uuid(90)), artists: [{ id: uuid(50), name: 'Artist' }] }
    store.prime([track])
    const listener = vi.fn()
    store.subscribe(listener)
    store.prime([track])
    expect(listener).not.toHaveBeenCalled()

    store.patch(new Map([[uuid(90), { title: 'Renamed Album' }], [uuid(50), { name: 'Renamed Artist' }]]))
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.peek(uuid(1), uuid(90))?.album?.title).toBe('Renamed Album')
    expect(store.peek(uuid(1), uuid(90))?.artists[0]?.name).toBe('Renamed Artist')
  })

  it('patches and reindexes credit artists and works across album variants', () => {
    const store = new TrackStore(fakeApi())
    const credits: TrackSummary['credits'] = [{ role: 'composer', artist: { id: uuid(50), name: 'Composer' } }]
    const works = [{ id: uuid(60), mbid: null, title: 'Work' }]
    store.prime([{ ...summary(1), credits, works }, { ...summary(1, uuid(90)), credits, works }])
    store.patch(new Map([[uuid(50), { name: 'Renamed Composer' }], [uuid(60), { title: 'Renamed Work' }]]))
    for (const albumId of [null, uuid(90)]) {
      expect(store.peek(uuid(1), albumId)?.credits?.[0]?.artist.name).toBe('Renamed Composer')
      expect(store.peek(uuid(1), albumId)?.works?.[0]?.title).toBe('Renamed Work')
    }
    store.patch(new Map([[uuid(1), { works: [{ id: uuid(61), mbid: null, title: 'New Work' }] }]]))
    expect(store['byEntity'].has(uuid(60))).toBe(false)
    store.patch(new Map([[uuid(61), { title: 'Updated Work' }]]))
    expect(store.peek(uuid(1))?.works?.[0]?.title).toBe('Updated Work')
  })

  it('bounds cache and missing maps with LRU eviction while preserving hot and in-flight entries', async () => {
    let release!: () => void
    const api = vi.fn(async (request: TrackSummariesRequest) => {
      if (request.tracks.some(t => t.id === uuid(99))) await new Promise<void>(resolve => { release = resolve })
      return answer(request.tracks.map(t => summary(Number(t.id.slice(-12)), t.albumId ?? null)))
    })
    const store = new TrackStore(api, 10, 3)
    const t1 = { ...summary(1, uuid(90)), artists: [{ id: uuid(50), name: 'Artist 1' }] }
    const t2 = { ...summary(2, uuid(91)), artists: [{ id: uuid(51), name: 'Artist 2' }] }
    const t3 = { ...summary(3, uuid(92)), artists: [{ id: uuid(52), name: 'Artist 3' }] }
    const t4 = { ...summary(4, uuid(93)), artists: [{ id: uuid(53), name: 'Artist 4' }] }
    store.prime([t1, t2, t3])
    // Touch t1 so t2 becomes the least-recently-used entry.
    expect(store.get(uuid(1), uuid(90))).toBe(t1)
    store.prime([t4])

    expect(store.peek(uuid(1), uuid(90))).toBe(t1)
    expect(store.peek(uuid(2), uuid(91))).toBeUndefined()
    expect(store.peek(uuid(3), uuid(92))).toBe(t3)
    expect(store.peek(uuid(4), uuid(93))).toBe(t4)
    // Evicted entry is cleanly unlinked from byTrack and byEntity.
    expect(store['byTrack'].has(uuid(2))).toBe(false)
    expect(store['byEntity'].has(uuid(2))).toBe(false)
    expect(store['byEntity'].has(uuid(91))).toBe(false)
    expect(store['byEntity'].has(uuid(51))).toBe(false)

    // In-flight entries stay protected from eviction while their request is pending.
    store.prime([summary(99)])
    store.refresh(uuid(99))
    await vi.advanceTimersByTimeAsync(10)
    store.prime([summary(10), summary(11), summary(12)])
    expect(store.peek(uuid(99))).toBeDefined()
    release()
    await vi.runAllTimersAsync()

    // Missing markers are also bounded to maxEntries and unlinked from byTrack on eviction.
    const emptyStore = new TrackStore(fakeApi(() => []), 10, 2)
    for (let n = 1; n <= 4; n += 1) emptyStore.get(uuid(n))
    await vi.runAllTimersAsync()
    expect(emptyStore['missing'].size).toBe(2)
    expect(emptyStore['byTrack'].has(uuid(1))).toBe(false)
    expect(emptyStore['byTrack'].has(uuid(2))).toBe(false)
    expect(emptyStore['byTrack'].has(uuid(4))).toBe(true)

    expect(TRACK_STORE_MAX_ENTRIES).toBeGreaterThanOrEqual(10_000)
  })
})
