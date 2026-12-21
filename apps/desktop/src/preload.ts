import { contextBridge, ipcRenderer } from 'electron'
import type {
  DesktopCommand,
  DesktopDiscoverySnapshot,
  DesktopOperatingSystem,
  DesktopPlaybackSnapshot,
  DesktopPreferences,
  DesktopProbeResult,
  DesktopSavedServer,
  DesktopStoredSession,
  DesktopThemeSync,
  DesktopUpdateState,
  DesktopWindowRole,
  SquirmyDesktopApi,
} from './globals'

function operatingSystem(): DesktopOperatingSystem {
  if (process.platform === 'darwin' || process.platform === 'win32') return process.platform
  return 'linux'
}

function detectWindowRole(): DesktopWindowRole {
  if (process.argv.includes('--squirmy-window-role=mini')) return 'mini'
  try {
    if (typeof location !== 'undefined' && location.pathname.endsWith('/mini.html')) return 'mini'
  } catch {
    // Ignore when location is unavailable during early preload evaluation.
  }
  return 'main'
}

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const api: SquirmyDesktopApi = {
  platform: 'desktop',
  os: operatingSystem(),
  windowRole: detectWindowRole(),
  appInfo: () => ipcRenderer.invoke('desktop:app-info') as Promise<{
    name: string
    version: string
    packaged: boolean
    updatesSupported: boolean
  }>,
  session: {
    load: (serverUrl) => ipcRenderer.invoke('desktop:session:load', serverUrl) as Promise<DesktopStoredSession | null>,
    loadAll: () => ipcRenderer.invoke('desktop:session:load-all') as Promise<DesktopStoredSession[]>,
    store: (session) => ipcRenderer.invoke('desktop:session:store', session) as Promise<void>,
    clear: (serverUrl) => ipcRenderer.invoke('desktop:session:clear', serverUrl) as Promise<void>,
    getActiveServerUrl: () => ipcRenderer.invoke('desktop:session:get-active-server') as Promise<string | null>,
    setActiveServerUrl: (serverUrl) => ipcRenderer.invoke('desktop:session:set-active-server', serverUrl) as Promise<void>,
  },
  servers: {
    list: () => ipcRenderer.invoke('desktop:servers:list') as Promise<DesktopSavedServer[]>,
    save: (server) => ipcRenderer.invoke('desktop:servers:save', server) as Promise<DesktopSavedServer[]>,
    remove: (id) => ipcRenderer.invoke('desktop:servers:remove', id) as Promise<DesktopSavedServer[]>,
    probe: (rawUrl) => ipcRenderer.invoke('desktop:servers:probe', rawUrl) as Promise<DesktopProbeResult>,
    resolveTransportUrl: (baseUrl, options) => ipcRenderer.invoke(
      'desktop:servers:resolve-transport-url',
      baseUrl,
      options,
    ) as Promise<string>,
    startDiscovery: () => ipcRenderer.invoke('desktop:servers:start-discovery') as Promise<DesktopDiscoverySnapshot>,
    refreshDiscovery: () => ipcRenderer.invoke('desktop:servers:refresh-discovery') as Promise<DesktopDiscoverySnapshot>,
    stopDiscovery: () => ipcRenderer.invoke('desktop:servers:stop-discovery') as Promise<void>,
    onDiscoveryChanged: (listener) => subscribe<DesktopDiscoverySnapshot>('desktop:servers:discovery-changed', listener),
  },
  preferences: {
    get: () => ipcRenderer.invoke('desktop:preferences:get') as Promise<DesktopPreferences>,
    update: (patch) => ipcRenderer.invoke('desktop:preferences:update', patch) as Promise<DesktopPreferences>,
  },
  updater: {
    getState: () => ipcRenderer.invoke('desktop:updater:get-state') as Promise<DesktopUpdateState>,
    check: () => ipcRenderer.invoke('desktop:updater:check') as Promise<void>,
    restartAndInstall: () => ipcRenderer.invoke('desktop:updater:restart-and-install') as Promise<void>,
    onStateChanged: (listener) => subscribe<DesktopUpdateState>('desktop:updater:state-changed', listener),
  },
  windowControls: {
    minimize: () => ipcRenderer.invoke('desktop:window:minimize') as Promise<void>,
    toggleMaximize: () => ipcRenderer.invoke('desktop:window:toggle-maximize') as Promise<boolean>,
    close: () => ipcRenderer.invoke('desktop:window:close') as Promise<void>,
    showMain: () => ipcRenderer.invoke('desktop:window:show-main') as Promise<void>,
    isMaximized: () => ipcRenderer.invoke('desktop:window:is-maximized') as Promise<boolean>,
    isFullscreen: () => ipcRenderer.invoke('desktop:window:is-fullscreen') as Promise<boolean>,
    setFullscreen: (fullscreen) => ipcRenderer.invoke('desktop:window:set-fullscreen', fullscreen) as Promise<boolean>,
    onMaximizedChanged: (listener) => subscribe<boolean>('desktop:window:maximized-changed', listener),
    onFullscreenChanged: (listener) => subscribe<boolean>('desktop:window:fullscreen-changed', listener),
    showAppMenu: (position) => ipcRenderer.invoke('desktop:window:show-app-menu', position) as Promise<void>,
  },
  miniPlayer: {
    isOpen: () => ipcRenderer.invoke('desktop:mini:is-open') as Promise<boolean>,
    open: () => ipcRenderer.invoke('desktop:mini:open') as Promise<boolean>,
    close: () => ipcRenderer.invoke('desktop:mini:close') as Promise<void>,
    toggle: () => ipcRenderer.invoke('desktop:mini:toggle') as Promise<boolean>,
    setSuppressedForLeanBack: (suppressed) => ipcRenderer.invoke('desktop:mini:set-suppressed', suppressed) as Promise<void>,
    onOpenChanged: (listener) => subscribe<boolean>('desktop:mini:open-changed', listener),
  },
  playback: {
    publishState: (snapshot) => {
      ipcRenderer.send('desktop:playback:publish-state', snapshot)
    },
    getSnapshot: () => ipcRenderer.invoke('desktop:playback:get-snapshot') as Promise<DesktopPlaybackSnapshot | null>,
    onSnapshotChanged: (listener) => subscribe<DesktopPlaybackSnapshot>('desktop:playback:snapshot-changed', listener),
    sendAction: (command) => {
      ipcRenderer.send('desktop:playback:send-action', command)
    },
    seek: (positionMs) => {
      ipcRenderer.send('desktop:playback:seek', positionMs)
    },
    onSeek: (listener) => subscribe<number>('desktop:playback:seek-requested', listener),
  },
  appearance: {
    publish: (theme) => {
      ipcRenderer.send('desktop:appearance:publish', theme)
    },
    get: () => ipcRenderer.invoke('desktop:appearance:get') as Promise<DesktopThemeSync | null>,
    onChanged: (listener) => subscribe<DesktopThemeSync>('desktop:appearance:changed', listener),
  },
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url) as Promise<void>,
  onCommand: (listener) => subscribe<DesktopCommand>('desktop:command', listener),
  onProtocolUrl: (listener) => subscribe<string>('desktop:protocol-url', listener),
  takePendingProtocolUrls: () => ipcRenderer.invoke('desktop:protocol:take-pending') as Promise<string[]>,
}

contextBridge.exposeInMainWorld('squirmyDesktop', api)
