import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useUserSettings } from '@/api/queries'
import { useApi } from '@/api/services'
import { useEngine } from '@/player/engine/engine-context'
import { OfflineDownloadStore, offlineStorageAvailable } from '@/lib/offline-downloads'
import { OfflineDownloadsContext, type OfflineDownloads } from './context'

export function OfflineDownloadsProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const api = useApi()
  const engine = useEngine()
  const quality = useUserSettings().data?.downloadQuality ?? 'original'
  const [store] = useState(() => offlineStorageAvailable() ? new OfflineDownloadStore(userId) : null)
  const [error, setError] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!store) return
    const lifetime = new AbortController()
    controller.current = lifetime
    const refresh = () => {
      void store.initialize().then(
        () => { if (!lifetime.signal.aborted) setError(null) },
        () => { if (!lifetime.signal.aborted) setError('Offline storage couldn’t be opened.') },
      )
    }
    refresh()
    // Another tab may have made downloads since this one was last in use.
    window.addEventListener('focus', refresh)
    return () => {
      lifetime.abort()
      controller.current = null
      window.removeEventListener('focus', refresh)
    }
  }, [store])
  const value = useMemo<OfflineDownloads | null>(() => store && ({
    store,
    error,
    download: async (target, load) => {
      const signal = controller.current?.signal
      if (signal) await store.download(target, load, api, { ...engine?.playbackQuery(), quality }, signal)
    },
  }), [store, error, api, engine, quality])
  return <OfflineDownloadsContext value={value}>{children}</OfflineDownloadsContext>
}
