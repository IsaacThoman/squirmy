import { runtimeTransportUrl } from '@/lib/desktop'
import { useDesktop } from '@/desktop/context'
import { registerExternalArtwork } from '@squirmy/client-core/api-unvalidated'
import type { ExternalAccount, ExternalAuth } from '@squirmy/client-core/external'
import type { SetupStatus } from '@squirmy/contracts'
import { notifyManager, useQueryClient } from '@tanstack/react-query'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { setExternalPersistPaused } from '@/api/persist'
import { ServicesContext, type Services } from '@/api/services'
import { randomDeviceId } from '@/lib/device'
import { clearLoadedArt } from '@/lib/artwork'
import { ExternalSessionContext, type ExternalController, type ExternalSession } from './external-context'
import { createExternalFetch, externalMediaUrl } from './external-url'
import { externalSetupStatusKey, setCachedUser, type SignInNotice } from './session'

function externalSetupStatus(account: ExternalAccount): SetupStatus {
  return {
    needsSetup: false,
    serverName: account.serverName,
    version: account.version,
    newAccounts: 'off',
    pendingMessage: '',
    wantlistEnabled: false,
    sharingEnabled: false,
    cachePinsEnabled: false,
    fileDownloads: account.canDownload ? 'all' : 'off',
    passkeysAvailable: false,
    ssoName: null,
    passwordLoginEnabled: true,
    supervised: false,
  }
}

/**
 * Holds an active memory-only OpenSubsonic or Jellyfin session. When connected, swaps
 * `ServicesContext` to the external API client, installs its artwork URL resolver, and pauses
 * Squirmy's IndexedDB query cache so external accounts stay isolated from native accounts.
 */
export function ExternalSessionProvider({ children }: { children: ReactNode }) {
  const desktop = useDesktop()
  const clearDesktop = desktop?.clearAuthSession
  const queryClient = useQueryClient()
  const [session, setSession] = useState<ExternalSession | null>(null)
  const activeRef = useRef<{ session: ExternalSession; unregisterArtwork: () => void } | null>(null)
  const connectSeq = useRef(0)

  const clearSession = useCallback(async (notice?: SignInNotice, { skipRemoteLogout = false } = {}) => {
    connectSeq.current += 1
    const active = activeRef.current
    if (!active) return
    activeRef.current = null
    active.unregisterArtwork()
    clearLoadedArt()
    void queryClient.cancelQueries()
    // Clear external data while native persistence is still paused. A slow or
    // unreachable server must never keep the previous user's player on screen.
    setCachedUser(queryClient, null, notice)
    setSession(null)
    void clearDesktop?.()
    setExternalPersistPaused(false)
    if (!skipRemoteLogout) void active.session.api.auth.logout().catch(() => {})
  }, [queryClient, clearDesktop])

  const disconnect = useCallback((notice?: SignInNotice) => clearSession(notice), [clearSession])

  const connect = useCallback(async (baseUrl: string, auth: ExternalAuth, options?: { fetch?: typeof fetch; transportUrl?: string }): Promise<ExternalSession> => {
    const seq = ++connectSeq.current
    await import('@/zod-config')
    const [{ createExternalClient, externalUser }, { createAccountStorage }] = await Promise.all([
      import('@squirmy/client-core/external'),
      import('./external-storage'),
    ])
    const user = externalUser(baseUrl, auth.account)
    const storage = createAccountStorage(user.id)
    let created: ExternalSession | null = null
    const transport = options?.transportUrl
    const api = createExternalClient({
      ...auth,
      baseUrl,
      fetch: createExternalFetch(baseUrl, options?.fetch, transport),
      randomUUID: randomDeviceId,
      onUnauthorized: () => {
        if (created && activeRef.current?.session === created) {
          void clearSession('expired', { skipRemoteLogout: true })
        }
      },
      storage,
    })
    if (transport) {
      const { playback } = api.streaming
      const { artwork, downloadFile } = api.external
      const resolve = (url: string) => externalMediaUrl(url, baseUrl, transport)
      const viaProxy = async (request: ReturnType<typeof playback>) => {
        const descriptor = await request
        return { ...descriptor, url: resolve(descriptor.url) }
      }
      api.streaming.playback = (...args) => viaProxy(playback(...args))
      api.external.artwork = (id, size) => resolve(artwork(id, size))
      if (downloadFile) api.external.downloadFile = id => viaProxy(downloadFile(id))
    }
    const next: ExternalSession = { baseUrl, account: auth.account, user, api, storage }
    created = next
    if (seq !== connectSeq.current) return next

    const previous = activeRef.current
    if (previous) {
      activeRef.current = null
      previous.unregisterArtwork()
      clearLoadedArt()
      void previous.session.api.auth.logout().catch(() => {})
    }

    const unregisterArtwork = registerExternalArtwork(runtimeTransportUrl(), api.external)
    activeRef.current = { session: next, unregisterArtwork }
    setExternalPersistPaused(true)

    void queryClient.cancelQueries()
    notifyManager.batch(() => {
      setCachedUser(queryClient, user)
      queryClient.setQueryData(externalSetupStatusKey, externalSetupStatus(auth.account))
    })
    setSession(next)
    return next
  }, [clearSession, queryClient])

  useEffect(() => () => {
    connectSeq.current += 1
    const active = activeRef.current
    if (!active) return
    activeRef.current = null
    active.unregisterArtwork()
    clearLoadedArt()
    setExternalPersistPaused(false)
  }, [])

  const parentServices = useContext(ServicesContext)
  const controller = useMemo<ExternalController>(() => ({ session, connect, disconnect }), [session, connect, disconnect])
  const activeServices = useMemo<Services | null>(() => (session ? {
    api: session.api,
    createSocket: () => { throw new Error('External sessions do not use a Squirmy socket') },
  } : parentServices), [session, parentServices])

  return (
    <ExternalSessionContext value={controller}>
      <ServicesContext value={activeServices}>{children}</ServicesContext>
    </ExternalSessionContext>
  )
}
