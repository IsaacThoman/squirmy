import type { SquirmyDesktopApi as WebSquirmyDesktopApi } from '../../web/src/lib/desktop'

export type {
  DesktopCommand,
  DesktopDiscoveredServer,
  DesktopDiscoverySnapshot,
  DesktopOperatingSystem,
  DesktopPlaybackSnapshot,
  DesktopPreferences,
  DesktopProbeResult,
  DesktopSavedServer,
  DesktopServerKind,
  DesktopStoredSession,
  DesktopThemeSync,
  DesktopUpdateState,
  DesktopWindowRole,
} from '../../web/src/lib/desktop'

export type DesktopBridge = Omit<WebSquirmyDesktopApi, 'playback'> & {
  playback: WebSquirmyDesktopApi['playback'] & {
    seek: (positionMs: number) => void
    onSeek: (listener: (positionMs: number) => void) => () => void
  }
  takePendingProtocolUrls: () => Promise<string[]>
}

export type SquirmyDesktopApi = DesktopBridge

declare global {
  const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined
  const MAIN_WINDOW_VITE_NAME: string
}
