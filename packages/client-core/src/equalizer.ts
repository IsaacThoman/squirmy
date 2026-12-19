import type { EqualizerProfile, EqualizerProfileInput, ParametricFilter, ParametricFilterType } from '@squirmy/contracts'
import { isParametricEqualizerProfile, MAX_PARAMETRIC_FILTERS } from '@squirmy/contracts/runtime'

/** Normalized biquad coefficients `[b0, b1, b2, a1, a2]` with `a0 = 1`. */
export type BiquadCoefficients = readonly [number, number, number, number, number]

/** Log-spaced frequencies from 20 Hz to 20 kHz for drawing smooth frequency-response curves. */
export function responseFrequencies(count = 64, minHz = 20, maxHz = 20_000): number[] {
  if (count <= 1) return [minHz]
  const ratio = maxHz / minHz
  return Array.from({ length: count }, (_, index) => minHz * ratio ** (index / (count - 1)))
}

/**
 * RBJ cookbook biquad coefficients for peaking, low-shelf and high-shelf filters using Q
 * (matching Equalizer APO / AutoEq). Returns null when the filter is bypassed, flat, or above Nyquist.
 */
export function biquadCoefficients(filter: ParametricFilter, sampleRate = 48_000): BiquadCoefficients | null {
  if (filter.enabled === false) return null
  if (!Number.isFinite(filter.frequencyHz) || !Number.isFinite(filter.gainDb) || !Number.isFinite(filter.q)) return null
  if (filter.gainDb === 0 || filter.q <= 0 || filter.frequencyHz <= 0 || filter.frequencyHz >= sampleRate * 0.49) return null

  const a = 10 ** (filter.gainDb / 40)
  const w0 = (2 * Math.PI * filter.frequencyHz) / sampleRate
  const cosW0 = Math.cos(w0)
  const sinW0 = Math.sin(w0)
  const alpha = sinW0 / (2 * filter.q)

  if (filter.type === 'peaking') {
    const a0 = 1 + alpha / a
    return [
      (1 + alpha * a) / a0,
      (-2 * cosW0) / a0,
      (1 - alpha * a) / a0,
      (-2 * cosW0) / a0,
      (1 - alpha / a) / a0,
    ]
  }

  const twoSqrtAAlpha = 2 * Math.sqrt(a) * alpha
  if (filter.type === 'lowshelf') {
    const a0 = (a + 1) + (a - 1) * cosW0 + twoSqrtAAlpha
    return [
      (a * ((a + 1) - (a - 1) * cosW0 + twoSqrtAAlpha)) / a0,
      (2 * a * ((a - 1) - (a + 1) * cosW0)) / a0,
      (a * ((a + 1) - (a - 1) * cosW0 - twoSqrtAAlpha)) / a0,
      (-2 * ((a - 1) + (a + 1) * cosW0)) / a0,
      ((a + 1) + (a - 1) * cosW0 - twoSqrtAAlpha) / a0,
    ]
  }

  // highshelf
  const a0 = (a + 1) - (a - 1) * cosW0 + twoSqrtAAlpha
  return [
    (a * ((a + 1) + (a - 1) * cosW0 + twoSqrtAAlpha)) / a0,
    (-2 * a * ((a - 1) + (a + 1) * cosW0)) / a0,
    (a * ((a + 1) + (a - 1) * cosW0 - twoSqrtAAlpha)) / a0,
    (2 * ((a - 1) - (a + 1) * cosW0)) / a0,
    ((a + 1) - (a - 1) * cosW0 - twoSqrtAAlpha) / a0,
  ]
}

/** Evaluates the magnitude response (in dB) of a biquad cascade at one frequency. */
export function biquadResponseDb(sections: readonly BiquadCoefficients[], frequencyHz: number, sampleRate = 48_000): number {
  if (sections.length === 0) return 0
  const w = (2 * Math.PI * frequencyHz) / sampleRate
  const c1 = Math.cos(w)
  const c2 = Math.cos(2 * w)
  let total = 0
  for (const [b0, b1, b2, a1, a2] of sections) {
    const num = b0 * b0 + b1 * b1 + b2 * b2 + 2 * (b0 * b1 + b1 * b2) * c1 + 2 * b0 * b2 * c2
    const den = 1 + a1 * a1 + a2 * a2 + 2 * (a1 + a1 * a2) * c1 + 2 * a2 * c2
    if (num > 0 && den > 0) total += 10 * Math.log10(num / den)
  }
  return total
}

/** Evaluates a parametric filter list across `frequencies` (in dB, before preamp). */
export function parametricResponseDb(
  filters: readonly ParametricFilter[],
  frequencies: readonly number[] = responseFrequencies(),
  sampleRate = 48_000,
): number[] {
  const sections: BiquadCoefficients[] = []
  for (const filter of filters) {
    const coeff = biquadCoefficients(filter, sampleRate)
    if (coeff) sections.push(coeff)
  }
  if (sections.length === 0) return frequencies.map(() => 0)
  return frequencies.map(hz => biquadResponseDb(sections, hz, sampleRate))
}

const PREAMP_PROBE_FREQUENCIES = responseFrequencies(128, 20, 20_000)

/**
 * Automatic preamp for a parametric curve: minus the largest positive gain across the
 * audible spectrum (rounded up to 0.1 dB, clamped to `[-24, 0]`) so peaks stay under 0 dBFS.
 */
export function automaticParametricPreamp(filters: readonly ParametricFilter[], sampleRate = 48_000): number {
  const response = parametricResponseDb(filters, PREAMP_PROBE_FREQUENCIES, sampleRate)
  let peak = 0
  for (const db of response) if (db > peak) peak = db
  if (peak <= 0) return 0
  const preamp = -Math.ceil(peak * 10) / 10
  return Math.max(-24, Math.min(0, preamp))
}

/** Filters that actually modify audio (enabled and non-zero gain). */
export function activeParametricFilters(filters: readonly ParametricFilter[]): ParametricFilter[] {
  return filters.filter(filter => filter.enabled !== false && filter.gainDb !== 0)
}

/** Evaluates any saved profile (graphic or parametric) onto a smooth response curve for plotting. */
export function profileResponsePoints(
  profile: { bandsDb: readonly number[] } | { mode: 'parametric'; filters: readonly ParametricFilter[] },
  count = 64,
): number[] {
  if ('filters' in profile) {
    return parametricResponseDb(profile.filters, responseFrequencies(count))
  }
  return [...profile.bandsDb]
}

export function profileIsParametric(profile: EqualizerProfile | EqualizerProfileInput): boolean {
  return isParametricEqualizerProfile(profile)
}

export type ParsedEqualizerApo = {
  preampDb: number | null
  filters: ParametricFilter[]
  /** Number of extra filters skipped because the input exceeded `MAX_PARAMETRIC_FILTERS`. */
  truncated: number
}

export type EqualizerApoParseResult =
  | { ok: true; value: ParsedEqualizerApo }
  | { ok: false; error: string }

const FILTER_TYPE_ALIASES: Record<string, ParametricFilterType> = {
  PK: 'peaking',
  PEAK: 'peaking',
  PEAKING: 'peaking',
  LSC: 'lowshelf',
  LS: 'lowshelf',
  LSQ: 'lowshelf',
  LOWSHELF: 'lowshelf',
  HSC: 'highshelf',
  HS: 'highshelf',
  HSQ: 'highshelf',
  HIGHSHELF: 'highshelf',
}

function parseNumber(raw: string): number {
  return Number(raw.replace(',', '.'))
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/**
 * Parses Equalizer APO / AutoEq / Squiglink / Peace parametric EQ text:
 *
 *     Preamp: -6.2 dB
 *     Filter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70
 *     Filter 2: ON PK Fc 1403 Hz Gain -2.8 dB Q 1.83
 */
export function parseEqualizerApo(text: string): EqualizerApoParseResult {
  const lines = text.split(/\r?\n/)
  let preampDb: number | null = null
  const filters: ParametricFilter[] = []
  let sawGraphicEq = false
  let truncated = 0

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue

    if (/^GraphicEQ:/i.test(line)) {
      sawGraphicEq = true
      continue
    }

    const preampMatch = /^Preamp:\s*([+-]?\d+(?:[.,]\d+)?)\s*(?:dB)?$/i.exec(line)
    if (preampMatch) {
      const value = parseNumber(preampMatch[1]!)
      if (Number.isFinite(value)) {
        preampDb = round(Math.max(-24, Math.min(12, value)), 2)
      }
      continue
    }

    const filterMatch = /^Filter(?:\s+\d+)?\s*:\s*(ON|OFF)\s+([A-Za-z]+)\s+Fc\s+(\d+(?:[.,]\d+)?)\s*(?:Hz)?\s+Gain\s+([+-]?\d+(?:[.,]\d+)?)\s*(?:dB)?(?:\s+Q\s+(\d+(?:[.,]\d+)?))?/i.exec(line)
    if (!filterMatch) continue

    const enabled = filterMatch[1]!.toUpperCase() === 'ON'
    const type = FILTER_TYPE_ALIASES[filterMatch[2]!.toUpperCase()]
    if (!type) continue

    const frequencyHz = parseNumber(filterMatch[3]!)
    const gainDb = parseNumber(filterMatch[4]!)
    // Some shelf presets omit Q and assume Q = 0.7071 (S = 1).
    const q = filterMatch[5] !== undefined ? parseNumber(filterMatch[5]) : (type === 'peaking' ? 1.41 : 0.71)

    if (!Number.isFinite(frequencyHz) || !Number.isFinite(gainDb) || !Number.isFinite(q)) continue
    if (filters.length >= MAX_PARAMETRIC_FILTERS) {
      truncated += 1
      continue
    }
    filters.push({
      type,
      frequencyHz: round(Math.max(10, Math.min(24_000, frequencyHz)), 2),
      gainDb: round(Math.max(-24, Math.min(24, gainDb)), 2),
      q: round(Math.max(0.1, Math.min(20, q)), 3),
      ...(enabled ? {} : { enabled: false }),
    })
  }

  if (filters.length === 0) {
    if (sawGraphicEq) {
      return {
        ok: false,
        error: 'This looks like a GraphicEQ file. Paste or import a ParametricEQ (Equalizer APO) file with Filter lines instead.',
      }
    }
    return {
      ok: false,
      error: 'No parametric filters found. Expected lines like “Filter 1: ON PK Fc 1000 Hz Gain -2.5 dB Q 1.41”.',
    }
  }

  return { ok: true, value: { preampDb, filters, truncated } }
}

const TYPE_CODES: Record<ParametricFilterType, string> = {
  peaking: 'PK',
  lowshelf: 'LSC',
  highshelf: 'HSC',
}

/** Formats a parametric curve in standard Equalizer APO / AutoEq text format. */
export function formatEqualizerApo(curve: { preampDb: number | null; filters: readonly ParametricFilter[] }): string {
  const preamp = curve.preampDb ?? automaticParametricPreamp(curve.filters)
  const lines = [`Preamp: ${preamp.toFixed(1)} dB`]
  curve.filters.forEach((filter, index) => {
    const state = filter.enabled === false ? 'OFF' : 'ON'
    const code = TYPE_CODES[filter.type]
    const freq = Number.isInteger(filter.frequencyHz) ? String(filter.frequencyHz) : String(round(filter.frequencyHz, 1))
    lines.push(`Filter ${index + 1}: ${state} ${code} Fc ${freq} Hz Gain ${filter.gainDb.toFixed(1)} dB Q ${filter.q.toFixed(2)}`)
  })
  return lines.join('\n')
}
