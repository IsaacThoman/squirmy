import path from 'node:path'
import { pathToFileURL } from 'node:url'
import squirrelStartup from 'electron-squirrel-startup'
import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  screen,
  session,
  shell,
  Tray,
} from 'electron'
import { updateElectronApp, UpdateSourceType } from 'update-electron-app'
import log from 'electron-log/main'
import type {
  DesktopCommand,
  DesktopDiscoverySnapshot,
  DesktopPlaybackSnapshot,
  DesktopPreferences,
  DesktopSavedServer,
  DesktopStoredSession,
  DesktopThemeSync,
  DesktopUpdateState,
} from './globals'
import {
  clearStoredSession,
  getActiveServerUrl,
  listSavedServers,
  loadAllStoredSessions,
  loadStoredSession,
  removeSavedServer,
  saveServer,
  setActiveServerUrl,
  storeSession,
} from './session-store'
import {
  DESKTOP_ORIGIN,
  desktopDevelopmentRequestHeaders,
  desktopDevelopmentResponseHeaders,
  desktopPermissionAllowed,
  isTrustedRendererUrl,
  rendererAssetHeaders,
  rendererAssetPath,
  rendererCsp,
  validatedExternalUrl,
  validatedProtocolUrl,
} from './security'
import {
  clampWindowState,
  loadWindowState,
  MINI_PLAYER_HEIGHT,
  MINI_PLAYER_WIDTH,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  resolveMiniPlayerPosition,
  saveWindowState,
} from './window-state'
import { DesktopUpdater, type ManualUpdateCheckResult, type UpdateCheckSource } from './updater'
import { desktopUpdatesSupported } from './update-support'
import { prepareDesktopDownload } from './downloads'
import { LanProxyManager } from './lan-proxy'
import { probeSquirmyServer, ServerDiscovery } from './discovery'
import {
  cleanupWindowsSquirrelUninstall,
  getDesktopPreferences,
  loadMiniPlayerPosition,
  saveMiniPlayerPosition,
  updateDesktopPreferences,
  wasLaunchedAtLogin,
} from './preferences'
import {
  buildMacApplicationMenuTemplate,
  buildMacDockMenuTemplate,
  buildWindowsAppMenuTemplate,
  buildWindowsThumbarButtons,
  buildWindowsTrayMenuTemplate,
  formatTrayTooltip,
  menuSnapshotSignature,
  type DesktopMenuActions,
  type DesktopMenuState,
} from './menus'
import {
  detectWindowsTaskbarTheme,
  loadThumbarIcons,
  thumbarIconDirectory,
  trayIconPath,
  type ThumbarIconTheme,
} from './thumbar-icons'

const WINDOWS_APP_USER_MODEL_ID = 'com.squirrel.Squirmy.Squirmy'
const HELP_URL = 'https://github.com/IsaacThoman/squirmy#readme'
const GET_SERVER_URL = 'https://github.com/IsaacThoman/squirmy/blob/main/docs/server/desktop.md'
const DESKTOP_ORIGIN_PREFIX = `${DESKTOP_ORIGIN}/`
const MAX_PENDING_PROTOCOL_URLS = 32
const MINI_MOVE_DEBOUNCE_MS = 250
const STATIC_ASSET_EXT = /\.(?:js|mjs|cjs|css|map|png|jpe?g|webp|svg|ico|woff2?|ttf|json|webmanifest|html)$/i

const VALID_COMMANDS = new Set<DesktopCommand>([
  'settings',
  'switch-server',
  'search',
  'toggle-sidebar',
  'toggle-now-playing',
  'toggle-queue',
  'toggle-lyrics',
  'toggle-mini-player',
  'shortcuts',
  'play-pause',
  'next',
  'previous',
  'seek-back',
  'seek-forward',
  'toggle-shuffle',
  'repeat-off',
  'repeat-all',
  'repeat-one',
  'volume-up',
  'volume-down',
  'toggle-mute',
  'toggle-like',
])

const UI_SURFACE_COMMANDS = new Set<DesktopCommand>([
  'settings',
  'switch-server',
  'search',
  'toggle-sidebar',
  'toggle-now-playing',
  'toggle-queue',
  'toggle-lyrics',
  'shortcuts',
])

// Dedicated Electron userData and log directories so client state never collides with Squirmy Server.
const customUserData = process.env.SQUIRMY_DESKTOP_USER_DATA
const userDataDir = customUserData
  ? path.resolve(customUserData)
  : path.join(app.getPath('appData'), 'Squirmy Desktop')
app.setPath('userData', userDataDir)
const logsDir = customUserData
  ? path.join(userDataDir, 'logs')
  : process.platform === 'darwin'
    ? path.join(app.getPath('home'), 'Library', 'Logs', 'Squirmy Desktop')
    : path.join(app.getPath('appData'), 'Squirmy Desktop', 'logs')
app.setAppLogsPath(logsDir)

log.initialize({ preload: false })

if (process.platform === 'win32') app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID)

if (process.platform === 'win32' && process.argv.includes('--squirrel-uninstall')) {
  cleanupWindowsSquirrelUninstall()
}

if (squirrelStartup) {
  app.quit()
}

const hasSingleInstanceLock = !squirrelStartup && app.requestSingleInstanceLock()
if (!squirrelStartup && !hasSingleInstanceLock) {
  app.quit()
}

const developmentUrl = typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === 'string'
  ? MAIN_WINDOW_VITE_DEV_SERVER_URL
  : undefined
const rendererOrigin = developmentUrl ? new URL(developmentUrl).origin : DESKTOP_ORIGIN
const allowedProxyOrigins = developmentUrl ? [rendererOrigin, DESKTOP_ORIGIN] : [DESKTOP_ORIGIN]

const pendingProtocolUrls: string[] = []
let mainWindow: BrowserWindow | null = null
let miniWindow: BrowserWindow | null = null
let tray: Tray | null = null
let rendererReady = false
let protocolUrlsClaimed = false
let isQuitting = false
let hideAfterLeaveFullscreen = false
let miniPlayerRequested = false
let miniPlayerSuppressedForLeanBack = false
let miniMoveSaveTimer: NodeJS.Timeout | undefined
let playbackSnapshot: DesktopPlaybackSnapshot | null = null
let currentTheme: DesktopThemeSync | null = null
let currentPreferences: DesktopPreferences = {
  keepPlayingOnClose: true,
  startAtLogin: false,
  startAtLoginSupported: process.platform === 'darwin' || process.platform === 'win32',
}
let desktopUpdater: DesktopUpdater | null = null
let postLaunchScheduled = false
let postLaunchTimer: NodeJS.Timeout | undefined
let lastMenuSignature = ''
let lastTrayTooltip = ''
let windowsTaskbarTheme: ThumbarIconTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'

const lanProxy = new LanProxyManager({ allowedOrigins: allowedProxyOrigins })
const discovery = new ServerDiscovery({
  onChanged: (snapshot) => {
    broadcastDiscovery(snapshot)
  },
})

function broadcastDiscovery(snapshot: DesktopDiscoverySnapshot): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:servers:discovery-changed', snapshot)
  }
}

function sendCommand(command: DesktopCommand): void {
  if (UI_SURFACE_COMMANDS.has(command)) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      hideAfterLeaveFullscreen = false
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      mainWindow.webContents.send('desktop:command', command)
      return
    }
    void showMainWindow().then(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('desktop:command', command)
      }
    }).catch(() => undefined)
    return
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:command', command)
  }
}

function defaultWindowBackgroundColor(): string {
  if (currentTheme && /^#[0-9a-f]{6}$/i.test(currentTheme.backgroundColor)) {
    return currentTheme.backgroundColor
  }
  return nativeTheme.shouldUseDarkColors ? '#0d0d0f' : '#ffffff'
}

function currentMenuState(): DesktopMenuState {
  const updatesSupported = desktopUpdatesSupported(app.isPackaged, process.platform, process.arch)
  const updateState: DesktopUpdateState = desktopUpdater?.getState()
    ?? (updatesSupported ? { status: 'idle' } : { status: 'unsupported' })
  return {
    packaged: app.isPackaged,
    updatesSupported,
    updateState,
    snapshot: playbackSnapshot,
    miniPlayerOpen: miniPlayerRequested,
    fullscreen: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()),
  }
}

function menuActions(): DesktopMenuActions {
  return {
    sendCommand,
    checkForUpdates: () => desktopUpdater?.checkForUpdates('menu'),
    restartAndInstall: () => {
      void restartToInstallWithConfirmation()
    },
    showMain: () => {
      void showMainWindow()
    },
    toggleMiniPlayer: () => {
      void toggleMiniPlayer()
    },
    toggleFullscreen: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setFullScreen(!mainWindow.isFullScreen())
      }
    },
    closeFocusedWindow: () => {
      const focused = BrowserWindow.getFocusedWindow() ?? mainWindow
      if (focused && !focused.isDestroyed()) focused.close()
    },
    showAbout: () => {
      app.showAboutPanel()
    },
    openHelp: () => {
      void shell.openExternal(HELP_URL).catch(() => undefined)
    },
    openGetServer: () => {
      void shell.openExternal(GET_SERVER_URL).catch(() => undefined)
    },
    quit: () => {
      isQuitting = true
      app.quit()
    },
  }
}

function refreshNativeSurfaces(force = false): void {
  const state = currentMenuState()
  const signature = menuSnapshotSignature(
    state.snapshot,
    state.miniPlayerOpen,
    state.fullscreen,
    state.updateState,
  )
  if (!force && signature === lastMenuSignature) return
  lastMenuSignature = signature
  const actions = menuActions()

  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildMacApplicationMenuTemplate(state, actions)))
    app.dock?.setMenu(Menu.buildFromTemplate(buildMacDockMenuTemplate(state, actions)))
    return
  }

  if (process.platform === 'win32') {
    if (tray && !tray.isDestroyed()) {
      tray.setContextMenu(Menu.buildFromTemplate(buildWindowsTrayMenuTemplate(state, actions)))
      const tooltip = formatTrayTooltip(state.snapshot)
      if (tooltip !== lastTrayTooltip) {
        lastTrayTooltip = tooltip
        tray.setToolTip(tooltip)
      }
    }
    updateWindowsThumbar()
  }
}

function updateWindowsThumbar(): void {
  if (process.platform !== 'win32') return
  if (!mainWindow || mainWindow.isDestroyed()) return
  try {
    const display = screen.getDisplayMatching(mainWindow.getBounds())
    const icons = loadThumbarIcons(
      thumbarIconDirectory(app.isPackaged, app.getAppPath(), process.resourcesPath),
      display.scaleFactor,
      windowsTaskbarTheme,
    )
    mainWindow.setThumbarButtons(buildWindowsThumbarButtons(playbackSnapshot, icons, sendCommand))
  } catch (error) {
    log.warn('Failed to update Windows taskbar thumbnail toolbar', error)
  }
}

async function refreshWindowsTaskbarTheme(): Promise<void> {
  if (process.platform !== 'win32') return
  const next = await detectWindowsTaskbarTheme()
  if (next !== windowsTaskbarTheme) {
    windowsTaskbarTheme = next
    updateWindowsThumbar()
  }
}

function initializeWindowsTray(): void {
  if (process.platform !== 'win32') return
  try {
    const iconFile = trayIconPath(app.isPackaged, app.getAppPath(), process.resourcesPath, process.platform)
    const icon = nativeImage.createFromPath(iconFile)
    if (icon.isEmpty()) throw new Error('Tray icon missing')
    const instance = new Tray(icon)
    instance.setToolTip('Squirmy Desktop Client')
    instance.on('click', () => {
      void showMainWindow()
    })
    tray = instance
    refreshNativeSurfaces(true)
  } catch (error) {
    tray = null
    log.warn('Windows tray initialization failed; falling back to taskbar minimization', error)
  }
}

async function restartToInstallWithConfirmation(): Promise<void> {
  if (desktopUpdater?.getState().status !== 'ready') return
  if (playbackSnapshot?.playing && playbackSnapshot.playingLocally) {
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      title: 'Restart to Update',
      message: 'Restart Squirmy and interrupt playback?',
      buttons: ['Restart to update', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    }
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options)
    if (result.response !== 0) return
  }
  if (desktopUpdater?.getState().status !== 'ready') return
  try {
    isQuitting = true
    desktopUpdater.restartAndInstall()
  } catch (error) {
    isQuitting = false
    log.error('Failed to restart and install update', error)
  }
}

function showManualUpdateCheckResult(result: ManualUpdateCheckResult, source: UpdateCheckSource): void {
  if (source !== 'menu') return
  const options: Electron.MessageBoxOptions = result === 'up-to-date'
    ? {
        type: 'info',
        title: 'Software Update',
        message: 'Squirmy Desktop Client is up to date.',
        detail: `Squirmy Desktop Client ${app.getVersion()} is currently the newest version available.`,
      }
    : {
        type: 'error',
        title: 'Software Update',
        message: 'Couldn’t check for updates.',
        detail: 'Check your internet connection and try again.',
      }
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    void dialog.showMessageBox(mainWindow, options)
  } else {
    void dialog.showMessageBox(options)
  }
}

function publishUpdateState(state: DesktopUpdateState): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:updater:state-changed', state)
  }
  refreshNativeSurfaces(true)
}

function initializeDesktopUpdater(): void {
  desktopUpdater = new DesktopUpdater({
    enabled: desktopUpdatesSupported(app.isPackaged, process.platform, process.arch),
    autoUpdater,
    startUpdates: () => updateElectronApp({
      updateSource: {
        type: UpdateSourceType.ElectronPublicUpdateService,
        repo: 'IsaacThoman/squirmy',
      },
      updateInterval: '1 hour',
      logger: log,
      notifyUser: false,
    }),
    onStateChanged: publishUpdateState,
    onManualCheckResult: showManualUpdateCheckResult,
    onError: (error) => log.error('Desktop updater failed', error),
  })
}

function schedulePostLaunchWork(): void {
  if (postLaunchScheduled) return
  postLaunchScheduled = true
  postLaunchTimer = setTimeout(() => {
    postLaunchTimer = undefined
    desktopUpdater?.start()
  }, 3_000)
  postLaunchTimer.unref?.()
}

function notifyMiniPlayerOpen(open: boolean): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:mini:open-changed', open)
  }
  refreshNativeSurfaces(true)
}

function miniPlayerUrl(): string {
  if (developmentUrl) {
    return new URL('/mini.html', developmentUrl).toString()
  }
  return `${DESKTOP_ORIGIN}/mini.html`
}

function clearMiniMoveTimer(): void {
  if (miniMoveSaveTimer) {
    clearTimeout(miniMoveSaveTimer)
    miniMoveSaveTimer = undefined
  }
}

function flushMiniPlayerPosition(window: BrowserWindow | null): void {
  const hadPending = miniMoveSaveTimer !== undefined
  clearMiniMoveTimer()
  if (!hadPending || !window || window.isDestroyed()) return
  const [x, y] = window.getPosition()
  if (typeof x === 'number' && typeof y === 'number') {
    void saveMiniPlayerPosition({ x, y })
  }
}

async function openMiniPlayerWindow(): Promise<boolean> {
  miniPlayerRequested = true
  if (miniPlayerSuppressedForLeanBack) {
    notifyMiniPlayerOpen(true)
    return true
  }
  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow.show()
    notifyMiniPlayerOpen(true)
    return true
  }

  try {
    const savedPosition = await loadMiniPlayerPosition()
    const mainBounds = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null
    const position = resolveMiniPlayerPosition(savedPosition, mainBounds)
    const preload = path.join(__dirname, 'preload.cjs')

    const window = new BrowserWindow({
      width: MINI_PLAYER_WIDTH,
      height: MINI_PLAYER_HEIGHT,
      x: position.x,
      y: position.y,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      title: 'Mini Player — Squirmy',
      backgroundColor: defaultWindowBackgroundColor(),
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        devTools: !app.isPackaged,
        additionalArguments: ['--squirmy-window-role=mini'],
      },
    })

    miniWindow = window

    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event, url) => {
      try {
        if (new URL(url).origin !== rendererOrigin) event.preventDefault()
      } catch {
        event.preventDefault()
      }
    })

    if (process.platform === 'win32') {
      window.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return
        const key = input.key.toLowerCase()
        if (input.control && !input.shift && !input.alt && !input.meta && key === 'w') {
          event.preventDefault()
          window.close()
        } else if (input.control && input.shift && !input.alt && !input.meta && key === 'm') {
          event.preventDefault()
          closeMiniPlayerWindow()
        }
      })
    }

    window.on('moved', () => {
      clearMiniMoveTimer()
      miniMoveSaveTimer = setTimeout(() => {
        miniMoveSaveTimer = undefined
        if (window.isDestroyed()) return
        const [x, y] = window.getPosition()
        if (typeof x === 'number' && typeof y === 'number') {
          void saveMiniPlayerPosition({ x, y })
        }
      }, MINI_MOVE_DEBOUNCE_MS)
      miniMoveSaveTimer.unref?.()
    })

    window.on('close', () => {
      flushMiniPlayerPosition(window)
    })

    window.webContents.on('did-finish-load', () => {
      if (window.isDestroyed()) return
      if (currentTheme) window.webContents.send('desktop:appearance:changed', currentTheme)
      if (playbackSnapshot) window.webContents.send('desktop:playback:snapshot-changed', playbackSnapshot)
    })

    window.webContents.on('render-process-gone', () => {
      clearMiniMoveTimer()
      if (!window.isDestroyed()) window.destroy()
      if (miniWindow === window) {
        miniWindow = null
        miniPlayerRequested = false
        notifyMiniPlayerOpen(false)
      }
    })

    window.on('closed', () => {
      clearMiniMoveTimer()
      if (miniWindow === window) {
        miniWindow = null
        if (!miniPlayerSuppressedForLeanBack) {
          miniPlayerRequested = false
          notifyMiniPlayerOpen(false)
        }
      }
    })

    window.once('ready-to-show', () => {
      if (!window.isDestroyed() && !miniPlayerSuppressedForLeanBack) {
        window.show()
      }
    })

    await window.loadURL(miniPlayerUrl())
    notifyMiniPlayerOpen(true)
    return true
  } catch (error) {
    log.error('Failed to open Mini Player window', error)
    clearMiniMoveTimer()
    if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.destroy()
    }
    miniWindow = null
    miniPlayerRequested = false
    notifyMiniPlayerOpen(false)
    throw new Error('Couldn’t open Mini Player. Try again.', { cause: error })
  }
}

function closeMiniPlayerWindow(): void {
  miniPlayerRequested = false
  const window = miniWindow
  flushMiniPlayerPosition(window)
  miniWindow = null
  if (window && !window.isDestroyed()) {
    window.close()
  }
  notifyMiniPlayerOpen(false)
}

async function toggleMiniPlayer(): Promise<boolean> {
  if (miniPlayerRequested) {
    closeMiniPlayerWindow()
    return false
  }
  return openMiniPlayerWindow()
}

async function setMiniPlayerSuppressed(suppressed: boolean): Promise<void> {
  if (miniPlayerSuppressedForLeanBack === suppressed) return
  miniPlayerSuppressedForLeanBack = suppressed
  if (suppressed) {
    if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.hide()
    }
    return
  }
  if (miniPlayerRequested) {
    if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.showInactive()
    } else {
      await openMiniPlayerWindow().catch(() => undefined)
    }
  }
}

async function showMainWindow(): Promise<void> {
  hideAfterLeaveFullscreen = false
  if (!mainWindow || mainWindow.isDestroyed()) {
    await createMainWindow(false)
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function assertTrustedSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): void {
  if (
    !event.senderFrame
    || event.senderFrame !== event.sender.mainFrame
    || !isTrustedRendererUrl(event.senderFrame.url, developmentUrl)
  ) {
    throw new Error('Untrusted renderer.')
  }
}

function trustedMainWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow {
  assertTrustedSender(event)
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || window !== mainWindow) throw new Error('Untrusted window.')
  return window
}

function trustedAppWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow {
  assertTrustedSender(event)
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || (window !== mainWindow && window !== miniWindow)) throw new Error('Untrusted window.')
  return window
}

async function setWindowFullscreen(window: BrowserWindow, fullscreen: boolean): Promise<boolean> {
  if (window.isDestroyed()) return false
  if (window.isFullScreen() === fullscreen) return fullscreen
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (fullscreen) window.removeListener('enter-full-screen', finish)
      else window.removeListener('leave-full-screen', finish)
      resolve(!window.isDestroyed() && window.isFullScreen())
    }
    const timer = setTimeout(finish, 1_200)
    if (fullscreen) window.once('enter-full-screen', finish)
    else window.once('leave-full-screen', finish)
    window.setFullScreen(fullscreen)
  })
}

function registerIpc(): void {
  ipcMain.handle('desktop:app-info', (event) => {
    trustedAppWindow(event)
    return {
      name: app.getName(),
      version: app.getVersion(),
      packaged: app.isPackaged,
      updatesSupported: desktopUpdatesSupported(app.isPackaged, process.platform, process.arch),
    }
  })

  // Session & saved servers (main window only)
  ipcMain.handle('desktop:session:load', async (event, serverUrl?: unknown) => {
    trustedMainWindow(event)
    if (serverUrl !== undefined && typeof serverUrl !== 'string') throw new Error('Invalid server URL.')
    return loadStoredSession(serverUrl)
  })
  ipcMain.handle('desktop:session:load-all', async (event) => {
    trustedMainWindow(event)
    return loadAllStoredSessions()
  })
  ipcMain.handle('desktop:session:store', async (event, sessionValue: unknown) => {
    trustedMainWindow(event)
    await storeSession(sessionValue as DesktopStoredSession)
  })
  ipcMain.handle('desktop:session:clear', async (event, serverUrl?: unknown) => {
    trustedMainWindow(event)
    if (serverUrl !== undefined && typeof serverUrl !== 'string') throw new Error('Invalid server URL.')
    await clearStoredSession(serverUrl)
  })
  ipcMain.handle('desktop:session:get-active-server', async (event) => {
    trustedMainWindow(event)
    return getActiveServerUrl()
  })
  ipcMain.handle('desktop:session:set-active-server', async (event, serverUrl: unknown) => {
    trustedMainWindow(event)
    if (serverUrl !== null && typeof serverUrl !== 'string') throw new Error('Invalid server URL.')
    await setActiveServerUrl(serverUrl)
  })

  // Servers & discovery (main window only)
  ipcMain.handle('desktop:servers:list', async (event) => {
    trustedMainWindow(event)
    return listSavedServers()
  })
  ipcMain.handle('desktop:servers:save', async (event, server: unknown) => {
    trustedMainWindow(event)
    return saveServer(server as Omit<DesktopSavedServer, 'id' | 'lastUsedAt'>)
  })
  ipcMain.handle('desktop:servers:remove', async (event, id: unknown) => {
    trustedMainWindow(event)
    if (typeof id !== 'string' || !id) throw new Error('Invalid server id.')
    return removeSavedServer(id)
  })
  ipcMain.handle('desktop:servers:probe', async (event, rawUrl: unknown) => {
    trustedMainWindow(event)
    if (typeof rawUrl !== 'string') {
      return {
        ok: false,
        code: 'invalid_url',
        message: 'Enter a server address such as music.example.com.',
      }
    }
    return probeSquirmyServer(rawUrl)
  })
  ipcMain.handle('desktop:servers:resolve-transport-url', async (event, baseUrl: unknown, options?: unknown) => {
    trustedMainWindow(event)
    if (typeof baseUrl !== 'string') throw new Error('Invalid server URL.')
    const opts = options && typeof options === 'object' ? (options as { external?: boolean }) : undefined
    return lanProxy.resolveTransportUrl(baseUrl, opts)
  })
  ipcMain.handle('desktop:servers:start-discovery', async (event) => {
    trustedMainWindow(event)
    return discovery.start()
  })
  ipcMain.handle('desktop:servers:refresh-discovery', async (event) => {
    trustedMainWindow(event)
    return discovery.refresh()
  })
  ipcMain.handle('desktop:servers:stop-discovery', async (event) => {
    trustedMainWindow(event)
    discovery.stop()
  })

  // Preferences (main window only)
  ipcMain.handle('desktop:preferences:get', async (event) => {
    trustedMainWindow(event)
    currentPreferences = await getDesktopPreferences()
    return currentPreferences
  })
  ipcMain.handle('desktop:preferences:update', async (event, patch: unknown) => {
    trustedMainWindow(event)
    if (!patch || typeof patch !== 'object') throw new Error('Invalid preferences update.')
    const next = await updateDesktopPreferences(
      patch as Partial<Pick<DesktopPreferences, 'keepPlayingOnClose' | 'startAtLogin'>>,
    )
    currentPreferences = next
    return next
  })

  // Updater (main window only)
  ipcMain.handle('desktop:updater:get-state', (event) => {
    trustedMainWindow(event)
    return desktopUpdater?.getState() ?? { status: 'unsupported' }
  })
  ipcMain.handle('desktop:updater:check', (event) => {
    trustedMainWindow(event)
    desktopUpdater?.checkForUpdates('renderer')
  })
  ipcMain.handle('desktop:updater:restart-and-install', (event) => {
    trustedMainWindow(event)
    if (desktopUpdater?.getState().status !== 'ready') {
      throw new Error('No downloaded update is ready to install.')
    }
    try {
      isQuitting = true
      desktopUpdater.restartAndInstall()
    } catch (error) {
      isQuitting = false
      throw error
    }
  })

  // Window controls
  ipcMain.handle('desktop:window:minimize', (event) => {
    trustedMainWindow(event).minimize()
  })
  ipcMain.handle('desktop:window:toggle-maximize', (event) => {
    const window = trustedMainWindow(event)
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
    return window.isMaximized()
  })
  ipcMain.handle('desktop:window:close', (event) => {
    trustedAppWindow(event).close()
  })
  ipcMain.handle('desktop:window:show-main', async (event) => {
    trustedAppWindow(event)
    await showMainWindow()
  })
  ipcMain.handle('desktop:window:is-maximized', (event) => trustedMainWindow(event).isMaximized())
  ipcMain.handle('desktop:window:is-fullscreen', (event) => trustedMainWindow(event).isFullScreen())
  ipcMain.handle('desktop:window:set-fullscreen', (event, fullscreen: unknown) => {
    if (typeof fullscreen !== 'boolean') throw new Error('Invalid fullscreen state.')
    return setWindowFullscreen(trustedMainWindow(event), fullscreen)
  })
  ipcMain.handle('desktop:window:show-app-menu', (event, position: unknown) => {
    const window = trustedMainWindow(event)
    if (process.platform !== 'win32') return
    const coords = position && typeof position === 'object' ? (position as { x?: unknown; y?: unknown }) : {}
    const x = typeof coords.x === 'number' && Number.isFinite(coords.x) ? Math.round(coords.x) : 8
    const y = typeof coords.y === 'number' && Number.isFinite(coords.y) ? Math.round(coords.y) : 42
    const menu = Menu.buildFromTemplate(buildWindowsAppMenuTemplate(currentMenuState(), menuActions()))
    menu.popup({ window, x, y })
  })

  // Mini Player
  ipcMain.handle('desktop:mini:is-open', (event) => {
    trustedMainWindow(event)
    return miniPlayerRequested
  })
  ipcMain.handle('desktop:mini:open', async (event) => {
    trustedMainWindow(event)
    return openMiniPlayerWindow()
  })
  ipcMain.handle('desktop:mini:close', (event) => {
    trustedAppWindow(event)
    closeMiniPlayerWindow()
  })
  ipcMain.handle('desktop:mini:toggle', async (event) => {
    trustedMainWindow(event)
    return toggleMiniPlayer()
  })
  ipcMain.handle('desktop:mini:set-suppressed', async (event, suppressed: unknown) => {
    trustedMainWindow(event)
    if (typeof suppressed !== 'boolean') throw new Error('Invalid suppression flag.')
    await setMiniPlayerSuppressed(suppressed)
  })

  // Playback state, commands & seek
  ipcMain.on('desktop:playback:publish-state', (event, snapshot: unknown) => {
    try {
      trustedMainWindow(event)
    } catch {
      return
    }
    if (!snapshot || typeof snapshot !== 'object') return
    playbackSnapshot = snapshot as DesktopPlaybackSnapshot
    if (!playbackSnapshot.signedIn && (miniPlayerRequested || (miniWindow && !miniWindow.isDestroyed()))) {
      closeMiniPlayerWindow()
    } else if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.webContents.send('desktop:playback:snapshot-changed', playbackSnapshot)
    }
    refreshNativeSurfaces(false)
  })
  ipcMain.handle('desktop:playback:get-snapshot', (event) => {
    trustedAppWindow(event)
    return playbackSnapshot
  })
  ipcMain.on('desktop:playback:send-action', (event, command: unknown) => {
    try {
      trustedAppWindow(event)
    } catch {
      return
    }
    if (typeof command !== 'string' || !VALID_COMMANDS.has(command as DesktopCommand)) return
    sendCommand(command as DesktopCommand)
  })
  ipcMain.on('desktop:playback:seek', (event, positionMs: unknown) => {
    try {
      trustedAppWindow(event)
    } catch {
      return
    }
    if (typeof positionMs !== 'number' || !Number.isFinite(positionMs) || positionMs < 0) return
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:playback:seek-requested', Math.round(positionMs))
    }
  })

  // Appearance sync
  ipcMain.on('desktop:appearance:publish', (event, theme: unknown) => {
    try {
      trustedMainWindow(event)
    } catch {
      return
    }
    if (!theme || typeof theme !== 'object') return
    const next = theme as DesktopThemeSync
    if (next.mode !== 'light' && next.mode !== 'dark' && next.mode !== 'system') return
    currentTheme = next
    nativeTheme.themeSource = next.mode
    if (/^#[0-9a-f]{6}$/i.test(next.backgroundColor)) {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(next.backgroundColor)
      if (miniWindow && !miniWindow.isDestroyed()) miniWindow.setBackgroundColor(next.backgroundColor)
    }
    if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.webContents.send('desktop:appearance:changed', next)
    }
  })
  ipcMain.handle('desktop:appearance:get', (event) => {
    trustedAppWindow(event)
    return currentTheme
  })

  // External links & pending protocol URLs (main window only)
  ipcMain.handle('desktop:open-external', async (event, value: unknown) => {
    trustedMainWindow(event)
    if (typeof value !== 'string') throw new Error('Invalid URL.')
    // Allow HTTPS anywhere plus loopback/private LAN HTTP (e.g. local SSO or server links).
    await shell.openExternal(validatedExternalUrl(value, true))
  })
  ipcMain.handle('desktop:protocol:take-pending', (event) => {
    trustedMainWindow(event)
    protocolUrlsClaimed = true
    return pendingProtocolUrls.splice(0)
  })
}

function deliverProtocolUrl(value: string): void {
  let validated: string
  try {
    validated = validatedProtocolUrl(value)
  } catch {
    return
  }
  if (!mainWindow || mainWindow.isDestroyed() || !rendererReady || !protocolUrlsClaimed) {
    if (pendingProtocolUrls.length < MAX_PENDING_PROTOCOL_URLS) {
      pendingProtocolUrls.push(validated)
    }
  } else {
    mainWindow.webContents.send('desktop:protocol-url', validated)
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    hideAfterLeaveFullscreen = false
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
}

function registerRendererProtocol(): void {
  if (developmentUrl) return
  const rendererRoot = path.resolve(app.getAppPath(), `.vite/renderer/${MAIN_WINDOW_VITE_NAME}`)
  const rootPrefix = `${rendererRoot}${path.sep}`

  const serveFile = async (asset: string): Promise<Response> => {
    const targetPath = path.resolve(rendererRoot, asset)
    if (!targetPath.startsWith(rootPrefix)) {
      return new Response('Not found', { status: 404 })
    }
    const response = await net.fetch(pathToFileURL(targetPath).toString())
    const headers = new Headers(response.headers)
    headers.set('Content-Security-Policy', rendererCsp())
    for (const [name, value] of Object.entries(rendererAssetHeaders(`/${asset}`))) {
      headers.set(name, value)
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }

  protocol.handle('https', async (request) => {
    if (request.url !== DESKTOP_ORIGIN && !request.url.startsWith(DESKTOP_ORIGIN_PREFIX)) {
      return net.fetch(request, { bypassCustomProtocolHandlers: true })
    }
    const url = new URL(request.url)
    if (url.origin !== DESKTOP_ORIGIN) {
      return net.fetch(request, { bypassCustomProtocolHandlers: true })
    }
    const relative = rendererAssetPath(url.pathname)
    if (relative === null) return new Response('Not found', { status: 404 })
    const requested = relative || 'index.html'
    const isStaticAsset = requested.startsWith('assets/') || STATIC_ASSET_EXT.test(requested)
    const asset = isStaticAsset ? requested : 'index.html'

    try {
      return await serveFile(asset)
    } catch {
      if (isStaticAsset || asset === 'index.html') {
        return new Response('Not found', { status: 404 })
      }
      try {
        return await serveFile('index.html')
      } catch {
        return new Response('Not found', { status: 404 })
      }
    }
  })
}

function configureSession(): void {
  const contentsSession = session.defaultSession
  if (developmentUrl) {
    const devHost = new URL(rendererOrigin).host
    contentsSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const target = new URL(details.url)
      const skipRewrite = target.host === devHost || target.hostname === '127.0.0.1' || target.hostname === 'localhost'
      callback({
        requestHeaders: !skipRewrite
          ? desktopDevelopmentRequestHeaders(details.requestHeaders, rendererOrigin)
          : details.requestHeaders,
      })
    })
    contentsSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: details.responseHeaders
          ? desktopDevelopmentResponseHeaders(details.responseHeaders, rendererOrigin)
          : undefined,
      })
    })
  }
  contentsSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl = 'requestingUrl' in details && typeof details.requestingUrl === 'string'
      ? details.requestingUrl
      : webContents.getURL()
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined
    callback(desktopPermissionAllowed(requestingUrl, permission, mediaTypes, developmentUrl))
  })
  contentsSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    const requestingUrl = details.requestingUrl ?? requestingOrigin
    const mediaTypes = permission === 'media' ? [details.mediaType ?? 'unknown'] : undefined
    return desktopPermissionAllowed(requestingUrl, permission, mediaTypes, developmentUrl)
  })
  contentsSession.on('will-download', (_event, item, webContents) => {
    prepareDesktopDownload(item, isTrustedRendererUrl(webContents.getURL(), developmentUrl))
  })
}

async function createMainWindow(allowHiddenLoginLaunch = true): Promise<void> {
  currentPreferences = await getDesktopPreferences()
  void loadStoredSession()
  const state = await loadWindowState()
  const activeServer = await getActiveServerUrl()
  const startHidden = allowHiddenLoginLaunch
    && wasLaunchedAtLogin()
    && currentPreferences.keepPlayingOnClose
    && activeServer !== null

  const preload = path.join(__dirname, 'preload.cjs')
  const window = new BrowserWindow({
    ...state,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    title: 'Squirmy',
    ...(process.platform === 'win32'
      ? { frame: false, autoHideMenuBar: true }
      : process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 12 } }
        : {}),
    backgroundColor: defaultWindowBackgroundColor(),
    webPreferences: {
      preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  })

  mainWindow = window

  if (process.platform === 'win32') {
    window.setMenuBarVisibility(false)
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const key = input.key.toLowerCase()
      if (key === 'f11' && !input.control && !input.alt && !input.meta && !input.shift) {
        event.preventDefault()
        window.setFullScreen(!window.isFullScreen())
      } else if (input.control && input.shift && !input.alt && !input.meta && key === 'm') {
        event.preventDefault()
        void toggleMiniPlayer()
      } else if (input.control && !input.shift && !input.alt && !input.meta && key === ',') {
        event.preventDefault()
        sendCommand('settings')
      } else if (input.control && !input.shift && !input.alt && !input.meta && key === 'q') {
        event.preventDefault()
        isQuitting = true
        app.quit()
      } else if (input.control && !input.shift && !input.alt && !input.meta && (key === 'k' || key === 'f')) {
        event.preventDefault()
        sendCommand('search')
      } else if (input.control && !input.shift && !input.alt && !input.meta && key === 'b') {
        event.preventDefault()
        sendCommand('toggle-sidebar')
      } else if (input.control && !input.shift && !input.alt && !input.meta && key === 'w') {
        event.preventDefault()
        window.close()
      }
    })
  }

  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      if (new URL(url).origin === rendererOrigin) return { action: 'deny' }
      void shell.openExternal(validatedExternalUrl(url, true)).catch(() => undefined)
    } catch {
      // Ignore malformed URLs.
    }
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== rendererOrigin) {
        event.preventDefault()
        void shell.openExternal(validatedExternalUrl(url, true)).catch(() => undefined)
      }
    } catch {
      event.preventDefault()
    }
  })

  window.webContents.on('did-start-loading', () => {
    rendererReady = false
    protocolUrlsClaimed = false
  })

  window.webContents.on('did-finish-load', () => {
    rendererReady = true
    window.webContents.send('desktop:window:maximized-changed', window.isMaximized())
    window.webContents.send('desktop:window:fullscreen-changed', window.isFullScreen())
    window.webContents.send('desktop:mini:open-changed', miniPlayerRequested)
    if (desktopUpdater) {
      window.webContents.send('desktop:updater:state-changed', desktopUpdater.getState())
    }
  })

  const resetPlaybackState = () => {
    playbackSnapshot = null
    refreshNativeSurfaces(true)
  }
  window.webContents.on('render-process-gone', resetPlaybackState)

  window.once('ready-to-show', () => {
    if (!startHidden) {
      if (state.maximized) window.maximize()
      window.show()
    }
    updateWindowsThumbar()
    schedulePostLaunchWork()
  })

  window.on('close', (event) => {
    void saveWindowState(window)
    if (isQuitting) return

    if (currentPreferences.keepPlayingOnClose) {
      event.preventDefault()
      if (process.platform === 'win32' && !tray) {
        // Without a working tray icon, minimize to the taskbar so the window stays reachable.
        window.minimize()
        return
      }
      if (process.platform === 'darwin' && window.isFullScreen()) {
        hideAfterLeaveFullscreen = true
        window.setFullScreen(false)
        return
      }
      window.hide()
      return
    }

    if (process.platform === 'darwin') {
      event.preventDefault()
      if (playbackSnapshot?.playing && playbackSnapshot.playingLocally) {
        sendCommand('play-pause')
      }
      closeMiniPlayerWindow()
      if (window.isFullScreen()) {
        hideAfterLeaveFullscreen = true
        window.setFullScreen(false)
        return
      }
      window.hide()
      return
    }

    // Windows / Linux with keepPlayingOnClose off: closing main window exits cleanly.
    isQuitting = true
    closeMiniPlayerWindow()
  })

  const publishMaximized = () => {
    if (!window.isDestroyed()) {
      window.webContents.send('desktop:window:maximized-changed', window.isMaximized())
    }
  }
  window.on('maximize', publishMaximized)
  window.on('unmaximize', publishMaximized)

  window.on('enter-full-screen', () => {
    if (!window.isDestroyed()) {
      window.webContents.send('desktop:window:fullscreen-changed', true)
    }
    refreshNativeSurfaces(true)
  })
  window.on('leave-full-screen', () => {
    if (!window.isDestroyed()) {
      window.webContents.send('desktop:window:fullscreen-changed', false)
    }
    refreshNativeSurfaces(true)
    if (hideAfterLeaveFullscreen) {
      hideAfterLeaveFullscreen = false
      if (!isQuitting && !window.isDestroyed()) window.hide()
    }
  })

  window.on('show', updateWindowsThumbar)
  window.on('restore', updateWindowsThumbar)

  window.on('closed', () => {
    rendererReady = false
    protocolUrlsClaimed = false
    playbackSnapshot = null
    if (mainWindow === window) mainWindow = null
  })

  await window.loadURL(developmentUrl ?? DESKTOP_ORIGIN)
}

if (hasSingleInstanceLock) {
  app.on('open-url', (event, url) => {
    event.preventDefault()
    deliverProtocolUrl(url)
  })

  app.on('second-instance', (_event, argv) => {
    const callback = argv.find((value) => /^squirmy:\/\//i.test(value))
    if (callback) {
      deliverProtocolUrl(callback)
      return
    }
    void showMainWindow()
  })

  app.whenReady().then(async () => {
    app.setName('Squirmy')
    app.setAboutPanelOptions({
      applicationName: 'Squirmy Desktop Client',
      applicationVersion: app.getVersion(),
      copyright: 'GPL-3.0-or-later',
    })

    if (process.defaultApp && process.argv[1]) {
      app.setAsDefaultProtocolClient('squirmy', process.execPath, [path.resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient('squirmy')
    }

    if (process.platform === 'win32') {
      Menu.setApplicationMenu(null)
      windowsTaskbarTheme = await detectWindowsTaskbarTheme()
      nativeTheme.on('updated', () => {
        void refreshWindowsTaskbarTheme()
      })
    }

    registerRendererProtocol()
    configureSession()
    initializeDesktopUpdater()
    registerIpc()
    refreshNativeSurfaces(true)
    initializeWindowsTray()

    app.on('before-quit', () => {
      isQuitting = true
      clearTimeout(postLaunchTimer)
      flushMiniPlayerPosition(miniWindow)
      discovery.stop()
      void lanProxy.close()
      if (miniWindow && !miniWindow.isDestroyed()) {
        miniWindow.destroy()
        miniWindow = null
      }
      if (tray && !tray.isDestroyed()) {
        tray.destroy()
        tray = null
      }
    })

    await createMainWindow(true)

    const clampOpenWindowsToDisplays = () => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMinimized() && !mainWindow.isFullScreen()) {
        const bounds = mainWindow.getBounds()
        const clamped = clampWindowState(bounds)
        if (
          clamped.x !== undefined && clamped.y !== undefined
          && (clamped.x !== bounds.x || clamped.y !== bounds.y || clamped.width !== bounds.width || clamped.height !== bounds.height)
        ) {
          mainWindow.setBounds({ x: clamped.x, y: clamped.y, width: clamped.width, height: clamped.height })
        }
      }
      if (miniWindow && !miniWindow.isDestroyed()) {
        const [x, y] = miniWindow.getPosition()
        const mainBounds = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null
        const clamped = resolveMiniPlayerPosition({ x, y }, mainBounds)
        if (clamped.x !== x || clamped.y !== y) {
          miniWindow.setPosition(clamped.x, clamped.y)
        }
      }
      updateWindowsThumbar()
    }
    screen.on('display-removed', clampOpenWindowsToDisplays)
    screen.on('display-metrics-changed', clampOpenWindowsToDisplays)

    const initialCallback = process.argv.find((value) => /^squirmy:\/\//i.test(value))
    if (initialCallback) deliverProtocolUrl(initialCallback)

    app.on('activate', () => {
      void showMainWindow()
    })
  }).catch((error) => {
    dialog.showErrorBox(
      'Squirmy could not start',
      error instanceof Error ? error.message : String(error),
    )
    app.quit()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && (isQuitting || !currentPreferences.keepPlayingOnClose)) {
      app.quit()
    }
  })
}
