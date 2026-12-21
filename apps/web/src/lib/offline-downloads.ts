import { isDesktopRuntime, runtimeServerUrl, runtimeTransportUrl } from '@/lib/desktop'
import { streamUrl, type ApiClient } from '@squirmy/client-core/api-unvalidated'
import type { ExternalStorage } from '@squirmy/client-core/external'
import type { AlbumSummary, Lyrics, PlaybackDescriptor, PlaybackQuery, PlaylistSummary, TrackSummary } from '@squirmy/contracts'
import { ActionError } from '@/api/errors'
import { restoreIds, savedIds, type SavedIds } from '@/auth/external-ids'

export const OFFLINE_AUDIO_CACHE = 'squirmy-offline-audio-v1'
export const OFFLINE_META_DATABASE = 'squirmy-offline-meta-v1'
const STORES = ['tracks', 'groups'] as const

export type DownloadTarget =
  | { kind: 'track'; summary: TrackSummary }
  | { kind: 'album'; summary: AlbumSummary }
  | { kind: 'playlist'; summary: PlaylistSummary }

export type OfflineTrack = {
  track: TrackSummary
  descriptor: PlaybackDescriptor
  lyrics: Lyrics | null
  bytes: number
  cacheKey: string
  remoteIds?: SavedIds
}

export type DownloadGroup = { target: DownloadTarget; keys: string[]; remoteIds?: SavedIds }
export type DownloadIndex = { tracks: Record<string, OfflineTrack>; groups: Record<string, DownloadGroup> }
export const emptyDownloads: DownloadIndex = { tracks: {}, groups: {} }

export const offlineTrackKey = (id: string, albumId?: string | null) => JSON.stringify([id, albumId ?? null])
const keyOf = (track: TrackSummary) => offlineTrackKey(track.id, track.album?.id)
export const downloadKey = (target: DownloadTarget) =>
  target.kind === 'track' ? 'track:' + keyOf(target.summary) : target.kind + ':' + target.summary.id

// A download index replaces its track map on changes. Album-free lookups can reuse one
// index per map while album-specific lookups continue to require that exact copy.
const tracksById = new WeakMap<DownloadIndex['tracks'], Map<string, OfflineTrack>>()

export function downloadedTrack(index: DownloadIndex, id: string, albumId?: string | null): OfflineTrack | undefined {
  const { tracks } = index
  const exact = tracks[offlineTrackKey(id, albumId)]
  if (exact || albumId != null) return exact
  let byId = tracksById.get(tracks)
  if (!byId) {
    byId = new Map()
    for (const item of Object.values(tracks)) {
      if (!byId.has(item.track.id)) byId.set(item.track.id, item)
    }
    tracksById.set(tracks, byId)
  }
  return byId.get(id)
}

let database: Promise<IDBDatabase> | undefined

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_META_DATABASE, 1)
    request.onupgradeneeded = () => {
      for (const store of STORES) request.result.createObjectStore(store)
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
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => () => T,
): Promise<T> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES, mode)
    const result = run(tx)
    tx.oncomplete = () => resolve(result())
    tx.onabort = () => reject(tx.error)
  })
}

// Account keys start with the user ID. An array sorts after every string in IndexedDB.
const accountRange = (userId: string) => IDBKeyRange.bound([userId], [userId, []], false, true)

type Saved<T> = { key: string; value: T }

export type DownloadStorage = {
  read: () => Promise<DownloadIndex>
  write: (index: DownloadIndex, previous: DownloadIndex) => Promise<unknown>
  openCache: () => Promise<Pick<Cache, 'match' | 'put' | 'delete' | 'keys'>>
}

export function offlineAccount(userId: string) {
  const server = runtimeServerUrl()
  return server ? encodeURIComponent(server) + ':' + userId : userId
}

export function browserDownloadStorage(userId: string): DownloadStorage {
  return {
    read: () => transaction('readonly', tx => {
      const range = accountRange(userId)
      const tracks = tx.objectStore('tracks').getAll(range) as IDBRequest<Saved<OfflineTrack>[]>
      const groups = tx.objectStore('groups').getAll(range) as IDBRequest<Saved<DownloadGroup>[]>
      return () => ({
        tracks: Object.fromEntries(tracks.result.map(({ key, value }) => [key, value])),
        groups: Object.fromEntries(groups.result.map(({ key, value }) => [key, value])),
      })
    }),
    // A long playlist commits one completed song at a time without rewriting the others' lyrics and metadata.
    write: (index, previous) => transaction('readwrite', tx => {
      for (const name of STORES) {
        const store = tx.objectStore(name)
        for (const [key, value] of Object.entries(index[name])) {
          if (value !== previous[name][key]) store.put({ key, value }, [userId, key])
        }
        for (const key of Object.keys(previous[name])) {
          if (!index[name][key]) store.delete([userId, key])
        }
      }
      return () => undefined
    }),
    openCache: () => caches.open(OFFLINE_AUDIO_CACHE),
  }
}

export async function hasOfflineAudio(userId: string): Promise<boolean> {
  if (!offlineStorageAvailable()) return false
  return transaction('readonly', tx => {
    const count = tx.objectStore('tracks').count(accountRange(offlineAccount(userId)))
    return () => count.result > 0
  })
}

export function offlineStorageAvailable() {
  return typeof indexedDB !== 'undefined' && typeof caches !== 'undefined' && typeof URL.createObjectURL === 'function'
}

export type DownloadProgress = { key: string; title: string; done: number; total: number }

export class OfflineDownloadStore {
  private index = emptyDownloads
  private progress: DownloadProgress | null = null
  private readonly listeners = new Set<() => void>()
  private tail: Promise<unknown> = Promise.resolve()
  private readonly prefix: string
  private readonly account: string
  private readonly storage: DownloadStorage
  private readonly external?: ExternalStorage

  constructor(account: string, storage = browserDownloadStorage(account), external?: ExternalStorage) {
    this.account = account
    this.storage = storage
    this.external = external
    this.prefix = '/.squirmy-offline-audio/' + encodeURIComponent(account) + '/'
  }

  getIndex = () => this.index
  getProgress = () => this.progress
  subscribe = (callback: () => void) => {
    this.listeners.add(callback)
    return () => { this.listeners.delete(callback) }
  }

  private publish() {
    for (const notify of this.listeners) notify()
  }

  /** Serialize index and audio changes, across tabs when Web Locks is available. */
  private run<T>(work: () => Promise<T>): Promise<T> {
    const run = () => navigator.locks?.request(OFFLINE_META_DATABASE + ':' + this.account, work) ?? work()
    const result = this.tail.then(run)
    this.tail = result.catch(() => {})
    return result
  }

  private async read() {
    const index = await this.storage.read()
    // Hydrate before publishing, so covers, actions and play reports work on the
    // very first render even if the user hasn't browsed this album in this tab.
    if (this.external) {
      for (const item of Object.values(index.groups)) restoreIds(this.external, item.remoteIds)
      for (const item of Object.values(index.tracks)) restoreIds(this.external, item.remoteIds)
    }
    return index
  }

  refresh = async () => {
    this.index = await this.read()
    this.publish()
  }

  private async save(index: DownloadIndex) {
    await this.storage.write(index, this.index)
    this.index = index
    this.publish()
  }

  /** Reconcile evicted bytes and clean up bytes left by an interrupted write or removal. */
  initialize() {
    return this.run(async () => {
      const index = await this.read()
      this.index = index
      const cache = await this.storage.openCache()
      const tracked = new Set(Object.values(index.tracks).map(track => track.cacheKey))
      const keys = new Set((await cache.keys()).map(request => new URL(request.url).pathname))
      const tracks = Object.fromEntries(Object.entries(index.tracks).filter(([, track]) => keys.has(track.cacheKey)))
      if (Object.keys(tracks).length !== Object.keys(index.tracks).length) await this.save({ ...index, tracks })
      else {
        this.index = index
        this.publish()
      }
      await Promise.all([...keys].filter(key => key.startsWith(this.prefix) && !tracked.has(key)).map(key => cache.delete(key)))
    })
  }

  async audio(item: OfflineTrack): Promise<Blob | undefined> {
    const response = await (await this.storage.openCache()).match(item.cacheKey)
    return response?.blob()
  }

  download(
    target: DownloadTarget,
    loadTracks: () => TrackSummary[] | Promise<TrackSummary[]>,
    api: ApiClient,
    query: Partial<PlaybackQuery>,
    signal: AbortSignal,
    fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = fetch,
  ): Promise<void> {
    const key = downloadKey(target)
    const title = target.kind === 'playlist' ? target.summary.name : target.summary.title
    return this.run(async () => {
      signal.throwIfAborted()
      this.progress = { key, title, done: 0, total: 0 }
      this.publish()
      try {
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
        const group = {
          target: summary, keys: candidates.map(keyOf),
          ...(this.external && target.kind !== 'track' && { remoteIds: savedIds(this.external, summary.summary) }),
        }
        // Refresh the metadata of older downloads without fetching their audio again.
        const tracks = this.external ? { ...this.index.tracks } : this.index.tracks
        if (this.external) {
          for (const [trackKey] of unique) {
            const saved = tracks[trackKey]
            if (saved && !saved.remoteIds?.[saved.track.id]) {
              tracks[trackKey] = { ...saved, remoteIds: savedIds(this.external, saved.track) }
            }
          }
        }
        // Keep the ordered snapshot (including repeated playlist songs). Successful files are
        // committed individually, so interruption or a full disk leaves what finished playable.
        await this.prune({ ...this.index.groups, [key]: group }, tracks, cache)
        let done = 0
        let failed = 0
        this.progress = { key, title, done, total: unique.length }
        this.publish()
        for (const [trackKey, track] of unique) {
          signal.throwIfAborted()
          const existing = this.index.tracks[trackKey]
          if (existing && await cache.match(existing.cacheKey)) done++
          else {
            try {
              const descriptor = await api.streaming.playback(track.id, {
                ...query, albumId: track.album?.id, download: true, intent: 'download',
              })
              const response = await fetchImpl(streamUrl(runtimeTransportUrl(), descriptor), { signal })
              if (response.status !== 200) throw new Error('Expected a complete audio response')
              const blob = await response.blob()
              const mime = blob.type.split(';')[0]!.trim().toLowerCase()
              const validAudio = mime.startsWith('audio/') || mime === 'application/ogg'
                || ((mime === '' || mime === 'application/octet-stream') && descriptor.mime.startsWith('audio/'))
              if (!blob.size || !validAudio || (descriptor.bytes != null && descriptor.bytes !== blob.size)) {
                throw new Error('Incomplete audio download')
              }
              const contentType = mime.startsWith('audio/') || mime === 'application/ogg' ? blob.type : descriptor.mime
              // Lyrics still being looked up are kept as none: the copy is taken now.
              const fetched = track.hasLyrics === false ? null : await api.catalog.lyrics(track.id).catch(() => null)
              const lyrics = fetched && !fetched.pending && (fetched.instrumental || Boolean(fetched.plain) || fetched.lines.length > 0) ? fetched : null
              signal.throwIfAborted()
              const cacheKey = this.prefix + crypto.randomUUID()
              await cache.put(cacheKey, new Response(blob, contentType ? { headers: { 'content-type': contentType } } : undefined))
              try {
                const parsed = TrackSummary.parse(track)
                const item = {
                  track: parsed, descriptor: { ...descriptor, url: '' }, bytes: blob.size, lyrics, cacheKey,
                  ...(this.external && { remoteIds: savedIds(this.external, parsed) }),
                }
                await this.save({ ...this.index, tracks: { ...this.index.tracks, [trackKey]: item } })
              } catch (error) {
                await cache.delete(cacheKey).catch(() => {})
                throw error
              }
              done++
            } catch (error) {
              if (signal.aborted) throw error
              if (error instanceof DOMException && error.name === 'QuotaExceededError') {
                throw new ActionError('Offline storage is full. Remove a download and try again.')
              }
              failed++
            }
          }
          this.progress = { key, title, done, total: unique.length }
          this.publish()
        }
        if (failed) throw new ActionError(failed === 1 ? 'One song couldn’t be downloaded. Try again.' : `${failed} songs couldn’t be downloaded. Try again.`)
      } finally {
        this.progress = null
        this.publish()
      }
    })
  }

  removeTrack(track: TrackSummary) {
    return this.run(async () => {
      await this.refresh()
      const key = keyOf(track)
      const item = this.index.tracks[key]
      const group = downloadKey({ kind: 'track', summary: track })
      if (!item && !this.index.groups[group]) return
      const groups = { ...this.index.groups }
      const tracks = { ...this.index.tracks }
      delete groups[group]
      delete tracks[key]
      await this.save({ tracks, groups })
      if (item) await (await this.storage.openCache()).delete(item.cacheKey)
    })
  }

  remove(key?: string) {
    return this.run(async () => {
      await this.refresh()
      const groups = { ...this.index.groups }
      if (key) delete groups[key]
      await this.prune(key ? groups : {}, this.index.tracks, await this.storage.openCache())
    })
  }

  private async prune(groups: DownloadIndex['groups'], tracks: DownloadIndex['tracks'], cache: Awaited<ReturnType<DownloadStorage['openCache']>>) {
    const used = new Set(Object.values(groups).flatMap(group => group.keys))
    const entries = Object.entries(tracks)
    await this.save({ groups, tracks: Object.fromEntries(entries.filter(([key]) => used.has(key))) })
    await Promise.all(entries.filter(([key]) => !used.has(key)).map(([, track]) => cache.delete(track.cacheKey)))
  }
}
