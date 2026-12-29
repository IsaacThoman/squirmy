import { ApiError, type ApiClient } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { SetupStatus, User } from '@squirmy/contracts'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { createContext, useContext } from 'react'
import { useApi } from '@/api/services'
import { isDesktopRuntime } from '@/lib/desktop'
import { useIsExternal } from './external-context'

export const setupStatusKey = queryKeys.setupStatus()
export const externalSetupStatusKey = [...setupStatusKey, 'external'] as const
const isAuthKey = (key: readonly unknown[]) => key.length === 1 && (key[0] === setupStatusKey[0] || key[0] === queryKeys.me()[0])

export const setupStatusQuery = (api: ApiClient, external = false) => ({
  queryKey: external ? externalSetupStatusKey : setupStatusKey,
  queryFn: () => api.auth.setupStatus(),
})

export function useSetupStatus() {
  return useQuery(setupStatusQuery(useApi(), useIsExternal()))
}

/** Whether the server has the wantlist on. Off (the default), the app shows no trace of it. */
export function useWantlistEnabled() {
  return useSetupStatus().data?.wantlistEnabled ?? false
}

/** Whether the server lets members make public share links. Off, nothing offers Share. */
export function useSharingEnabled() {
  return useSetupStatus().data?.sharingEnabled ?? false
}

/** Whether the server lets users pin items in the provider cache so eviction skips them. */
export function useCachePinsEnabled() {
  return useSetupStatus().data?.cachePinsEnabled ?? false
}

/** Who may download original audio files to disk from the web app. Off by default. */
export function useFileDownloads() {
  return useSetupStatus().data?.fileDownloads ?? 'off'
}

// Set while this browser has signed out but the server has not heard: it was out of reach. The
// session cookie is the server's to end, so until it does this browser counts itself signed out,
// and asks it again each time it would have asked who is signed in.
const signOutPendingKey = 'squirmy.signOutPending'
const storage = () => { try { return window.localStorage } catch { return null } }
export function signOutPending(): boolean {
  try { return storage()?.getItem(signOutPendingKey) === '1' } catch { return false }
}
export function setSignOutPending(pending: boolean) {
  try {
    if (pending) storage()?.setItem(signOutPendingKey, '1')
    else storage()?.removeItem(signOutPendingKey)
  } catch { /* Without storage the sign-out lasts until the page reloads. */ }
}

/** Ends a sign-out the server missed. It is done once the server answers: a 401 too means the session is gone. */
async function finishSignOut(api: ApiClient) {
  await api.auth.logout().then(
    () => setSignOutPending(false),
    (error: unknown) => { if (error instanceof ApiError && error.status === 401) setSignOutPending(false) },
  )
}

// Set while this browser signs out on purpose. The server closes the session's socket as it
// ends it, and the session check that follows finds nobody signed in: no reason to say it ended.
let signingOut = false
export function setSigningOut(value: boolean) {
  signingOut = value
}

export const meQuery = (api: ApiClient, client: QueryClient, external = false) => ({
  queryKey: queryKeys.me(),
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    // Only the Squirmy API can revoke a pending native session cookie.
    if (!external && signOutPending()) {
      await finishSignOut(api)
      return null
    }
    const user = await api.auth.me().catch((error: unknown) => {
      if (!(error instanceof ApiError && error.status === 401)) throw error
      // Signed in until now, so the server ended the session (signed out elsewhere, the
      // password changed, the account disabled; the socket closing is what asks): sign-in says so.
      // A cancelled account check can still finish after switching servers.
      if (!signingOut && !signal.aborted) signedOut(client)
      return null
    })
    // Disk restore may have filled the cache for a different account while /me was in flight.
    const previous = client.getQueryData<User | null>(queryKeys.me())
    if (!signal.aborted && user && previous && user.id !== previous.id) clearAccountQueries(client)
    return user
  },
})

/** The signed-in user, or null when signed out. */
export function useMe() {
  return useQuery(meQuery(useApi(), useQueryClient(), useIsExternal()))
}

/** Why sign-in is showing, when it is not the visitor's own doing. */
export type SignInNotice = 'expired' | 'unreachable' | 'deleted'
const signInNoticeKey = ['signInNotice'] as const
export const signInNotices: Record<SignInNotice, string> = {
  expired: 'Your session ended. Sign in again to keep listening.',
  get unreachable() {
    return isDesktopRuntime()
      ? 'You’re signed out on this computer. Squirmy couldn’t reach the server to end the session.'
      : 'You’re signed out on this browser. The server couldn’t be reached, so it ends the session once it can.'
  },
  deleted: 'Your account is deleted.',
}

/** What sign-in says about how the visitor got there, if anything. */
export function useSignInNotice(): string | null {
  const { data } = useQuery<SignInNotice | null>({ queryKey: signInNoticeKey, queryFn: () => null, enabled: false, staleTime: Infinity })
  return data ? signInNotices[data] : null
}

/**
 * Switches the cached session to `user`. Everything cached for the previous user is
 * dropped first so nothing of theirs shows for the next one. Signed out, sign-in says
 * `notice` when given.
 */
export function setSignedInUser(client: QueryClient, user: User | null, notice?: SignInNotice) {
  if (user) setSignOutPending(false)
  setCachedUser(client, user, notice)
}

function clearAccountQueries(client: QueryClient) {
  client.removeQueries({ predicate: query => !isAuthKey(query.queryKey) })
}

/** Switch the visible account without changing the status of Squirmy's session cookie. */
export function setCachedUser(client: QueryClient, user: User | null, notice?: SignInNotice) {
  clearAccountQueries(client)
  if (!user && notice) client.setQueryData(signInNoticeKey, notice)
  client.setQueryData(queryKeys.me(), user)
}

/** The first admin exists now; the cached status says so without asking again. */
export function setSetupDone(client: QueryClient) {
  client.setQueryData<SetupStatus>(setupStatusKey, status => status && { ...status, needsSetup: false })
}

/** The server no longer accepts this browser's session: sign-in says so, as the iOS app does. */
export function signedOut(client: QueryClient) {
  if (client.getQueryData(queryKeys.me())) setSignedInUser(client, null, 'expired')
}

export const CurrentUserContext = createContext<User | null>(null)

/** The signed-in user. Only valid inside the signed-in routes. */
export function useCurrentUser(): User {
  const user = useContext(CurrentUserContext)
  if (!user) throw new Error('useCurrentUser needs a signed-in route')
  return user
}

/** Where to go after signing in: a path inside the app, never another origin. */
export function safeNext(next: string | null): string {
  if (!next) return '/'
  try {
    // Parsed as the browser will, so backslashes, tabs and newlines cannot turn it into another origin.
    const url = new URL(next, window.location.origin)
    return url.origin === window.location.origin ? `${url.pathname}${url.search}${url.hash}` : '/'
  } catch {
    return '/'
  }
}
