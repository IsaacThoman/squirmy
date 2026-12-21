import { ApiError } from '@squirmy/client-core/api-unvalidated'
import type { ExternalAuth } from '@squirmy/client-core/external'
import type { SetupStatus, User } from '@squirmy/contracts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { io } from 'socket.io-client'
import { restoreQueryCache, resumePersisting } from '@/api/persist'
import { createQueryClient } from '@/api/query-client'
import { createServices, type Services } from '@/api/services'
import { setSignedInUser, setupStatusKey, signedOut } from '@/auth/session'
import { clearLoadedArt } from '@/lib/artwork'
import {
  clearDesktopRuntimeToken, configureDesktopSession, desktopBridge, subscribeDesktop,
  type DesktopDiscoverySnapshot, type DesktopPreferences, type DesktopProbeResult, type DesktopSavedServer,
  type DesktopUpdateState,
} from '@/lib/desktop'
import { useEventCallback } from '@/lib/use-event-callback'
import type { DesktopChromeState } from './context'

type ServerInfo = { serverUrl: string; serverName: string; serverVersion: string; needsSetup: boolean }
export type Connection = ServerInfo & {
  key: number
  services: Services
  client: ReturnType<typeof createQueryClient>
  transportUrl: string
  token: string | null
  storedUserId?: string
  setToken: (token: string | null) => void
  external?: ExternalAuth
  onUnauthorized: () => void
}

const emptyDiscovery: DesktopDiscoverySnapshot = { searching: true, permissionDenied: false, servers: [] }
type Probe = Extract<DesktopProbeResult, { ok: true }>
type Status = 'booting' | 'connect' | 'switching' | 'ready'

function useWindowState() {
  const [fullscreen, setFullscreen] = useState(false)
  const [maximized, setMaximized] = useState(false)
  const [miniPlayerOpen, setMiniPlayerOpen] = useState(false)
  const [updateState, setUpdateState] = useState<DesktopUpdateState>({ status: 'idle' })
  const [preferences, setPreferences] = useState<DesktopPreferences>()
  const [clientVersion, setClientVersion] = useState('')
  useLayoutEffect(() => {
    const bridge = desktopBridge()
    if (!bridge) return
    const { windowControls: controls, updater, miniPlayer } = bridge
    let live = true
    const off = [
      subscribeDesktop(controls.isFullscreen, controls.onFullscreenChanged, setFullscreen),
      subscribeDesktop(controls.isMaximized, controls.onMaximizedChanged, setMaximized),
      subscribeDesktop(miniPlayer.isOpen, miniPlayer.onOpenChanged, setMiniPlayerOpen),
      subscribeDesktop(updater.getState, updater.onStateChanged, setUpdateState),
    ]
    void bridge.preferences.get().then(value => { if (live) setPreferences(value) })
    void bridge.appInfo().then(value => { if (live) setClientVersion(value.version) })
    return () => { live = false; off.forEach(stop => stop()) }
  }, [])
  useLayoutEffect(() => {
    const root = document.documentElement.dataset
    if (fullscreen) root.desktopFullscreen = 'true'
    else delete root.desktopFullscreen
    if (maximized) root.desktopMaximized = 'true'
    else delete root.desktopMaximized
  }, [fullscreen, maximized])
  return { fullscreen, maximized, miniPlayerOpen, preferences, setPreferences, updateState, setUpdateState, clientVersion }
}

export function useDesktopController() {
  const bridge = desktopBridge()!
  const navigate = useNavigate()
  const [status, setStatus] = useState<Status>('booting')
  const [active, setActive] = useState<Connection>()
  const [externalError, setExternalError] = useState<string>()
  const [candidate, setCandidate] = useState<Connection>()
  const [address, setAddress] = useState('')
  const [savedServers, setSavedServers] = useState<DesktopSavedServer[]>([])
  const [discovery, setDiscovery] = useState(emptyDiscovery)
  const [externalConnectMode, setExternal] = useState<DesktopSavedServer | true | false>(false)
  const [externalKey, setExternalKey] = useState(0)
  const [redirect, setRedirect] = useState<Probe>()
  const [chrome, setChrome] = useState<DesktopChromeState>()
  const [identitySlot, setIdentitySlot] = useState<HTMLDivElement | null>(null)
  const [returnToDesktop, setReturnToDesktop] = useState(false)
  const [startupError, setStartupError] = useState(false)
  const [ssoError, setSsoError] = useState<string>()
  const epoch = useRef(0)
  const current = useRef<Connection | undefined>(undefined)
  const selecting = status === 'connect' || status === 'switching'
  const destination = candidate ?? active
  const cancelProbe = useEventCallback(() => {
    epoch.current++
    setRedirect(undefined)
    setSsoError(undefined)
  })
  const openServerSwitcher = useEventCallback((url: string = '') => {
    cancelProbe()
    setCandidate(undefined)
    setExternal(false)
    setAddress(url)
    setStatus(current.current ? 'switching' : 'connect')
  })
  const cancelServerSwitcher = useEventCallback(() => {
    cancelProbe()
    if (externalConnectMode) setExternal(false)
    else if (candidate) setCandidate(undefined)
    else if (current.current) setStatus('ready')
  })
  const startExternal = useEventCallback((prefill: true | DesktopSavedServer = true) => {
    cancelProbe()
    setExternalError(undefined)
    setExternalKey(epoch.current)
    setExternal(prefill)
  })

  const clearAuthSession = useEventCallback(async () => {
    const connection = current.current
    if (!connection) return
    clearDesktopRuntimeToken()
    if (connection.external) {
      configureDesktopSession(undefined)
      current.current = undefined
      setActive(undefined)
      openServerSwitcher()
      return
    }
    setSignedInUser(connection.client, null)
    navigate('/login', { replace: true })
    await bridge.session.clear(connection.serverUrl)
  })

  // Bind credentials to a single client. An old request can finish after a switch,
  // but must never send the new token or sign the new account out on a late 401.
  const prepare = async (info: ServerInfo, key: number, fresh = false, external?: ExternalAuth) => {
    const { serverUrl } = info
    const [transportUrl, saved] = await Promise.all([
      external ? bridge.servers.resolveTransportUrl(serverUrl, { external: true }) : bridge.servers.resolveTransportUrl(serverUrl),
      fresh || external ? null : bridge.session.load(serverUrl),
    ])
    const client = createQueryClient()
    const token = saved?.serverUrl === serverUrl ? saved.token : null
    const connection: Connection = {
      ...info, transportUrl, token, key, client, external,
      storedUserId: saved?.userId,
      setToken: value => { connection.token = value },
      services: await createServices(() => {
        const url = new URL(transportUrl)
        return io(url.origin, { path: url.pathname.replace(/\/$/, '') + '/socket.io', auth: { token: connection.token }, autoConnect: false, forceNew: true })
      }, {
        baseUrl: transportUrl, getToken: () => connection.token, client: 'desktop',
        onUnauthorized: () => connection.onUnauthorized(),
        // Signed-out checks and staged logins must never inherit browser cookies.
        fetch: (url, init) => fetch(url, { ...init, credentials: 'omit', redirect: 'error', signal: init.signal as AbortSignal | undefined }),
      }),
      onUnauthorized: () => {
        if (!connection.token || current.current !== connection) return
        clearDesktopRuntimeToken()
        signedOut(client)
        void bridge.session.clear(serverUrl)
      },
    }
    return connection
  }

  function activate(next: Connection) {
    current.current = next
    configureDesktopSession(next)
    clearLoadedArt()
    resumePersisting()
    setActive(next)
    setCandidate(undefined)
    setExternal(false)
    setStatus('ready')
    setStartupError(false)
  }

  const boot = useEventCallback(async () => {
    const key = ++epoch.current
    setStartupError(false)
    setStatus('booting')
    try {
      const [url, saved] = await Promise.all([bridge.session.getActiveServerUrl(), bridge.servers.list()])
      if (key !== epoch.current) return
      setSavedServers(saved)
      if (!url) return setStatus('connect')
      setAddress(url)
      const name = saved.find(row => row.kind === 'squirmy' && row.baseUrl === url)?.name
      const next = await prepare({ serverUrl: url, serverName: name ?? 'Squirmy Server', serverVersion: '', needsSetup: false }, key)
      if (key !== epoch.current) return
      configureDesktopSession(next)
      if (next.token && next.storedUserId) await restoreQueryCache(next.client, next.storedUserId, url)
      if (key === epoch.current) activate(next)
    } catch {
      if (key === epoch.current) setStartupError(true)
    }
  })
  useEffect(() => {
    void boot()
    const off = bridge.onCommand(command => { if (command === 'switch-server') openServerSwitcher() })
    return () => { cancelProbe(); off(); configureDesktopSession(undefined) }
  }, [boot, bridge, cancelProbe, openServerSwitcher])

  const discover = selecting && !candidate && !externalConnectMode
  useEffect(() => {
    if (!discover) return
    const servers = bridge.servers
    const start = () => servers.startDiscovery().catch(() => ({ ...emptyDiscovery, searching: false }))
    const off = subscribeDesktop(start, servers.onDiscoveryChanged, setDiscovery)
    return () => { off(); void servers.stopDiscovery() }
  }, [discover, bridge])

  const save = async (next: Connection, username?: string) => {
    const account = next.external?.account
    const rows = await bridge.servers.save({
      kind: account?.kind ?? 'squirmy', baseUrl: next.serverUrl, name: next.client.getQueryData<SetupStatus>(setupStatusKey)?.serverName ?? next.serverName,
      username: username ?? account?.username ?? savedServers.find(row => row.kind === 'squirmy' && row.baseUrl === next.serverUrl)?.username,
      libraryId: account?.libraryId, libraryName: account?.libraries?.find(row => row.id === account.libraryId)?.name,
    })
    setSavedServers(rows)
  }

  const storeAuthSession = async (token: string, user: User, next = destination) => {
    const valid = () => next === current.current ? !selecting : next?.key === epoch.current
    if (!next || !valid()) return
    const { serverUrl } = next
    await bridge.session.store({ serverUrl, token, userId: user.id, username: user.username, savedAt: new Date().toISOString() })
    await save(next, user.username)
    if (!valid()) return
    await bridge.session.setActiveServerUrl(serverUrl)
    if (!valid()) return
    next.setToken(token)
    setSignedInUser(next.client, user)
    if (next !== current.current) {
      activate(next)
      navigate(next.needsSetup ? '/setup/library' : '/', { replace: true })
    }
  }

  async function choose(probe: Probe, key: number, fresh = false) {
    const { baseUrl: serverUrl, serverName, version: serverVersion, needsSetup } = probe
    const next = await prepare({ serverUrl, serverName, serverVersion, needsSetup }, key, fresh)
    if (epoch.current !== key) return
    if (next.token) {
      try {
        const user = await next.services.api.auth.me()
        if (key !== epoch.current) return
        setSignedInUser(next.client, user)
        await restoreQueryCache(next.client, user.id, serverUrl)
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) throw error
        next.setToken(null)
        if (key === epoch.current) await bridge.session.clear(serverUrl)
      }
    }
    if (key !== epoch.current) return
    await save(next)
    if (key !== epoch.current) return
    setRedirect(undefined)
    if (current.current && !next.token) {
      setCandidate(next)
      return
    }
    await bridge.session.setActiveServerUrl(serverUrl)
    if (key !== epoch.current) return
    activate(next)
    navigate('/', { replace: true })
  }

  const connectToSquirmyServer = async (rawUrl: string) => {
    cancelProbe()
    const key = epoch.current
    const probe = await bridge.servers.probe(rawUrl)
    if (key !== epoch.current) return
    if (!probe.ok) return probe
    if (probe.hostChanged) return setRedirect(probe)
    if (active && !active.external && probe.baseUrl === active.serverUrl) return cancelServerSwitcher()
    await choose(probe, key)
  }

  const signInWithAnotherAccount = async () => {
    if (!active) return
    if (active.external) return startExternal(savedServers.find(row => row.id === active.external?.account.kind + ':' + active.serverUrl))
    cancelProbe()
    // The staged client starts without a token. Cancel leaves the original
    // encrypted session intact until the new account replaces it.
    await choose({ ok: true, baseUrl: active.serverUrl, serverName: info?.serverName ?? active.serverName, version: info?.version ?? active.serverVersion, needsSetup: false }, epoch.current, true)
  }

  const activateExternal = async (serverUrl: string, auth: ExternalAuth, key: number) => {
    const next = await prepare({ serverUrl, serverName: auth.account.serverName, serverVersion: auth.account.version, needsSetup: false }, key, true, auth)
    if (key !== epoch.current) return
    await save(next)
    if (key !== epoch.current) return
    await bridge.session.setActiveServerUrl(null)
    if (key !== epoch.current) return
    activate(next)
    navigate('/', { replace: true })
  }

  const [latestStatus, setLatestStatus] = useState<{ key: number; info: SetupStatus }>()
  const syncStatus = useEventCallback((connection: Connection, info: SetupStatus) => {
    if (connection !== current.current && connection.key !== epoch.current) return
    setLatestStatus({ key: connection.key, info })
  })
  const info = destination && latestStatus?.key === destination.key ? latestStatus.info : destination?.client.getQueryData<SetupStatus>(setupStatusKey)
  return {
    ...useWindowState(), status, active, candidate, destination, address, setAddress, selecting, boot, startupError,
    serverUrl: destination?.serverUrl ?? (status === 'booting' ? address : ''),
    serverName: info?.serverName ?? destination?.serverName ?? 'Squirmy Server',
    serverVersion: info?.version ?? destination?.serverVersion, needsSetup: info?.needsSetup ?? destination?.needsSetup,
    transportUrl: destination?.transportUrl, syncStatus, ssoError, setSsoError,
    savedServers, discovery, externalConnectMode, redirect, startExternal, externalError,
    connectExternal: (serverUrl: string, auth: ExternalAuth) => {
      const key = externalKey
      if (key !== epoch.current) return
      setExternalError(undefined)
      void activateExternal(serverUrl, auth, key).catch(() => {
        if (key === epoch.current) setExternalError('Couldn’t save this connection. Try again.')
      })
    },
    removeServer: async (id: string) => setSavedServers(await bridge.servers.remove(id)),
    refreshDiscovery: async () => setDiscovery(await bridge.servers.refreshDiscovery()),
    confirmHost: async () => { if (redirect) await choose(redirect, epoch.current) },
    cancelProbe, connectToSquirmyServer, signInWithAnotherAccount, openServerSwitcher, cancelServerSwitcher,
    storeAuthSession, clearAuthSession, chrome, setChrome, identitySlot, setIdentitySlot, returnToDesktop, setReturnToDesktop,
  }
}

