import type { ApiClient, ExternalAccount, ExternalAuth, ExternalBackend, ExternalStorage } from '@squirmy/client-core'
import type { User } from '@squirmy/contracts'
import { createContext, useContext } from 'react'
import type { SignInNotice } from './session'

export type ExternalSession = {
  baseUrl: string
  account: ExternalAccount
  user: User
  storage: ExternalStorage
  api: ApiClient & { external: ExternalBackend }
}

export type ExternalController = {
  session: ExternalSession | null
  connect: (baseUrl: string, auth: ExternalAuth, options?: { fetch?: typeof fetch; transportUrl?: string }) => Promise<ExternalSession>
  disconnect: (notice?: SignInNotice) => Promise<void>
}

export const ExternalSessionContext = createContext<ExternalController | null>(null)

export function useExternalSession(): ExternalSession | null {
  return useContext(ExternalSessionContext)?.session ?? null
}

export function useIsExternal(): boolean {
  return useExternalSession() !== null
}

export function usePlaylistFields() {
  const kind = useExternalSession()?.account.kind
  return {
    description: kind !== 'jellyfin',
    visibility: kind !== 'emby' && kind !== 'plex',
  }
}

export function useExternalActions(): Pick<ExternalController, 'connect' | 'disconnect'> {
  const controller = useContext(ExternalSessionContext)
  if (!controller) throw new Error('useExternalActions needs an ExternalSessionProvider')
  return { connect: controller.connect, disconnect: controller.disconnect }
}
