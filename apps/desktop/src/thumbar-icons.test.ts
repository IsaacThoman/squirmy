import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  shouldUseDarkColors: true,
  createFromPath: vi.fn((file: string) => ({ kind: 'image', file, isEmpty: () => false })),
  createEmpty: vi.fn(() => ({ kind: 'empty', isEmpty: () => true })),
}))

vi.mock('electron', () => ({
  nativeImage: {
    createFromPath: electron.createFromPath,
    createEmpty: electron.createEmpty,
  },
  nativeTheme: {
    get shouldUseDarkColors() {
      return electron.shouldUseDarkColors
    },
  },
}))

import {
  detectWindowsTaskbarTheme,
  loadThumbarIcons,
  parseWindowsSystemUsesLightTheme,
  selectThumbarIconSize,
} from './thumbar-icons'

const REAL_THUMBAR_DIR = path.resolve(import.meta.dirname, '../assets/thumbar')

describe('thumbar-icons', () => {
  it('selects 16, 20, 24, or 32px icons according to display scale factor', () => {
    expect(selectThumbarIconSize(1)).toBe(16)
    expect(selectThumbarIconSize(1.25)).toBe(20)
    expect(selectThumbarIconSize(1.5)).toBe(24)
    expect(selectThumbarIconSize(1.75)).toBe(32)
    expect(selectThumbarIconSize(2)).toBe(32)
  })

  it('parses Windows SystemUsesLightTheme REG_DWORD registry output', () => {
    const lightOutput = [
      '',
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
      '    SystemUsesLightTheme    REG_DWORD    0x1',
      '',
    ].join('\r\n')
    expect(parseWindowsSystemUsesLightTheme(lightOutput)).toBe(true)

    const darkOutput = '    SystemUsesLightTheme    REG_DWORD    0x0\r\n'
    expect(parseWindowsSystemUsesLightTheme(darkOutput)).toBe(false)

    const paddedOutput = '    SystemUsesLightTheme    REG_DWORD    0x00000001\r\n'
    expect(parseWindowsSystemUsesLightTheme(paddedOutput)).toBe(true)

    expect(parseWindowsSystemUsesLightTheme('')).toBeNull()
    expect(parseWindowsSystemUsesLightTheme('AppsUseLightTheme    REG_DWORD    0x1')).toBeNull()
    expect(parseWindowsSystemUsesLightTheme('SystemUsesLightTheme    REG_SZ    invalid')).toBeNull()
  })

  it('detects Windows taskbar theme from registry and falls back cleanly on errors or non-Windows', async () => {
    await expect(detectWindowsTaskbarTheme({
      platform: 'win32',
      shouldUseDarkColors: true,
      runRegQuery: async () => '    SystemUsesLightTheme    REG_DWORD    0x1\r\n',
    })).resolves.toBe('light')

    await expect(detectWindowsTaskbarTheme({
      platform: 'win32',
      shouldUseDarkColors: false,
      runRegQuery: async () => '    SystemUsesLightTheme    REG_DWORD    0x0\r\n',
    })).resolves.toBe('dark')

    await expect(detectWindowsTaskbarTheme({
      platform: 'win32',
      shouldUseDarkColors: false,
      runRegQuery: async () => { throw new Error('reg unavailable') },
    })).resolves.toBe('light')

    await expect(detectWindowsTaskbarTheme({
      platform: 'win32',
      shouldUseDarkColors: true,
      runRegQuery: async () => 'unexpected output',
    })).resolves.toBe('dark')

    const neverCalled = vi.fn(async () => '')
    await expect(detectWindowsTaskbarTheme({
      platform: 'darwin',
      shouldUseDarkColors: true,
      runRegQuery: neverCalled,
    })).resolves.toBe('dark')
    expect(neverCalled).not.toHaveBeenCalled()
  })

  it('loads real light and dark PNG assets from assets/thumbar/{light,dark} at all DPI sizes', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const [scaleFactor, size] of [[1, 16], [1.25, 20], [1.5, 24], [2, 32]] as const) {
        electron.createFromPath.mockClear()
        electron.createEmpty.mockClear()
        const icons = loadThumbarIcons(REAL_THUMBAR_DIR, scaleFactor, theme)
        expect(electron.createEmpty).not.toHaveBeenCalled()
        expect(icons.previous.isEmpty()).toBe(false)
        expect(icons.play.isEmpty()).toBe(false)
        expect(icons.pause.isEmpty()).toBe(false)
        expect(icons.next.isEmpty()).toBe(false)
        expect(electron.createFromPath.mock.calls.map(([file]) => file)).toEqual([
          path.join(REAL_THUMBAR_DIR, theme, `previous-${size}.png`),
          path.join(REAL_THUMBAR_DIR, theme, `play-${size}.png`),
          path.join(REAL_THUMBAR_DIR, theme, `pause-${size}.png`),
          path.join(REAL_THUMBAR_DIR, theme, `next-${size}.png`),
        ])
      }
    }
  })
})
