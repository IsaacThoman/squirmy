import { ApiError, artistBlocked } from '@squirmy/client-core'
import type { PlaybackDescriptor, QueueEntry } from '@squirmy/contracts'
import { downloadedTrack, type OfflineDownloadStore } from '@/lib/offline-downloads'

const blobs = new Map<string, Blob>()

/** MSE reads the local bytes directly, without fetch or a CSP exception for connect-src. */
export const offlineAudioBlob = (url: string) => blobs.get(url)

export class OfflinePlayback {
  private readonly urls = new Map<string, string>()
  private epoch = 0

  private readonly store: OfflineDownloadStore | undefined
  private allowsExplicit = true
  private blockedArtistIds: string[] = []

  constructor(store?: OfflineDownloadStore) {
    this.store = store
  }

  setExplicitAllowed(allowed: boolean) {
    this.allowsExplicit = allowed
  }

  setBlockedArtists(ids: readonly string[] | undefined) {
    this.blockedArtistIds = ids ? [...ids] : []
  }

  async resolve(
    entry: Pick<QueueEntry, 'trackId' | 'albumId'>,
    remote: () => Promise<PlaybackDescriptor>,
    offline = !navigator.onLine,
  ): Promise<PlaybackDescriptor> {
    const epoch = this.epoch
    const item = this.store && downloadedTrack(this.store.getIndex(), entry.trackId, entry.albumId)
    if (item && artistBlocked(item.track, { role: 'member', canAcquire: false, blockedArtistIds: this.blockedArtistIds })) {
      throw new ApiError(403, 'artist_blocked', 'You blocked this artist.')
    }
    // As blocked when it was downloaded; the session's own `blocked` mark keeps a song blocked since from reaching here.
    if (item?.track.blocked) throw new ApiError(403, 'track_blocked', 'You blocked this song.')
    if (item && item.track.explicit && !this.allowsExplicit) {
      throw new ApiError(403, 'explicit_blocked', 'Explicit content is turned off.')
    }
    if (item) {
      // A failed read can recover. Only a successful lookup with no match proves eviction.
      const blob = await this.store?.audio(item).catch(() => null)
      if (epoch !== this.epoch) throw new Error('Playback was stopped')
      if (blob) {
        let url = this.urls.get(item.cacheKey)
        if (!url) {
          url = URL.createObjectURL(blob)
          this.urls.set(item.cacheKey, url)
          blobs.set(url, blob)
        }
        this.urls.delete(item.cacheKey)
        this.urls.set(item.cacheKey, url)
        // Only recent sources need a URL. An MSE item retains its own Blob for later seeks,
        // and each direct media element owns the source once its URL is set.
        if (this.urls.size > 8) {
          const [key, oldest] = this.urls.entries().next().value!
          this.urls.delete(key)
          blobs.delete(oldest)
          URL.revokeObjectURL(oldest)
        }
        // The engine holds the URL while it plays, but the session must resolve again on
        // its next load, since the user may remove the download or its bytes may be evicted.
        return { ...item.descriptor, url, expiresAt: new Date(0).toISOString() }
      }
      if (blob === undefined) void this.store?.evictMissing(item).catch(() => {})
    }
    if (offline) throw new ApiError(404, 'offline_missing', 'This song isn’t downloaded.')
    return remote()
  }

  dispose() {
    this.epoch++
    for (const url of this.urls.values()) {
      blobs.delete(url)
      URL.revokeObjectURL(url)
    }
    this.urls.clear()
  }
}
