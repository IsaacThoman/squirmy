/**
 * The browser engines' equalizer (docs/audio-engine.md, "Equalizer"):
 * - 10-band graphic mode: peaking filters an octave apart from 31 Hz to 16 kHz, each ±12 dB,
 *   and presets with the iOS engine's names.
 * - Parametric mode: arbitrary peaking, low-shelf and high-shelf biquads (e.g. AutoEq or
 *   Equalizer APO curves) with manual or automatic preamp.
 */
import { activeParametricFilters, automaticParametricPreamp } from '@squirmy/client-core'
import { MAX_PARAMETRIC_FILTERS } from '@squirmy/contracts/runtime'
import type { ParametricFilter } from '@squirmy/contracts'

/** Centre frequencies, in Hz. */
export const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16_000] as const
export const EQ_MAX_DB = 12
/** About an octave wide, so neighbouring bands meet near their half-gain points. */
export const EQ_Q = 1.41

export type EqPreset = 'off' | 'bassBoost' | 'bassReducer' | 'trebleBoost' | 'vocal' | 'lateNight' | 'custom'

/** One gain per band, in dB. */
export type EqGains = readonly number[]

/** Resolved equalizer curve fed to `OutputChain.setEqualizer`. */
export type EqualizerCurve =
  | { mode: 'graphic'; bandsDb: EqGains; preampDb: number | null }
  | { mode: 'parametric'; filters: readonly ParametricFilter[]; preampDb: number | null }

export const EQ_PRESETS: readonly { id: Exclude<EqPreset, 'custom'>; label: string; gains: EqGains }[] = [
  // The iOS engine's presets, with the same curves (apps/mobile/src/player/engine/equalizer.ts).
  { id: 'off', label: 'Off', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'bassBoost', label: 'Bass boost', gains: [6, 5.5, 4.5, 3, 1.5, 0, 0, 0, 0, 0] },
  { id: 'bassReducer', label: 'Bass reducer', gains: [-6, -5.5, -4.5, -3, -1.5, 0, 0, 0, 0, 0] },
  { id: 'trebleBoost', label: 'Treble boost', gains: [0, 0, 0, 0, 0, 0.5, 1.5, 3, 4.5, 6] },
  { id: 'vocal', label: 'Vocal', gains: [-2, -2, -1, 0, 1.5, 3, 3.5, 2.5, 1, 0] },
  // Fuller bass and treble, which the ear hears less of at a low volume.
  { id: 'lateNight', label: 'Late night', gains: [5, 4, 2.5, 1, 0, 0, 0, 1, 2.5, 4] },
]

/** Preset ids this setting had before it took the iOS names, so a stored choice survives. */
const RENAMED: Record<string, EqPreset> = { flat: 'off', bass: 'bassBoost', treble: 'trebleBoost', loudness: 'lateNight' }

export const FLAT: EqGains = EQ_PRESETS[0]!.gains

/** What this browser's equalizer is set to: a preset, or the user's own bands/filters, which are kept while a preset plays. */
export type Equalizer = {
  preset: EqPreset
  custom: EqGains
  preampDb?: number | null
  mode?: 'graphic' | 'parametric'
  filters?: ParametricFilter[]
  source?: string | null
}

export const DEFAULT_EQUALIZER: Equalizer = { preset: 'off', custom: FLAT }

/** The bands `equalizer` plays. */
export function eqGains(equalizer: Equalizer): EqGains {
  if (equalizer.preset === 'custom') return equalizer.custom
  return EQ_PRESETS.find(preset => preset.id === equalizer.preset)?.gains ?? FLAT
}

export function isFlat(gains: EqGains): boolean {
  return gains.every(gain => gain === 0)
}

/** True when no parametric filter modifies audio (all disabled or 0 dB). */
export function isFlatParametric(filters: readonly ParametricFilter[]): boolean {
  return activeParametricFilters(filters).length === 0
}

/** The preamp in dB: minus the largest boost, so a song's peaks stay about where they were. */
export function preampDb(gains: EqGains): number {
  return 0 - Math.max(0, ...gains)
}

/** Resolves a curve's effective preamp in dB, using automatic headroom when `preampDb` is null. */
export function resolvePreampDb(curve: EqualizerCurve, sampleRate = 48_000): number {
  if (curve.preampDb !== null && Number.isFinite(curve.preampDb)) return curve.preampDb
  if (curve.mode === 'parametric') return automaticParametricPreamp(curve.filters, sampleRate)
  return preampDb(curve.bandsDb)
}

/** Resolves an `Equalizer` setting into a playable curve, or null when off or flat with no preamp. */
export function equalizerCurve(equalizer: Equalizer): EqualizerCurve | null {
  if (equalizer.preset === 'off') return null
  if (equalizer.preset === 'custom' && equalizer.mode === 'parametric') {
    const filters = equalizer.filters ?? []
    const preamp = equalizer.preampDb ?? null
    if (isFlatParametric(filters) && !preamp) return null
    return { mode: 'parametric', filters, preampDb: preamp }
  }
  const bandsDb = eqGains(equalizer)
  const preamp = equalizer.preset === 'custom' ? (equalizer.preampDb ?? null) : null
  if (isFlat(bandsDb) && !preamp) return null
  return { mode: 'graphic', bandsDb, preampDb: preamp }
}

function parseParametricFilter(value: unknown): ParametricFilter | null {
  if (!value || typeof value !== 'object') return null
  const { type, frequencyHz, gainDb, q, enabled } = value as Record<string, unknown>
  if (type !== 'peaking' && type !== 'lowshelf' && type !== 'highshelf') return null
  if (typeof frequencyHz !== 'number' || !Number.isFinite(frequencyHz) || frequencyHz < 10 || frequencyHz > 24_000) return null
  if (typeof gainDb !== 'number' || !Number.isFinite(gainDb) || gainDb < -24 || gainDb > 24) return null
  if (typeof q !== 'number' || !Number.isFinite(q) || q < 0.1 || q > 20) return null
  if (enabled !== undefined && typeof enabled !== 'boolean') return null
  return enabled === undefined ? { type, frequencyHz, gainDb, q } : { type, frequencyHz, gainDb, q, enabled }
}

/** A stored value made safe: ten finite gains within range, a known preset, and optional parametric filters. */
export function parseEqualizer(value: unknown): Equalizer {
  if (!value || typeof value !== 'object') return DEFAULT_EQUALIZER
  const { preset: stored, custom, preampDb: rawPreamp, mode, filters: rawFilters, source: rawSource } = value as Partial<Equalizer>
  const preset = typeof stored === 'string' ? RENAMED[stored] ?? stored : stored
  const known = preset === 'custom' || EQ_PRESETS.some(candidate => candidate.id === preset)
  const bands = Array.isArray(custom) && custom.length === EQ_BANDS.length && custom.every(gain => typeof gain === 'number' && Number.isFinite(gain))
    ? custom.map(gain => Math.max(-EQ_MAX_DB, Math.min(EQ_MAX_DB, gain as number)))
    : FLAT

  if (mode === 'parametric') {
    const parsedFilters: ParametricFilter[] = []
    if (Array.isArray(rawFilters)) {
      for (const item of rawFilters) {
        if (parsedFilters.length >= MAX_PARAMETRIC_FILTERS) break
        const parsed = parseParametricFilter(item)
        if (parsed) parsedFilters.push(parsed)
      }
    }
    const source = rawSource === null
      ? null
      : typeof rawSource === 'string' && rawSource.trim().length > 0
        ? rawSource.trim().slice(0, 80)
        : undefined
    return {
      preset: known ? preset as EqPreset : 'off',
      custom: bands,
      mode: 'parametric',
      filters: parsedFilters,
      ...(typeof rawPreamp === 'number' && Number.isFinite(rawPreamp) && { preampDb: Math.max(-24, Math.min(12, rawPreamp)) }),
      ...(source !== undefined && { source }),
    }
  }

  return {
    preset: known ? preset as EqPreset : 'off',
    custom: bands,
    ...(typeof rawPreamp === 'number' && Number.isFinite(rawPreamp) && { preampDb: Math.max(-12, Math.min(6, rawPreamp)) }),
  }
}
