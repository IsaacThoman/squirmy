import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { app, BrowserWindow, screen, type Rectangle } from 'electron'
import { serializeByFile, writeFileAtomic } from './atomic-file'

export interface WindowState {
  width: number
  height: number
  x?: number
  y?: number
  maximized?: boolean
}

export interface WindowPosition {
  x: number
  y: number
}

export interface DisplayWorkArea {
  workArea: Rectangle
}

export const DEFAULT_WINDOW_WIDTH = 1200
export const DEFAULT_WINDOW_HEIGHT = 800
export const MIN_WINDOW_WIDTH = 640
export const MIN_WINDOW_HEIGHT = 540

export const MINI_PLAYER_WIDTH = 320
export const MINI_PLAYER_HEIGHT = 390
export const MINI_PLAYER_MARGIN = 24

const DEFAULT_STATE: WindowState = { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT }

function statePath(): string {
  return path.join(app.getPath('userData'), 'window-state.json')
}

function intersectionArea(a: Rectangle, b: Rectangle): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return xOverlap * yOverlap
}

function pickDisplay(rect: Rectangle | null, displays: readonly DisplayWorkArea[]): Rectangle | null {
  if (displays.length === 0) return null
  if (!rect) return displays[0]!.workArea
  let best = displays[0]!.workArea
  let bestArea = 0
  for (const { workArea } of displays) {
    const area = intersectionArea(rect, workArea)
    if (area > bestArea) {
      bestArea = area
      best = workArea
    }
  }
  return best
}

function clampToWorkArea(state: WindowState, displays: readonly DisplayWorkArea[]): WindowState {
  const hasCoords = typeof state.x === 'number' && Number.isFinite(state.x)
    && typeof state.y === 'number' && Number.isFinite(state.y)
  const rect = hasCoords
    ? { x: state.x!, y: state.y!, width: state.width, height: state.height }
    : null
  const workArea = pickDisplay(rect, displays)
  if (!workArea) return { ...state }

  const minWidth = Math.min(MIN_WINDOW_WIDTH, workArea.width)
  const minHeight = Math.min(MIN_WINDOW_HEIGHT, workArea.height)
  const width = Math.min(Math.max(Math.round(state.width), minWidth), workArea.width)
  const height = Math.min(Math.max(Math.round(state.height), minHeight), workArea.height)

  if (!hasCoords) {
    return {
      width,
      height,
      ...(state.maximized ? { maximized: true } : {}),
    }
  }

  // Keep the window within the display workArea with its top drag band accessible.
  const maxX = Math.max(workArea.x, workArea.x + workArea.width - width)
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - height)
  const x = Math.min(Math.max(Math.round(state.x!), workArea.x), maxX)
  const y = Math.min(Math.max(Math.round(state.y!), workArea.y), maxY)
  return {
    width,
    height,
    x,
    y,
    ...(state.maximized ? { maximized: true } : {}),
  }
}

export function clampWindowState(
  state: WindowState,
  displays: readonly DisplayWorkArea[] = screen.getAllDisplays(),
): WindowState {
  return clampToWorkArea(state, displays)
}

export function resolveMiniPlayerPosition(
  saved: WindowPosition | null | undefined,
  mainBounds: Rectangle | null | undefined,
  displays: readonly DisplayWorkArea[] = screen.getAllDisplays(),
): WindowPosition {
  const mainWorkArea = pickDisplay(mainBounds ?? null, displays)
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const savedRect: Rectangle = {
      x: saved.x,
      y: saved.y,
      width: MINI_PLAYER_WIDTH,
      height: MINI_PLAYER_HEIGHT,
    }
    const matching = displays.find(({ workArea }) => intersectionArea(savedRect, workArea) > 0)?.workArea
    const workArea = matching ?? mainWorkArea
    if (!workArea) return { x: Math.round(saved.x), y: Math.round(saved.y) }
    const maxX = Math.max(workArea.x, workArea.x + workArea.width - MINI_PLAYER_WIDTH)
    const maxY = Math.max(workArea.y, workArea.y + workArea.height - MINI_PLAYER_HEIGHT)
    return {
      x: Math.min(Math.max(Math.round(saved.x), workArea.x), maxX),
      y: Math.min(Math.max(Math.round(saved.y), workArea.y), maxY),
    }
  }

  if (!mainWorkArea) return { x: MINI_PLAYER_MARGIN, y: MINI_PLAYER_MARGIN }
  const x = Math.max(mainWorkArea.x, mainWorkArea.x + mainWorkArea.width - MINI_PLAYER_WIDTH - MINI_PLAYER_MARGIN)
  const y = Math.max(mainWorkArea.y, mainWorkArea.y + mainWorkArea.height - MINI_PLAYER_HEIGHT - MINI_PLAYER_MARGIN)
  return { x, y }
}

export async function loadWindowState(): Promise<WindowState> {
  const displays = screen.getAllDisplays()
  try {
    const parsed = JSON.parse(await readFile(statePath(), 'utf8')) as Partial<WindowState>
    if (
      typeof parsed.width !== 'number'
      || !Number.isFinite(parsed.width)
      || typeof parsed.height !== 'number'
      || !Number.isFinite(parsed.height)
      || parsed.width < MIN_WINDOW_WIDTH
      || parsed.height < MIN_WINDOW_HEIGHT
    ) {
      return clampToWorkArea(DEFAULT_STATE, displays)
    }
    return clampToWorkArea({
      width: parsed.width,
      height: parsed.height,
      ...(typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? { x: parsed.x } : {}),
      ...(typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? { y: parsed.y } : {}),
      ...(parsed.maximized === true ? { maximized: true } : {}),
    }, displays)
  } catch {
    return clampToWorkArea(DEFAULT_STATE, displays)
  }
}

export async function saveWindowState(window: BrowserWindow): Promise<void> {
  if (window.isDestroyed()) return
  const maximized = window.isMaximized()
  const minimized = window.isMinimized()
  const bounds = maximized || minimized ? window.getNormalBounds() : window.getBounds()
  const file = statePath()
  await serializeByFile(file, () => (
    writeFileAtomic(file, `${JSON.stringify({ ...bounds, maximized })}\n`, 0o600)
  )).catch(() => undefined)
}
