import type { MenuItemConstructorOptions, ThumbarButton } from 'electron'
import type {
  DesktopCommand,
  DesktopPlaybackSnapshot,
  DesktopUpdateState,
} from './globals'
import type { ThumbarIconSet } from './thumbar-icons'

export interface DesktopMenuState {
  packaged: boolean
  updatesSupported: boolean
  updateState: DesktopUpdateState
  snapshot: DesktopPlaybackSnapshot | null
  miniPlayerOpen: boolean
  fullscreen: boolean
}

export interface DesktopMenuActions {
  sendCommand: (command: DesktopCommand) => void
  checkForUpdates: () => void
  restartAndInstall: () => void
  showMain: () => void
  toggleMiniPlayer: () => void
  toggleFullscreen: () => void
  closeFocusedWindow: () => void
  showAbout: () => void
  openHelp: () => void
  openGetServer: () => void
  quit: () => void
}

const MAX_TRAY_TRACK_LENGTH = 64
const MAX_TRAY_TOOLTIP_LENGTH = 127

export function escapeMenuMnemonic(value: string): string {
  return value.replaceAll('&', '&&')
}

export function truncateMenuText(value: string, maxLength = MAX_TRAY_TRACK_LENGTH): string {
  if (value.length <= maxLength) return value
  return `${value.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
}

export function formatTrayNowPlaying(snapshot: DesktopPlaybackSnapshot | null): string {
  if (!snapshot?.hasTrack || !snapshot.title) return 'Nothing playing'
  const base = snapshot.artist ? `${snapshot.title} — ${snapshot.artist}` : snapshot.title
  const withDevice = snapshot.remoteDeviceName ? `${base} (${snapshot.remoteDeviceName})` : base
  return truncateMenuText(withDevice, MAX_TRAY_TRACK_LENGTH)
}

export function formatTrayTooltip(snapshot: DesktopPlaybackSnapshot | null): string {
  if (!snapshot?.hasTrack || !snapshot.title) return 'Squirmy Desktop Client'
  const base = snapshot.artist ? `${snapshot.title} — ${snapshot.artist}` : snapshot.title
  return truncateMenuText(`Squirmy · ${base}`, MAX_TRAY_TOOLTIP_LENGTH)
}

function updateMenuEntry(
  state: DesktopMenuState,
  actions: DesktopMenuActions,
): MenuItemConstructorOptions | null {
  if (!state.updatesSupported || state.updateState.status === 'unsupported') return null
  if (state.updateState.status === 'checking') {
    return { label: 'Checking…', enabled: false }
  }
  if (state.updateState.status === 'downloading') {
    return { label: 'Downloading…', enabled: false }
  }
  if (state.updateState.status === 'ready') {
    return { label: 'Restart to Update…', enabled: true, click: () => actions.restartAndInstall() }
  }
  return { label: 'Check for Updates…', enabled: true, click: () => actions.checkForUpdates() }
}

function playbackSubmenu(
  state: DesktopMenuState,
  actions: DesktopMenuActions,
): MenuItemConstructorOptions[] {
  const snapshot = state.snapshot
  const signedIn = Boolean(snapshot?.signedIn)
  const hasTrack = Boolean(snapshot?.hasTrack)
  const playing = Boolean(snapshot?.playing)
  const repeat = snapshot?.repeat ?? 'off'
  const muted = Boolean(snapshot?.muted)

  return [
    { label: playing ? 'Pause' : 'Play', enabled: hasTrack, click: () => actions.sendCommand('play-pause') },
    { label: 'Previous Song', enabled: hasTrack, click: () => actions.sendCommand('previous') },
    { label: 'Next Song', enabled: hasTrack, click: () => actions.sendCommand('next') },
    { type: 'separator' },
    { label: 'Back 5 Seconds', enabled: hasTrack, click: () => actions.sendCommand('seek-back') },
    { label: 'Forward 5 Seconds', enabled: hasTrack, click: () => actions.sendCommand('seek-forward') },
    { type: 'separator' },
    {
      label: 'Shuffle',
      type: 'checkbox',
      checked: Boolean(snapshot?.shuffle),
      enabled: signedIn,
      click: () => actions.sendCommand('toggle-shuffle'),
    },
    {
      label: 'Repeat',
      enabled: signedIn,
      submenu: [
        { label: 'Off', type: 'radio', checked: repeat === 'off', enabled: signedIn, click: () => actions.sendCommand('repeat-off') },
        { label: 'All', type: 'radio', checked: repeat === 'all', enabled: signedIn, click: () => actions.sendCommand('repeat-all') },
        { label: 'One', type: 'radio', checked: repeat === 'one', enabled: signedIn, click: () => actions.sendCommand('repeat-one') },
      ],
    },
    { type: 'separator' },
    { label: 'Volume Up', enabled: signedIn, click: () => actions.sendCommand('volume-up') },
    { label: 'Volume Down', enabled: signedIn, click: () => actions.sendCommand('volume-down') },
    { label: muted ? 'Unmute' : 'Mute', enabled: signedIn, click: () => actions.sendCommand('toggle-mute') },
  ]
}

export function buildMacApplicationMenuTemplate(
  state: DesktopMenuState,
  actions: DesktopMenuActions,
): MenuItemConstructorOptions[] {
  const snapshot = state.snapshot
  const signedIn = Boolean(snapshot?.signedIn)
  const hasTrack = Boolean(snapshot?.hasTrack)
  const sidebarOpen = snapshot?.sidebarOpen ?? true
  const updateItem = updateMenuEntry(state, actions)

  const appSubmenu: MenuItemConstructorOptions[] = [
    { role: 'about', label: 'About Squirmy' },
    ...(updateItem ? [updateItem] : []),
    { type: 'separator' },
    { label: 'Settings…', accelerator: 'CmdOrCtrl+,', enabled: signedIn, click: () => actions.sendCommand('settings') },
    { type: 'separator' },
    { role: 'services' },
    { type: 'separator' },
    { role: 'hide', label: 'Hide Squirmy' },
    { role: 'hideOthers' },
    { role: 'unhide', label: 'Show All' },
    { type: 'separator' },
    { role: 'quit', label: 'Quit Squirmy' },
  ]

  const viewSubmenu: MenuItemConstructorOptions[] = [
    { label: 'Search and Commands…', accelerator: 'CmdOrCtrl+K', enabled: signedIn, click: () => actions.sendCommand('search') },
    { label: sidebarOpen ? 'Hide Sidebar' : 'Show Sidebar', accelerator: 'CmdOrCtrl+B', enabled: signedIn, click: () => actions.sendCommand('toggle-sidebar') },
    { type: 'separator' },
    { label: 'Now Playing', type: 'checkbox', checked: Boolean(snapshot?.nowPlayingOpen), enabled: signedIn && hasTrack, click: () => actions.sendCommand('toggle-now-playing') },
    { label: 'Queue', type: 'checkbox', checked: Boolean(snapshot?.queueOpen), enabled: signedIn, click: () => actions.sendCommand('toggle-queue') },
    { label: 'Lyrics', type: 'checkbox', checked: Boolean(snapshot?.lyricsOpen), enabled: signedIn && hasTrack, click: () => actions.sendCommand('toggle-lyrics') },
    { label: 'Mini Player', type: 'checkbox', checked: state.miniPlayerOpen, accelerator: 'Shift+CmdOrCtrl+M', enabled: signedIn, click: () => actions.toggleMiniPlayer() },
    { type: 'separator' },
    { role: 'togglefullscreen' },
    ...(!state.packaged ? [
      { type: 'separator' as const },
      { role: 'reload' as const },
      { role: 'forceReload' as const },
      { role: 'toggleDevTools' as const },
    ] : []),
  ]

  return [
    { label: 'Squirmy', submenu: appSubmenu },
    {
      label: 'File',
      submenu: [
        { label: 'Switch Server…', click: () => actions.sendCommand('switch-server') },
        { type: 'separator' },
        { role: 'close', label: 'Close Window' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find', accelerator: 'CmdOrCtrl+F', enabled: signedIn, click: () => actions.sendCommand('search') },
      ],
    },
    { label: 'Playback', submenu: playbackSubmenu(state, actions) },
    { label: 'View', submenu: viewSubmenu },
    {
      label: 'Window',
      role: 'windowMenu',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { label: 'Show Squirmy', click: () => actions.showMain() },
        { role: 'front' },
      ],
    },
    {
      label: 'Help',
      role: 'help',
      submenu: [
        { label: 'Keyboard Shortcuts', enabled: signedIn, click: () => actions.sendCommand('shortcuts') },
        { label: 'Squirmy Help', click: () => actions.openHelp() },
        { label: 'Get Squirmy Server', click: () => actions.openGetServer() },
      ],
    },
  ]
}

export function buildMacDockMenuTemplate(
  state: DesktopMenuState,
  actions: DesktopMenuActions,
): MenuItemConstructorOptions[] {
  const snapshot = state.snapshot
  const signedIn = Boolean(snapshot?.signedIn)
  const hasTrack = Boolean(snapshot?.hasTrack)
  const playing = Boolean(snapshot?.playing)

  return [
    { label: playing ? 'Pause' : 'Play', enabled: hasTrack, click: () => actions.sendCommand('play-pause') },
    { label: 'Previous Song', enabled: hasTrack, click: () => actions.sendCommand('previous') },
    { label: 'Next Song', enabled: hasTrack, click: () => actions.sendCommand('next') },
    { type: 'separator' },
    { label: 'Show Squirmy', click: () => actions.showMain() },
    { label: 'Mini Player', type: 'checkbox', checked: state.miniPlayerOpen, enabled: signedIn, click: () => actions.toggleMiniPlayer() },
  ]
}

export function buildWindowsAppMenuTemplate(
  state: DesktopMenuState,
  actions: DesktopMenuActions,
): MenuItemConstructorOptions[] {
  const snapshot = state.snapshot
  const signedIn = Boolean(snapshot?.signedIn)
  const hasTrack = Boolean(snapshot?.hasTrack)
  const sidebarOpen = snapshot?.sidebarOpen ?? true
  const updateItem = updateMenuEntry(state, actions)

  return [
    {
      label: 'File',
      submenu: [
        { label: 'Switch Server…', click: () => actions.sendCommand('switch-server') },
        { label: 'Settings…', accelerator: 'Ctrl+,', enabled: signedIn, click: () => actions.sendCommand('settings') },
        { type: 'separator' },
        { label: 'Close Window', accelerator: 'Alt+F4', click: () => actions.closeFocusedWindow() },
        { label: 'Quit Squirmy', accelerator: 'Ctrl+Q', click: () => actions.quit() },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo', accelerator: 'Ctrl+Z' },
        { role: 'redo', accelerator: 'Ctrl+Y' },
        { type: 'separator' },
        { role: 'cut', accelerator: 'Ctrl+X' },
        { role: 'copy', accelerator: 'Ctrl+C' },
        { role: 'paste', accelerator: 'Ctrl+V' },
        { role: 'selectAll', accelerator: 'Ctrl+A' },
        { type: 'separator' },
        { label: 'Find', accelerator: 'Ctrl+F', enabled: signedIn, click: () => actions.sendCommand('search') },
      ],
    },
    { label: 'Playback', submenu: playbackSubmenu(state, actions) },
    {
      label: 'View',
      submenu: [
        { label: 'Search and Commands…', accelerator: 'Ctrl+K', enabled: signedIn, click: () => actions.sendCommand('search') },
        { label: sidebarOpen ? 'Hide Sidebar' : 'Show Sidebar', accelerator: 'Ctrl+B', enabled: signedIn, click: () => actions.sendCommand('toggle-sidebar') },
        { type: 'separator' },
        { label: 'Now Playing', type: 'checkbox', checked: Boolean(snapshot?.nowPlayingOpen), enabled: signedIn && hasTrack, click: () => actions.sendCommand('toggle-now-playing') },
        { label: 'Queue', type: 'checkbox', checked: Boolean(snapshot?.queueOpen), enabled: signedIn, click: () => actions.sendCommand('toggle-queue') },
        { label: 'Lyrics', type: 'checkbox', checked: Boolean(snapshot?.lyricsOpen), enabled: signedIn && hasTrack, click: () => actions.sendCommand('toggle-lyrics') },
        { label: 'Mini Player', type: 'checkbox', checked: state.miniPlayerOpen, accelerator: 'Ctrl+Shift+M', enabled: signedIn, click: () => actions.toggleMiniPlayer() },
        { type: 'separator' },
        { label: state.fullscreen ? 'Exit Full Screen' : 'Enter Full Screen', accelerator: 'F11', click: () => actions.toggleFullscreen() },
        ...(!state.packaged ? [
          { type: 'separator' as const },
          { role: 'reload' as const },
          { role: 'forceReload' as const },
          { role: 'toggleDevTools' as const },
        ] : []),
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Keyboard Shortcuts', enabled: signedIn, click: () => actions.sendCommand('shortcuts') },
        { label: 'Squirmy Help', click: () => actions.openHelp() },
        { label: 'Get Squirmy Server', click: () => actions.openGetServer() },
        { type: 'separator' },
        ...(updateItem ? [updateItem] : []),
        { label: 'About Squirmy', click: () => actions.showAbout() },
      ],
    },
  ]
}

export function buildWindowsTrayMenuTemplate(
  state: DesktopMenuState,
  actions: DesktopMenuActions,
): MenuItemConstructorOptions[] {
  const snapshot = state.snapshot
  const signedIn = Boolean(snapshot?.signedIn)
  const hasTrack = Boolean(snapshot?.hasTrack)
  const playing = Boolean(snapshot?.playing)
  const updateItem = updateMenuEntry(state, actions)

  return [
    { label: 'Now Playing', enabled: false },
    { label: escapeMenuMnemonic(formatTrayNowPlaying(snapshot)), enabled: false },
    { type: 'separator' },
    { label: playing ? 'Pause' : 'Play', enabled: hasTrack, click: () => actions.sendCommand('play-pause') },
    { label: 'Next', enabled: hasTrack, click: () => actions.sendCommand('next') },
    { label: 'Previous', enabled: hasTrack, click: () => actions.sendCommand('previous') },
    { type: 'separator' },
    { label: 'Show Squirmy', click: () => actions.showMain() },
    { label: 'Mini Player', type: 'checkbox', checked: state.miniPlayerOpen, enabled: signedIn, click: () => actions.toggleMiniPlayer() },
    ...(updateItem ? [{ type: 'separator' as const }, updateItem] : []),
    { type: 'separator' },
    { label: 'Quit Squirmy', click: () => actions.quit() },
  ]
}

export function buildWindowsThumbarButtons(
  snapshot: DesktopPlaybackSnapshot | null,
  icons: ThumbarIconSet,
  sendCommand: (command: DesktopCommand) => void,
): ThumbarButton[] {
  const hasTrack = Boolean(snapshot?.hasTrack)
  const playing = Boolean(snapshot?.playing)
  const flags: ThumbarButton['flags'] = hasTrack ? [] : ['disabled']

  return [
    {
      tooltip: 'Previous',
      icon: icons.previous,
      flags,
      click: () => sendCommand('previous'),
    },
    {
      tooltip: playing ? 'Pause' : 'Play',
      icon: playing ? icons.pause : icons.play,
      flags,
      click: () => sendCommand('play-pause'),
    },
    {
      tooltip: 'Next',
      icon: icons.next,
      flags,
      click: () => sendCommand('next'),
    },
  ]
}

/** Fingerprint of fields that affect native menus, tray text, or taskbar buttons (ignores live position ticks). */
export function menuSnapshotSignature(
  snapshot: DesktopPlaybackSnapshot | null,
  miniPlayerOpen: boolean,
  fullscreen: boolean,
  updateState: DesktopUpdateState,
): string {
  return JSON.stringify([
    snapshot?.signedIn ?? false,
    snapshot?.hasTrack ?? false,
    snapshot?.playing ?? false,
    snapshot?.title ?? null,
    snapshot?.artist ?? null,
    snapshot?.remoteDeviceName ?? null,
    snapshot?.shuffle ?? false,
    snapshot?.repeat ?? 'off',
    snapshot?.muted ?? false,
    snapshot?.sidebarOpen ?? true,
    snapshot?.nowPlayingOpen ?? false,
    snapshot?.queueOpen ?? false,
    snapshot?.lyricsOpen ?? false,
    miniPlayerOpen,
    fullscreen,
    updateState,
  ])
}
