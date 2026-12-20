import { useDesktop } from '@/desktop/context'
import '@/zod-config'
import { ApiError } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import { DuplicateLibraryRootDetails, TwoFactorChallenge, type CreateLibraryRootRequest, type UpdateLibraryRootRequest, type User } from '@squirmy/contracts'
import { notifyManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { lazy, Suspense, useState } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { errorMessage } from '@/api/errors'
import { useFolderListing, useNativeFolderPicker } from '@/api/folders'
import { useApi } from '@/api/services'
import { useAccountDeletion, useLogout } from '@/auth/actions'
import { useExternalActions } from '@/auth/external'
import { safeNext, setSetupDone, setSignedInUser, useCurrentUser, useMe, useSetupStatus, useSignInNotice } from '@/auth/session'
import { SplashView } from '@/components/auth/AuthShell'
import { LoginView, PendingView, SetupAccountView, SetupDoneView, SetupLibraryView, SignupView, TwoFactorView } from '@/components/auth/AuthViews'
import { DeleteAccountDialog } from '@/components/settings/DeleteAccountDialog'
import { webDevice } from '@/lib/device'
import { browserSupportsPasskeys, getPasskey, passkeyCancelled } from '@/lib/passkeys'
import { ssoMessage, startSso } from '@/lib/sso'

const ExternalLoginView = lazy(() => import('@/components/auth/ExternalLoginView').then(module => ({ default: module.ExternalLoginView })))

/** Signing in only updates the session; the signed-out guard then moves on to `next`. */
function useSignedIn() {
  const queryClient = useQueryClient()
  const desktop = useDesktop()
  return ({ user, token }: { user: User; token: string }) => desktop ? desktop.storeAuthSession(token, user) : setSignedInUser(queryClient, user)
}

export function LoginPage() {
  const api = useApi()
  const [params] = useSearchParams()
  const desktop = useDesktop()
  const ssoError = desktop?.ssoError ?? params.get('sso_error')
  const { data: status } = useSetupStatus()
  const signedIn = useSignedIn()
  const notice = useSignInNotice()
  const { connect: connectExternal } = useExternalActions()
  const [externalMode, setExternalMode] = useState(false)
  // Set when the password was right and the account wants a code as well.
  const [challenge, setChallenge] = useState<string | null>(null)
  const login = useMutation({ mutationFn: api.auth.login, onSuccess: signedIn, meta: { inline: true } })
  const secondStep = useMutation({ mutationFn: api.auth.loginTwoFactor, onSuccess: signedIn, meta: { inline: true } })
  const passkeys = status!.passkeysAvailable && browserSupportsPasskeys()
  const signInWithPasskey = async () => {
    const { challenge, options } = await api.auth.passkeyLoginOptions()
    let response
    try {
      response = await getPasskey(options)
    } catch (error) {
      if (passkeyCancelled(error)) return
      throw error
    }
    await signedIn(await api.auth.loginWithPasskey({ challenge, response, device: webDevice() }))
  }
  const submitPassword = async (credentials: { username: string; password: string }) => {
    try {
      await login.mutateAsync({ ...credentials, device: webDevice() })
    } catch (error) {
      const details = error instanceof ApiError && error.code === 'two_factor_required' ? TwoFactorChallenge.safeParse(error.details).data : undefined
      if (!details) throw error
      setChallenge(details.challenge)
    }
  }
  if (externalMode) {
    return (
      <Suspense fallback={<SplashView />}>
        <ExternalLoginView
          version={status!.version}
          onConnected={(baseUrl, auth) => { void connectExternal(baseUrl, auth) }}
          onBack={() => setExternalMode(false)}
        />
      </Suspense>
    )
  }
  if (challenge) {
    return (
      <TwoFactorView
        serverName={status!.serverName}
        version={status!.version}
        onSubmit={code => secondStep.mutateAsync({ challenge, code, device: webDevice() })}
        onBack={() => setChallenge(null)}
      />
    )
  }
  return (
    <LoginView
      serverName={status!.serverName}
      version={status!.version}
      newAccounts={status!.newAccounts}
      notice={notice}
      onSubmit={submitPassword}
      onPasskey={passkeys ? signInWithPasskey : undefined}
      sso={status!.ssoName ? { name: status!.ssoName, onStart: () => startSso(safeNext(params.get('next')), desktop?.serverUrl) } : undefined}
      passwordLogin={status!.passwordLoginEnabled}
      ssoError={ssoError ? ssoMessage(ssoError) : null}
      onExternal={desktop ? undefined : () => setExternalMode(true)}
      initialUsername={desktop?.savedServers.find(row => row.kind === 'squirmy' && row.baseUrl === desktop.serverUrl)?.username}
    />
  )
}

export function SignupPage() {
  const api = useApi()
  const { data: status } = useSetupStatus()
  const signedIn = useSignedIn()
  const signup = useMutation({ mutationFn: api.auth.signup, onSuccess: signedIn, meta: { inline: true } })
  return (
    <SignupView
      serverName={status!.serverName}
      version={status!.version}
      newAccounts={status!.passwordLoginEnabled ? status!.newAccounts : 'off'}
      onSubmit={request => signup.mutateAsync({ ...request, device: webDevice() })}
    />
  )
}

/**
 * A signed-up account an admin has not approved yet. The socket is open, so the approval
 * (which asks every open page who is signed in) moves this page into the app.
 */
export function PendingPage() {
  const user = useCurrentUser()
  const { data: status } = useSetupStatus()
  const logout = useLogout()
  const [deleting, setDeleting] = useState(false)
  const deletion = useAccountDeletion(deleting)
  const serverName = status!.serverName
  return (
    <>
      <PendingView
        serverName={serverName}
        version={status!.version}
        username={user.username}
        message={status!.pendingMessage}
        onSignOut={logout}
        onDeleteAccount={() => setDeleting(true)}
      />
      <DeleteAccountDialog open={deleting} onOpenChange={setDeleting} username={user.username} serverName={serverName} {...deletion} />
    </>
  )
}

export type SetupStep = 'account' | 'library' | 'done'

/**
 * The first-run wizard. Creating the admin signs in, so the later steps are admin pages
 * that survive a reload: `/setup`, `/setup/library`, `/setup/done`.
 */
export function SetupPage({ step }: { step: SetupStep }) {
  const { data: status } = useSetupStatus()
  const { data: user } = useMe()
  if (status!.needsSetup) return step === 'account' ? <SetupAccount /> : <Navigate to="/setup" replace />
  if (user?.role !== 'admin') return <Navigate to="/" replace />
  // Creating the admin lands here: the account exists, so the wizard moves on to the music.
  if (step === 'account') return <Navigate to="/setup/library" replace />
  return step === 'library' ? <SetupLibrary /> : <SetupDone />
}

function SetupAccount() {
  const api = useApi()
  const queryClient = useQueryClient()
  const desktop = useDesktop()
  const setup = useMutation({
    mutationFn: api.auth.setup,
    onSuccess: response => desktop ? desktop.storeAuthSession(response.token, response.user).then(() => setSetupDone(queryClient)) : notifyManager.batch(() => {
      setSignedInUser(queryClient, response.user)
      setSetupDone(queryClient)
    }),
    meta: { inline: true },
  })
  return <SetupAccountView onCreateAdmin={credentials => setup.mutateAsync({ ...credentials, device: webDevice() })} />
}

type DoneState = { paths: string[] } | null

// Scans report progress as events only to signed-in pages; the wizard asks again while one runs.
const SCANNING_REFRESH_MS = 2000

function SetupLibrary() {
  const api = useApi()
  const navigate = useNavigate()
  const [path, setPath] = useState<string>()
  const [alreadyAdded, setAlreadyAdded] = useState<string | null>(null)
  const listing = useFolderListing(path)
  const nativePicker = useNativeFolderPicker(setPath)
  const roots = useQuery({
    queryKey: queryKeys.adminRoots(),
    queryFn: () => api.library.roots(),
    select: page => page.items,
    refetchInterval: query => query.state.data?.items.some(root => root.scanning) ? SCANNING_REFRESH_MS : false,
  })
  const paths = roots.data?.map(root => root.path) ?? []
  const done = (state: DoneState) => navigate('/setup/done', { replace: true, state })
  const create = useMutation({ mutationFn: api.library.createRoot, meta: { inline: true } })
  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateLibraryRootRequest }) => api.library.updateRoot(id, patch),
    onSuccess: () => roots.refetch(),
    meta: { inline: true },
  })
  const addFolder = async (request: CreateLibraryRootRequest) => {
    try {
      const root = await create.mutateAsync(request)
      done({ paths: [...paths, root.path] })
    } catch (error) {
      // A folder the server already has, often the one its configuration added at startup, is simply there.
      const existing = error instanceof ApiError && error.code === 'duplicate_root' ? DuplicateLibraryRootDetails.safeParse(error.details).data : undefined
      if (!existing) throw error
      setAlreadyAdded(existing.rootId)
      await roots.refetch()
    }
  }
  return (
    <SetupLibraryView
      roots={roots.data}
      alreadyAdded={alreadyAdded}
      path={listing.data?.path ?? path}
      listing={listing.data}
      listingError={listing.isError ? errorMessage(listing.error) : undefined}
      onBrowse={setPath}
      onPickNative={nativePicker.onPickNative}
      pickingNative={nativePicker.pickingNative}
      checkingNative={nativePicker.checkingNative}
      onAddFolder={addFolder}
      onMakeManaged={(id, patch) => update.mutateAsync({ id, patch })}
      onContinue={() => done(paths.length ? { paths } : null)}
    />
  )
}

function SetupDone() {
  const navigate = useNavigate()
  const state = useLocation().state as DoneState
  return <SetupDoneView folderPaths={state?.paths ?? []} onFinish={() => navigate('/', { replace: true })} />
}
