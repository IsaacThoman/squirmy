import {
  cycleMilkdropPreset, DEFAULT_MILKDROP_CYCLE_SECONDS, likedMilkdropPresets, MILKDROP_BLEND_SECONDS,
  milkdropCycleSource, milkdropPreset, milkdropPresetPool, nextMilkdropPreset, randomMilkdropPreset,
  toggleLikedMilkdropPreset, visualizerMode, type MilkdropCycleSource, type VisualizerModeId,
} from '@squirmy/client-core'
import type { UserSettings } from '@squirmy/contracts'
import { queryKeys } from '@squirmy/contracts/runtime'
import { QueryClient, QueryClientContext, useMutation, useQuery } from '@tanstack/react-query'
import { useContext, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { ServicesContext } from '@/api/services'
import { useMediaQuery } from '@/lib/use-media-query'

type PreferenceSetting =
  | 'backdrop'
  | 'artwork'
  | 'guestCode'
  | 'mode'
  | 'milkdrop.preset'
  | 'milkdrop.autoCycle'
  | 'milkdrop.cycleSeconds'
  | 'milkdrop.cycleSource'
  | 'milkdrop.randomize'
  | 'milkdrop.liked'

/** A display choice belongs to this browser, even when it is controlling another player. */
export function useVisualizerPreference(setting: PreferenceSetting) {
  const key = 'squirmy.visualizer.' + setting
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  })
  const save = (next: string | null | ((prev: string | null) => string | null)) => {
    setValue(prev => {
      const resolved = typeof next === 'function' ? next(prev) : next
      try {
        if (resolved === null) localStorage.removeItem(key)
        else localStorage.setItem(key, resolved)
      } catch {
        // The setting still works in a private window that refuses storage.
      }
      return resolved
    })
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

function parseLocalLiked(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

const likedMutationKey = ['settings', 'likedMilkdropPresets'] as const
const emptyIds: readonly string[] = []

/** Syncs liked MilkDrop presets through UserSettings when signed in, falling back to browser storage for guests. */
function useLikedMilkdropPresets(guest: boolean) {
  const services = useContext(ServicesContext)
  const contextClient = useContext(QueryClientContext)
  const [fallbackClient] = useState<QueryClient | null>(() => (contextClient ? null : new QueryClient()))
  const queryClient = contextClient ?? fallbackClient!
  const canSync = !guest && Boolean(services && contextClient)
  const [localRaw, saveLocalRaw] = useVisualizerPreference('milkdrop.liked')
  const localLikedIds = useMemo(() => parseLocalLiked(localRaw), [localRaw])

  const settingsQuery = useQuery({
    queryKey: queryKeys.settings(),
    queryFn: () => services!.api.userdata.settings(),
    enabled: canSync,
  }, queryClient)

  const pendingIdsRef = useRef<string[] | null>(null)

  const saveMutation = useMutation({
    mutationKey: likedMutationKey,
    mutationFn: (nextIds: string[]) => services!.api.userdata.updateSettings({ likedMilkdropPresets: nextIds }),
    onMutate: async nextIds => {
      await queryClient.cancelQueries({ queryKey: queryKeys.settings() })
      const previous = queryClient.getQueryData<UserSettings>(queryKeys.settings())
      if (previous) {
        queryClient.setQueryData<UserSettings>(queryKeys.settings(), { ...previous, likedMilkdropPresets: nextIds })
      }
      return { previous }
    },
    onError: (_error, _nextIds, context) => {
      pendingIdsRef.current = null
      if (context?.previous) queryClient.setQueryData(queryKeys.settings(), context.previous)
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings() })
    },
    onSuccess: updated => {
      if (queryClient.isMutating({ mutationKey: likedMutationKey }) <= 1) {
        pendingIdsRef.current = null
        queryClient.setQueryData(queryKeys.settings(), updated)
      }
    },
  }, queryClient)

  const rawLikedIds = canSync
    ? (settingsQuery.data?.likedMilkdropPresets ?? (saveMutation.isPending ? saveMutation.variables : undefined) ?? emptyIds)
    : localLikedIds
  const likedPresets = useMemo(() => likedMilkdropPresets(rawLikedIds), [rawLikedIds])
  const likedPresetIds = useMemo(() => likedPresets.map(preset => preset.id), [likedPresets])
  const likedSet = useMemo(() => new Set(likedPresetIds), [likedPresetIds])

  const toggleLiked = (id: string) => {
    if (canSync) {
      const currentIds = pendingIdsRef.current
        ?? queryClient.getQueryData<UserSettings>(queryKeys.settings())?.likedMilkdropPresets
        ?? rawLikedIds
      const nextIds = toggleLikedMilkdropPreset(currentIds, id)
      pendingIdsRef.current = nextIds
      saveMutation.mutate(nextIds)
      return
    }
    saveLocalRaw(prev => {
      const nextIds = toggleLikedMilkdropPreset(parseLocalLiked(prev), id)
      return nextIds.length ? JSON.stringify(nextIds) : null
    })
  }

  return {
    likedPresets,
    likedPresetIds,
    isLiked: (id: string) => likedSet.has(id),
    toggleLiked,
  }
}

export type VisualizerDisplay = ReturnType<typeof useVisualizerDisplay>

export function useVisualizerDisplay(guest = false) {
  const [backdrop, saveBackdrop] = useVisualizerPreference('backdrop')
  const [art, saveArt] = useVisualizerPreference('artwork')
  const [savedMode, saveMode] = useVisualizerPreference('mode')
  const [preset, savePreset] = useVisualizerPreference('milkdrop.preset')
  const [auto, saveAuto] = useVisualizerPreference('milkdrop.autoCycle')
  const [seconds, saveSeconds] = useVisualizerPreference('milkdrop.cycleSeconds')
  const [savedCycleSource, saveCycleSource] = useVisualizerPreference('milkdrop.cycleSource')
  const [savedRandomize, saveRandomize] = useVisualizerPreference('milkdrop.randomize')
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const { likedPresets, likedPresetIds, isLiked, toggleLiked } = useLikedMilkdropPresets(guest)

  const presetId = milkdropPreset(preset).id
  const autoCycle = auto !== 'false'
  const cycleSource = milkdropCycleSource(savedCycleSource)
  const randomize = savedRandomize === 'true'
  const pool = milkdropPresetPool(cycleSource, likedPresetIds)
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
    likedPresets, likedPresetIds, isLiked, toggleLiked,
    cycleSource, randomize,
    setCycleSource(source: MilkdropCycleSource) {
      const next = milkdropCycleSource(source)
      saveCycleSource(next)
      if (next === 'liked' && likedPresets.length > 0 && !isLiked(presetId)) {
        const chosen = randomize ? randomMilkdropPreset(undefined, Math.random, likedPresets) : likedPresets[0]!
        savePreset(chosen.id)
      }
    },
    toggleRandomize: () => saveRandomize(String(!randomize)),
    selectPreset: (id: string) => savePreset(milkdropPreset(id).id),
    nextPreset: () => savePreset(nextMilkdropPreset(presetId, 1, pool).id),
    prevPreset: () => savePreset(nextMilkdropPreset(presetId, -1, pool).id),
    randomPreset: () => savePreset(randomMilkdropPreset(presetId, Math.random, pool).id),
    cycleNextPreset: () => savePreset(cycleMilkdropPreset(presetId, { source: cycleSource, likedIds: likedPresetIds, randomize }).id),
    toggleAutoCycle: () => saveAuto(String(!autoCycle)),
    setCycleSeconds: (value: number) => saveSeconds(String(interval(value))),
  }
}

/** A manual selection gets its own full interval. Playback updates leave the timer alone. */
export function useMilkdropAutoCycle(display: VisualizerDisplay, playing: boolean) {
  const { enabled, mode, reducedMotion, autoCycle, presetId, cycleSeconds, cycleSource, randomize } = display
  const likedCount = display.likedPresets.length
  const advance = useEffectEvent(display.cycleNextPreset)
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
  }, [enabled, mode, reducedMotion, autoCycle, playing, presetId, cycleSeconds, cycleSource, randomize, likedCount])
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
