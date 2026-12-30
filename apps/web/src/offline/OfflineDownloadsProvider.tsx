import { runtimeTransportUrl } from '@/lib/desktop'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { errorMessage } from '@/api/errors'
import { useUserSettings } from '@/api/queries'
import { useApi } from '@/api/services'
import { useExternalSession } from '@/auth/external'
import { createExternalMediaFetch } from '@/auth/external-url'
import { useEngine } from '@/player/engine/engine-context'
import { DownloadInterruptedError, OfflineDownloadStore, offlineAccount, offlineStorageAvailable } from '@/lib/offline-downloads'
import { useEventCallback } from '@/lib/use-event-callback'
import { OfflineDownloadsContext, type OfflineDownloads } from './context'

/** Waits this long to try an unreachable server again, twice as long each time. The `online` event does not wait. */
const RETRY_MS = 5000
const MAX_RETRY_MS = 5 * 60_000

export function OfflineDownloadsProvider({ userId, canDownload = true, children }: { userId: string; canDownload?: boolean; children: ReactNode }) {
  const api = useApi()
  const external = useExternalSession()
  const engine = useEngine()
  const quality = useUserSettings().data?.downloadQuality ?? 'original'
  const [store] = useState(() => offlineStorageAvailable() ? new OfflineDownloadStore(offlineAccount(userId), undefined, external?.storage) : null)
  const [error, setError] = useState<string | null>(null)
  const [resumeError, setResumeError] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  const retryDelay = useRef(RETRY_MS)
  const retryTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [retries, setRetries] = useState(0)
  const fetchImpl = useMemo(() => (external ? createExternalMediaFetch(runtimeTransportUrl() || external.baseUrl) : undefined), [external])

  const resumeLater = useEventCallback(() => {
    clearTimeout(retryTimer.current)
    if (!controller.current) return
    retryTimer.current = setTimeout(() => setRetries(count => count + 1), retryDelay.current)
    retryDelay.current = Math.min(retryDelay.current * 2, MAX_RETRY_MS)
  })
  /** Continues what an earlier visit or a lost connection left behind. */
  const resume = useEventCallback(() => {
    clearTimeout(retryTimer.current)
    const signal = controller.current?.signal
    if (!store || !signal || !canDownload || !navigator.onLine || !store.hasUnfinished()) return
    void store.resume(api, signal, fetchImpl).then(
      waiting => {
        if (waiting) resumeLater()
        else retryDelay.current = RETRY_MS
      },
      (cause: unknown) => { if (!signal.aborted) setResumeError(errorMessage(cause)) },
    )
  })
  useEffect(() => { if (retries > 0) resume() }, [retries, resume])
  useEffect(() => {
    if (!store) return
    const lifetime = new AbortController()
    controller.current = lifetime
    const stopWatching = store.startWatching()
    // Removing or saving anything answers the last message.
    const stopClearing = store.onTracksChanged(() => setResumeError(null))
    let idleId: number | undefined
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const scheduleReconcile = () => {
      const run = () => {
        if (!lifetime.signal.aborted) void store.reconcile().catch(() => {}).then(resume)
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
    const onOnline = () => {
      retryDelay.current = RETRY_MS
      resume()
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('online', onOnline)
    return () => {
      lifetime.abort()
      clearTimeout(retryTimer.current)
      controller.current = null
      if (idleId !== undefined && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId)
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('online', onOnline)
      stopWatching()
      stopClearing()
    }
  }, [store, resume])
  const value = useMemo<OfflineDownloads | null>(() => store && ({
    store,
    canDownload,
    error,
    resumeError,
    download: async (target, load) => {
      const signal = controller.current?.signal
      if (!canDownload || !signal) return false
      setResumeError(null)
      try {
        return await store.download(target, load, api, { ...engine?.playbackQuery(), quality }, signal, fetchImpl)
      } catch (cause) {
        if (cause instanceof DownloadInterruptedError) resumeLater()
        throw cause
      }
    },
  }), [store, canDownload, error, resumeError, api, engine, quality, fetchImpl, resumeLater])
  return <OfflineDownloadsContext value={value}>{children}</OfflineDownloadsContext>
}
