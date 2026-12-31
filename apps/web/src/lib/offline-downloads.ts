import { isDesktopRuntime, runtimeServerUrl, runtimeTransportUrl } from '@/lib/desktop'
import { ApiError, streamUrl, type ApiClient } from '@squirmy/client-core/api-unvalidated'
import type { ExternalStorage } from '@squirmy/client-core/external'
import type { AlbumSummary, Lyrics, PlaybackDescriptor, PlaybackQuery, PlaylistSummary, TrackSummary } from '@squirmy/contracts'
import { ActionError } from '@/api/errors'
import { restoreIds, savedIds, type SavedIds } from '@/auth/external-ids'

export const OFFLINE_AUDIO_CACHE = 'squirmy-offline-audio-v1'
export const OFFLINE_META_DATABASE = 'squirmy-offline-meta-v1'
const DB_VERSION = 2
const INDEX_STORES = ['tracks', 'groups'] as const
const READ_STORES = ['tracks', 'groups', 'meta'] as const
const ALL_STORES = ['tracks', 'groups', 'lyrics', 'meta'] as const
const DOWNLOAD_CONCURRENCY = 3
const LYRICS_CACHE_LIMIT = 32
/** This many songs in a row that never reached the server mean it is gone, so the rest are not tried. */
const LOST_CONNECTION_AFTER = 3

/** Offline storage is full: trying again only helps once something is removed. */
class StorageFullError extends ActionError {}

/** The server could not be reached, so what is left of the download stays pending. */
export class DownloadInterruptedError extends ActionError {}

type MediaFetch = (url: string, init?: RequestInit) => Promise<Response>

/** A network failure, an ended session, or a proxy answering for a busy or restarting server: worth trying again later. */
const isUnreachable = (error: unknown) =>
  error instanceof DownloadInterruptedError || (error instanceof ApiError && [0, 401, 429, 502, 503, 504].includes(error.status))

const unreachable = (cause?: unknown) => new DownloadInterruptedError('Can’t reach the server. The download will continue when it’s back.', { cause })

async function fetchAudio(fetchImpl: MediaFetch, url: string, signal: AbortSignal): Promise<Blob> {
  let response: Response
  let blob: Blob
  try {
    response = await fetchImpl(url, { signal })
    blob = await response.blob()
  } catch (error) {
    // Browsers report every network failure, before or during the body, as a TypeError.
    throw error instanceof TypeError ? unreachable(error) : error
  }
  if (response.status !== 200) throw new ApiError(response.status, 'audio_unavailable', 'Expected a complete audio response')
  return blob
}

function webLocksAvailable() {
  try {
    return Boolean(globalThis.navigator?.locks)
  } catch {
    return false
  }
}

export type DownloadTarget =
  | { kind: 'track'; summary: TrackSummary }
  | { kind: 'album'; summary: AlbumSummary }
  | { kind: 'playlist'; summary: PlaylistSummary }

export type OfflineTrack = {
  track: TrackSummary
  descriptor: PlaybackDescriptor
  lyrics: Lyrics | null
  /** Whether lyrics are kept in the separate `lyrics` objectStore; undefined for legacy/in-memory stores. */
  hasStoredLyrics?: boolean
  bytes: number
  cacheKey: string
  remoteIds?: SavedIds
}

export type DownloadGroup = {
  target: DownloadTarget
  keys: string[]
  remoteIds?: SavedIds
  /**
   * The songs to save, kept until all of them have been tried. A tab that closes or loses the
   * connection leaves it, so the download can continue. A song the server refused or the user
   * removed is taken out, and a full disk ends it.
   */
  pending?: { tracks: TrackSummary[]; query: Partial<PlaybackQuery> }
}
export type DownloadIndex = { tracks: Record<string, OfflineTrack>; groups: Record<string, DownloadGroup> }
export const emptyDownloads: DownloadIndex = { tracks: {}, groups: {} }

export const offlineTrackKey = (id: string, albumId?: string | null) => JSON.stringify([id, albumId ?? null])
const keyOf = (track: TrackSummary) => offlineTrackKey(track.id, track.album?.id)
const titleOf = (target: DownloadTarget) => target.kind === 'playlist' ? target.summary.name : target.summary.title
export const downloadKey = (target: DownloadTarget) =>
  target.kind === 'track' ? 'track:' + keyOf(target.summary) : target.kind + ':' + target.summary.id

/** How many songs a download is of. An album or playlist counts those that cannot be saved, too. */
export const targetSongs = (target: DownloadTarget) => target.kind === 'track' ? 1 : target.summary.trackCount

/**
 * How much of a download is on this device. A group's keys are only the songs the server had
 * files for, so they alone would call a playlist saved whose other songs were skipped.
 */
export function savedSongs({ tracks }: DownloadIndex, { target, keys }: DownloadGroup): { saved: number; total: number } {
  return { saved: keys.filter(key => tracks[key]).length, total: Math.max(targetSongs(target), keys.length) }
}

// Fast O(1) album-free lookup: store-owned indexes attach their incrementally maintained copy map;
// ad-hoc DownloadIndex objects (e.g. test fixtures) fall back to a WeakMap built once per track map.
const storeTracksById = new WeakMap<DownloadIndex, Map<string, Map<string, OfflineTrack>>>()
const fallbackTracksById = new WeakMap<DownloadIndex['tracks'], Map<string, OfflineTrack>>()

export function downloadedTrack(index: DownloadIndex, id: string, albumId?: string | null): OfflineTrack | undefined {
  const { tracks } = index
  const exact = tracks[offlineTrackKey(id, albumId)]
  if (exact || albumId != null) return exact
  const maintained = storeTracksById.get(index)
  if (maintained) return maintained.get(id)?.values().next().value
  let byId = fallbackTracksById.get(tracks)
  if (!byId) {
    byId = new Map()
    for (const item of Object.values(tracks)) {
      if (!byId.has(item.track.id)) byId.set(item.track.id, item)
    }
    fallbackTracksById.set(tracks, byId)
  }
  return byId.get(id)
}

function pathnameOf(url: string): string {
  const scheme = url.indexOf('://')
  if (scheme !== -1) {
    const slash = url.indexOf('/', scheme + 3)
    if (slash === -1) return '/'
    const query = url.indexOf('?', slash)
    const hash = url.indexOf('#', slash)
    const end = query === -1 ? hash : hash === -1 ? query : Math.min(query, hash)
    return end === -1 ? url.slice(slash) : url.slice(slash, end)
  }
  return new URL(url).pathname
}

let database: Promise<IDBDatabase> | undefined

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_META_DATABASE, DB_VERSION)
    request.onupgradeneeded = event => {
      const db = request.result
      for (const store of ALL_STORES) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store)
      }
      // Migrate v1 -> v2: move inline track lyrics out of `tracks` into the dedicated `lyrics` store
      // so opening the index never deserializes megabytes of lyrics for unplayed songs.
      if (event.oldVersion > 0 && event.oldVersion < 2 && request.transaction) {
        const tracksStore = request.transaction.objectStore('tracks')
        const lyricsStore = request.transaction.objectStore('lyrics')
        const cursorReq = tracksStore.openCursor()
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (!cursor) return
          const saved = cursor.value as Saved<OfflineTrack> | undefined
          if (saved?.value) {
            const { lyrics, ...rest } = saved.value
            if (lyrics) lyricsStore.put({ key: saved.key, value: lyrics }, cursor.key)
            cursor.update({ key: saved.key, value: { ...rest, lyrics: null, hasStoredLyrics: Boolean(lyrics) } })
          }
          cursor.continue()
        }
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new ActionError(isDesktopRuntime() ? 'Offline storage is in use. Try again.' : 'Offline storage is open in another tab.'))
  }).catch(error => {
    database = undefined
    throw error
  })
  return database
}

async function transaction<T>(
  stores: readonly (typeof ALL_STORES)[number][],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => () => T,
): Promise<T> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...stores], mode)
    const result = run(tx)
    tx.oncomplete = () => resolve(result())
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

// Account keys start with the user ID. An array sorts after every string in IndexedDB.
const accountRange = (userId: string) => IDBKeyRange.bound([userId], [userId, []], false, true)
const revisionKey = (userId: string): [string, string] => [userId, 'revision']

type Saved<T> = { key: string; value: T }

export type DownloadBatch = {
  putTracks?: readonly [string, OfflineTrack, Lyrics | null | undefined][]
  deleteTracks?: readonly string[]
  putGroups?: readonly [string, DownloadGroup][]
  deleteGroups?: readonly string[]
  clearAll?: boolean
}

export type DownloadStorage = {
  read: () => Promise<DownloadIndex>
  write: (index: DownloadIndex, previous: DownloadIndex) => Promise<unknown>
  openCache: () => Promise<Pick<Cache, 'match' | 'put' | 'delete' | 'keys'>>
  /** Incremental operations: write only changed records without scanning the full index. */
  putTrack?: (key: string, item: OfflineTrack, lyrics?: Lyrics | null) => Promise<number | void>
  deleteTracks?: (keys: readonly string[]) => Promise<number | void>
  putCollection?: (key: string, group: DownloadGroup) => Promise<number | void>
  commitBatch?: (ops: DownloadBatch) => Promise<number | void>
  readLyrics?: (key: string) => Promise<Lyrics | null>
  readRevision?: () => Promise<number>
  readWithRevision?: () => Promise<{ index: DownloadIndex; revision: number }>
}

export function offlineAccount(userId: string) {
  const server = runtimeServerUrl()
  return server ? encodeURIComponent(server) + ':' + userId : userId
}

function stripInlineLyrics(item: OfflineTrack, lyrics?: Lyrics | null): OfflineTrack {
  const hasLyrics = lyrics !== undefined ? Boolean(lyrics) : (item.hasStoredLyrics ?? Boolean(item.lyrics))
  if (item.lyrics === null && item.hasStoredLyrics === hasLyrics) return item
  return { ...item, lyrics: null, hasStoredLyrics: hasLyrics }
}

function bumpRevision(tx: IDBTransaction, userId: string): () => number {
  const meta = tx.objectStore('meta')
  const key = revisionKey(userId)
  let next = 1
  const req = meta.get(key) as IDBRequest<number | undefined>
  req.onsuccess = () => {
    next = (typeof req.result === 'number' ? req.result : 0) + 1
    meta.put(next, key)
  }
  return () => next
}

export function browserDownloadStorage(userId: string): DownloadStorage {
  return {
    read: () => transaction(INDEX_STORES, 'readonly', tx => {
      const range = accountRange(userId)
      const tracks = tx.objectStore('tracks').getAll(range) as IDBRequest<Saved<OfflineTrack>[]>
      const groups = tx.objectStore('groups').getAll(range) as IDBRequest<Saved<DownloadGroup>[]>
      return () => ({
        tracks: Object.fromEntries(tracks.result.map(({ key, value }) => [key, value])),
        groups: Object.fromEntries(groups.result.map(({ key, value }) => [key, value])),
      })
    }),
    putTrack: (key, item, lyrics) => transaction(['tracks', 'lyrics', 'meta'], 'readwrite', tx => {
      const storedLyrics = lyrics !== undefined ? lyrics : item.lyrics
      tx.objectStore('tracks').put({ key, value: stripInlineLyrics(item, storedLyrics) }, [userId, key])
      const lyricsStore = tx.objectStore('lyrics')
      if (storedLyrics) lyricsStore.put({ key, value: storedLyrics }, [userId, key])
      else lyricsStore.delete([userId, key])
      return bumpRevision(tx, userId)
    }),
    deleteTracks: keys => transaction(['tracks', 'lyrics', 'meta'], 'readwrite', tx => {
      const tracksStore = tx.objectStore('tracks')
      const lyricsStore = tx.objectStore('lyrics')
      for (const key of keys) {
        tracksStore.delete([userId, key])
        lyricsStore.delete([userId, key])
      }
      return bumpRevision(tx, userId)
    }),
    putCollection: (key, group) => transaction(['groups', 'meta'], 'readwrite', tx => {
      tx.objectStore('groups').put({ key, value: group }, [userId, key])
      return bumpRevision(tx, userId)
    }),
    commitBatch: ops => transaction(ALL_STORES, 'readwrite', tx => {
      const tracksStore = tx.objectStore('tracks')
      const groupsStore = tx.objectStore('groups')
      const lyricsStore = tx.objectStore('lyrics')
      if (ops.clearAll) {
        const range = accountRange(userId)
        tracksStore.delete(range)
        groupsStore.delete(range)
        lyricsStore.delete(range)
      } else {
        if (ops.putTracks) {
          for (const [key, item, lyrics] of ops.putTracks) {
            const storedLyrics = lyrics !== undefined ? lyrics : item.lyrics
            tracksStore.put({ key, value: stripInlineLyrics(item, storedLyrics) }, [userId, key])
            if (storedLyrics) lyricsStore.put({ key, value: storedLyrics }, [userId, key])
            else if (lyrics !== undefined) lyricsStore.delete([userId, key])
          }
        }
        if (ops.deleteTracks) {
          for (const key of ops.deleteTracks) {
            tracksStore.delete([userId, key])
            lyricsStore.delete([userId, key])
          }
        }
        if (ops.putGroups) {
          for (const [key, group] of ops.putGroups) groupsStore.put({ key, value: group }, [userId, key])
        }
        if (ops.deleteGroups) {
          for (const key of ops.deleteGroups) groupsStore.delete([userId, key])
        }
      }
      return bumpRevision(tx, userId)
    }),
    readLyrics: key => transaction(['lyrics'], 'readonly', tx => {
      const req = tx.objectStore('lyrics').get([userId, key]) as IDBRequest<Saved<Lyrics> | undefined>
      return () => req.result?.value ?? null
    }),
    readRevision: () => transaction(['meta'], 'readonly', tx => {
      const req = tx.objectStore('meta').get(revisionKey(userId)) as IDBRequest<number | undefined>
      return () => (typeof req.result === 'number' ? req.result : 0)
    }),
    readWithRevision: () => transaction(READ_STORES, 'readonly', tx => {
      const range = accountRange(userId)
      const tracks = tx.objectStore('tracks').getAll(range) as IDBRequest<Saved<OfflineTrack>[]>
      const groups = tx.objectStore('groups').getAll(range) as IDBRequest<Saved<DownloadGroup>[]>
      const rev = tx.objectStore('meta').get(revisionKey(userId)) as IDBRequest<number | undefined>
      return () => ({
        index: {
          tracks: Object.fromEntries(tracks.result.map(({ key, value }) => [key, value])),
          groups: Object.fromEntries(groups.result.map(({ key, value }) => [key, value])),
        },
        revision: typeof rev.result === 'number' ? rev.result : 0,
      })
    }),
    // Fallback full diff for external callers using `write` directly.
    write: (index, previous) => transaction(ALL_STORES, 'readwrite', tx => {
      const tracksStore = tx.objectStore('tracks')
      const lyricsStore = tx.objectStore('lyrics')
      for (const [key, value] of Object.entries(index.tracks)) {
        if (value !== previous.tracks[key]) {
          const storedLyrics = value.lyrics
          tracksStore.put({ key, value: stripInlineLyrics(value, storedLyrics) }, [userId, key])
          if (storedLyrics) lyricsStore.put({ key, value: storedLyrics }, [userId, key])
        }
      }
      for (const key of Object.keys(previous.tracks)) {
        if (!index.tracks[key]) {
          tracksStore.delete([userId, key])
          lyricsStore.delete([userId, key])
        }
      }
      const groupsStore = tx.objectStore('groups')
      for (const [key, value] of Object.entries(index.groups)) {
        if (value !== previous.groups[key]) groupsStore.put({ key, value }, [userId, key])
      }
      for (const key of Object.keys(previous.groups)) {
        if (!index.groups[key]) groupsStore.delete([userId, key])
      }
      return bumpRevision(tx, userId)
    }),
    openCache: () => caches.open(OFFLINE_AUDIO_CACHE),
  }
}

export async function hasOfflineAudio(userId: string): Promise<boolean> {
  if (!offlineStorageAvailable()) return false
  return transaction(['tracks'], 'readonly', tx => {
    const count = tx.objectStore('tracks').count(accountRange(offlineAccount(userId)))
    return () => count.result > 0
  })
}

export function offlineStorageAvailable() {
  return typeof indexedDB !== 'undefined' && typeof caches !== 'undefined' && typeof URL.createObjectURL === 'function'
}

/** `total` songs are being saved, of the `songs` the album or playlist has. */
export type DownloadProgress = { key: string; title: string; done: number; total: number; songs: number }

type ChannelMessage =
  | { type: 'changed'; revision: number }
  | { type: 'removing'; key: string | null }
  | { type: 'removed'; key: string | null }

export class OfflineDownloadStore {
  private tracks: Record<string, OfflineTrack> = {}
  private groups: Record<string, DownloadGroup> = {}
  private index: DownloadIndex = emptyDownloads
  private readonly byTrackId = new Map<string, Map<string, OfflineTrack>>()
  private readonly lyricsCache = new Map<string, Lyrics | null>()
  private progress: DownloadProgress | null = null
  private readonly listeners = new Set<() => void>()
  private readonly trackChangeListeners = new Set<(trackIds: readonly string[]) => void>()
  private tail: Promise<unknown> = Promise.resolve()
  private readonly prefix: string
  private readonly account: string
  private readonly channelName: string
  private readonly storage: DownloadStorage
  private readonly external?: ExternalStorage
  private knownRevision = -1
  private remoteDirty = false
  private channel: BroadcastChannel | null = null
  private watchCount = 0
  /** The download running in this tab. */
  private active: { key: string; controller: AbortController } | null = null
  /** Downloads being removed, here or in another tab: they stop now and do not resume. Null is all of them. */
  private readonly removing = new Set<string | null>()
  private resuming: Promise<boolean> | null = null

  constructor(account: string, storage = browserDownloadStorage(account), external?: ExternalStorage) {
    this.account = account
    this.storage = storage
    this.external = external
    this.prefix = '/.squirmy-offline-audio/' + encodeURIComponent(account) + '/'
    this.channelName = OFFLINE_META_DATABASE + ':' + account
  }

  getIndex = () => this.index
  getProgress = () => this.progress
  hasUnfinished = () => Object.values(this.groups).some(group => Boolean(group.pending?.tracks.length))
  subscribe = (callback: () => void) => {
    this.listeners.add(callback)
    return () => { this.listeners.delete(callback) }
  }

  /** Subscribes to incremental track IDs whose local copy was added, replaced or removed. */
  onTracksChanged = (callback: (trackIds: readonly string[]) => void) => {
    this.trackChangeListeners.add(callback)
    return () => { this.trackChangeListeners.delete(callback) }
  }

  private publish() {
    for (const notify of this.listeners) notify()
  }

  private emitTrackChanges(trackIds: readonly string[]) {
    if (trackIds.length === 0) return
    for (const listener of this.trackChangeListeners) listener(trackIds)
  }

  private setSnapshot(tracks: Record<string, OfflineTrack>, groups: Record<string, DownloadGroup>) {
    this.tracks = tracks
    this.groups = groups
    this.index = { tracks, groups }
    storeTracksById.set(this.index, this.byTrackId)
    this.publish()
  }

  private indexAdd(trackKey: string, item: OfflineTrack) {
    let copies = this.byTrackId.get(item.track.id)
    if (!copies) {
      copies = new Map()
      this.byTrackId.set(item.track.id, copies)
    }
    copies.set(trackKey, item)
  }

  private indexDelete(trackKey: string, item: OfflineTrack) {
    const copies = this.byTrackId.get(item.track.id)
    if (!copies) return
    copies.delete(trackKey)
    if (copies.size === 0) this.byTrackId.delete(item.track.id)
  }

  private rebuildByTrackId(tracks: Record<string, OfflineTrack>) {
    this.byTrackId.clear()
    for (const [trackKey, item] of Object.entries(tracks)) this.indexAdd(trackKey, item)
  }

  private rememberLyrics(trackKey: string, lyrics: Lyrics | null) {
    this.lyricsCache.delete(trackKey)
    this.lyricsCache.set(trackKey, lyrics)
    if (this.lyricsCache.size > LYRICS_CACHE_LIMIT) {
      const oldest = this.lyricsCache.keys().next().value
      if (oldest !== undefined) this.lyricsCache.delete(oldest)
    }
  }

  private notifyPeers(revision?: number | void) {
    if (typeof revision === 'number') this.knownRevision = revision
    else if (this.knownRevision >= 0) this.knownRevision += 1
    this.broadcast({ type: 'changed', revision: this.knownRevision })
  }

  private broadcast(message: ChannelMessage) {
    if (typeof BroadcastChannel === 'undefined') return
    if (this.channel) {
      try { this.channel.postMessage(message) } catch { /* channel closed */ }
      return
    }
    try {
      const transient = new BroadcastChannel(this.channelName)
      transient.postMessage(message)
      transient.close()
    } catch {
      // BroadcastChannel unavailable in this environment.
    }
  }

  private stopForRemoval(key: string | null) {
    this.removing.add(key)
    if (this.active && this.isRemoving(this.active.key)) this.active.controller.abort()
  }

  private isRemoving(key: string) {
    return this.removing.has(key) || this.removing.has(null)
  }

  /** Listens for offline storage writes from other tabs so `syncOnFocus` can be a 0 ms no-op. */
  startWatching(): () => void {
    this.watchCount += 1
    if (!this.channel && typeof BroadcastChannel !== 'undefined') {
      try {
        const channel = new BroadcastChannel(this.channelName)
        channel.onmessage = (event: MessageEvent<ChannelMessage>) => {
          if (event.data?.type === 'removing') return this.stopForRemoval(event.data.key)
          if (event.data?.type === 'removed') {
            this.removing.delete(event.data.key)
            return
          }
          if (event.data?.type !== 'changed') return
          if (typeof event.data.revision === 'number' && event.data.revision > 0 && event.data.revision <= this.knownRevision) return
          this.remoteDirty = true
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            this.remoteDirty = false
            void this.refresh().catch(() => {})
          }
        }
        this.channel = channel
      } catch {
        this.channel = null
      }
    }
    return () => {
      this.watchCount = Math.max(0, this.watchCount - 1)
      if (this.watchCount === 0 && this.channel) {
        this.channel.close()
        this.channel = null
      }
    }
  }

  /** Serialize index and audio changes, across tabs when Web Locks is available. */
  private run<T>(work: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      let entered = false
      try {
        const locks = globalThis.navigator?.locks
        if (locks) {
          return await locks.request(OFFLINE_META_DATABASE + ':' + this.account, () => {
            entered = true
            return work()
          }) as T
        }
      } catch (error) {
        // Only fall back if lock acquisition failed. Replaying a failed write could corrupt the index.
        if (entered) throw error
      }
      return work()
    }
    const result = this.tail.then(run)
    this.tail = result.catch(() => {})
    return result
  }

  private async read(): Promise<{ index: DownloadIndex; revision: number }> {
    const { index, revision } = this.storage.readWithRevision
      ? await this.storage.readWithRevision()
      : {
          index: await this.storage.read(),
          revision: this.storage.readRevision ? await this.storage.readRevision() : -1,
        }
    // Hydrate before publishing, so covers, actions and play reports work on the
    // very first render even if the user hasn't browsed this album in this tab.
    if (this.external) {
      for (const item of Object.values(index.groups)) restoreIds(this.external, item.remoteIds)
      for (const item of Object.values(index.tracks)) restoreIds(this.external, item.remoteIds)
    }
    return { index, revision }
  }

  private diffChangedTrackIds(previous: Record<string, OfflineTrack>, next: Record<string, OfflineTrack>): string[] {
    const changed = new Set<string>()
    for (const [key, item] of Object.entries(previous)) {
      if (item.cacheKey !== next[key]?.cacheKey) changed.add(item.track.id)
    }
    for (const [key, item] of Object.entries(next)) {
      if (item.cacheKey !== previous[key]?.cacheKey) changed.add(item.track.id)
    }
    return [...changed]
  }

  private applyRead(index: DownloadIndex, revision: number) {
    const previous = this.tracks
    const changedIds = this.trackChangeListeners.size > 0 ? this.diffChangedTrackIds(previous, index.tracks) : []
    this.knownRevision = revision
    this.remoteDirty = false
    this.lyricsCache.clear()
    this.rebuildByTrackId(index.tracks)
    this.setSnapshot(index.tracks, index.groups)
    this.emitTrackChanges(changedIds)
  }

  refresh = async () => {
    const { index, revision } = await this.read()
    this.applyRead(index, revision)
  }

  /** Loads the saved index from IndexedDB without enumerating Cache Storage keys. */
  load() {
    return this.run(async () => {
      const { index, revision } = await this.read()
      this.applyRead(index, revision)
    })
  }

  /**
   * Checks whether another tab modified downloads since this tab last read them.
   * With BroadcastChannel active this is a synchronous 0 ms no-op when nothing changed;
   * without it, falls back to reading a single integer revision key from IndexedDB.
   */
  syncOnFocus(): Promise<void> {
    if (this.channel) {
      if (!this.remoteDirty) return Promise.resolve()
      this.remoteDirty = false
      return this.refresh()
    }
    return this.refreshIfChanged()
  }

  // A peer may have committed before its broadcast arrives. Check the stored revision
  // under the account lock before deciding which bytes or index entries to delete.
  private async refreshIfChanged() {
    if (this.storage.readRevision && await this.storage.readRevision() === this.knownRevision) return
    return this.refresh()
  }

  private async saveFull(index: DownloadIndex, changedIds: readonly string[] = []) {
    const rev = await this.storage.write(index, this.index)
    this.rebuildByTrackId(index.tracks)
    this.setSnapshot(index.tracks, index.groups)
    this.emitTrackChanges(changedIds)
    this.notifyPeers(typeof rev === 'number' ? rev : undefined)
  }

  private async reconcileCurrent() {
    const cache = await this.storage.openCache()
    const tracked = new Set<string>()
    for (const track of Object.values(this.tracks)) tracked.add(track.cacheKey)
    const cacheKeys = new Set<string>()
    for (const request of await cache.keys()) cacheKeys.add(pathnameOf(request.url))

    const evictedKeys: string[] = []
    const evictedTrackIds: string[] = []
    for (const [key, track] of Object.entries(this.tracks)) {
      if (!cacheKeys.has(track.cacheKey)) {
        evictedKeys.push(key)
        evictedTrackIds.push(track.track.id)
      }
    }

    if (evictedKeys.length > 0) {
      if (this.storage.deleteTracks) {
        const rev = await this.storage.deleteTracks(evictedKeys)
        for (const key of evictedKeys) {
          const item = this.tracks[key]
          if (item) this.indexDelete(key, item)
          delete this.tracks[key]
          this.lyricsCache.delete(key)
        }
        this.setSnapshot(this.tracks, this.groups)
        this.emitTrackChanges(evictedTrackIds)
        this.notifyPeers(rev)
      } else {
        const nextTracks = { ...this.tracks }
        for (const key of evictedKeys) {
          delete nextTracks[key]
          this.lyricsCache.delete(key)
        }
        await this.saveFull({ tracks: nextTracks, groups: this.groups }, evictedTrackIds)
      }
    }

    const orphans: string[] = []
    for (const key of cacheKeys) {
      if (key.startsWith(this.prefix) && !tracked.has(key)) orphans.push(key)
    }
    if (orphans.length > 0) await Promise.all(orphans.map(key => cache.delete(key)))
  }

  /** Reconcile evicted audio bytes and clean up bytes left by an interrupted write or removal. */
  reconcile() {
    return this.run(async () => {
      await this.refreshIfChanged()
      await this.reconcileCurrent()
    })
  }

  /** Removes one track whose audio bytes were evicted from Cache Storage on playback. */
  evictMissing(item: OfflineTrack) {
    return this.run(async () => {
      await this.refreshIfChanged()
      const key = keyOf(item.track)
      const current = this.tracks[key]
      if (!current || current.cacheKey !== item.cacheKey) return
      if (this.storage.deleteTracks) {
        const rev = await this.storage.deleteTracks([key])
        this.indexDelete(key, current)
        delete this.tracks[key]
        this.lyricsCache.delete(key)
        this.setSnapshot(this.tracks, this.groups)
        this.emitTrackChanges([current.track.id])
        this.notifyPeers(rev)
      } else {
        const nextTracks = { ...this.tracks }
        delete nextTracks[key]
        this.lyricsCache.delete(key)
        await this.saveFull({ tracks: nextTracks, groups: this.groups }, [current.track.id])
      }
    })
  }

  /** Loads the index and reconciles evicted audio bytes in one serialized step. */
  initialize() {
    return this.run(async () => {
      const { index, revision } = await this.read()
      this.applyRead(index, revision)
      await this.reconcileCurrent()
    })
  }

  async audio(item: OfflineTrack): Promise<Blob | undefined> {
    const response = await (await this.storage.openCache()).match(item.cacheKey)
    return response?.blob()
  }

  /** Returns cached or inline lyrics synchronously when already available, or undefined if IDB read is needed. */
  peekLyrics(item: OfflineTrack): Lyrics | null | undefined {
    if (item.lyrics) return item.lyrics
    if (item.hasStoredLyrics === false) return null
    const key = keyOf(item.track)
    if (this.lyricsCache.has(key)) return this.lyricsCache.get(key)
    if (!this.storage.readLyrics) return item.lyrics
    return undefined
  }

  /** Lazily reads a downloaded track's lyrics from the separate `lyrics` IndexedDB store. */
  async lyrics(item: OfflineTrack): Promise<Lyrics | null> {
    const cached = this.peekLyrics(item)
    if (cached !== undefined) return cached
    const key = keyOf(item.track)
    const loaded = (await this.storage.readLyrics?.(key)) ?? null
    this.rememberLyrics(key, loaded)
    return loaded
  }

  /** Resolves to false when the download was removed before it finished. */
  download(
    target: DownloadTarget,
    loadTracks: () => TrackSummary[] | Promise<TrackSummary[]>,
    api: ApiClient,
    query: Partial<PlaybackQuery>,
    signal: AbortSignal,
    fetchImpl: MediaFetch = fetch,
  ): Promise<boolean> {
    const key = downloadKey(target)
    this.removing.delete(key)
    this.removing.delete(null)
    return this.run(() => this.runDownload(key, target, signal, async active => {
      const candidates = (await loadTracks()).filter(track => track.availability === 'server')
      const unique = [...new Map(candidates.map(track => [keyOf(track), track])).entries()]
      if (!unique.length) throw new ActionError('There are no songs available to download.')
      await this.refresh()
      const cache = await this.storage.openCache()
      await import('@/zod-config')
      const { AlbumSummary, PlaylistSummary, TrackSummary } = await import('@squirmy/contracts')
      const summary = target.kind === 'album' ? { ...target, summary: AlbumSummary.parse(target.summary) }
        : target.kind === 'playlist' ? { ...target, summary: PlaylistSummary.parse(target.summary) }
          : { ...target, summary: TrackSummary.parse(target.summary) }
      const pending = unique.flatMap(([trackKey, track]) => this.tracks[trackKey] ? [] : TrackSummary.safeParse(track).data ?? [])
      const group: DownloadGroup = {
        target: summary, keys: candidates.map(keyOf),
        ...(pending.length > 0 && { pending: { tracks: pending, query } }),
        // Songs still to come need their server IDs after a restart too.
        ...(this.external && (target.kind !== 'track' || pending.length > 0) && { remoteIds: savedIds(this.external, [summary.summary, pending]) }),
      }
      // Refresh the metadata of older downloads without fetching their audio again.
      const repairedTracks: [string, OfflineTrack, Lyrics | null | undefined][] = []
      if (this.external) {
        for (const [trackKey] of unique) {
          const saved = this.tracks[trackKey]
          if (saved && !saved.remoteIds?.[saved.track.id]) {
            repairedTracks.push([trackKey, { ...saved, remoteIds: savedIds(this.external, saved.track) }, undefined])
          }
        }
      }
      active.throwIfAborted()
      // Keep the ordered snapshot (including repeated playlist songs). Successful files are
      // committed individually, so interruption or a full disk leaves what finished playable.
      await this.upsertGroupAndPrune(key, group, repairedTracks, cache)
      await this.fetchTracks(key, target, unique, api, query, active, fetchImpl)
    }))
  }

  /**
   * Continues the downloads an earlier visit or a lost connection left unfinished, one at a time.
   * Every tab may ask: each waits for the account's lock and then reads what is still missing, so a
   * song is fetched once, and another tab takes over when the one downloading closes. Resolves to
   * whether some are still waiting for the server.
   */
  resume(api: ApiClient, signal: AbortSignal, fetchImpl: MediaFetch = fetch): Promise<boolean> {
    // Without locks two tabs would fetch the same songs.
    if (!webLocksAvailable()) return Promise.resolve(false)
    this.resuming ??= this.resumeAll(api, signal, fetchImpl).finally(() => { this.resuming = null })
    return this.resuming
  }

  private async resumeAll(api: ApiClient, signal: AbortSignal, fetchImpl: MediaFetch): Promise<boolean> {
    const tried = new Set<string>()
    let waiting = false
    const next = () => Object.keys(this.groups).find(key => Boolean(this.groups[key]!.pending?.tracks.length) && !tried.has(key) && !this.isRemoving(key))
    // One lock per download, so anything else the user does to their downloads gets a turn in between.
    while (next() && !signal.aborted) {
      try {
        await this.run(async () => {
          signal.throwIfAborted()
          await this.refreshIfChanged()
          const key = next()
          if (!key) return
          tried.add(key)
          const { target, pending } = this.groups[key]!
          const { tracks, query } = pending!
          await this.runDownload(key, target, signal, active =>
            this.fetchTracks(key, target, tracks.map(track => [keyOf(track), track]), api, query, active, fetchImpl))
        })
      } catch (error) {
        if (signal.aborted) return false
        if (error instanceof DownloadInterruptedError) {
          waiting = true
          if (!navigator.onLine) break
        }
        // A full disk stops the rest as well. Songs the server refused do not.
        if (error instanceof StorageFullError) throw error
      }
    }
    return waiting
  }

  private async runDownload(key: string, target: DownloadTarget, signal: AbortSignal, work: (signal: AbortSignal) => Promise<void>): Promise<boolean> {
    signal.throwIfAborted()
    const controller = new AbortController()
    const onAbort = () => controller.abort(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    this.active = { key, controller }
    this.progress = { key, title: titleOf(target), done: 0, total: 0, songs: targetSongs(target) }
    this.publish()
    try {
      await work(controller.signal)
      return true
    } catch (error) {
      if (controller.signal.aborted && !signal.aborted) return false
      throw error
    } finally {
      signal.removeEventListener('abort', onAbort)
      this.active = null
      this.progress = null
      this.publish()
    }
  }

  /** Records what a download still has to save; nothing ends it. */
  private async savePending(key: string, tracks: TrackSummary[]) {
    const group = this.groups[key]
    if (!group?.pending) return
    const { pending, ...rest } = group
    const next: DownloadGroup = tracks.length ? { ...rest, pending: { ...pending, tracks } } : rest
    if (this.storage.commitBatch) {
      const rev = await this.storage.commitBatch({ putGroups: [[key, next]] })
      this.groups[key] = next
      this.setSnapshot(this.tracks, this.groups)
      this.notifyPeers(rev)
    } else {
      await this.saveFull({ tracks: this.tracks, groups: { ...this.groups, [key]: next } })
    }
  }

  private async fetchTracks(
    key: string,
    target: DownloadTarget,
    unique: [string, TrackSummary][],
    api: ApiClient,
    query: Partial<PlaybackQuery>,
    signal: AbortSignal,
    fetchImpl: MediaFetch,
  ) {
    const title = titleOf(target)
    const cache = await this.storage.openCache()
    const { TrackSummary } = await import('@squirmy/contracts')
    const uniqueKeys = new Set(unique.map(([trackKey]) => trackKey))
    const alreadySaved = this.groups[key]?.keys.filter(k => Boolean(this.tracks[k]) && !uniqueKeys.has(k)).length ?? 0
    const songs = Math.max(targetSongs(target), this.groups[key]?.keys.length ?? unique.length)
    const total = alreadySaved + unique.length
    let done = alreadySaved
    let failed = 0
    let unreached = 0
    const refused = new Set<string>()
    let fatalError: unknown = null
    this.progress = { key, title, done, total, songs }
    this.publish()

    const batchController = new AbortController()
    const onAbort = () => batchController.abort(signal.reason)
    if (signal.aborted) batchController.abort(signal.reason)
    else signal.addEventListener('abort', onAbort, { once: true })

    // Keep same-recording alternates serialized so first-copy preference is deterministic,
    // while downloading distinct tracks with bounded concurrency in O(1) queue dequeue.
    let cursor = 0
    const deferred: [string, TrackSummary][] = []
    const inFlightIds = new Set<string>()
    const waiters: (() => void)[] = []
    let legacyCommitTail: Promise<unknown> = Promise.resolve()
    const wakeWaiters = () => {
      while (waiters.length > 0) waiters.shift()!()
    }
    const nextTask = async (): Promise<[string, TrackSummary] | null> => {
      while (cursor < unique.length || deferred.length > 0) {
        if (batchController.signal.aborted || fatalError) return null
        for (let i = 0; i < deferred.length; i++) {
          if (!inFlightIds.has(deferred[i]![1].id)) {
            const task = deferred.splice(i, 1)[0]!
            inFlightIds.add(task[1].id)
            return task
          }
        }
        while (cursor < unique.length) {
          const candidate = unique[cursor++]!
          if (!inFlightIds.has(candidate[1].id)) {
            inFlightIds.add(candidate[1].id)
            return candidate
          }
          deferred.push(candidate)
        }
        if (deferred.length === 0) return null
        await new Promise<void>(resolve => { waiters.push(resolve) })
      }
      return null
    }

    const commitTrack = async (trackKey: string, item: OfflineTrack, lyrics: Lyrics | null) => {
      if (this.storage.putTrack) {
        const storedItem = this.storage.readLyrics ? stripInlineLyrics(item, lyrics) : item
        const rev = await this.storage.putTrack(trackKey, storedItem, lyrics)
        this.tracks[trackKey] = storedItem
        this.indexAdd(trackKey, storedItem)
        if (this.storage.readLyrics) this.rememberLyrics(trackKey, lyrics)
        this.setSnapshot(this.tracks, this.groups)
        this.emitTrackChanges([storedItem.track.id])
        this.notifyPeers(rev)
        return
      }
      const runCommit = async () => {
        const nextTracks = { ...this.tracks, [trackKey]: item }
        await this.saveFull({ tracks: nextTracks, groups: this.groups }, [item.track.id])
      }
      const committed = legacyCommitTail.then(runCommit)
      legacyCommitTail = committed.catch(() => {})
      await committed
    }

    const worker = async () => {
      while (true) {
        const task = await nextTask()
        if (!task) return
        const [trackKey, track] = task
        try {
          batchController.signal.throwIfAborted()
          const existing = this.tracks[trackKey]
          if (existing && await cache.match(existing.cacheKey)) {
            done++
          } else {
            try {
              // Fetch lyrics in parallel with playback descriptor + audio bytes to eliminate a serial RTT per track.
              const lyricsPromise = track.hasLyrics === false || !api.catalog?.lyrics
                ? Promise.resolve(null)
                : api.catalog.lyrics(track.id).catch(() => null)
              const descriptor = await api.streaming.playback(track.id, {
                ...query, albumId: track.album?.id, download: true, intent: 'download',
              })
              batchController.signal.throwIfAborted()
              const blob = await fetchAudio(fetchImpl, streamUrl(runtimeTransportUrl(), descriptor), batchController.signal)
              const mime = blob.type.split(';')[0]!.trim().toLowerCase()
              const validAudio = mime.startsWith('audio/') || mime === 'application/ogg'
                || ((mime === '' || mime === 'application/octet-stream') && descriptor.mime.startsWith('audio/'))
              if (!blob.size || !validAudio || (descriptor.bytes != null && descriptor.bytes !== blob.size)) {
                throw new Error('Incomplete audio download')
              }
              const contentType = mime.startsWith('audio/') || mime === 'application/ogg' ? blob.type : descriptor.mime
              // Lyrics still being looked up are kept as none: the copy is taken now.
              const fetched = await lyricsPromise
              const lyrics = fetched && !fetched.pending && (fetched.instrumental || Boolean(fetched.plain) || fetched.lines.length > 0) ? fetched : null
              batchController.signal.throwIfAborted()
              const cacheKey = this.prefix + crypto.randomUUID()
              await cache.put(cacheKey, new Response(blob, contentType ? { headers: { 'content-type': contentType } } : undefined))
              try {
                const parsed = TrackSummary.parse(track)
                const item: OfflineTrack = {
                  track: parsed, descriptor: { ...descriptor, url: '' }, bytes: blob.size, lyrics, cacheKey,
                  ...(this.external && { remoteIds: savedIds(this.external, parsed) }),
                }
                await commitTrack(trackKey, item, lyrics)
              } catch (error) {
                await cache.delete(cacheKey).catch(() => {})
                throw error
              }
              done++
              unreached = 0
            } catch (error) {
              if (signal.aborted) {
                fatalError ??= error
                return
              }
              if (batchController.signal.aborted) return
              if (error instanceof DOMException && error.name === 'QuotaExceededError') {
                fatalError = new StorageFullError('Offline storage is full. Remove a download and try again.')
                batchController.abort(fatalError)
                return
              }
              if (isUnreachable(error)) {
                // Songs not tried yet stay pending with this one.
                if (++unreached >= LOST_CONNECTION_AFTER || !navigator.onLine) {
                  fatalError ??= unreachable(error)
                  batchController.abort(fatalError)
                  return
                }
              } else {
                failed++
                refused.add(trackKey)
              }
            }
          }
          this.progress = { key, title, done, total, songs }
          this.publish()
        } finally {
          inFlightIds.delete(track.id)
          wakeWaiters()
        }
      }
    }

    try {
      const workerCount = Math.min(DOWNLOAD_CONCURRENCY, unique.length)
      await Promise.all(Array.from({ length: workerCount }, () => worker()))
    } finally {
      signal.removeEventListener('abort', onAbort)
    }

    signal.throwIfAborted()
    const remaining = unique.filter(([trackKey]) => !refused.has(trackKey) && !this.tracks[trackKey])
    const unfinished = remaining.length > 0 && !(fatalError instanceof StorageFullError)
    // Losing this write only means that the next visit looks at finished songs again.
    await this.savePending(key, unfinished ? remaining.map(([, track]) => track) : []).catch(() => {})
    if (fatalError) throw fatalError
    if (unfinished) throw unreachable()
    if (failed) throw new ActionError(failed === 1 ? 'One song couldn’t be downloaded. Try again.' : `${failed} songs couldn’t be downloaded. Try again.`)
  }

  /** Stops the download being removed, in whichever tab it runs, instead of waiting for it to finish. */
  private async runRemoval(key: string | null, work: () => Promise<void>) {
    this.stopForRemoval(key)
    this.broadcast({ type: 'removing', key })
    try {
      await this.run(work)
    } finally {
      this.removing.delete(key)
      this.broadcast({ type: 'removed', key })
    }
  }

  removeTrack(track: TrackSummary) {
    const groupKey = downloadKey({ kind: 'track', summary: track })
    return this.runRemoval(groupKey, async () => {
      await this.refresh()
      const key = keyOf(track)
      const item = this.tracks[key]
      const hasGroup = Boolean(this.groups[groupKey])
      // An unfinished album or playlist must not bring the song back.
      const trimmed = Object.entries(this.groups).flatMap(([id, group]): [string, DownloadGroup][] => {
        const { pending, ...rest } = group
        if (id === groupKey || !pending?.tracks.some(song => keyOf(song) === key)) return []
        const remaining = pending.tracks.filter(song => keyOf(song) !== key)
        return [[id, remaining.length > 0 ? { ...rest, pending: { ...pending, tracks: remaining } } : rest]]
      })
      if (!item && !hasGroup && !trimmed.length) return
      if (this.storage.commitBatch) {
        const rev = await this.storage.commitBatch({
          deleteTracks: item ? [key] : undefined,
          deleteGroups: hasGroup ? [groupKey] : undefined,
          putGroups: trimmed,
        })
        Object.assign(this.groups, Object.fromEntries(trimmed))
        if (hasGroup) delete this.groups[groupKey]
        if (item) {
          this.indexDelete(key, item)
          delete this.tracks[key]
          this.lyricsCache.delete(key)
        }
        this.setSnapshot(this.tracks, this.groups)
        if (item) this.emitTrackChanges([item.track.id])
        this.notifyPeers(rev)
      } else {
        const groups = { ...this.groups, ...Object.fromEntries(trimmed) }
        const tracks = { ...this.tracks }
        delete groups[groupKey]
        delete tracks[key]
        this.lyricsCache.delete(key)
        await this.saveFull({ tracks, groups }, item ? [item.track.id] : [])
      }
      if (item) await (await this.storage.openCache()).delete(item.cacheKey)
    })
  }

  remove(key?: string) {
    return this.runRemoval(key ?? null, async () => {
      await this.refresh()
      const cache = await this.storage.openCache()
      if (!key) {
        const removed = Object.values(this.tracks)
        const removedIds = removed.map(t => t.track.id)
        if (this.storage.commitBatch) {
          const rev = await this.storage.commitBatch({ clearAll: true })
          this.byTrackId.clear()
          this.lyricsCache.clear()
          this.setSnapshot({}, {})
          this.emitTrackChanges(removedIds)
          this.notifyPeers(rev)
        } else {
          this.lyricsCache.clear()
          await this.saveFull(emptyDownloads, removedIds)
        }
        await Promise.all(removed.map(track => cache.delete(track.cacheKey)))
        return
      }
      await this.deleteGroupAndPrune(key, cache)
    })
  }

  private async upsertGroupAndPrune(
    groupKey: string,
    group: DownloadGroup,
    repairedTracks: readonly [string, OfflineTrack, Lyrics | null | undefined][],
    cache: Awaited<ReturnType<DownloadStorage['openCache']>>,
  ) {
    const nextGroups = { ...this.groups, [groupKey]: group }
    const used = new Set<string>()
    for (const g of Object.values(nextGroups)) {
      for (const k of g.keys) used.add(k)
    }
    const removedEntries: [string, OfflineTrack][] = []
    for (const [k, item] of Object.entries(this.tracks)) {
      if (!used.has(k)) removedEntries.push([k, item])
    }
    const keptRepairs = repairedTracks.filter(([k]) => used.has(k))
    const removedIds = removedEntries.map(([, item]) => item.track.id)

    if (this.storage.commitBatch) {
      const rev = await this.storage.commitBatch({
        putGroups: [[groupKey, group]],
        putTracks: keptRepairs.length > 0 ? keptRepairs : undefined,
        deleteTracks: removedEntries.length > 0 ? removedEntries.map(([k]) => k) : undefined,
      })
      this.groups[groupKey] = group
      for (const [k, item] of keptRepairs) {
        const stored = this.storage.readLyrics ? stripInlineLyrics(item) : item
        this.tracks[k] = stored
        this.indexAdd(k, stored)
      }
      for (const [k, item] of removedEntries) {
        this.indexDelete(k, item)
        delete this.tracks[k]
        this.lyricsCache.delete(k)
      }
      this.setSnapshot(this.tracks, this.groups)
      this.emitTrackChanges(removedIds)
      this.notifyPeers(rev)
    } else {
      const nextTracks: Record<string, OfflineTrack> = {}
      for (const [k, item] of Object.entries(this.tracks)) {
        if (used.has(k)) nextTracks[k] = item
        else this.lyricsCache.delete(k)
      }
      for (const [k, item] of keptRepairs) nextTracks[k] = item
      await this.saveFull({ groups: nextGroups, tracks: nextTracks }, removedIds)
    }
    if (removedEntries.length > 0) {
      await Promise.all(removedEntries.map(([, track]) => cache.delete(track.cacheKey)))
    }
  }

  private async deleteGroupAndPrune(groupKey: string, cache: Awaited<ReturnType<DownloadStorage['openCache']>>) {
    if (!this.groups[groupKey]) return
    const nextGroups = { ...this.groups }
    delete nextGroups[groupKey]
    const used = new Set<string>()
    for (const g of Object.values(nextGroups)) {
      for (const k of g.keys) used.add(k)
    }
    const removedEntries: [string, OfflineTrack][] = []
    for (const [k, item] of Object.entries(this.tracks)) {
      if (!used.has(k)) removedEntries.push([k, item])
    }
    const removedIds = removedEntries.map(([, item]) => item.track.id)

    if (this.storage.commitBatch) {
      const rev = await this.storage.commitBatch({
        deleteGroups: [groupKey],
        deleteTracks: removedEntries.length > 0 ? removedEntries.map(([k]) => k) : undefined,
      })
      delete this.groups[groupKey]
      for (const [k, item] of removedEntries) {
        this.indexDelete(k, item)
        delete this.tracks[k]
        this.lyricsCache.delete(k)
      }
      this.setSnapshot(this.tracks, this.groups)
      this.emitTrackChanges(removedIds)
      this.notifyPeers(rev)
    } else {
      const nextTracks: Record<string, OfflineTrack> = {}
      for (const [k, item] of Object.entries(this.tracks)) {
        if (used.has(k)) nextTracks[k] = item
        else this.lyricsCache.delete(k)
      }
      await this.saveFull({ groups: nextGroups, tracks: nextTracks }, removedIds)
    }
    if (removedEntries.length > 0) {
      await Promise.all(removedEntries.map(([, track]) => cache.delete(track.cacheKey)))
    }
  }
}
