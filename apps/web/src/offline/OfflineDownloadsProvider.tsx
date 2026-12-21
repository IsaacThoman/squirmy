import { runtimeTransportUrl } from '@/lib/desktop'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useUserSettings } from '@/api/queries'
import { useApi } from '@/api/services'
import { useExternalSession } from '@/auth/external'
import { createExternalMediaFetch } from '@/auth/external-url'
import { useEngine } from '@/player/engine/engine-context'
import { OfflineDownloadStore, offlineAccount, offlineStorageAvailable } from '@/lib/offline-downloads'
import { OfflineDownloadsContext, type OfflineDownloads } from './context'

export function OfflineDownloadsProvider({ userId, canDownload = true, children }: { userId: string; canDownload?: boolean; children: ReactNode }) {
  const api = useApi()
  const external = useExternalSession()
  const engine = useEngine()
  const quality = useUserSettings().data?.downloadQuality ?? 'original'
  const [store] = useState(() => offlineStorageAvailable() ? new OfflineDownloadStore(offlineAccount(userId), undefined, external?.storage) : null)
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
  const fetchImpl = useMemo(() => (external ? createExternalMediaFetch(runtimeTransportUrl() || external.baseUrl) : undefined), [external])
  const value = useMemo<OfflineDownloads | null>(() => store && ({
    store,
    canDownload,
    error,
    download: async (target, load) => {
      if (!canDownload) return
      const signal = controller.current?.signal
      if (signal) await store.download(target, load, api, { ...engine?.playbackQuery(), quality }, signal, fetchImpl)
    },
  }), [store, canDownload, error, api, engine, quality, fetchImpl])
  return <OfflineDownloadsContext value={value}>{children}</OfflineDownloadsContext>
}
