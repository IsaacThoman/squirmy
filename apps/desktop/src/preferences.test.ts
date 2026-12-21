import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  userData: '',
  packaged: false,
  loginItemSettings: { openAtLogin: false, openAsHidden: false, wasOpenedAtLogin: false, wasOpenedAsHidden: false },
  setLoginItemSettings: vi.fn(),
  getLoginItemSettings: vi.fn(),
  removeAsDefaultProtocolClient: vi.fn(),
}))

vi.mock('electron', () => ({
  app: {
    get isPackaged() { return electron.packaged },
    getPath: () => electron.userData,
    setLoginItemSettings: electron.setLoginItemSettings,
    getLoginItemSettings: electron.getLoginItemSettings,
    removeAsDefaultProtocolClient: electron.removeAsDefaultProtocolClient,
  },
}))

import {
  cleanupWindowsSquirrelUninstall,
  getDesktopPreferences,
  isStartAtLoginSupported,
  loadMiniPlayerPosition,
  LOGIN_LAUNCH_ARG,
  saveMiniPlayerPosition,
  updateDesktopPreferences,
  wasLaunchedAtLogin,
  windowsSquirrelLoginItemArgs,
} from './preferences'

describe('preferences', () => {
  beforeEach(async () => {
    electron.userData = await mkdtemp(path.join(os.tmpdir(), 'squirmy-prefs-'))
    electron.packaged = false
    electron.setLoginItemSettings.mockReset()
    electron.getLoginItemSettings.mockReset()
    electron.removeAsDefaultProtocolClient.mockReset()
    electron.getLoginItemSettings.mockReturnValue({ wasOpenedAtLogin: false, wasOpenedAsHidden: false })
  })

  afterEach(async () => {
    await rm(electron.userData, { recursive: true, force: true })
  })

  it('defaults keepPlayingOnClose to true and startAtLogin to false', async () => {
    const prefs = await getDesktopPreferences()
    expect(prefs.keepPlayingOnClose).toBe(true)
    expect(prefs.startAtLogin).toBe(false)
    expect(prefs.startAtLoginSupported).toBe(isStartAtLoginSupported())
  })

  it('persists keepPlayingOnClose, startAtLogin, and miniPlayerPosition in preferences.json', async () => {
    await updateDesktopPreferences({ keepPlayingOnClose: false })
    await saveMiniPlayerPosition({ x: 420.4, y: 180.7 })

    const prefs = await getDesktopPreferences()
    expect(prefs.keepPlayingOnClose).toBe(false)
    await expect(loadMiniPlayerPosition()).resolves.toEqual({ x: 420, y: 181 })

    const raw = JSON.parse(await readFile(path.join(electron.userData, 'preferences.json'), 'utf8'))
    expect(raw.keepPlayingOnClose).toBe(false)
    expect(raw.miniPlayerPosition).toEqual({ x: 420, y: 181 })
  })

  it('applies OS login item settings and rolls back cleanly if OS rejects the change', async () => {
    if (!isStartAtLoginSupported()) return
    await updateDesktopPreferences({ startAtLogin: true })
    expect(electron.setLoginItemSettings).toHaveBeenCalledOnce()
    expect((await getDesktopPreferences()).startAtLogin).toBe(true)

    electron.setLoginItemSettings.mockImplementationOnce(() => {
      throw new Error('OS denied login item')
    })
    await expect(updateDesktopPreferences({ startAtLogin: false })).rejects.toThrow('OS denied login item')
    expect((await getDesktopPreferences()).startAtLogin).toBe(true)
  })

  it('detects OS login launches and serializes concurrent writes', async () => {
    if (process.platform === 'darwin') {
      electron.getLoginItemSettings.mockReturnValueOnce({ wasOpenedAtLogin: true, wasOpenedAsHidden: true })
      expect(wasLaunchedAtLogin([])).toBe(true)
      electron.getLoginItemSettings.mockReturnValueOnce({ wasOpenedAtLogin: false, wasOpenedAsHidden: false })
      expect(wasLaunchedAtLogin([])).toBe(false)
    } else if (process.platform === 'win32') {
      expect(wasLaunchedAtLogin(['Squirmy.exe', LOGIN_LAUNCH_ARG])).toBe(true)
      expect(wasLaunchedAtLogin(['Squirmy.exe'])).toBe(false)
    }

    await Promise.all([
      updateDesktopPreferences({ keepPlayingOnClose: false }),
      saveMiniPlayerPosition({ x: 300, y: 200 }),
    ])
    expect((await getDesktopPreferences()).keepPlayingOnClose).toBe(false)
    await expect(loadMiniPlayerPosition()).resolves.toEqual({ x: 300, y: 200 })
  })

  it('registers packaged Windows Squirrel Update.exe autostart and cleans up on uninstall', async () => {
    const execPath = '/app/app-1.0.0/Squirmy.exe'
    const expectedUpdateExe = path.resolve(path.dirname(execPath), '..', 'Update.exe')
    const exists = (file: string) => file === expectedUpdateExe

    await updateDesktopPreferences(
      { startAtLogin: true },
      { platform: 'win32', execPath, packaged: true, exists },
    )
    expect(electron.setLoginItemSettings).toHaveBeenCalledWith({
      openAtLogin: true,
      path: expectedUpdateExe,
      args: windowsSquirrelLoginItemArgs(execPath),
    })

    electron.setLoginItemSettings.mockClear()
    cleanupWindowsSquirrelUninstall(execPath, true, exists)
    expect(electron.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: false })
    expect(electron.setLoginItemSettings).toHaveBeenCalledWith({
      openAtLogin: false,
      path: expectedUpdateExe,
      args: windowsSquirrelLoginItemArgs(execPath),
    })
    expect(electron.removeAsDefaultProtocolClient).toHaveBeenCalledWith('squirmy')
  })
})
