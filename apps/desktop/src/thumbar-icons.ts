import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { nativeImage, nativeTheme, type NativeImage } from 'electron'

const execFileAsync = promisify(execFile)

const WINDOWS_PERSONALIZE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
const SYSTEM_USES_LIGHT_THEME_VALUE = 'SystemUsesLightTheme'

export type ThumbarIconKind = 'previous' | 'play' | 'pause' | 'next'
export type ThumbarIconSize = 16 | 20 | 24 | 32
export type ThumbarIconTheme = 'light' | 'dark'

export interface ThumbarIconSet {
  previous: NativeImage
  play: NativeImage
  pause: NativeImage
  next: NativeImage
}

export function selectThumbarIconSize(scaleFactor: number): ThumbarIconSize {
  if (scaleFactor <= 1.0) return 16
  if (scaleFactor <= 1.25) return 20
  if (scaleFactor <= 1.5) return 24
  return 32
}

export function thumbarIconDirectory(
  isPackaged: boolean,
  appPath: string,
  resourcesPath: string,
): string {
  return isPackaged
    ? path.join(resourcesPath, 'thumbar')
    : path.join(appPath, 'assets', 'thumbar')
}

export function trayIconPath(
  isPackaged: boolean,
  appPath: string,
  resourcesPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const filename = platform === 'win32' ? 'tray-icon.ico' : 'tray-icon.png'
  return isPackaged
    ? path.join(resourcesPath, filename)
    : path.join(appPath, 'assets', filename)
}

/** Parses `reg query` output for Windows `SystemUsesLightTheme` (`0x1` = light taskbar, `0x0` = dark). */
export function parseWindowsSystemUsesLightTheme(regOutput: string): boolean | null {
  const match = /\bSystemUsesLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)\b/i.exec(regOutput)
  if (!match) return null
  const value = Number.parseInt(match[1]!, 16)
  if (!Number.isFinite(value)) return null
  return value !== 0
}

/**
 * Detects whether the Windows taskbar itself uses light or dark chrome, independent of the app's
 * own theme (Windows 11 Custom mode can pair a light taskbar with dark apps or vice versa).
 */
export async function detectWindowsTaskbarTheme(options?: {
  platform?: NodeJS.Platform
  runRegQuery?: () => Promise<string>
  shouldUseDarkColors?: boolean
}): Promise<ThumbarIconTheme> {
  const fallback: ThumbarIconTheme = (options?.shouldUseDarkColors ?? nativeTheme.shouldUseDarkColors)
    ? 'dark'
    : 'light'
  const platform = options?.platform ?? process.platform
  if (platform !== 'win32') return fallback

  try {
    const stdout = options?.runRegQuery
      ? await options.runRegQuery()
      : (await execFileAsync(
          'reg',
          ['query', WINDOWS_PERSONALIZE_KEY, '/v', SYSTEM_USES_LIGHT_THEME_VALUE],
          { windowsHide: true, timeout: 2_000 },
        )).stdout
    const usesLight = parseWindowsSystemUsesLightTheme(stdout)
    if (usesLight === null) return fallback
    return usesLight ? 'light' : 'dark'
  } catch {
    return fallback
  }
}

export function loadThumbarIcons(
  directory: string,
  scaleFactor = 1,
  theme: ThumbarIconTheme = 'dark',
): ThumbarIconSet {
  const size = selectThumbarIconSize(scaleFactor)
  const load = (kind: ThumbarIconKind): NativeImage => {
    const file = path.join(directory, theme, `${kind}-${size}.png`)
    if (!existsSync(file)) return nativeImage.createEmpty()
    return nativeImage.createFromPath(file)
  }
  return {
    previous: load('previous'),
    play: load('play'),
    pause: load('pause'),
    next: load('next'),
  }
}
