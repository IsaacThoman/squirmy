import { isParametricEqualizerProfile } from '@squirmy/contracts/runtime'
import type { EqualizerProfile } from '@squirmy/contracts'
import { useSyncExternalStore } from 'react'
import { CROSSFADE_SECONDS } from './engine/crossfade-engine'
import { DEFAULT_EQUALIZER, FLAT, parseEqualizer, type Equalizer, type EqualizerCurve } from './engine/equalizer'

/** Named curves live in the account. The choice and any work in progress stay with the output. */
export type EqualizerChoice = { local: Equalizer; profileId?: string; draft?: Equalizer }

export type AudioSettings = {
  /** Before profiles there was one browser-wide EQ. Keep it for outputs without a choice. */
  equalizer: Equalizer
  equalizers: Record<string, EqualizerChoice>
  /** `setSinkId`'s id of the output device, '' for the system's default. */
  outputDevice: string
  /** Seconds songs crossfade over, 0 for off (`CROSSFADE_SECONDS`). */
  crossfadeSeconds: number
  /** Each crossfade follows the songs' outro and intro (client-core's `crossfadePlan`). */
  smartTransitions: boolean
}

export const AUDIO_STORAGE_KEY = 'squirmy.audio'
const DEFAULTS: AudioSettings = { equalizer: DEFAULT_EQUALIZER, equalizers: {}, outputDevice: '', crossfadeSeconds: 0, smartTransitions: false }

/** Flat curve used to bypass any saved EQ during a live preview (A/B toggle). */
export const BYPASS_EQUALIZER_CURVE: EqualizerCurve = { mode: 'parametric', filters: [], preampDb: 0 }

let current: AudioSettings = DEFAULTS
let equalizerPreview: EqualizerCurve | null = null
let started = false
const listeners = new Set<() => void>()

function readChoices(value: unknown): Record<string, EqualizerChoice> {
  if (!value || typeof value !== 'object') return {}
  const choices: Record<string, EqualizerChoice> = {}
  for (const [key, stored] of Object.entries(value)) {
    if (!key.startsWith('[') || !stored || typeof stored !== 'object') continue
    const { local, profileId, draft } = stored as Partial<EqualizerChoice>
    choices[key] = {
      local: parseEqualizer(local),
      profileId: typeof profileId === 'string' ? profileId : undefined,
      draft: draft ? parseEqualizer(draft) : undefined,
    }
  }
  return choices
}

/** A removed profile switches EQ off on every bound output. Unfinished edits stay recoverable as Custom. */
export function outputEqualizer(settings: AudioSettings, key: string, profiles?: readonly EqualizerProfile[]) {
  const choice = settings.equalizers[key] ?? { local: settings.equalizer }
  const profile = profiles?.find(item => item.id === choice.profileId)
  const equalizer: Equalizer = choice.draft ?? (profile
    ? isParametricEqualizerProfile(profile)
      ? {
          preset: 'custom',
          mode: 'parametric',
          custom: FLAT,
          filters: profile.filters,
          preampDb: profile.preampDb,
          source: profile.source ?? null,
        }
      : { preset: 'custom', custom: profile.bandsDb, preampDb: profile.preampDb }
    : choice.profileId ? { ...choice.local, preset: 'off' } : choice.local)
  return { choice, profile, equalizer }
}

/** Transient in-memory curve for live auditioning; null returns playback to the saved output setting. */
export function getEqualizerPreview(): EqualizerCurve | null {
  return equalizerPreview
}

/** Auditions `curve` live without writing to storage. Pass `null` to stop previewing. */
export function setEqualizerPreview(curve: EqualizerCurve | null): void {
  equalizerPreview = curve
  for (const listener of listeners) listener()
}

export function useEqualizerPreview(): EqualizerCurve | null {
  return useSyncExternalStore(subscribeAudioSettings, getEqualizerPreview, () => null)
}

export function setOutputEqualizer(key: string, choice: EqualizerChoice) {
  setAudioSettings({ equalizers: { ...getAudioSettings().equalizers, [key]: choice } })
}

export function readOutputKey(userId: string, outputDevice: string): string {
  return JSON.stringify([userId, outputDevice])
}

function read(): AudioSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(AUDIO_STORAGE_KEY) ?? 'null') as Partial<Record<keyof AudioSettings, unknown>> | null
    if (!stored || typeof stored !== 'object') return DEFAULTS
    return {
      equalizer: parseEqualizer(stored.equalizer),
      equalizers: readChoices(stored.equalizers),
      outputDevice: typeof stored.outputDevice === 'string' ? stored.outputDevice : '',
      crossfadeSeconds: (CROSSFADE_SECONDS as readonly unknown[]).includes(stored.crossfadeSeconds) ? stored.crossfadeSeconds as number : 0,
      smartTransitions: stored.smartTransitions === true,
    }
  } catch {
    return DEFAULTS
  }
}

function start() {
  if (started) return
  started = true
  current = read()
  if (typeof window === 'undefined') return
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== AUDIO_STORAGE_KEY) return
    current = read()
    for (const listener of listeners) listener()
  })
}

export function getAudioSettings(): AudioSettings {
  start()
  return current
}

export function setAudioSettings(patch: Partial<AudioSettings>) {
  start()
  current = { ...current, ...patch }
  try {
    localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(current))
  } catch {
    // Without storage the choice lasts until the page is closed.
  }
  for (const listener of listeners) listener()
}

export function subscribeAudioSettings(listener: () => void): () => void {
  start()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Reads the stored settings again, as a new page would (tests). */
export function reloadAudioSettings() {
  current = read()
  equalizerPreview = null
  for (const listener of listeners) listener()
}

export function useAudioSettings(): AudioSettings {
  return useSyncExternalStore(subscribeAudioSettings, getAudioSettings, () => DEFAULTS)
}
