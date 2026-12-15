import type { TrackSummary } from '@squirmy/contracts'
import { createContext, useContext, useSyncExternalStore } from 'react'
import { downloadedTrack, emptyDownloads, type DownloadTarget, type OfflineDownloadStore } from '@/lib/offline-downloads'

export type OfflineDownloads = {
  store: OfflineDownloadStore
  download: (target: DownloadTarget, load: () => TrackSummary[] | Promise<TrackSummary[]>) => Promise<void>
  canDownload: boolean
  error: string | null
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

const subscribeOnline = (change: () => void) => {
  window.addEventListener('online', change)
  window.addEventListener('offline', change)
  return () => {
    window.removeEventListener('online', change)
    window.removeEventListener('offline', change)
  }
}
export const useOffline = () => useSyncExternalStore(subscribeOnline, () => !navigator.onLine)
