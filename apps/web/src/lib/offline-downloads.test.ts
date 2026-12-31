import { Blob } from 'node:buffer'
import { ApiError, createExternalClient, type ApiClient } from '@squirmy/client-core'
import type { PlaybackDescriptor } from '@squirmy/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAccountStorage } from '@/auth/external-storage'
import { createExternalFetch, createExternalMediaFetch } from '@/auth/external-url'
import { albumDetail, lyricsFor, summary, track } from '@/fixtures/catalog'
import { OfflinePlayback, offlineAudioBlob } from '@/offline/playback'
import { DownloadInterruptedError, downloadedTrack, downloadKey, emptyDownloads, offlineTrackKey, OfflineDownloadStore, type DownloadStorage, type DownloadTarget } from './offline-downloads'

const song = track('night-swimming')
const nextSong = track('blue-in-the-dark')
const album = song.album!
const single = { kind: 'track', summary: song } satisfies DownloadTarget
const collection = { kind: 'album', summary: summary(albumDetail(album.id)!) } satisfies DownloadTarget
const request = { trackId: song.id, albumId: album.id }
const descriptor: PlaybackDescriptor = {
  trackId: song.id, albumId: album.id, fileId: song.id, url: '/api/v1/stream/test?sig=private',
  expiresAt: '2026-11-29T00:00:00Z', profile: 'original', transcoded: false, mime: 'audio/flac',
  codec: 'flac', lossless: true, bitrate: 512, sampleRate: 44100, bitDepth: 16,
  durationMs: song.durationMs ?? 0, bytes: 5, normalization: null,
  source: { codec: 'flac', lossless: true, bitrate: 512, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 5, versionId: null },
  transcodeReason: null, timing: null,
}

function memory() {
  let index = emptyDownloads
  const responses = new Map<string, Response>()
  const cache = {
    match: vi.fn(async key => responses.get(key)?.clone()),
    put: vi.fn(async (key, value) => { responses.set(key, value) }),
    delete: vi.fn(async key => responses.delete(key)),
    keys: vi.fn(async () => [...responses.keys()].map(key => new Request(new URL(key, 'https://squirmy.test')))),
  }
  const storage: DownloadStorage = {
    read: async () => index,
    write: async next => { index = next },
    openCache: async () => cache,
  }
  return { responses, storage, cache }
}

function setup() {
  const { responses, storage, cache } = memory()
  const store = new OfflineDownloadStore('alice', storage)
  const playback = vi.fn(async () => descriptor)
  const lyrics = vi.fn(async () => lyricsFor(song.id))
  const api = { streaming: { playback }, catalog: { lyrics } } as unknown as ApiClient
  const fetch = vi.fn(async () => new Response('music', { headers: { 'content-type': 'audio/flac' } }))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('Blob', Blob)
  const download = (target: DownloadTarget, tracks = [song], signal = new AbortController().signal) =>
    store.download(target, () => tracks, api, { codecs: 'flac' }, signal)
  return { store, storage, responses, cache, playback, fetch, download }
}

afterEach(() => vi.unstubAllGlobals())

describe('offline downloads', () => {
  it.each([
    ['reading locks', { get locks(): never { throw new DOMException('Denied', 'SecurityError') } }],
    ['requesting a lock', { locks: { request() { throw new DOMException('Denied', 'SecurityError') } } }],
    ['awaiting a lock', { locks: { request: async () => { throw new DOMException('Denied', 'SecurityError') } } }],
  ] as const)('keeps work serialized locally when the browser denies access while %s', async (_, browser) => {
    vi.stubGlobal('navigator', browser)
    const { store, storage, download } = setup()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const read = vi.spyOn(storage, 'read').mockImplementationOnce(async () => {
      await gate
      return emptyDownloads
    })
    const first = store.load()
    const second = store.load()
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    release()
    await Promise.all([first, second])
    expect(read).toHaveBeenCalledTimes(2)

    await download(single)
    await store.reconcile()
    expect(downloadedTrack(store.getIndex(), song.id)).toBeDefined()
  })

  it('does not retry a failed write inside a granted lock or block subsequent work', async () => {
    const request = vi.fn((_name: string, work: () => Promise<unknown>) => work())
    vi.stubGlobal('navigator', { locks: { request } })
    const { store, storage, download } = setup()
    const write = vi.spyOn(storage, 'write').mockRejectedValueOnce(new Error('Quota exceeded'))
    await expect(download(single)).rejects.toThrow('Quota exceeded')
    expect(request).toHaveBeenCalledWith('squirmy-offline-meta-v1:alice', expect.any(Function))
    expect(write).toHaveBeenCalledTimes(1)
    await download(single)
    expect(downloadedTrack(store.getIndex(), song.id)).toBeDefined()
  })

  it.each(['plex', 'emby'] as const)('saves audio and timed lyrics from %s without persisting a signed URL', async kind => {
    vi.stubGlobal('Blob', Blob)
    const baseUrl = 'https://music.example.com/proxy'
    const track = { ...song, id: '00000000-0000-8000-8000-000000000007', hasLyrics: null }
    const { storage, responses } = memory()
    const account = createAccountStorage('alice')
    account.set('id.' + track.id, '42')
    const store = new OfflineDownloadStore('alice', storage, account)
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const { pathname, searchParams } = new URL(String(input))
      switch (pathname) {
        case '/proxy/library/metadata/42':
          return Response.json({ MediaContainer: { Metadata: [{
            type: 'track', ratingKey: '42', duration: 180000,
            Media: [{ audioCodec: 'flac', Part: [{
              key: '/library/parts/52/song.flac', size: 5, Stream: [{ streamType: 4, key: '/library/streams/62', codec: 'lrc' }],
            }] }],
          }] } })
        case '/proxy/library/streams/62':
          return new Response('[00:02.00]In the water')
        case '/proxy/emby/Items/42/PlaybackInfo':
          return Response.json({ MediaSources: [{
            Id: '42', Container: 'flac', Size: 5, SupportsDirectPlay: true, MediaStreams: [{ Type: 'Audio', Codec: 'flac' }],
          }] })
        case '/proxy/emby/Users/user/Items/42':
          return Response.json({ Id: '42', Type: 'Audio', Name: track.title, MediaSources: [{
            Id: '42', MediaStreams: [{ Type: 'Subtitle', Codec: 'lrc', Index: 1 }],
          }] })
        case '/proxy/emby/Items/42/42/Subtitles/1/Stream.js':
          return Response.json({ TrackEvents: [{ Text: 'In the water', StartPositionTicks: 20_000_000 }] })
        case '/proxy/library/parts/52/song.flac':
        case '/proxy/emby/Items/42/Download':
          if (searchParams.get(kind === 'plex' ? 'X-Plex-Token' : 'api_key') === 'media-key') {
            return new Response('music', { headers: { 'content-type': 'application/octet-stream' } })
          }
      }
      return new Response(null, { status: 404 })
    })
    const api = createExternalClient({
      account: { kind, username: 'Alice', userId: 'user', serverName: 'Den', version: '1', deviceId: 'web', libraryId: '3', canDownload: true },
      token: kind === 'plex' ? 'plex:media-key' : 'media-key', baseUrl, storage: account,
      randomUUID: () => crypto.randomUUID(), fetch: createExternalFetch(baseUrl, fetch),
    })
    await store.download({ kind: 'track', summary: track }, () => [track], api, { codecs: 'flac' },
      new AbortController().signal, createExternalMediaFetch(baseUrl, fetch))
    expect(JSON.stringify(await storage.read())).not.toMatch(/media-key|music\.example\.com/)
    const restored = new OfflineDownloadStore('alice', storage, createAccountStorage('alice'))
    await restored.initialize()
    const saved = downloadedTrack(restored.getIndex(), track.id)!
    expect(saved.lyrics?.lines).toMatchObject([{ text: 'In the water', startMs: 2000 }])
    expect(await responses.get(saved.cacheKey)?.text()).toBe('music')
  })

  it('restores only IDs used by saved external songs, covers and collections before publishing the index', async () => {
    const { storage } = memory()
    const account = createAccountStorage('alice')
    const id = (n: number) => '00000000-0000-8000-8000-00000000000' + n
    account.set('id.' + id(1), 'track:42')
    account.set('id.' + id(2), 'album:42')
    account.set('id.' + id(3), '["42","cover-tag"]')
    account.set('id.' + id(4), 'collection:42')
    account.set('id.' + id(5), 'no-download')
    account.set('id.' + id(6), 'https://music.example/cover?apiKey=secret')
    const store = new OfflineDownloadStore('alice', storage, account)
    const track = {
      ...song, id: id(1), artists: [{ id: id(6), name: 'Artist' }],
      album: { ...album, id: id(2), artwork: { id: id(3), color: null, thumbhash: null } },
    }
    const target = { kind: 'album' as const, summary: { ...collection.summary, id: id(4) } }
    const api = {
      streaming: { playback: async () => ({ ...descriptor, url: 'https://music.example/rest/download?apiKey=secret' }) },
      catalog: { lyrics: async () => null },
    } as unknown as ApiClient
    vi.stubGlobal('Blob', Blob)
    await store.download(target, () => [track], api, {}, new AbortController().signal,
      async () => new Response('audio', { headers: { 'content-type': 'audio/flac' } }))
    expect(JSON.stringify(await storage.read())).not.toMatch(/secret|no-download|music\.example/)
    const fresh = createAccountStorage('alice')
    expect(fresh.get('id.' + id(1))).toBeNull()
    const restored = new OfflineDownloadStore('alice', storage, fresh)
    const publish = vi.fn(() => fresh.get('id.' + id(3)))
    restored.subscribe(publish)
    await restored.initialize()
    expect(publish).toHaveReturnedWith('["42","cover-tag"]')
    expect([1, 2, 4, 5, 6].map(n => fresh.get('id.' + id(n)))).toEqual(['track:42', 'album:42', 'collection:42', null, null])
    await restored.remove()
    expect(await storage.read()).toEqual(emptyDownloads)
  })

  it('repairs metadata on a previously downloaded song without requesting audio again', async () => {
    const { storage, download, playback, fetch } = setup()
    const track = { ...song, id: '00000000-0000-8000-8000-000000000007' }
    const target = { kind: 'track' as const, summary: track }
    await download(target, [track])
    const account = createAccountStorage('alice')
    account.set('id.' + track.id, 'track:7')
    const store = new OfflineDownloadStore('alice', storage, account)
    const api = { streaming: { playback } } as unknown as ApiClient
    await store.download(target, () => [track], api, {}, new AbortController().signal)
    expect(playback).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
    const fresh = createAccountStorage('alice')
    await new OfflineDownloadStore('alice', storage, fresh).initialize()
    expect(fresh.get('id.' + track.id)).toBe('track:7')
  })

  it('prefers the requested album, otherwise the first downloaded copy, and follows index changes', async () => {
    const { store, download } = setup()
    const alternate = { ...song, album: { ...album, id: '00000000-0000-4000-8200-000000000099' } }
    await download(collection, [song, alternate])
    expect(downloadedTrack(store.getIndex(), song.id)?.track).toEqual(song)
    expect(downloadedTrack(store.getIndex(), song.id, alternate.album.id)?.track).toEqual(alternate)
    expect(downloadedTrack(store.getIndex(), song.id, 'another-album')).toBeUndefined()
    await store.removeTrack(song)
    expect(downloadedTrack(store.getIndex(), song.id)?.track).toEqual(alternate)
    expect(downloadedTrack(store.getIndex(), song.id, album.id)).toBeUndefined()
  })

  it('saves the audio, metadata and lyrics and reuses a copy shared by collections', async () => {
    const { store, storage, playback, responses, download } = setup()
    await download(collection, [song, nextSong, song])
    await download(single)
    expect(playback).toHaveBeenCalledTimes(2)
    expect(playback).toHaveBeenCalledWith(song.id, { codecs: 'flac', albumId: album.id, download: true, intent: 'download' })
    expect(responses.size).toBe(2)

    const restored = new OfflineDownloadStore('alice', storage)
    await restored.initialize()
    const key = offlineTrackKey(song.id, album.id)
    const item = restored.getIndex().tracks[key]!
    expect(item).toMatchObject({ track: song, bytes: 5, lyrics: lyricsFor(song.id), descriptor: { url: '', fileId: descriptor.fileId } })
    expect(restored.getIndex().groups[downloadKey(collection)]?.keys).toEqual([key, offlineTrackKey(nextSong.id, nextSong.album?.id), key])
    expect(await (await restored.audio(item))?.text()).toBe('music')

    await store.remove(downloadKey(collection))
    expect(responses.size).toBe(1)
    await restored.removeTrack(song)
    expect(responses.size).toBe(0)
    expect(restored.getIndex()).toEqual(emptyDownloads)
  })

  it('keeps complete files when an album download fails and retries the missing songs', async () => {
    const { store, download, fetch, playback, responses } = setup()
    fetch.mockResolvedValueOnce(new Response('cut', { headers: { 'content-type': 'audio/flac' } }))
    await expect(download(collection, [song, nextSong])).rejects.toThrow('One song couldn’t be downloaded')
    expect(responses.size).toBe(1)
    expect(store.getProgress()).toBeNull()
    await download(collection, [song, nextSong])
    expect(playback).toHaveBeenCalledTimes(3)
    expect(responses.size).toBe(2)
  })

  it('reconciles evicted audio while keeping other accounts’ bytes', async () => {
    const { store, download, responses } = setup()
    await download(single)
    const [key] = responses.keys()
    responses.delete(key!)
    responses.set('/.squirmy-offline-audio/alice/abandoned', new Response('orphan'))
    responses.set('/.squirmy-offline-audio/bob/kept', new Response('kept'))
    await store.initialize()
    expect(store.getIndex().tracks).toEqual({})
    expect([...responses.keys()]).toEqual(['/.squirmy-offline-audio/bob/kept'])
  })

  it('keeps audio downloaded by another tab between loading and idle cleanup', async () => {
    const { storage, download } = setup()
    let revision = 0
    storage.readRevision = async () => revision
    const idle = new OfflineDownloadStore('alice', storage)
    await idle.load()
    await download(single)
    revision++
    await idle.reconcile()

    const saved = downloadedTrack(await storage.read(), song.id)!
    expect(await (await idle.audio(saved))?.text()).toBe('music')
    expect(downloadedTrack(idle.getIndex(), song.id)).toEqual(saved)
  })

  it('does not evict a replacement download after a cache miss on an older copy', async () => {
    const { store, storage, download } = setup()
    await download(single)
    const stale = new OfflineDownloadStore('alice', storage)
    await stale.load()
    const original = downloadedTrack(stale.getIndex(), song.id)!
    await store.removeTrack(song)
    await download(single)
    const replacement = downloadedTrack(store.getIndex(), song.id)!
    expect(replacement.cacheKey).not.toBe(original.cacheKey)

    await stale.evictMissing(original)
    expect(downloadedTrack(await storage.read(), song.id)).toEqual(replacement)
  })

  it('keeps a valid download when Cache Storage temporarily fails to read it', async () => {
    const { store, cache, download } = setup()
    await download(single)
    const remote = vi.fn(async () => descriptor)
    const resolver = new OfflinePlayback(store)
    cache.match.mockRejectedValueOnce(new Error('Temporary read failure'))
    await expect(resolver.resolve(request, remote, false)).resolves.toEqual(descriptor)
    await store.load()
    const saved = downloadedTrack(store.getIndex(), song.id)
    expect(saved).toBeDefined()
    expect(await (await store.audio(saved!))?.text()).toBe('music')
    resolver.dispose()
  })

  it('resolves a Blob URL without a network request and falls back online after removal', async () => {
    const { store, download } = setup()
    await download(single)
    const remote = vi.fn(async () => descriptor)
    const blobUrl = 'blob:https://squirmy.test/audio'
    const revoke = vi.fn()
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => blobUrl, revokeObjectURL: revoke }))
    const resolver = new OfflinePlayback(store)
    const local = await resolver.resolve(request, remote, true)
    expect(local).toMatchObject({ url: blobUrl, normalization: descriptor.normalization })
    expect(await offlineAudioBlob(blobUrl)?.text()).toBe('music')
    expect(remote).not.toHaveBeenCalled()
    expect((await resolver.resolve(request, remote, false)).url).toBe(blobUrl)

    await store.remove()
    await expect(resolver.resolve(request, remote, true)).rejects.toThrow('This song isn’t downloaded')
    expect(remote).not.toHaveBeenCalled()
    await expect(resolver.resolve(request, remote, false)).resolves.toEqual(descriptor)
    resolver.dispose()
    expect(revoke).toHaveBeenCalledExactlyOnceWith(blobUrl)
    expect(offlineAudioBlob(blobUrl)).toBeUndefined()
  })

  it('throws 403 explicit_blocked when resolving a downloaded explicit track with explicit content off', async () => {
    const { store, download } = setup()
    const explicitTrack = { ...song, explicit: true }
    await download({ kind: 'track', summary: explicitTrack }, [explicitTrack])
    const remote = vi.fn(async () => descriptor)
    const resolver = new OfflinePlayback(store)
    resolver.setExplicitAllowed(false)
    for (const offline of [true, false]) {
      await expect(resolver.resolve(request, remote, offline)).rejects.toSatisfy(
        (error: unknown) => error instanceof ApiError && error.status === 403 && error.code === 'explicit_blocked',
      )
    }
    expect(remote).not.toHaveBeenCalled()
    resolver.dispose()
  })

  it('accepts external application/octet-stream audio, strips credentialed URLs, and drops empty lyrics', async () => {
    const { responses, storage } = memory()
    const store = new OfflineDownloadStore('ext-user', storage)
    const externalDescriptor: PlaybackDescriptor = {
      ...descriptor,
      url: 'https://music.example.com/rest/download?id=1&apiKey=super-secret',
      bytes: null,
    }
    const api = {
      streaming: { playback: vi.fn(async () => externalDescriptor) },
      catalog: {
        lyrics: vi.fn(async () => ({
          trackId: song.id,
          source: 'Jellyfin',
          instrumental: false,
          plain: null,
          synced: null,
          lines: [],
        })),
      },
    } as unknown as ApiClient
    const customFetch = vi.fn(async () => new Response('audio', { headers: { 'content-type': 'application/octet-stream' } }))
    vi.stubGlobal('Blob', Blob)

    await store.download(single, () => [song], api, { codecs: 'flac' }, new AbortController().signal, customFetch)

    expect(customFetch).toHaveBeenCalledWith('https://music.example.com/rest/download?id=1&apiKey=super-secret', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    const saved = store.getIndex().tracks[offlineTrackKey(song.id, album.id)]!
    expect(saved.descriptor.url).toBe('')
    expect(saved.lyrics).toBeNull()
    expect(responses.get(saved.cacheKey)?.headers.get('content-type')).toBe('audio/flac')
  })

  it('commits tracks incrementally, separates lyrics for lazy loading, and emits delta track changes', async () => {
    vi.stubGlobal('Blob', Blob)
    const tracksMap: Record<string, import('./offline-downloads').OfflineTrack> = {}
    const groupsMap: Record<string, import('./offline-downloads').DownloadGroup> = {}
    const lyricsMap = new Map<string, import('@squirmy/contracts').Lyrics>()
    const responses = new Map<string, Response>()
    let revision = 0
    const writeSpy = vi.fn(async () => {})
    const putTrackSpy = vi.fn(async (key: string, item: import('./offline-downloads').OfflineTrack, lyrics?: import('@squirmy/contracts').Lyrics | null) => {
      tracksMap[key] = item
      if (lyrics) lyricsMap.set(key, lyrics)
      else lyricsMap.delete(key)
      return ++revision
    })
    const commitBatchSpy = vi.fn(async (ops: import('./offline-downloads').DownloadBatch) => {
      if (ops.clearAll) {
        for (const k of Object.keys(tracksMap)) delete tracksMap[k]
        for (const k of Object.keys(groupsMap)) delete groupsMap[k]
        lyricsMap.clear()
      } else {
        for (const [k, g] of ops.putGroups ?? []) groupsMap[k] = g
        for (const k of ops.deleteGroups ?? []) delete groupsMap[k]
        for (const [k, t, l] of ops.putTracks ?? []) {
          tracksMap[k] = t
          if (l) lyricsMap.set(k, l)
        }
        for (const k of ops.deleteTracks ?? []) {
          delete tracksMap[k]
          lyricsMap.delete(k)
        }
      }
      return ++revision
    })
    const readLyricsSpy = vi.fn(async (key: string) => lyricsMap.get(key) ?? null)
    const readSpy = vi.fn(async () => ({ tracks: { ...tracksMap }, groups: { ...groupsMap } }))
    const readRevisionSpy = vi.fn(async () => revision)
    const storage: DownloadStorage = {
      read: readSpy,
      write: writeSpy,
      putTrack: putTrackSpy,
      deleteTracks: async keys => commitBatchSpy({ deleteTracks: keys }),
      commitBatch: commitBatchSpy,
      readLyrics: readLyricsSpy,
      readRevision: readRevisionSpy,
      openCache: async () => ({
        match: async key => responses.get(String(key))?.clone(),
        put: async (key, value) => { responses.set(String(key), value) },
        delete: async key => responses.delete(String(key)),
        keys: async () => [...responses.keys()].map(key => new Request(new URL(key, 'https://squirmy.test'))),
      }),
    }

    const store = new OfflineDownloadStore('alice', storage)
    const changed: string[][] = []
    store.onTracksChanged(ids => changed.push([...ids]))
    const api = {
      streaming: { playback: vi.fn(async () => descriptor) },
      catalog: { lyrics: vi.fn(async () => lyricsFor(song.id)) },
    } as unknown as ApiClient
    const customFetch = vi.fn(async () => new Response('music', { headers: { 'content-type': 'audio/flac' } }))

    await store.download(collection, () => [song, nextSong], api, { codecs: 'flac' }, new AbortController().signal, customFetch)

    expect(writeSpy).not.toHaveBeenCalled()
    expect(putTrackSpy).toHaveBeenCalledTimes(2)
    expect(changed.flat()).toEqual(expect.arrayContaining([song.id, nextSong.id]))
    const savedSong = downloadedTrack(store.getIndex(), song.id, album.id)!
    // Lyrics are excluded from the inline track index and loaded lazily on demand.
    expect(savedSong.lyrics).toBeNull()
    expect(savedSong.hasStoredLyrics).toBe(true)

    // Restoring into a fresh store loads tracks without reading the lyrics store.
    const restored = new OfflineDownloadStore('alice', storage)
    await restored.load()
    expect(readLyricsSpy).not.toHaveBeenCalled()
    const restoredSong = downloadedTrack(restored.getIndex(), song.id, album.id)!
    expect(restoredSong.lyrics).toBeNull()
    expect(await restored.lyrics(restoredSong)).toEqual(lyricsFor(song.id))
    expect(readLyricsSpy).toHaveBeenCalledOnce()
    // Subsequent peek is synchronous from memory cache.
    expect(restored.peekLyrics(restoredSong)).toEqual(lyricsFor(song.id))

    readSpy.mockClear()
    await restored.reconcile()
    expect(readSpy).not.toHaveBeenCalled()

    // Focus sync without BroadcastChannel checks only the revision integer (no full read!).
    vi.stubGlobal('BroadcastChannel', undefined)
    readSpy.mockClear()
    await restored.syncOnFocus()
    expect(readRevisionSpy).toHaveBeenCalled()
    expect(readSpy).not.toHaveBeenCalled()

    // Once another tab increments revision, syncOnFocus refreshes cleanly.
    await store.removeTrack(nextSong)
    readSpy.mockClear()
    await restored.syncOnFocus()
    expect(readSpy).toHaveBeenCalledOnce()
    expect(downloadedTrack(restored.getIndex(), nextSong.id)).toBeUndefined()
  })

  it('fetches lyrics in parallel with audio and downloads distinct tracks concurrently up to 3', async () => {
    vi.stubGlobal('Blob', Blob)
    const { storage } = memory()
    const store = new OfflineDownloadStore('alice', storage)
    const t3 = track('amber')
    const t4 = track('soft-signal')
    let activeFetches = 0
    let maxActiveFetches = 0
    let audioFinished = 0
    let lyricsStartedBeforeAudioDone = 0
    const api = {
      streaming: {
        playback: vi.fn(async (id: string) => ({ ...descriptor, trackId: id, url: `/stream/${id}` })),
      },
      catalog: {
        lyrics: vi.fn(async (id: string) => {
          if (audioFinished === 0) lyricsStartedBeforeAudioDone++
          await new Promise(resolve => setTimeout(resolve, 10))
          return lyricsFor(id)
        }),
      },
    } as unknown as ApiClient
    const customFetch = vi.fn(async () => {
      activeFetches++
      maxActiveFetches = Math.max(maxActiveFetches, activeFetches)
      await new Promise(resolve => setTimeout(resolve, 25))
      activeFetches--
      audioFinished++
      return new Response('music', { headers: { 'content-type': 'audio/flac' } })
    })

    const batchTracks = [song, nextSong, t3, t4].map(item => ({ ...item, hasLyrics: true }))
    await store.download(collection, () => batchTracks, api, { codecs: 'flac' }, new AbortController().signal, customFetch)
    expect(maxActiveFetches).toBe(3)
    expect(lyricsStartedBeforeAudioDone).toBeGreaterThanOrEqual(3)
    expect(Object.keys(store.getIndex().tracks)).toHaveLength(4)
  })

  it('keeps window.focus a 0-read no-op with BroadcastChannel and refreshes after peer broadcasts', async () => {
    const channels = new Map<string, Set<{ onmessage: ((ev: { data: unknown }) => void) | null }>>()
    class FakeBroadcastChannel {
      onmessage: ((ev: { data: unknown }) => void) | null = null
      private readonly name: string
      constructor(name: string) {
        this.name = name
        let set = channels.get(name)
        if (!set) { set = new Set(); channels.set(name, set) }
        set.add(this)
      }
      postMessage(data: unknown) {
        for (const peer of channels.get(this.name) ?? []) {
          if (peer !== this) peer.onmessage?.({ data })
        }
      }
      close() {
        channels.get(this.name)?.delete(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
    vi.stubGlobal('Blob', Blob)
    const { storage } = memory()
    const readSpy = vi.spyOn(storage, 'read')
    const tabA = new OfflineDownloadStore('alice', storage)
    const tabB = new OfflineDownloadStore('alice', storage)
    const stopA = tabA.startWatching()
    const stopB = tabB.startWatching()
    try {
      await tabA.load()
      await tabB.load()
      readSpy.mockClear()

      // Unchanged focus does zero IndexedDB reads.
      await tabA.syncOnFocus()
      expect(readSpy).not.toHaveBeenCalled()

      // Hidden tab A marks dirty on broadcast from tab B, then refreshes on focus.
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      const api = { streaming: { playback: async () => descriptor }, catalog: { lyrics: async () => null } } as unknown as ApiClient
      await tabB.download(single, () => [song], api, {}, new AbortController().signal, async () => new Response('music', { headers: { 'content-type': 'audio/flac' } }))
      readSpy.mockClear()
      await tabA.syncOnFocus()
      expect(readSpy).toHaveBeenCalledOnce()
      expect(downloadedTrack(tabA.getIndex(), song.id)).toBeDefined()
    } finally {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      stopA()
      stopB()
    }
  })

  it('evicts stale metadata when playback encounters a cache miss', async () => {
    const { store, download, responses } = setup()
    await download(single)
    responses.clear()
    const remote = vi.fn(async () => descriptor)
    const resolver = new OfflinePlayback(store)
    await expect(resolver.resolve(request, remote, false)).resolves.toEqual(descriptor)
    await vi.waitFor(() => expect(downloadedTrack(store.getIndex(), song.id)).toBeUndefined())
    resolver.dispose()
  })

  it('migrates v1 inline track lyrics into the separate lyrics objectStore on upgrade while preserving downloads', async () => {
    vi.resetModules()
    const songKey = offlineTrackKey(song.id, album.id)
    const storedLyrics = lyricsFor(song.id)
    const v1Track = { track: song, descriptor: { ...descriptor, url: '' }, lyrics: storedLyrics, bytes: 5, cacheKey: '/.squirmy-offline-audio/alice/v1' }
    const stores = new Map<string, Map<string, { key: unknown; value: unknown }>>([
      ['tracks', new Map([[JSON.stringify(['alice', songKey]), { key: ['alice', songKey], value: { key: songKey, value: v1Track } }]])],
      ['groups', new Map([[JSON.stringify(['alice', downloadKey(single)]), { key: ['alice', downloadKey(single)], value: { key: downloadKey(single), value: { target: single, keys: [songKey] } } }]])],
    ])
    class FakeRange {
      readonly lower: unknown[]
      readonly upper: unknown[]
      constructor(lower: unknown[], upper: unknown[]) {
        this.lower = lower
        this.upper = upper
      }
      static bound(lower: unknown[], upper: unknown[]) { return new FakeRange(lower, upper) }
    }
    const inRange = (k: unknown, r?: FakeRange) => !r || (Array.isArray(k) && k[0] === r.lower[0])
    const makeStore = (name: string) => {
      const map = stores.get(name)!
      const req = <T,>(result: T) => {
        const r = { result, onsuccess: undefined as (() => void) | undefined }
        queueMicrotask(() => r.onsuccess?.())
        return r
      }
      return {
        get: (key: unknown) => req(structuredClone(map.get(JSON.stringify(key))?.value)),
        getAll: (range?: FakeRange) => req([...map.values()].filter(e => inRange(e.key, range)).map(e => structuredClone(e.value))),
        put: (value: unknown, key: unknown) => { map.set(JSON.stringify(key), { key: structuredClone(key), value: structuredClone(value) }); return req(key) },
        delete: (key: unknown) => { map.delete(JSON.stringify(key)); return req(undefined) },
        openCursor: () => {
          const entries = [...map.entries()]
          let idx = 0
          const r = { result: null as unknown, onsuccess: undefined as (() => void) | undefined }
          const step = () => {
            if (idx >= entries.length) { r.result = null; r.onsuccess?.(); return }
            const [ks, entry] = entries[idx]!
            r.result = {
              key: entry.key,
              value: structuredClone(entry.value),
              update: (val: unknown) => { map.set(ks, { key: entry.key, value: structuredClone(val) }) },
              continue: () => { idx++; queueMicrotask(step) },
            }
            r.onsuccess?.()
          }
          queueMicrotask(step)
          return r
        },
      }
    }
    let dbVersion = 1
    const db = {
      objectStoreNames: { contains: (name: string) => stores.has(name) },
      createObjectStore: (name: string) => { if (!stores.has(name)) stores.set(name, new Map()); return makeStore(name) },
      transaction: () => {
        const tx = { objectStore: (name: string) => makeStore(name), oncomplete: undefined as (() => void) | undefined }
        setTimeout(() => tx.oncomplete?.())
        return tx
      },
    }
    vi.stubGlobal('IDBKeyRange', FakeRange)
    vi.stubGlobal('indexedDB', {
      open: (_name: string, version: number) => {
        const r: {
          result?: typeof db
          transaction?: { objectStore: (name: string) => ReturnType<typeof makeStore> }
          onupgradeneeded?: (e: { oldVersion: number; newVersion: number }) => void
          onsuccess?: () => void
        } = {}
        setTimeout(() => {
          r.result = db
          if (version > dbVersion) {
            const oldVersion = dbVersion
            dbVersion = version
            r.transaction = { objectStore: (name: string) => makeStore(name) }
            r.onupgradeneeded?.({ oldVersion, newVersion: version })
          }
          setTimeout(() => r.onsuccess?.())
        })
        return r
      },
    })
    const mod = await import('./offline-downloads')
    const store = new mod.OfflineDownloadStore('alice', mod.browserDownloadStorage('alice'))
    await store.load()
    const migrated = mod.downloadedTrack(store.getIndex(), song.id, album.id)!
    expect(migrated.track.id).toBe(song.id)
    expect(migrated.lyrics).toBeNull()
    expect(migrated.hasStoredLyrics).toBe(true)
    expect(await store.lyrics(migrated)).toEqual(storedLyrics)
  })
})

describe('unfinished downloads', () => {
  /** Locks shared by every store in the test, as tabs share them. */
  function tabs() {
    let tail: Promise<unknown> = Promise.resolve()
    const locks = { request: (_name: string, work: () => Promise<unknown>) => {
      const result = tail.then(work)
      tail = result.catch(() => {})
      return result
    } }
    vi.stubGlobal('navigator', { locks, onLine: true })
  }
  const songs = [song, nextSong, track('amber'), track('soft-signal'), track('blue-in-the-dark')]
    .map((item, i) => ({ ...item, id: `00000000-0000-4000-8000-00000000000${i}`, hasLyrics: false }))
  const keys = songs.map(item => offlineTrackKey(item.id, item.album?.id))
  const audio = () => new Response('music', { headers: { 'content-type': 'audio/flac' } })
  const live = () => new AbortController().signal
  const query = { codecs: 'flac', quality: 'original' } as const

  /** One tab of an account, over storage the tabs share. */
  function tab(storage: DownloadStorage, fetch: (url: string, init?: RequestInit) => Promise<Response> = async () => audio(), account = 'alice') {
    const playback = vi.fn(async (id: string) => ({ ...descriptor, trackId: id, url: '/stream/' + id }))
    const api = { streaming: { playback } } as unknown as ApiClient
    const store = new OfflineDownloadStore(account, storage)
    return {
      store, playback,
      download: (signal = live()) => store.download(collection, () => songs, api, query, signal, fetch),
      resume: async (signal = live()) => { await store.load(); return store.resume(api, signal, fetch) },
    }
  }

  /** Two songs arrive, then the tab goes away. */
  async function interrupted(storage: DownloadStorage) {
    const closing = new AbortController()
    let served = 0
    const first = tab(storage, async (_url, init) => {
      if (++served <= 2) return audio()
      return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)))
    })
    const work = first.download(closing.signal)
    await vi.waitFor(() => expect(Object.keys(first.store.getIndex().tracks)).toHaveLength(2))
    closing.abort()
    await expect(work).rejects.toThrow()
    return Object.keys(first.store.getIndex().tracks)
  }

  it('fetches only the missing songs on the next visit, in the quality first asked for', async () => {
    tabs()
    const { storage } = memory()
    const done = await interrupted(storage)
    const next = tab(storage)
    await expect(next.resume()).resolves.toBe(false)
    expect(next.playback.mock.calls.map(([id]) => id).sort()).toEqual(songs.filter((_, i) => !done.includes(keys[i]!)).map(item => item.id).sort())
    expect(next.playback).toHaveBeenCalledWith(expect.any(String), expect.objectContaining(query))
    expect(Object.keys(next.store.getIndex().tracks).sort()).toEqual([...keys].sort())
    expect(next.store.hasUnfinished()).toBe(false)
  })

  it('fetches each missing song once when several tabs resume', async () => {
    tabs()
    const { storage } = memory()
    await interrupted(storage)
    const both = [tab(storage), tab(storage)]
    await Promise.all(both.map(item => item.resume()))
    expect(both[0]!.playback.mock.calls.length + both[1]!.playback.mock.calls.length).toBe(3)
  })

  it('does not resume without locks between tabs', async () => {
    tabs()
    const { storage } = memory()
    await interrupted(storage)
    vi.stubGlobal('navigator', { onLine: true })
    const next = tab(storage)
    await expect(next.resume()).resolves.toBe(false)
    expect(next.playback).not.toHaveBeenCalled()
  })

  it('stops trying once the server is unreachable and continues when it is back', async () => {
    tabs()
    const { storage } = memory()
    let up = false
    const only = tab(storage, async () => { if (up) return audio(); throw new TypeError('Failed to fetch') })
    await expect(only.download()).rejects.toBeInstanceOf(DownloadInterruptedError)
    expect(only.playback).toHaveBeenCalledTimes(3)
    await expect(only.resume()).resolves.toBe(true)
    up = true
    await expect(only.resume()).resolves.toBe(false)
    expect(Object.keys(only.store.getIndex().tracks)).toHaveLength(5)
  })

  it('does not retry songs the server refused', async () => {
    tabs()
    const { storage } = memory()
    const only = tab(storage, async url => url.includes(songs[1]!.id) ? new Response('no', { status: 404 }) : audio())
    await expect(only.download()).rejects.toThrow('One song couldn’t be downloaded.')
    expect(only.store.hasUnfinished()).toBe(false)
  })

  it('stops at a full disk instead of trying again by itself', async () => {
    tabs()
    const { storage, cache } = memory()
    await interrupted(storage)
    cache.put.mockRejectedValue(new DOMException('Full', 'QuotaExceededError'))
    const next = tab(storage)
    await expect(next.resume()).rejects.toThrow('Offline storage is full')
    expect(next.store.hasUnfinished()).toBe(false)
    expect(Object.keys(next.store.getIndex().tracks)).toHaveLength(2)
  })

  it('does not bring back a removed download or a removed song', async () => {
    tabs()
    const { storage } = memory()
    await interrupted(storage)
    const next = tab(storage)
    await next.store.removeTrack(songs[0]!)
    await next.resume()
    expect(Object.keys(next.store.getIndex().tracks).sort()).toEqual(keys.slice(1).sort())

    await next.store.remove()
    await interrupted(storage)
    await next.store.remove(downloadKey(collection))
    next.playback.mockClear()
    await next.resume()
    expect(next.playback).not.toHaveBeenCalled()
    expect(next.store.getIndex()).toEqual({ tracks: {}, groups: {} })
  })

  it('stops the download running now when it is removed, here or in another tab', async () => {
    tabs()
    const peers = new Set<{ onmessage: ((event: { data: unknown }) => void) | null }>()
    vi.stubGlobal('BroadcastChannel', class {
      onmessage: ((event: { data: unknown }) => void) | null = null
      constructor() { peers.add(this) }
      postMessage(data: unknown) { for (const peer of peers) if (peer !== this) peer.onmessage?.({ data }) }
      close() { peers.delete(this) }
    })
    const hang = (_url: string, init?: RequestInit) => new Promise<Response>((_, reject) =>
      init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
    for (const from of ['here', 'another tab']) {
      const { storage } = memory()
      const downloading = tab(storage, hang)
      const other = tab(storage)
      const stop = downloading.store.startWatching()
      const work = downloading.download()
      await vi.waitFor(() => expect(downloading.playback).toHaveBeenCalledTimes(3))
      await (from === 'here' ? downloading : other).store.remove(downloadKey(collection))
      await expect(work).resolves.toBe(false)
      await other.resume()
      expect(other.playback).not.toHaveBeenCalled()
      stop()
    }
  })

  it('drops pending metadata when removing the last remaining track or after partial saves, and releases no-op removal locks', async () => {
    tabs()
    const peers = new Set<{ onmessage: ((event: { data: unknown }) => void) | null }>()
    vi.stubGlobal('BroadcastChannel', class {
      onmessage: ((event: { data: unknown }) => void) | null = null
      constructor() { peers.add(this) }
      postMessage(data: unknown) { for (const peer of peers) if (peer !== this) peer.onmessage?.({ data }) }
      close() { peers.delete(this) }
    })
    const { storage } = memory()
    let served = 0
    const first = tab(storage, async () => {
      if (++served <= 1) return audio()
      throw new TypeError('Failed to fetch')
    })
    await expect(first.download()).rejects.toBeInstanceOf(DownloadInterruptedError)
    // Already-saved track is excluded from pending.tracks.
    const pendingIds = first.store.getIndex().groups[downloadKey(collection)]!.pending!.tracks.map(t => t.id)
    expect(pendingIds).toHaveLength(4)

    // Removing an absent key in a peer tab must not keep the download suppressed.
    const stop = first.store.startWatching()
    const peer = tab(storage)
    await peer.store.remove('album:does-not-exist')
    // Remove all remaining pending tracks: pending clears and hasUnfinished becomes false.
    for (const id of pendingIds) {
      const target = songs.find(s => s.id === id)!
      await first.store.removeTrack(target)
    }
    expect(first.store.getIndex().groups[downloadKey(collection)]!.pending).toBeUndefined()
    expect(first.store.hasUnfinished()).toBe(false)
    stop()
  })
})
