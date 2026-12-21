export type DesktopOperatingSystem = 'darwin' | 'win32' | 'linux'
export type DesktopWindowRole = 'main' | 'mini'

export type DesktopCommand =
  | 'settings'
  | 'switch-server'
  | 'search'
  | 'toggle-sidebar'
  | 'toggle-now-playing'
  | 'toggle-queue'
  | 'toggle-lyrics'
  | 'toggle-mini-player'
  | 'shortcuts'
  | 'play-pause'
  | 'next'
  | 'previous'
  | 'seek-back'
  | 'seek-forward'
  | 'toggle-shuffle'
  | 'repeat-off'
  | 'repeat-all'
  | 'repeat-one'
  | 'volume-up'
  | 'volume-down'
  | 'toggle-mute'
  | 'toggle-like'

export type DesktopServerKind = 'squirmy' | 'subsonic' | 'jellyfin' | 'plex' | 'emby'

export interface DesktopSavedServer {
  id: string // `${kind}:${baseUrl}`
  kind: DesktopServerKind
  baseUrl: string // canonical user-facing URL (no trailing slash)
  name: string
  username?: string
  libraryId?: string
  libraryName?: string
  lastUsedAt: string
}

export interface DesktopStoredSession {
  serverUrl: string // canonical user-facing URL (no trailing slash)
  token: string
  userId?: string
  username?: string
  savedAt: string
}

export interface DesktopDiscoveredServer {
  id: string
  name: string
  baseUrl: string
  version: string
  local: boolean
  needsSetup: boolean
}

export interface DesktopDiscoverySnapshot {
  searching: boolean
  permissionDenied: boolean
  servers: DesktopDiscoveredServer[]
}

export type DesktopProbeResult =
  | {
      ok: true
      baseUrl: string
      serverName: string
      version: string
      needsSetup: boolean
      /** True if the URL host changed via redirect so UI can confirm before credentials. */
      hostChanged?: boolean
      originalHost?: string
    }
  | {
      ok: false
      code:
        | 'invalid_url'
        | 'public_http'
        | 'certificate'
        | 'unreachable'
        | 'not_squirmy'
        | 'service_unavailable'
      host?: string
      message: string
    }

export type DesktopUpdateState =
  | { status: 'idle'; lastCheckedAt?: string; upToDate?: boolean }
  | { status: 'checking' }
  | { status: 'downloading'; version?: string; percent?: number | null }
  | { status: 'ready'; version: string }
  | { status: 'error'; kind: 'check' | 'download'; message?: string }
  | { status: 'unsupported' }

export interface DesktopPreferences {
  keepPlayingOnClose: boolean
  startAtLogin: boolean
  startAtLoginSupported: boolean
}

export interface DesktopPlaybackSnapshot {
  signedIn: boolean
  hasTrack: boolean
  playing: boolean
  loading: boolean
  waiting: boolean
  title: string | null
  artist: string | null
  album: string | null
  artworkUrl: string | null
  liked: boolean
  canLike: boolean
  shuffle: boolean
  repeat: 'off' | 'all' | 'one'
  muted: boolean
  volume: number
  positionMs: number
  positionAt: number
  durationMs: number
  playbackRate: number
  statusMessage: string | null
  statusDetail: string | null
  statusTone: 'info' | 'error' | null
  remoteDeviceName: string | null
  playingLocally: boolean
  sidebarOpen: boolean
  nowPlayingOpen: boolean
  queueOpen: boolean
  lyricsOpen: boolean
}

export interface DesktopThemeSync {
  mode: 'light' | 'dark' | 'system'
  resolved: 'light' | 'dark'
  theme: string
  css: string
  backgroundColor: string
  density: 'comfortable' | 'compact'
}

export interface SquirmyDesktopApi {
  readonly platform: 'desktop'
  readonly os: DesktopOperatingSystem
  readonly windowRole: DesktopWindowRole
  appInfo: () => Promise<{ name: string; version: string; packaged: boolean; updatesSupported: boolean }>
  session: {
    load: (serverUrl?: string) => Promise<DesktopStoredSession | null>
    loadAll: () => Promise<DesktopStoredSession[]>
    store: (session: DesktopStoredSession) => Promise<void>
    clear: (serverUrl?: string) => Promise<void>
    getActiveServerUrl: () => Promise<string | null>
    setActiveServerUrl: (serverUrl: string | null) => Promise<void>
  }
  servers: {
    list: () => Promise<DesktopSavedServer[]>
    save: (server: Omit<DesktopSavedServer, 'id' | 'lastUsedAt'>) => Promise<DesktopSavedServer[]>
    remove: (id: string) => Promise<DesktopSavedServer[]>
    probe: (rawUrl: string) => Promise<DesktopProbeResult>
    /** Returns renderer-reachable base URL. Same URL for HTTPS Squirmy or loopback HTTP; ephemeral 127.0.0.1 loopback proxy URL for LAN HTTP or external music servers (preventing mixed-content & CORS failures). */
    resolveTransportUrl: (baseUrl: string, options?: { external?: boolean }) => Promise<string>
    startDiscovery: () => Promise<DesktopDiscoverySnapshot>
    refreshDiscovery: () => Promise<DesktopDiscoverySnapshot>
    stopDiscovery: () => Promise<void>
    onDiscoveryChanged: (listener: (snapshot: DesktopDiscoverySnapshot) => void) => () => void
  }
  preferences: {
    get: () => Promise<DesktopPreferences>
    update: (patch: Partial<Pick<DesktopPreferences, 'keepPlayingOnClose' | 'startAtLogin'>>) => Promise<DesktopPreferences>
  }
  updater: {
    getState: () => Promise<DesktopUpdateState>
    check: () => Promise<void>
    restartAndInstall: () => Promise<void>
    onStateChanged: (listener: (state: DesktopUpdateState) => void) => () => void
  }
  windowControls: {
    minimize: () => Promise<void>
    toggleMaximize: () => Promise<boolean>
    close: () => Promise<void>
    showMain: () => Promise<void>
    isMaximized: () => Promise<boolean>
    isFullscreen: () => Promise<boolean>
    setFullscreen: (fullscreen: boolean) => Promise<boolean>
    onMaximizedChanged: (listener: (maximized: boolean) => void) => () => void
    onFullscreenChanged: (listener: (fullscreen: boolean) => void) => () => void
    showAppMenu: (position: { x: number; y: number }) => Promise<void>
  }
  miniPlayer: {
    isOpen: () => Promise<boolean>
    open: () => Promise<boolean>
    close: () => Promise<void>
    toggle: () => Promise<boolean>
    setSuppressedForLeanBack: (suppressed: boolean) => Promise<void>
    onOpenChanged: (listener: (open: boolean) => void) => () => void
  }
  playback: {
    publishState: (snapshot: DesktopPlaybackSnapshot) => void
    getSnapshot: () => Promise<DesktopPlaybackSnapshot | null>
    onSnapshotChanged: (listener: (snapshot: DesktopPlaybackSnapshot) => void) => () => void
    sendAction: (command: DesktopCommand) => void
    seek: (positionMs: number) => void
    onSeek: (listener: (positionMs: number) => void) => () => void
  }
  appearance: {
    publish: (theme: DesktopThemeSync) => void
    get: () => Promise<DesktopThemeSync | null>
    onChanged: (listener: (theme: DesktopThemeSync) => void) => () => void
  }
  openExternal: (url: string) => Promise<void>
  onCommand: (listener: (command: DesktopCommand) => void) => () => void
  takePendingProtocolUrls: () => Promise<string[]>
  onProtocolUrl: (listener: (url: string) => void) => () => void
}

declare global {
  interface Window {
    squirmyDesktop?: SquirmyDesktopApi
  }
}

export function desktopBridge() {
  return typeof window !== 'undefined' && window.squirmyDesktop?.platform === 'desktop' ? window.squirmyDesktop : undefined
}

export const isDesktopRuntime = () => Boolean(desktopBridge())
export const desktopOs = () => desktopBridge()?.os
export const isDesktopMiniWindow = () => desktopBridge()?.windowRole === 'mini'
export const desktopDeviceName = () => `Squirmy on ${desktopOs() === 'darwin' ? 'macOS' : desktopOs() === 'win32' ? 'Windows' : 'Linux'}`

type RuntimeSession = {
  serverUrl: string
  transportUrl: string
  token: string | null
  onUnauthorized: () => void
}

let session: RuntimeSession | undefined

export function configureDesktopSession(next: RuntimeSession | undefined) {
  if (isDesktopRuntime()) session = next
}

export function clearDesktopRuntimeToken() {
  if (session) session.token = null
}

export const runtimeServerUrl = () => isDesktopRuntime() ? session?.serverUrl ?? '' : ''
export const runtimeTransportUrl = () => isDesktopRuntime() ? session?.transportUrl ?? '' : ''
export const runtimeSessionToken = () => isDesktopRuntime() ? session?.token ?? null : null

export function desktopUnauthorized() {
  if (runtimeSessionToken()) session?.onUnauthorized()
}

export async function openExternalUrl(url: string) {
  const bridge = desktopBridge()
  if (bridge) await bridge.openExternal(url)
  else window.location.assign(url)
}

export function collisionPadding(web = 8) {
  if (!isDesktopRuntime()) return web
  return { top: document.documentElement.dataset.desktopFullscreen ? 8 : 46, bottom: 8, left: 8, right: 8 }
}

/** An IPC event that arrives while the read is in flight always wins. */
export function subscribeDesktop<T>(read: () => Promise<T>, listen: (apply: (value: T) => void) => () => void, apply: (value: T) => void) {
  let stale = false
  const unsubscribe = listen(value => {
    stale = true
    apply(value)
  })
  void read().then(value => { if (!stale) apply(value) }).catch(() => {})
  return () => { stale = true; unsubscribe() }
}
