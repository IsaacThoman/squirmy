import type { NativeImage } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { DesktopPlaybackSnapshot } from './globals'
import {
  buildMacApplicationMenuTemplate,
  buildMacDockMenuTemplate,
  buildWindowsAppMenuTemplate,
  buildWindowsThumbarButtons,
  buildWindowsTrayMenuTemplate,
  escapeMenuMnemonic,
  formatTrayNowPlaying,
  formatTrayTooltip,
  menuSnapshotSignature,
  type DesktopMenuActions,
  type DesktopMenuState,
} from './menus'

function makeSnapshot(overrides: Partial<DesktopPlaybackSnapshot> = {}): DesktopPlaybackSnapshot {
  return {
    signedIn: true,
    hasTrack: true,
    playing: true,
    loading: false,
    waiting: false,
    title: 'Bread & Butter',
    artist: 'The Newbeats',
    album: 'Run Baby Run',
    artworkUrl: null,
    liked: false,
    canLike: true,
    shuffle: true,
    repeat: 'all',
    muted: false,
    volume: 0.8,
    positionMs: 12_000,
    positionAt: 1_000,
    durationMs: 180_000,
    playbackRate: 1,
    statusMessage: null,
    statusDetail: null,
    statusTone: null,
    remoteDeviceName: null,
    playingLocally: true,
    sidebarOpen: true,
    nowPlayingOpen: false,
    queueOpen: true,
    lyricsOpen: false,
    ...overrides,
  }
}

function makeActions(): DesktopMenuActions {
  return {
    sendCommand: vi.fn(),
    checkForUpdates: vi.fn(),
    restartAndInstall: vi.fn(),
    showMain: vi.fn(),
    toggleMiniPlayer: vi.fn(),
    toggleFullscreen: vi.fn(),
    closeFocusedWindow: vi.fn(),
    showAbout: vi.fn(),
    openHelp: vi.fn(),
    openGetServer: vi.fn(),
    quit: vi.fn(),
  }
}

function makeState(overrides: Partial<DesktopMenuState> = {}): DesktopMenuState {
  return {
    packaged: true,
    updatesSupported: true,
    updateState: { status: 'idle' },
    snapshot: makeSnapshot(),
    miniPlayerOpen: false,
    fullscreen: false,
    ...overrides,
  }
}

describe('menus', () => {
  it('builds the macOS application menu matching Section 5 order and live state', () => {
    const actions = makeActions()
    const template = buildMacApplicationMenuTemplate(makeState({ miniPlayerOpen: true }), actions)
    expect(template.map((item) => item.label)).toEqual([
      'Squirmy',
      'File',
      'Edit',
      'Playback',
      'View',
      'Window',
      'Help',
    ])

    const playback = template.find((item) => item.label === 'Playback')?.submenu as Electron.MenuItemConstructorOptions[]
    expect(playback[0]?.label).toBe('Pause')
    expect(playback[0]?.enabled).toBe(true)
    const shuffle = playback.find((item) => item.label === 'Shuffle')
    expect(shuffle?.checked).toBe(true)

    const view = template.find((item) => item.label === 'View')?.submenu as Electron.MenuItemConstructorOptions[]
    expect(view.find((item) => item.label === 'Hide Sidebar')).toBeDefined()
    expect(view.find((item) => item.label === 'Queue')?.checked).toBe(true)
    expect(view.find((item) => item.label === 'Mini Player')?.checked).toBe(true)
  })

  it('builds the macOS Dock menu with transport, Show Squirmy, and checked Mini Player', () => {
    const actions = makeActions()
    const dock = buildMacDockMenuTemplate(makeState({ miniPlayerOpen: true }), actions)
    expect(dock.filter((item) => item.type !== 'separator').map((item) => item.label)).toEqual([
      'Pause',
      'Previous Song',
      'Next Song',
      'Show Squirmy',
      'Mini Player',
    ])
    expect(dock.find((item) => item.label === 'Mini Player')?.checked).toBe(true)
  })

  it('builds the Windows Alt popup menu with File, Edit, Playback, View, and Help', () => {
    const actions = makeActions()
    const template = buildWindowsAppMenuTemplate(
      makeState({ updateState: { status: 'ready', version: '2.0.0' }, fullscreen: true }),
      actions,
    )
    expect(template.map((item) => item.label)).toEqual(['File', 'Edit', 'Playback', 'View', 'Help'])

    const file = template[0]?.submenu as Electron.MenuItemConstructorOptions[]
    expect(file.map((item) => item.label).filter(Boolean)).toEqual([
      'Switch Server…',
      'Settings…',
      'Close Window',
      'Quit Squirmy',
    ])

    const view = template[3]?.submenu as Electron.MenuItemConstructorOptions[]
    expect(view.find((item) => item.label === 'Exit Full Screen')?.accelerator).toBe('F11')

    const help = template[4]?.submenu as Electron.MenuItemConstructorOptions[]
    expect(help.find((item) => item.label === 'Restart to Update…')?.enabled).toBe(true)
    expect(help.find((item) => item.label === 'About Squirmy')).toBeDefined()
  })

  it('escapes mnemonics and truncates Windows tray metadata to 64 characters', () => {
    expect(escapeMenuMnemonic('Rock & Roll & Blues')).toBe('Rock && Roll && Blues')

    const longTrack = formatTrayNowPlaying(makeSnapshot({
      title: 'A Very Long Track Title That Easily Exceeds Sixty Four Characters By Itself',
      artist: 'Artist Name',
    }))
    expect(longTrack.length).toBeLessThanOrEqual(64)
    expect(longTrack.endsWith('…')).toBe(true)

    expect(formatTrayNowPlaying(null)).toBe('Nothing playing')
    expect(formatTrayTooltip(null)).toBe('Squirmy Desktop Client')
    expect(formatTrayTooltip(makeSnapshot())).toBe('Squirmy · Bread & Butter — The Newbeats')

    const tray = buildWindowsTrayMenuTemplate(makeState(), makeActions())
    expect(tray[0]).toEqual({ label: 'Now Playing', enabled: false })
    expect(tray[1]).toEqual({ label: 'Bread && Butter — The Newbeats', enabled: false })
  })

  it('builds Windows thumbar buttons synced to playback state', () => {
    const send = vi.fn()
    const icons = {
      previous: { id: 'prev' } as unknown as NativeImage,
      play: { id: 'play' } as unknown as NativeImage,
      pause: { id: 'pause' } as unknown as NativeImage,
      next: { id: 'next' } as unknown as NativeImage,
    }

    const playingButtons = buildWindowsThumbarButtons(makeSnapshot({ playing: true }), icons, send)
    expect(playingButtons.map((button) => button.tooltip)).toEqual(['Previous', 'Pause', 'Next'])
    expect(playingButtons[1]?.icon).toBe(icons.pause)
    expect(playingButtons.every((button) => button.flags?.length === 0)).toBe(true)
    playingButtons[2]?.click()
    expect(send).toHaveBeenCalledWith('next')

    const emptyButtons = buildWindowsThumbarButtons(makeSnapshot({ hasTrack: false, playing: false }), icons, send)
    expect(emptyButtons.map((button) => button.tooltip)).toEqual(['Previous', 'Play', 'Next'])
    expect(emptyButtons[1]?.icon).toBe(icons.play)
    expect(emptyButtons.every((button) => button.flags?.includes('disabled'))).toBe(true)
  })

  it('ignores live position ticks in menuSnapshotSignature so menus do not rebuild every second', () => {
    const a = menuSnapshotSignature(makeSnapshot({ positionMs: 1_000 }), false, false, { status: 'idle' })
    const b = menuSnapshotSignature(makeSnapshot({ positionMs: 45_000 }), false, false, { status: 'idle' })
    const c = menuSnapshotSignature(makeSnapshot({ playing: false }), false, false, { status: 'idle' })
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })
})
