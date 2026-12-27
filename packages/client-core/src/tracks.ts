import type { TrackSummariesRequest, TrackSummariesResponse, TrackSummary } from '@squirmy/contracts'
import { entityIds, patchEntities, type EntityPatches } from './changes.js'
import { setTimer } from './timers.js'

/** The one API call the store needs; `api.catalog.trackSummaries` fits. */
export type FetchTrackSummaries = (request: TrackSummariesRequest) => Promise<TrackSummariesResponse>

/** Most tracks per `POST /tracks/summaries`, the contract's limit. */
const BATCH_LIMIT = 500

/** Default LRU cap on cached summaries; comfortably holds a full 10,000-track queue plus browsing headroom. */
export const TRACK_STORE_MAX_ENTRIES = 15_000

type Wanted = { id: string; albumId: string | null }

/**
 * Hydrates queue entries into `TrackSummary` objects. Summaries are cached by track id
 * and album id (the album decides artwork); misses are fetched in batches.
 *
 * Works with `useSyncExternalStore(store.subscribe, () => store.get(trackId, albumId))`:
 * `get` returns the same object until a newer summary for that key arrives.
 */
export class TrackStore {
  private readonly cache = new Map<string, TrackSummary>()
  /** Cache keys indexed by every entity id in the summary, so `patch` visits only matching entries. */
  private readonly byEntity = new Map<string, Set<string>>()
  /** Cache and missing keys indexed by requested track id, so `refreshTrack` is O(1). */
  private readonly byTrack = new Map<string, Set<string>>()
  /** Keys the server returned nothing for; never re-requested. */
  private readonly missing = new Set<string>()
  private readonly inFlight = new Set<string>()
  private readonly queued = new Map<string, Wanted>()
  /** In-flight keys refreshed meanwhile, fetched again when their answer is in. */
  private readonly again = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private scheduled = false

  private readonly maxEntries: number

  /**
   * @param fetchSummaries performs the request.
   * @param batchDelayMs how long to collect misses before one request goes out.
   * @param maxEntries LRU capacity for cached summaries and missing-key markers.
   */
  constructor(
    private readonly fetchSummaries: FetchTrackSummaries,
    private readonly batchDelayMs = 10,
    maxEntries = TRACK_STORE_MAX_ENTRIES,
  ) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  /**
   * The cached summary, or undefined. A miss schedules a batched fetch (never more than
   * one request per key at a time) and notifies subscribers when it arrives. Safe to
   * call during render: it never notifies synchronously. A failed fetch is retried by
   * the next `get` of that key.
   */
  get(trackId: string, albumId: string | null = null): TrackSummary | undefined {
    const key = keyOf(trackId, albumId)
    const summary = this.cache.get(key)
    if (summary) {
      this.touch(key, summary)
      return summary
    }
    if (this.missing.has(key) || this.inFlight.has(key) || this.queued.has(key)) return undefined
    this.queue(key, { id: trackId, albumId })
    return undefined
  }

  /** The cached summary, without fetching a missing one. */
  peek(trackId: string, albumId: string | null = null): TrackSummary | undefined {
    const key = keyOf(trackId, albumId)
    const summary = this.cache.get(key)
    if (summary) this.touch(key, summary)
    return summary
  }

  /** A cached copy of this recording under any album, without fetching a missing one. */
  recording(id: string): TrackSummary | undefined {
    // The entity index follows merged ids and also names the albums and artists in a summary.
    const key = this.byEntity.get(id)?.values().next().value
    const track = key === undefined ? undefined : this.cache.get(key)
    return track?.id === id ? track : undefined
  }

  /**
   * Fetches the summary again, keeping the cached one until the answer arrives. For a track
   * whose details changed on the server: an on-demand track gains its album and cover once
   * its file is fetched, and the summary taken before then has neither.
   */
  refresh(trackId: string, albumId: string | null = null): void {
    const key = keyOf(trackId, albumId)
    if (this.missing.delete(key) && !this.cache.has(key)) this.unlink(this.byTrack, trackId, key)
    if (this.queued.has(key)) return
    // The answer on its way may have been read before the change: ask again once it is in.
    if (this.inFlight.has(key)) {
      this.again.add(key)
      return
    }
    this.queue(key, { id: trackId, albumId })
  }

  /** `refresh` for every album the track is cached under: what an invalidation of the track asks for. */
  refreshTrack(trackId: string): void {
    const keys = this.byTrack.get(trackId)
    if (!keys) return
    const prefixLength = trackId.length + 1
    for (const key of [...keys]) {
      if (this.cache.has(key) || this.missing.has(key)) this.refresh(trackId, key.slice(prefixLength) || null)
    }
  }

  /**
   * Refreshes the tracks named by a realtime `invalidate` (`queryKeys.track`), which the
   * server sends when a track's details change: its file was fetched and filed on an album,
   * its cover arrived. Other keys are ignored.
   */
  refreshInvalidated(keys: readonly (readonly unknown[])[]): void {
    for (const key of keys) if (key.length === 2 && key[0] === 'track' && typeof key[1] === 'string') this.refreshTrack(key[1])
  }

  /** Adds summaries the caller already has (album pages, search results), keyed by their album. */
  prime(tracks: readonly TrackSummary[], options?: { onlyMissing?: boolean }): void {
    let changed = false
    for (const track of tracks) {
      const key = keyOf(track.id, track.album?.id ?? null)
      const existing = this.cache.get(key)
      // Download and streaming indexes may finish loading after a newer queue or server answer.
      if (options?.onlyMissing ? existing !== undefined : existing === track) {
        if (existing !== undefined) this.touch(key, existing)
        continue
      }
      this.setCached(key, track.id, track, false)
      changed = true
    }
    if (changed) {
      this.evictCache()
      this.notify()
    }
  }

  /**
   * Sets new values on every cached summary of the tracks named (under whatever album each
   * is kept), for changes the server announces: availability, hearts, library membership.
   * Notifies once, and only when something changed.
   */
  patch(patches: EntityPatches): void {
    if (patches.size === 0) return
    let candidate: string | null = null
    let candidates: Set<string> | null = null
    for (const id of patches.keys()) {
      const keys = this.byEntity.get(id)
      if (!keys) continue
      for (const key of keys) {
        if (candidate === null) candidate = key
        else if (candidates) candidates.add(key)
        else if (candidate !== key) candidates = new Set([candidate, key])
      }
    }
    if (candidate === null) return
    let changed = false
    const applyKey = (key: string) => {
      const summary = this.cache.get(key)
      if (!summary) return
      const next = patchEntities(summary, patches)
      if (next === summary) return
      this.setCached(key, trackIdOf(key), next)
      changed = true
    }
    if (candidates) for (const key of candidates) applyKey(key)
    else applyKey(candidate)
    if (changed) this.notify()
  }

  /** Calls `listener` whenever summaries arrive. Returns a function that unsubscribes. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private link(map: Map<string, Set<string>>, id: string, key: string): void {
    let set = map.get(id)
    if (!set) map.set(id, set = new Set())
    set.add(key)
  }

  private unlink(map: Map<string, Set<string>>, id: string, key: string): void {
    const set = map.get(id)
    if (!set) return
    set.delete(key)
    if (set.size === 0) map.delete(id)
  }

  private touch(key: string, summary: TrackSummary): void {
    this.cache.delete(key)
    this.cache.set(key, summary)
  }

  private evictCache(): void {
    if (this.cache.size <= this.maxEntries) return
    for (const [key, summary] of this.cache) {
      if (this.cache.size <= this.maxEntries) break
      if (this.inFlight.has(key) || this.queued.has(key) || this.again.has(key)) continue
      this.cache.delete(key)
      if (!this.missing.has(key)) this.unlink(this.byTrack, trackIdOf(key), key)
      for (const id of entityIds(summary)) this.unlink(this.byEntity, id, key)
    }
  }

  private markMissing(key: string, requestedTrackId: string): void {
    this.missing.delete(key)
    this.missing.add(key)
    this.link(this.byTrack, requestedTrackId, key)
    if (this.missing.size > this.maxEntries) {
      for (const oldest of this.missing) {
        if (this.missing.size <= this.maxEntries) break
        this.missing.delete(oldest)
        if (!this.cache.has(oldest)) this.unlink(this.byTrack, trackIdOf(oldest), oldest)
      }
    }
  }

  private setCached(key: string, requestedTrackId: string, summary: TrackSummary, evict = true): void {
    const previous = this.cache.get(key)
    if (previous !== undefined) this.cache.delete(key)
    this.cache.set(key, summary)
    this.missing.delete(key)
    this.link(this.byTrack, requestedTrackId, key)
    const previousIds = entityIds(previous)
    const ids = entityIds(summary)
    if (previousIds !== ids) {
      for (const id of previousIds) if (!ids.has(id)) this.unlink(this.byEntity, id, key)
      for (const id of ids) if (!previousIds.has(id)) this.link(this.byEntity, id, key)
    }
    if (evict) this.evictCache()
  }

  private queue(key: string, wanted: Wanted): void {
    this.queued.set(key, wanted)
    if (!this.scheduled) {
      this.scheduled = true
      setTimer(() => this.flush(), this.batchDelayMs)
    }
  }

  private flush(): void {
    this.scheduled = false
    const wanted = [...this.queued]
    this.queued.clear()
    for (let start = 0; start < wanted.length; start += BATCH_LIMIT) {
      void this.fetchBatch(wanted.slice(start, start + BATCH_LIMIT))
    }
  }

  private async fetchBatch(batch: [string, Wanted][]): Promise<void> {
    for (const [key] of batch) this.inFlight.add(key)
    try {
      const { tracks, requestedIds } = await this.fetchSummaries({ tracks: batch.map(([, wanted]) => wanted) })
      // A merged track comes back under the id it was merged into; `requestedIds` names the
      // id each summary answers, so it is filed under the one we hold.
      const byExact = new Map<string, TrackSummary>()
      const byId = new Map<string, TrackSummary>()
      for (let index = 0; index < tracks.length; index++) {
        const track = tracks[index]!
        const asked = requestedIds[index]!
        const exactKey = keyOf(asked, track.album?.id ?? null)
        if (!byExact.has(exactKey)) byExact.set(exactKey, track)
        if (!byId.has(asked)) byId.set(asked, track)
      }
      for (const [key, wanted] of batch) {
        // The server may present a track in a different album than asked; fall back to any.
        const found = byExact.get(key) ?? byId.get(wanted.id)
        if (found) this.setCached(key, wanted.id, found, false)
        else this.markMissing(key, wanted.id)
      }
      this.evictCache()
      this.notify()
    } catch {
      // Left uncached so a later `get` retries.
    } finally {
      for (const [key, wanted] of batch) {
        this.inFlight.delete(key)
        if (this.again.delete(key)) this.queue(key, wanted)
      }
    }
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

function keyOf(trackId: string, albumId: string | null): string {
  return `${trackId}:${albumId ?? ''}`
}

function trackIdOf(key: string): string {
  const sep = key.indexOf(':')
  return sep === -1 ? key : key.slice(0, sep)
}
