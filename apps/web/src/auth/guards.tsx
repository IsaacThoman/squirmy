import { useDesktop } from '@/desktop/context'
import { ShieldOff } from 'lucide-react'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, Outlet, useLocation, useSearchParams } from 'react-router'
import { errorMessage } from '@/api/errors'
import { SplashView, UnreachableView } from '@/components/auth/AuthShell'
import { Page } from '@/components/layout/Page'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/feedback'
import { OfflineDownloadsProvider } from '@/offline/OfflineDownloadsProvider'
import { EngineProvider } from '@/player/engine/EngineProvider'
import { LibraryProvider } from '@/player/LibraryProvider'
import { OnDemandProvider } from '@/player/OnDemandProvider'
import { PlayerProvider } from '@/player/PlayerProvider'
import { RealtimeProvider } from '@/realtime/RealtimeProvider'
import { useExternalActions, useExternalSession, useIsExternal } from './external'
import { CurrentUserContext, safeNext, useCurrentUser, useMe, useSetupStatus } from './session'

const ExternalLoginView = lazy(() => import('@/components/auth/ExternalLoginView').then(module => ({ default: module.ExternalLoginView })))

const SQUIRMY_ONLY_PREFIXES = ['/admin', '/imports', '/uploads', '/pair', '/jam', '/wantlist', '/mix']

function safeExternalNext(value: string | null): string {
  const next = safeNext(value)
  return SQUIRMY_ONLY_PREFIXES.some(prefix => next === prefix || next.startsWith(prefix + '/') || next.startsWith(prefix + '?')) ? '/' : next
}

/** Waits for the server's setup status and the session before showing any route. */
export function Bootstrap() {
  const status = useSetupStatus()
  const desktop = useDesktop()
  const sync = desktop?.syncStatus
  const active = desktop?.active
  useEffect(() => { if (status.data && active) sync?.(active, status.data) }, [sync, active, status.data])
  const me = useMe()
  const { connect } = useExternalActions()
  const [externalMode, setExternalMode] = useState(false)
  if (status.data === undefined || me.data === undefined) {
    const error = status.error ?? me.error
    if (!error) return <SplashView />
    if (externalMode) {
      return (
        <Suspense fallback={<SplashView />}>
          <ExternalLoginView
            onConnected={(baseUrl, auth) => {
              setExternalMode(false)
              void connect(baseUrl, auth)
            }}
            onBack={() => setExternalMode(false)}
            backLabel="Back"
          />
        </Suspense>
      )
    }
    return (
      <UnreachableView
        message={errorMessage(error)}
        onRetry={() => { void status.refetch(); void me.refetch() }}
        onExternal={desktop ? undefined : () => setExternalMode(true)}
      />
    )
  }
  return <Outlet />
}

/** Until the first admin exists, every route is the setup wizard. */
export function RequireSetup() {
  const { data: status } = useSetupStatus()
  return status?.needsSetup ? <Navigate to="/setup" replace /> : <Outlet />
}

/** Sign-in and sign-up: a signed-in user goes on to where they were heading. */
export function SignedOutOnly() {
  const { data: user } = useMe()
  const external = useIsExternal()
  const [params] = useSearchParams()
  return user ? <Navigate to={external ? safeExternalNext(params.get('next')) : safeNext(params.get('next'))} replace /> : <Outlet />
}

/** Blocks Squirmy-only routes while signed in to an external OpenSubsonic or Jellyfin server. */
export function NativeOnly({ children }: { children?: ReactNode }) {
  if (useIsExternal()) return <Navigate to="/" replace />
  return children ? <>{children}</> : <Outlet />
}

/**
 * The app itself, with the user's socket, session and library. Signed-out visitors sign in first
 * and then come back here. An account waiting for approval sees `pending` at every address, over
 * a socket that hears its approval and nothing else.
 */
export function SignedInOnly({ pending }: { pending: ReactNode }) {
  const { data: user } = useMe()
  const external = useExternalSession()
  const location = useLocation()
  if (!user) {
    const next = location.pathname + location.search
    return <Navigate to={next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`} replace />
  }
  if (user.role === 'pending') {
    return <CurrentUserContext value={user}><RealtimeProvider>{pending}</RealtimeProvider></CurrentUserContext>
  }
  const app = (
    <OfflineDownloadsProvider key={user.id} userId={user.id} canDownload={external ? external.account.canDownload : true}>
      <RealtimeProvider>
        <Suspense fallback={<SplashView />}>
          <PlayerProvider>
            <OnDemandProvider>
              <LibraryProvider><Outlet /></LibraryProvider>
            </OnDemandProvider>
          </PlayerProvider>
        </Suspense>
      </RealtimeProvider>
    </OfflineDownloadsProvider>
  )
  return (
    <CurrentUserContext value={user}>
      {external ? <EngineProvider elementOnly>{app}</EngineProvider> : app}
    </CurrentUserContext>
  )
}

export function AdminOnly() {
  const user = useCurrentUser()
  if (user.role === 'admin') return <Outlet />
  return (
    <Page>
      <EmptyState
        icon={<ShieldOff />}
        title="Admins only"
        description="Ask an admin of this server if you need something changed."
        action={<Button asChild variant="primary"><Link to="/">Go home</Link></Button>}
      />
    </Page>
  )
}
