import { describe, expect, it } from 'vitest'
import {
  automaticParametricPreamp, biquadCoefficients, biquadResponseDb, formatEqualizerApo,
  parametricResponseDb, parseEqualizerApo, responseFrequencies,
} from './equalizer.js'

describe('parametric equalizer DSP math', () => {
  it('computes accurate peaking, low-shelf and high-shelf magnitude responses', () => {
    const peaking = biquadCoefficients({ type: 'peaking', frequencyHz: 1000, gainDb: 6, q: 1.41 }, 48_000)!
    expect(biquadResponseDb([peaking], 1000, 48_000)).toBeCloseTo(6, 2)
    expect(biquadResponseDb([peaking], 50, 48_000)).toBeCloseTo(0, 1)
    expect(biquadResponseDb([peaking], 16_000, 48_000)).toBeCloseTo(0, 1)

    const lowShelf = biquadCoefficients({ type: 'lowshelf', frequencyHz: 105, gainDb: 5.5, q: 0.7 }, 48_000)!
    expect(biquadResponseDb([lowShelf], 20, 48_000)).toBeCloseTo(5.5, 1)
    expect(biquadResponseDb([lowShelf], 105, 48_000)).toBeCloseTo(2.75, 1)
    expect(biquadResponseDb([lowShelf], 5000, 48_000)).toBeCloseTo(0, 1)

    const highShelf = biquadCoefficients({ type: 'highshelf', frequencyHz: 10_000, gainDb: -6, q: 0.7 }, 48_000)!
    expect(biquadResponseDb([highShelf], 100, 48_000)).toBeCloseTo(0, 1)
    expect(biquadResponseDb([highShelf], 10_000, 48_000)).toBeCloseTo(-3, 1)
    expect(biquadResponseDb([highShelf], 19_000, 48_000)).toBeLessThan(-5)
  })

  it('skips disabled, flat and above-Nyquist filters', () => {
    expect(biquadCoefficients({ type: 'peaking', frequencyHz: 1000, gainDb: 0, q: 1 })).toBeNull()
    expect(biquadCoefficients({ type: 'peaking', frequencyHz: 1000, gainDb: 5, q: 1, enabled: false })).toBeNull()
    expect(biquadCoefficients({ type: 'peaking', frequencyHz: 24_000, gainDb: 5, q: 1 }, 44_100)).toBeNull()
    expect(parametricResponseDb([{ type: 'peaking', frequencyHz: 1000, gainDb: 6, q: 1, enabled: false }], [1000])).toEqual([0])
  })

  it('computes automatic preamp to keep the summed peak at or under 0 dB', () => {
    const filters = [
      { type: 'peaking' as const, frequencyHz: 1000, gainDb: 4, q: 1.0 },
      { type: 'peaking' as const, frequencyHz: 1100, gainDb: 4, q: 1.0 },
    ]
    const preamp = automaticParametricPreamp(filters)
    const maxResponse = Math.max(...parametricResponseDb(filters, responseFrequencies(128)))
    expect(preamp).toBeLessThanOrEqual(-maxResponse + 0.01)
    expect(preamp).toBeGreaterThan(-maxResponse - 0.15)
    expect(automaticParametricPreamp([{ type: 'peaking', frequencyHz: 1000, gainDb: -5, q: 1 }])).toBe(0)
  })
})

describe('Equalizer APO text parser and formatter', () => {
  it('parses standard AutoEq / Equalizer APO files and round-trips cleanly', () => {
    const sample = `
# Sennheiser HD 650
Preamp: -6.4 dB
Filter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70
Filter 2: ON PK Fc 200 Hz Gain -2.4 dB Q 1.40
Filter 3: OFF HSC Fc 10000 Hz Gain 1.8 dB Q 0.71
`
    const parsed = parseEqualizerApo(sample)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value).toEqual({
      preampDb: -6.4,
      truncated: 0,
      filters: [
        { type: 'lowshelf', frequencyHz: 105, gainDb: 5.5, q: 0.7 },
        { type: 'peaking', frequencyHz: 200, gainDb: -2.4, q: 1.4 },
        { type: 'highshelf', frequencyHz: 10_000, gainDb: 1.8, q: 0.71, enabled: false },
      ],
    })
    const formatted = formatEqualizerApo(parsed.value)
    const reparsed = parseEqualizerApo(formatted)
    expect(reparsed).toEqual(parsed)
  })

  it('handles comma decimals, aliases and reports helpful errors for GraphicEQ or empty text', () => {
    const parsed = parseEqualizerApo('Preamp: -3,5 dB\nFilter: ON LS Fc 80 Hz Gain +4,0 dB\nFilter 2: ON PEAK Fc 3000 Hz Gain -1,5 dB Q 2,5')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.preampDb).toBe(-3.5)
    expect(parsed.value.filters[0]).toEqual({ type: 'lowshelf', frequencyHz: 80, gainDb: 4, q: 0.71 })
    expect(parsed.value.filters[1]).toEqual({ type: 'peaking', frequencyHz: 3000, gainDb: -1.5, q: 2.5 })

    const graphic = parseEqualizerApo('GraphicEQ: 25 0; 40 1; 63 2')
    expect(graphic.ok).toBe(false)
    if (!graphic.ok) expect(graphic.error).toMatch(/GraphicEQ/)

    const empty = parseEqualizerApo('hello world')
    expect(empty.ok).toBe(false)
  })
})
