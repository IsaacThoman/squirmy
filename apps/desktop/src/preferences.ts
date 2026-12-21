import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { serializeByFile, writeFileAtomic } from './atomic-file'
import type { DesktopPreferences } from './globals'
import type { WindowPosition } from './window-state'

interface PersistedPreferences {
  version: 1
  keepPlayingOnClose: boolean
  startAtLogin: boolean
  miniPlayerPosition?: WindowPosition
}

const DEFAULT_PERSISTED: PersistedPreferences = {
  version: 1,
  keepPlayingOnClose: true,
  startAtLogin: false,
}

export const LOGIN_LAUNCH_ARG = '--login-launch'

function preferencesPath(): string {
  return path.join(app.getPath('userData'), 'preferences.json')
}

export function isStartAtLoginSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin' || platform === 'win32'
}

export function windowsSquirrelUpdateExe(
  execPath: string = process.execPath,
  packaged: boolean = app.isPackaged,
  exists: (file: string) => boolean = existsSync,
): string | null {
  if (!packaged) return null
  const updateExe = path.resolve(path.dirname(execPath), '..', 'Update.exe')
  return exists(updateExe) ? updateExe : null
}

export function windowsSquirrelLoginItemArgs(execPath: string = process.execPath): string[] {
  return ['--processStart', path.basename(execPath), '--process-start-args', LOGIN_LAUNCH_ARG]
}

async function readPersisted(): Promise<PersistedPreferences> {
  try {
    const raw = JSON.parse(await readFile(preferencesPath(), 'utf8')) as Partial<PersistedPreferences>
    const mini = raw.miniPlayerPosition
    const validMini = mini
      && typeof mini.x === 'number' && Number.isFinite(mini.x)
      && typeof mini.y === 'number' && Number.isFinite(mini.y)
      ? { x: Math.round(mini.x), y: Math.round(mini.y) }
      : undefined
    return {
      version: 1,
      keepPlayingOnClose: typeof raw.keepPlayingOnClose === 'boolean'
        ? raw.keepPlayingOnClose
        : DEFAULT_PERSISTED.keepPlayingOnClose,
      startAtLogin: typeof raw.startAtLogin === 'boolean'
        ? raw.startAtLogin
        : DEFAULT_PERSISTED.startAtLogin,
      ...(validMini ? { miniPlayerPosition: validMini } : {}),
    }
  } catch {
    return { ...DEFAULT_PERSISTED }
  }
}

async function writePersisted(next: PersistedPreferences): Promise<void> {
  await writeFileAtomic(preferencesPath(), `${JSON.stringify(next, null, 2)}\n`, 0o600)
}

function applyLoginItem(
  startAtLogin: boolean,
  keepPlayingOnClose: boolean,
  platform: NodeJS.Platform = process.platform,
  execPath: string = process.execPath,
  packaged: boolean = app.isPackaged,
  exists: (file: string) => boolean = existsSync,
): void {
  if (!isStartAtLoginSupported(platform)) return
  if (platform === 'darwin') {
    app.setLoginItemSettings({
      openAtLogin: startAtLogin,
      openAsHidden: startAtLogin && keepPlayingOnClose,
    })
    return
  }
  if (platform === 'win32') {
    const updateExe = windowsSquirrelUpdateExe(execPath, packaged, exists)
    if (updateExe) {
      app.setLoginItemSettings({
        openAtLogin: startAtLogin,
        path: updateExe,
        args: windowsSquirrelLoginItemArgs(execPath),
      })
      return
    }
    app.setLoginItemSettings({
      openAtLogin: startAtLogin,
      args: startAtLogin ? [LOGIN_LAUNCH_ARG] : [],
    })
  }
}

/** Removes Start-at-login registry entries and squirmy:// registration during Windows Squirrel uninstall. */
export function cleanupWindowsSquirrelUninstall(
  execPath: string = process.execPath,
  packaged: boolean = app.isPackaged,
  exists: (file: string) => boolean = existsSync,
): void {
  try {
    app.setLoginItemSettings({ openAtLogin: false })
  } catch {
    // Best-effort cleanup during uninstall.
  }
  const updateExe = windowsSquirrelUpdateExe(execPath, packaged, exists)
  if (updateExe) {
    try {
      app.setLoginItemSettings({
        openAtLogin: false,
        path: updateExe,
        args: windowsSquirrelLoginItemArgs(execPath),
      })
    } catch {
      // Best-effort cleanup during uninstall.
    }
  }
  try {
    app.removeAsDefaultProtocolClient('squirmy')
  } catch {
    // Best-effort cleanup during uninstall.
  }
}

export function wasLaunchedAtLogin(
  argv: readonly string[] = process.argv,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'darwin') {
    try {
      const settings = app.getLoginItemSettings()
      return Boolean(settings.wasOpenedAtLogin || settings.wasOpenedAsHidden)
    } catch {
      return false
    }
  }
  if (platform === 'win32') {
    return argv.includes(LOGIN_LAUNCH_ARG)
  }
  return false
}

export async function getDesktopPreferences(): Promise<DesktopPreferences> {
  const stored = await readPersisted()
  return {
    keepPlayingOnClose: stored.keepPlayingOnClose,
    startAtLogin: stored.startAtLogin,
    startAtLoginSupported: isStartAtLoginSupported(),
  }
}

export async function updateDesktopPreferences(
  patch: Partial<Pick<DesktopPreferences, 'keepPlayingOnClose' | 'startAtLogin'>>,
  options?: {
    platform?: NodeJS.Platform
    execPath?: string
    packaged?: boolean
    exists?: (file: string) => boolean
  },
): Promise<DesktopPreferences> {
  const platform = options?.platform ?? process.platform
  const execPath = options?.execPath ?? process.execPath
  const packaged = options?.packaged ?? app.isPackaged
  const exists = options?.exists ?? existsSync

  return serializeByFile(preferencesPath(), async () => {
    const previous = await readPersisted()
    const next: PersistedPreferences = {
      ...previous,
      ...(typeof patch.keepPlayingOnClose === 'boolean' ? { keepPlayingOnClose: patch.keepPlayingOnClose } : {}),
      ...(typeof patch.startAtLogin === 'boolean' ? { startAtLogin: patch.startAtLogin } : {}),
    }

    const loginItemChanged =
      next.startAtLogin !== previous.startAtLogin
      || (next.startAtLogin && next.keepPlayingOnClose !== previous.keepPlayingOnClose)

    if (loginItemChanged) {
      if (!isStartAtLoginSupported(platform)) {
        throw new Error('Start at login is not supported on this operating system.')
      }
      try {
        applyLoginItem(next.startAtLogin, next.keepPlayingOnClose, platform, execPath, packaged, exists)
      } catch (error) {
        throw new Error(
          error instanceof Error && error.message
            ? error.message
            : 'The operating system rejected the Start at login change.',
          { cause: error },
        )
      }
    }

    try {
      await writePersisted(next)
    } catch (error) {
      if (loginItemChanged) {
        try {
          applyLoginItem(previous.startAtLogin, previous.keepPlayingOnClose, platform, execPath, packaged, exists)
        } catch {
          // Best-effort rollback if disk persistence fails after OS login item changed.
        }
      }
      throw error
    }

    return {
      keepPlayingOnClose: next.keepPlayingOnClose,
      startAtLogin: next.startAtLogin,
      startAtLoginSupported: isStartAtLoginSupported(platform),
    }
  })
}

export async function loadMiniPlayerPosition(): Promise<WindowPosition | null> {
  const stored = await readPersisted()
  return stored.miniPlayerPosition ?? null
}

export async function saveMiniPlayerPosition(position: WindowPosition): Promise<void> {
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return
  await serializeByFile(preferencesPath(), async () => {
    const current = await readPersisted()
    await writePersisted({
      ...current,
      miniPlayerPosition: {
        x: Math.round(position.x),
        y: Math.round(position.y),
      },
    })
  }).catch(() => undefined)
}
