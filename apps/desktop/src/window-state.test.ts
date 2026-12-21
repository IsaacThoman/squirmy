import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow, Rectangle } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  userData: '',
  displays: [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }] as { workArea: Rectangle }[],
}))

vi.mock('electron', () => ({
  app: { getPath: () => electron.userData },
  screen: { getAllDisplays: () => electron.displays },
}))

import {
  clampWindowState,
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  loadWindowState,
  MINI_PLAYER_HEIGHT,
  MINI_PLAYER_MARGIN,
  MINI_PLAYER_WIDTH,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  resolveMiniPlayerPosition,
  saveWindowState,
} from './window-state'

describe('window-state', () => {
  beforeEach(async () => {
    electron.userData = await mkdtemp(path.join(os.tmpdir(), 'squirmy-window-'))
    electron.displays = [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }]
  })

  afterEach(async () => {
    await rm(electron.userData, { recursive: true, force: true })
  })

  it('defaults to 1200x800 and clamps to smaller displays', async () => {
    await expect(loadWindowState()).resolves.toEqual({
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
    })

    electron.displays = [{ workArea: { x: 0, y: 0, width: 1024, height: 700 } }]
    await expect(loadWindowState()).resolves.toEqual({ width: 1024, height: 700 })
  })

  it('restores saved normal bounds and maximized state, clamping off-screen windows', async () => {
    const file = path.join(electron.userData, 'window-state.json')
    await writeFile(file, JSON.stringify({ width: 1000, height: 700, x: 2000, y: -120, maximized: true }))
    await expect(loadWindowState()).resolves.toEqual({
      width: 1000,
      height: 700,
      x: 440,
      y: 0,
      maximized: true,
    })
  })

  it('falls back to default size when saved bounds are below minimum 640x540', async () => {
    const file = path.join(electron.userData, 'window-state.json')
    await writeFile(file, JSON.stringify({ width: MIN_WINDOW_WIDTH - 10, height: MIN_WINDOW_HEIGHT }))
    await expect(loadWindowState()).resolves.toEqual({
      width: DEFAULT_WINDOW_WIDTH,
      height: DEFAULT_WINDOW_HEIGHT,
    })
  })

  it('saves normal bounds when maximized or minimized', async () => {
    const maximizedWindow = {
      isDestroyed: () => false,
      isMaximized: () => true,
      isMinimized: () => false,
      getNormalBounds: () => ({ x: 50, y: 60, width: 1100, height: 760 }),
      getBounds: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
    } as unknown as BrowserWindow

    await saveWindowState(maximizedWindow)
    const savedMax = JSON.parse(await readFile(path.join(electron.userData, 'window-state.json'), 'utf8'))
    expect(savedMax).toEqual({ x: 50, y: 60, width: 1100, height: 760, maximized: true })

    const minimizedWindow = {
      isDestroyed: () => false,
      isMaximized: () => false,
      isMinimized: () => true,
      getNormalBounds: () => ({ x: 100, y: 120, width: 1000, height: 700 }),
      getBounds: () => ({ x: -32000, y: -32000, width: 160, height: 28 }),
    } as unknown as BrowserWindow

    await saveWindowState(minimizedWindow)
    const savedMin = JSON.parse(await readFile(path.join(electron.userData, 'window-state.json'), 'utf8'))
    expect(savedMin).toEqual({ x: 100, y: 120, width: 1000, height: 700, maximized: false })
  })

  it('places mini player 24px from bottom-right of main display by default and clamps saved positions', () => {
    const displays = [
      { workArea: { x: 0, y: 25, width: 1440, height: 875 } },
      { workArea: { x: 1440, y: 0, width: 1920, height: 1080 } },
    ]
    const mainOnSecond: Rectangle = { x: 1500, y: 100, width: 1200, height: 800 }
    expect(resolveMiniPlayerPosition(null, mainOnSecond, displays)).toEqual({
      x: 1440 + 1920 - MINI_PLAYER_WIDTH - MINI_PLAYER_MARGIN,
      y: 1080 - MINI_PLAYER_HEIGHT - MINI_PLAYER_MARGIN,
    })

    // Unplugged second monitor: saved position clamps back onto primary display.
    expect(resolveMiniPlayerPosition({ x: 2900, y: 600 }, null, [displays[0]!])).toEqual({
      x: 1440 - MINI_PLAYER_WIDTH,
      y: 25 + 875 - MINI_PLAYER_HEIGHT,
    })
  })

  it('clamps explicit bounds keeping top edge accessible', () => {
    const clamped = clampWindowState(
      { x: 100, y: -40, width: 800, height: 600 },
      [{ workArea: { x: 0, y: 25, width: 1440, height: 875 } }],
    )
    expect(clamped.y).toBe(25)
  })
})
