import { isParametricEqualizerProfile } from '@squirmy/contracts/runtime'
import type { EqualizerProfile, GraphicEqualizerProfileInput, ParametricEqualizerProfileInput } from '@squirmy/contracts'

export const formatGain = (gain: number) => `${gain > 0 ? '+' : gain < 0 ? '−' : ''}${Number(Math.abs(gain).toFixed(1))}`
export const formatBand = (frequency: number) => (frequency >= 1000 ? `${frequency / 1000}k` : String(frequency))

export type ParametricCurve = Omit<ParametricEqualizerProfileInput, 'name'>
export type ProfileCurve = Omit<GraphicEqualizerProfileInput, 'name'> | ParametricCurve

export function matchesProfile(profile: EqualizerProfile, curve: ProfileCurve) {
  if (profile.preampDb !== curve.preampDb) return false
  if (!isParametricEqualizerProfile(profile)) {
    return 'bandsDb' in curve && curve.bandsDb.every((gain, i) => gain === profile.bandsDb[i])
  }
  return 'filters' in curve && (curve.source ?? null) === (profile.source ?? null)
    && curve.filters.length === profile.filters.length && curve.filters.every((filter, i) => {
      const saved = profile.filters[i]!
      return filter.type === saved.type && filter.frequencyHz === saved.frequencyHz && filter.gainDb === saved.gainDb
        && filter.q === saved.q && (filter.enabled ?? true) === (saved.enabled ?? true)
    })
}
