import { DEFAULT_VISUALIZER_MODE, isVisualizerMode, type VisualizerModeId } from '@squirmy/visualizers'
import { useSyncExternalStore } from 'react'

export type VisualizerQuality = 'auto' | 'high' | 'low'

export type VisualizerSettings = {
  /** Active full-screen visualizer mode. */
  mode: VisualizerModeId
  /** Replaces Now Playing's turning cover backdrop with the reactive Liquid Aura shader. */
  ambientBackdrop: boolean
  /** Overlays synced lyrics over the full-screen visualizer when the song has them. */
  showLyrics: boolean
  /** GPU render resolution & frame rate preset. */
  quality: VisualizerQuality
  /** Renders a compact live oscilloscope strip inside the pop-out PiP player window. */
  popOutScope: boolean
}

export const VISUALIZER_STORAGE_KEY = 'squirmy.visualizer'

const DEFAULTS: VisualizerSettings = {
  mode: DEFAULT_VISUALIZER_MODE,
  ambientBackdrop: false,
  showLyrics: true,
  quality: 'auto',
  popOutScope: true,
}

let current: VisualizerSettings = DEFAULTS
let started = false
const listeners = new Set<() => void>()

function isQuality(value: unknown): value is VisualizerQuality {
  return value === 'auto' || value === 'high' || value === 'low'
}

function read(): VisualizerSettings {
  try {
    const raw = localStorage.getItem(VISUALIZER_STORAGE_KEY)
    if (!raw) return DEFAULTS
    const stored = JSON.parse(raw) as Partial<Record<keyof VisualizerSettings, unknown>> | null
    if (!stored || typeof stored !== 'object') return DEFAULTS
    return {
      mode: isVisualizerMode(stored.mode) ? stored.mode : DEFAULTS.mode,
      ambientBackdrop: typeof stored.ambientBackdrop === 'boolean' ? stored.ambientBackdrop : DEFAULTS.ambientBackdrop,
      showLyrics: typeof stored.showLyrics === 'boolean' ? stored.showLyrics : DEFAULTS.showLyrics,
      quality: isQuality(stored.quality) ? stored.quality : DEFAULTS.quality,
      popOutScope: typeof stored.popOutScope === 'boolean' ? stored.popOutScope : DEFAULTS.popOutScope,
    }
  } catch {
    return DEFAULTS
  }
}

function start(): void {
  if (started) return
  started = true
  current = read()
  if (typeof window === 'undefined') return
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== VISUALIZER_STORAGE_KEY) return
    current = read()
    for (const listener of listeners) listener()
  })
}

export function getVisualizerSettings(): VisualizerSettings {
  start()
  return current
}

export function setVisualizerSettings(patch: Partial<VisualizerSettings>): void {
  start()
  current = { ...current, ...patch }
  try {
    localStorage.setItem(VISUALIZER_STORAGE_KEY, JSON.stringify(current))
  } catch {
    // Without storage the choice lasts until the page is closed.
  }
  for (const listener of listeners) listener()
}

export function subscribeVisualizerSettings(listener: () => void): () => void {
  start()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Reads stored settings again, as a fresh page load would (tests). */
export function reloadVisualizerSettings(): void {
  current = read()
  for (const listener of listeners) listener()
}

export function useVisualizerSettings(): VisualizerSettings {
  return useSyncExternalStore(subscribeVisualizerSettings, getVisualizerSettings, () => DEFAULTS)
}
