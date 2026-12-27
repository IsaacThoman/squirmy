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
    const stopWatching = store.startWatching()
    let idleId: number | undefined
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const scheduleReconcile = () => {
      const run = () => {
        if (!lifetime.signal.aborted) void store.reconcile().catch(() => {})
      }
      if (typeof requestIdleCallback === 'function') idleId = requestIdleCallback(run, { timeout: 5000 })
      else idleTimer = setTimeout(run, 2000)
    }
    void store.load().then(
      () => {
        if (!lifetime.signal.aborted) {
          setError(null)
          scheduleReconcile()
        }
      },
      () => { if (!lifetime.signal.aborted) setError('Offline storage couldn’t be opened.') },
    )
    // Another tab may have made downloads since this one was last in use; BroadcastChannel
    // (or revision check fallback) keeps unchanged focuses a 0 ms no-op.
    const onFocus = () => {
      void store.syncOnFocus().then(
        () => { if (!lifetime.signal.aborted) setError(null) },
        () => { if (!lifetime.signal.aborted) setError('Offline storage couldn’t be opened.') },
      )
    }
    window.addEventListener('focus', onFocus)
    return () => {
      lifetime.abort()
      controller.current = null
      if (idleId !== undefined && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId)
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      window.removeEventListener('focus', onFocus)
      stopWatching()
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
