import { visualizerScene } from '@squirmy/client-core'
import { useState, useSyncExternalStore } from 'react'

/** A display choice belongs to this browser, even when it is controlling another player. */
function useVisualizerPreference(setting: 'backdrop' | 'artwork' | 'scene') {
  const key = 'squirmy.visualizer.' + setting
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  })
  const save = (next: string | null) => {
    setValue(next)
    try {
      if (next === null) localStorage.removeItem(key)
      else localStorage.setItem(key, next)
    } catch {
      // The setting still works in a private window that refuses storage.
    }
  }
  return [value, save] as const
}

const SYNC_OFFSET_KEY = 'squirmy.visualizer.syncOffsetMs'
const syncListeners = new Set<() => void>()
let cachedSyncOffset: number | null = null

function readSyncOffset(): number {
  if (cachedSyncOffset !== null) return cachedSyncOffset
  try {
    const raw = Number(localStorage.getItem(SYNC_OFFSET_KEY))
    cachedSyncOffset = Number.isFinite(raw) ? Math.max(-250, Math.min(250, Math.round(raw))) : 0
  } catch {
    cachedSyncOffset = 0
  }
  return cachedSyncOffset
}

export function setVisualizerSyncOffset(offsetMs: number): void {
  const clamped = Math.max(-250, Math.min(250, Math.round(offsetMs)))
  cachedSyncOffset = clamped
  try {
    if (clamped === 0) localStorage.removeItem(SYNC_OFFSET_KEY)
    else localStorage.setItem(SYNC_OFFSET_KEY, String(clamped))
  } catch {
    // Private browsing still holds the trim in memory for this session.
  }
  for (const listener of syncListeners) listener()
}

function subscribeSyncOffset(listener: () => void) {
  syncListeners.add(listener)
  return () => { syncListeners.delete(listener) }
}

/** Optional per-device audio sync trim (-250..+250 ms) for Bluetooth speakers or HDMI AVRs. */
export function useVisualizerSyncOffset(): readonly [number, (offsetMs: number) => void] {
  const offset = useSyncExternalStore(subscribeSyncOffset, readSyncOffset, () => 0)
  return [offset, setVisualizerSyncOffset] as const
}

export type VisualizerDisplay = ReturnType<typeof useVisualizerDisplay>

export function useVisualizerDisplay(guest = false) {
  const [backdrop, saveBackdrop] = useVisualizerPreference('backdrop')
  const [art, saveArt] = useVisualizerPreference('artwork')
  const [scene, saveScene] = useVisualizerPreference('scene')
  const enabled = guest || !!backdrop
  // Only use the background's default until the listener explicitly chooses a layout.
  const artwork = art === 'corner' || art === 'center' || art === 'hidden'
    ? art
    : enabled && backdrop !== 'aura' ? 'hidden' : 'center'
  return { enabled, artwork, saveArt, scene: visualizerScene(scene), saveScene, toggle: () => saveBackdrop(enabled ? null : 'on') }
}
