import { startAppearance } from '@/lib/appearance'
import { startDensity } from '@/lib/density'
import { TooltipProvider } from '@/components/ui/tooltip'
import { QueryClientProvider } from '@tanstack/react-query'
import { Dialog } from 'radix-ui'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { BrowserRouter, useInRouterContext, useNavigate } from 'react-router'
import { AppRoutes } from '@/App'
import { startPersisting } from '@/api/persist'
import { ServicesContext } from '@/api/services'
import { ExternalSessionProvider, useExternalActions, useExternalSession } from '@/auth/external'
import { safeNext, useSetupStatus } from '@/auth/session'
import { SplashView, UnreachableView } from '@/components/auth/AuthShell'
import { ExternalLoginView } from '@/components/auth/ExternalLoginView'
import { DesktopConnectView } from '@/components/desktop/DesktopConnectView'
import { DesktopFrame } from '@/components/desktop/DesktopFrame'
import { ErrorBoundary } from '@/components/layout/ErrorBoundary'
import { desktopBridge, isDesktopRuntime } from '@/lib/desktop'
import { webDevice } from '@/lib/device'
import { takeDesktopSso } from '@/lib/sso'
import { useEventCallback } from '@/lib/use-event-callback'
import { LoginPage, SetupPage, SignupPage } from '@/pages/account'
import { EngineProvider } from '@/player/engine/EngineProvider'
import { DesktopProvider } from './DesktopContext'
import { useDesktop } from './context'
import type { Connection } from './use-desktop-controller'

function useProtocolUrls() {
  const desktop = useDesktop()!
  const navigate = useNavigate()
  const pending = useRef<string[]>([])
  const startup = useRef<Promise<string[]> | undefined>(undefined)
  const handle = useEventCallback(async (raw: string) => {
    if (!URL.canParse(raw)) return
    const url = new URL(raw)
    if (url.protocol !== 'squirmy:') return
    const { destination, status } = desktop
    if (status === 'booting' || (!destination && url.host !== 'connect')) {
      pending.current.push(raw)
      return
    }
    if (url.host === 'connect') return desktop.openServerSwitcher(url.searchParams.get('url') ?? '')
    if (!destination) return
    if (url.host === 'auth' && url.pathname === '/sso') {
      const saved = takeDesktopSso(destination.serverUrl)
      if (!saved) return
      const code = url.searchParams.get('code')
      if (!code) return desktop.setSsoError(url.searchParams.get('error') ?? 'sso_failed')
      try {
        const { token, user } = await destination.services.api.auth.ssoExchange({ code, verifier: saved.verifier, device: webDevice() })
        await desktop.storeAuthSession(token, user, destination)
        if (!desktop.candidate) navigate(safeNext(saved.next), { replace: true })
      } catch { desktop.setSsoError('sso_failed') }
      return
    }
    if (url.host === 'pair' && !destination.external && destination.token) navigate('/pair' + url.search)
    if (url.host === 'settings') navigate('/settings' + url.search)
    if (['album', 'artist', 'playlist', 'track', 'mix'].includes(url.host) && /^\/[\w-]+$/.test(url.pathname)) {
      navigate('/' + url.host + url.pathname)
    }
  })
  useEffect(() => {
    const bridge = desktopBridge()!
    const off = bridge.onProtocolUrl(raw => void handle(raw))
    // The native read drains the queue. Reuse it across Strict Mode's effect replay.
    let live = true
    startup.current ??= bridge.takePendingProtocolUrls?.()
    void startup.current?.then(urls => {
      if (live) for (const raw of urls) void handle(raw)
    }).catch(() => { /* Live links still work if the startup queue is unavailable. */ })
    return () => { live = false; off() }
  }, [handle])
  useEffect(() => {
    if (desktop.status === 'booting') return
    for (const raw of pending.current.splice(0)) void handle(raw)
  }, [desktop.status, desktop.destination, handle])
}

function ExternalBoot({ connection }: { connection: Connection }) {
  const { connect } = useExternalActions()
  const session = useExternalSession()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    void connect(connection.serverUrl, connection.external!, { transportUrl: connection.transportUrl }).catch(() => setFailed(true))
  }, [connect, connection, attempt])
  if (failed) return <UnreachableView message="Couldn’t open this music server." onRetry={() => { setFailed(false); setAttempt(value => value + 1) }} />
  return session ? <AppRoutes /> : <SplashView />
}

function Services({ connection, children }: { connection: Connection; children: ReactNode }) {
  return (
    <ServicesContext value={connection.services}>
      <QueryClientProvider client={connection.client}>
        <ExternalSessionProvider>{children}</ExternalSessionProvider>
      </QueryClientProvider>
    </ServicesContext>
  )
}

function ActiveServer({ connection }: { connection: Connection }) {
  useEffect(() => {
    const stop = connection.external ? undefined : startPersisting(connection.client)
    return () => {
      stop?.()
      void connection.client.cancelQueries()
    }
  }, [connection])
  return (
    <Services connection={connection}>
      {connection.external ? <ExternalBoot connection={connection} /> : <EngineProvider><AppRoutes /></EngineProvider>}
    </Services>
  )
}

/** Keep sign-up and two-factor navigation inside the picker until the new user is authenticated. */
function StagedLogin() {
  const [signup, setSignup] = useState(false)
  const status = useSetupStatus()
  if (status.error) return <UnreachableView message="Check the server address and try again." onRetry={() => void status.refetch()} />
  if (!status.data) return <SplashView />
  return (
    <div onClickCapture={event => {
      const path = (event.target as Element).closest('a')?.getAttribute('href')
      if (path === '/signup' || path === '/login') {
        event.preventDefault()
        setSignup(path === '/signup')
      }
    }}>
      {status.data.needsSetup ? <SetupPage step="account" /> : signup ? <SignupPage /> : <LoginPage />}
    </div>
  )
}

function Picker() {
  const desktop = useDesktop()!
  const { candidate, externalConnectMode, cancelServerSwitcher } = desktop
  const saved = typeof externalConnectMode === 'object' ? externalConnectMode : undefined
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) cancelServerSwitcher() }}>
      <Dialog.Portal>
        <Dialog.Content aria-describedby={undefined} className="fixed inset-0 z-50 bg-background outline-none"
          onOpenAutoFocus={event => { if (document.activeElement?.closest('[role="dialog"]')) event.preventDefault() }}
          onPointerDownOutside={event => event.preventDefault()}>
          <Dialog.Title className="sr-only">Server selection</Dialog.Title>
          {candidate
            ? <Services connection={candidate}><StagedLogin /></Services>
            : externalConnectMode
              ? <ExternalLoginView connectionError={desktop.externalError} saved={saved} onConnected={desktop.connectExternal} onBack={cancelServerSwitcher} backLabel="Back to server selection" />
              : <DesktopConnectView />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function DesktopApplication() {
  const desktop = useDesktop()!
  useProtocolUrls()
  return (
    <>
      {desktop.status === 'booting' && (desktop.startupError
        ? <UnreachableView message="Check your server connection and try again." onRetry={desktop.boot} />
        : <SplashView />)}
      {desktop.active && <ActiveServer connection={desktop.active} key={desktop.active.key} />}
      {desktop.selecting && <Picker />}
    </>
  )
}

function DesktopRoot() {
  const desktop = useDesktop()
  const content = <DesktopFrame><ErrorBoundary className="h-dvh justify-center pt-(--desktop-top)"><DesktopApplication /></ErrorBoundary></DesktopFrame>
  return desktop ? content : <DesktopProvider>{content}</DesktopProvider>
}

export function DesktopEntry() {
  const routed = useInRouterContext()
  useLayoutEffect(() => {
    if (!isDesktopRuntime()) return
    startAppearance()
    startDensity()
  }, [])
  if (!isDesktopRuntime()) return null
  return (
    <TooltipProvider delayDuration={500} skipDelayDuration={200}>
      {routed ? <DesktopRoot /> : <BrowserRouter><DesktopRoot /></BrowserRouter>}
    </TooltipProvider>
  )
}
