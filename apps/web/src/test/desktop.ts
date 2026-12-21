import { vi } from 'vitest'
import type {
  DesktopCommand, DesktopDiscoverySnapshot, DesktopOperatingSystem, DesktopPlaybackSnapshot,
  DesktopPreferences, DesktopSavedServer, DesktopThemeSync, DesktopUpdateState, SquirmyDesktopApi,
} from '@/lib/desktop'

function channel<T>() {
  const listeners = new Set<(event: T) => void>()
  return {
    subscribe: (listener: (event: T) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    send: (event: T) => listeners.forEach(listener => listener(event)),
  }
}

export const saved: DesktopSavedServer = {
  name: 'Kitchen', baseUrl: 'https://home.test/music', id: 'squirmy:https://home.test/music', kind: 'squirmy',
  lastUsedAt: '2026-01-01T00:00:00.000Z', username: 'alex',
}

export const song: DesktopPlaybackSnapshot = {
  signedIn: true, hasTrack: true, playing: true, loading: false, waiting: false, title: 'Daylight', artist: 'Amber',
  album: 'Outside', artworkUrl: 'https://home.test/art', liked: false, canLike: true, shuffle: false, repeat: 'off',
  muted: false, volume: 1, positionMs: 10000, durationMs: 180000, positionAt: Date.now(), playbackRate: 1,
  statusMessage: null, statusDetail: null, statusTone: null, playingLocally: true, remoteDeviceName: null,
  sidebarOpen: true, nowPlayingOpen: false, queueOpen: false, lyricsOpen: false,
}

export function installBridge(os: DesktopOperatingSystem = 'win32', windowRole: 'main' | 'mini' = 'main') {
  const discovery = channel<DesktopDiscoverySnapshot>()
  const fullscreen = channel<boolean>()
  const maximized = channel<boolean>()
  const mini = channel<boolean>()
  const command = channel<DesktopCommand>()
  const protocol = channel<string>()
  const seek = channel<number>()
  const playback = channel<DesktopPlaybackSnapshot>()
  const appearance = channel<DesktopThemeSync>()
  const update = channel<DesktopUpdateState>()
  const prefs: DesktopPreferences = { keepPlayingOnClose: true, startAtLogin: false, startAtLoginSupported: true }
  const done = () => vi.fn(async () => {})
  const bridge: SquirmyDesktopApi = {
    platform: 'desktop', os, windowRole,
    appInfo: async () => ({ name: 'Squirmy', version: '2.1.3', packaged: true, updatesSupported: true }),
    session: {
      getActiveServerUrl: vi.fn(async () => null), setActiveServerUrl: done(), load: vi.fn(async () => null),
      loadAll: async () => [], store: done(), clear: done(),
    },
    servers: {
      list: vi.fn(async () => [saved]), save: vi.fn(async () => [saved]), remove: vi.fn(async () => []),
      probe: vi.fn(async () => ({ ok: true as const, version: '1.2', serverName: saved.name, baseUrl: saved.baseUrl, needsSetup: false })),
      resolveTransportUrl: vi.fn(async url => url),
      startDiscovery: vi.fn(async () => ({ servers: [], permissionDenied: false, searching: true })),
      refreshDiscovery: vi.fn(async () => ({ servers: [], permissionDenied: false, searching: false })),
      onDiscoveryChanged: discovery.subscribe, stopDiscovery: done(),
    },
    playback: { getSnapshot: vi.fn(async () => null), publishState: vi.fn(), sendAction: vi.fn(), seek: vi.fn(), onSeek: seek.subscribe, onSnapshotChanged: playback.subscribe },
    appearance: { get: async () => null, publish: vi.fn(), onChanged: appearance.subscribe },
    miniPlayer: { isOpen: async () => false, open: async () => true, close: done(), toggle: vi.fn(async () => true), onOpenChanged: mini.subscribe, setSuppressedForLeanBack: done() },
    windowControls: {
      isMaximized: vi.fn(async () => false), isFullscreen: async () => false,
      onMaximizedChanged: maximized.subscribe, onFullscreenChanged: fullscreen.subscribe,
      minimize: done(), toggleMaximize: vi.fn(async () => true), close: done(), showMain: done(),
      setFullscreen: vi.fn(async value => value), showAppMenu: done(),
    },
    preferences: { get: async () => prefs, update: vi.fn(async patch => ({ ...prefs, ...patch })) },
    updater: { check: done(), restartAndInstall: done(), getState: async () => ({ status: 'idle' }), onStateChanged: update.subscribe },
    onCommand: command.subscribe, takePendingProtocolUrls: vi.fn(async () => []), onProtocolUrl: protocol.subscribe, openExternal: done(),
  }
  window.squirmyDesktop = bridge
  return { bridge, discovery, fullscreen, maximized, mini, command, protocol, playback, seek, appearance, update }
}
