import {
  DEFAULT_MILKDROP_CYCLE_SECONDS, MILKDROP_BLEND_SECONDS, milkdropPreset, nextMilkdropPreset,
  randomMilkdropPreset, visualizerMode, type VisualizerModeId,
} from '@squirmy/client-core'
import { useEffect, useEffectEvent, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { useMediaQuery } from '@/lib/use-media-query'

/** A display choice belongs to this browser, even when it is controlling another player. */
function useVisualizerPreference(setting: 'backdrop' | 'artwork' | 'mode' | 'milkdrop.preset' | 'milkdrop.autoCycle' | 'milkdrop.cycleSeconds') {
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

export const cycleIntervals = [15, 30, 60, 120]

function interval(value: number) {
  return cycleIntervals.includes(value) ? value : DEFAULT_MILKDROP_CYCLE_SECONDS
}

export type VisualizerDisplay = ReturnType<typeof useVisualizerDisplay>

export function useVisualizerDisplay(guest = false) {
  const [backdrop, saveBackdrop] = useVisualizerPreference('backdrop')
  const [art, saveArt] = useVisualizerPreference('artwork')
  const [savedMode, saveMode] = useVisualizerPreference('mode')
  const [preset, savePreset] = useVisualizerPreference('milkdrop.preset')
  const [auto, saveAuto] = useVisualizerPreference('milkdrop.autoCycle')
  const [seconds, saveSeconds] = useVisualizerPreference('milkdrop.cycleSeconds')
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const presetId = milkdropPreset(preset).id
  const autoCycle = auto !== 'false'
  const enabled = guest || !!backdrop
  // Only use the background's default until the listener explicitly chooses a layout.
  const artwork = art === 'corner' || art === 'center' || art === 'hidden'
    ? art
    : enabled && backdrop !== 'aura' ? 'hidden' : 'center'
  return {
    enabled, artwork, saveArt, toggle: () => saveBackdrop(enabled ? null : 'on'),
    mode: visualizerMode(savedMode).id,
    setMode(mode: VisualizerModeId) {
      saveMode(mode)
      if (!enabled) saveBackdrop('on')
    },
    presetId, autoCycle, cycleSeconds: interval(Number(seconds)), reducedMotion,
    blendSeconds: reducedMotion ? 0 : MILKDROP_BLEND_SECONDS,
    selectPreset: (id: string) => savePreset(milkdropPreset(id).id),
    nextPreset: () => savePreset(nextMilkdropPreset(presetId).id),
    prevPreset: () => savePreset(nextMilkdropPreset(presetId, -1).id),
    randomPreset: () => savePreset(randomMilkdropPreset(presetId).id),
    toggleAutoCycle: () => saveAuto(String(!autoCycle)),
    setCycleSeconds: (value: number) => saveSeconds(String(interval(value))),
  }
}

/** A manual selection gets its own full interval. Playback updates leave the timer alone. */
export function useMilkdropAutoCycle(display: VisualizerDisplay, playing: boolean) {
  const { enabled, mode, reducedMotion, autoCycle, presetId, cycleSeconds } = display
  const advance = useEffectEvent(display.randomPreset)
  useEffect(() => {
    if (!enabled || mode !== 'milkdrop' || reducedMotion || !autoCycle || !playing) return
    let timer: number | undefined
    const restart = () => {
      window.clearTimeout(timer)
      if (!document.hidden) timer = window.setTimeout(() => advance(), cycleSeconds * 1000)
    }
    restart()
    document.addEventListener('visibilitychange', restart)
    return () => {
      document.removeEventListener('visibilitychange', restart)
      window.clearTimeout(timer)
    }
  }, [enabled, mode, reducedMotion, autoCycle, playing, presetId, cycleSeconds])
}

/** Called after letterIsTaken. Consuming R here also reserves it from the shell's repeat action. */
export function handlePresetKey(event: KeyboardEvent, display: VisualizerDisplay) {
  if (!display.enabled || display.mode !== 'milkdrop') return
  const key = event.key.toLowerCase()
  const action = key === ']' || key === '.' ? display.nextPreset
    : key === '[' || key === ',' ? display.prevPreset
    : key === 'r' ? display.randomPreset : null
  if (!action) return
  event.preventDefault()
  if (!event.repeat) action()
}

/** Keep a single timeout across layout changes, including entering idle while a caption fades. */
export function usePresetCaption(display: VisualizerDisplay, idle: boolean, panel: boolean) {
  const id = display.enabled && display.mode === 'milkdrop' ? display.presetId : null
  const [previous, setPrevious] = useState(id)
  const [phase, setPhase] = useState<'visible' | 'fading' | 'hidden'>('visible')
  if (id !== previous) {
    setPrevious(id)
    setPhase('visible')
  }
  useEffect(() => {
    if (!id) return
    const fade = window.setTimeout(() => setPhase('fading'), 3000)
    const hide = window.setTimeout(() => setPhase('hidden'), 3500)
    return () => {
      window.clearTimeout(fade)
      window.clearTimeout(hide)
    }
  }, [id])
  return id && phase !== 'hidden'
    ? { preset: milkdropPreset(id), fading: phase === 'fading', inline: panel && !idle }
    : null
}
