import {
  createExternalClient, externalUser, registerExternalArtwork,
  type ExternalAccount, type ExternalAuth,
} from '@squirmy/client-core'
import type { SetupStatus } from '@squirmy/contracts'
import { notifyManager, useQueryClient } from '@tanstack/react-query'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { setExternalPersistPaused } from '@/api/persist'
import { ServicesContext, type Services } from '@/api/services'
import { randomDeviceId } from '@/lib/device'
import { clearLoadedArt } from '@/lib/artwork'
import { ExternalSessionContext, type ExternalController, type ExternalSession } from './external-context'
import { createAccountStorage } from './external-storage'
import { createExternalFetch } from './external-url'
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
  const queryClient = useQueryClient()
  const [session, setSession] = useState<ExternalSession | null>(null)
  const activeRef = useRef<{ session: ExternalSession; unregisterArtwork: () => void } | null>(null)

  const clearSession = useCallback(async (notice?: SignInNotice, { skipRemoteLogout = false } = {}) => {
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
    setExternalPersistPaused(false)
    if (!skipRemoteLogout) void active.session.api.auth.logout().catch(() => {})
  }, [queryClient])

  const disconnect = useCallback((notice?: SignInNotice) => clearSession(notice), [clearSession])

  const connect = useCallback((baseUrl: string, auth: ExternalAuth, options?: { fetch?: typeof fetch }): ExternalSession => {
    const previous = activeRef.current
    if (previous) {
      activeRef.current = null
      previous.unregisterArtwork()
      clearLoadedArt()
      void previous.session.api.auth.logout().catch(() => {})
    }

    const user = externalUser(baseUrl, auth.account)
    const storage = createAccountStorage(user.id)
    let created: ExternalSession | null = null
    const api = createExternalClient({
      ...auth,
      baseUrl,
      fetch: createExternalFetch(baseUrl, options?.fetch),
      randomUUID: randomDeviceId,
      onUnauthorized: () => {
        if (created && activeRef.current?.session === created) {
          void clearSession('expired', { skipRemoteLogout: true })
        }
      },
      storage,
    })
    const next: ExternalSession = { baseUrl, account: auth.account, user, api, storage }
    created = next
    const unregisterArtwork = registerExternalArtwork('', api.external)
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
