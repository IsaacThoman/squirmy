import type { Lyrics, TrackSummary } from '@squirmy/contracts'
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { downloadedTrack, emptyDownloads, type DownloadTarget, type OfflineDownloadStore, type OfflineTrack } from '@/lib/offline-downloads'

export type OfflineDownloads = {
  store: OfflineDownloadStore
  /** Resolves to false when the download was removed before it finished. */
  download: (target: DownloadTarget, load: () => TrackSummary[] | Promise<TrackSummary[]>) => Promise<boolean>
  canDownload: boolean
  error: string | null
  /** Why a download that continued on its own stopped, when the user has to act on it. */
  resumeError?: string | null
}

export const OfflineDownloadsContext = createContext<OfflineDownloads | null>(null)
export const useOfflineDownloads = () => useContext(OfflineDownloadsContext)

const noopSubscribe = () => () => {}

export function useDownloadIndex() {
  const { store } = useOfflineDownloads() ?? {}
  return useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.getIndex ?? (() => emptyDownloads))
}

export function useDownloadProgress() {
  const { store } = useOfflineDownloads() ?? {}
  return useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.getProgress ?? (() => null))
}

export function useDownloaded(id?: string, albumId?: string | null) {
  const { store } = useOfflineDownloads() ?? {}
  return useSyncExternalStore(store?.subscribe ?? noopSubscribe, () => !!(store && id && downloadedTrack(store.getIndex(), id, albumId)))
}

/** Lazily reads a downloaded track's lyrics from IndexedDB only when that track is playing. */
export function useOfflineLyrics(item: OfflineTrack | undefined): Lyrics | null {
  const store = useOfflineDownloads()?.store
  const hasLazyLyrics = typeof store?.peekLyrics === 'function' && typeof store?.lyrics === 'function'
  const peeked = item ? (hasLazyLyrics ? store.peekLyrics(item) : item.lyrics) : null
  const [loaded, setLoaded] = useState<{ cacheKey: string; lyrics: Lyrics | null } | null>(null)
  const needsLoad = Boolean(item && hasLazyLyrics && peeked === undefined)

  useEffect(() => {
    if (!needsLoad || !item || !store) return
    let cancelled = false
    void store.lyrics(item).then(
      lyrics => { if (!cancelled) setLoaded({ cacheKey: item.cacheKey, lyrics }) },
      () => { if (!cancelled) setLoaded({ cacheKey: item.cacheKey, lyrics: null }) },
    )
    return () => { cancelled = true }
  }, [needsLoad, item, store])

  if (!item) return null
  if (peeked !== undefined) return peeked
  return loaded?.cacheKey === item.cacheKey ? loaded.lyrics : null
}

const subscribeOnline = (change: () => void) => {
  window.addEventListener('online', change)
  window.addEventListener('offline', change)
  return () => {
    window.removeEventListener('online', change)
    window.removeEventListener('offline', change)
  }
}
export const useOffline = () => useSyncExternalStore(subscribeOnline, () => !navigator.onLine)
