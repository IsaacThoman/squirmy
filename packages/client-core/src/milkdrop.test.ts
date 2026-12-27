import { describe, expect, it } from 'vitest'
import {
  cycleMilkdropPreset,
  likedMilkdropPresets,
  MILKDROP_FFT_SIZE,
  MILKDROP_PRESETS,
  milkdropCycleSource,
  MilkdropWaveformSynth,
  milkdropPreset,
  milkdropPresetById,
  milkdropPresetPool,
  nextMilkdropPreset,
  randomMilkdropPreset,
  toggleLikedMilkdropPreset,
  VISUALIZER_MODES,
  visualizerMode,
} from './index.js'

describe('visualizerMode', () => {
  it('defaults unknown values to liquid and resolves milkdrop', () => {
    expect(VISUALIZER_MODES.map(m => m.id)).toEqual(['liquid', 'milkdrop'])
    expect(visualizerMode(undefined).id).toBe('liquid')
    expect(visualizerMode('unknown').id).toBe('liquid')
    expect(visualizerMode('milkdrop').id).toBe('milkdrop')
  })
})

describe('milkdrop catalog', () => {
  it('exposes all 100 presets sorted alphabetically by name with unique IDs', () => {
    expect(MILKDROP_PRESETS.length).toBe(100)
    const ids = new Set(MILKDROP_PRESETS.map(p => p.id))
    expect(ids.size).toBe(100)
    for (let i = 1; i < MILKDROP_PRESETS.length; i++) {
      const prev = MILKDROP_PRESETS[i - 1]!
      const curr = MILKDROP_PRESETS[i]!
      expect(prev.name.localeCompare(curr.name, 'en', { sensitivity: 'base' })).toBeLessThanOrEqual(0)
    }
  })

  it('resolves by id or index and wraps cleanly on next/previous', () => {
    const first = MILKDROP_PRESETS[0]!
    const last = MILKDROP_PRESETS[MILKDROP_PRESETS.length - 1]!
    expect(milkdropPreset(first.id)).toBe(first)
    expect(milkdropPreset(last.index)).toBe(last)
    expect(milkdropPreset('missing')).toBe(first)
    expect(milkdropPresetById(first.id)).toBe(first)
    expect(milkdropPresetById('missing')).toBeUndefined()
    expect(nextMilkdropPreset(last.id, 1)).toBe(first)
    expect(nextMilkdropPreset(first.id, -1)).toBe(last)
  })

  it('excludes the current preset when picking a random preset', () => {
    const first = MILKDROP_PRESETS[0]!
    expect(randomMilkdropPreset(first.id, () => 0)).not.toBe(first)
    expect(randomMilkdropPreset(first.id, () => 0.999)).not.toBe(first)
  })

  it('manages liked presets, pools, and sequential or randomized cycling', () => {
    const a = MILKDROP_PRESETS[5]!
    const b = MILKDROP_PRESETS[20]!
    const c = MILKDROP_PRESETS[50]!
    const outside = MILKDROP_PRESETS[0]!

    expect(milkdropCycleSource('liked')).toBe('liked')
    expect(milkdropCycleSource('all')).toBe('all')
    expect(milkdropCycleSource('featured')).toBe('all')

    let liked = toggleLikedMilkdropPreset([], b.id)
    liked = toggleLikedMilkdropPreset(liked, a.id)
    liked = toggleLikedMilkdropPreset(liked, 'unknown-id')
    expect(liked).toEqual([b.id, a.id])
    expect(likedMilkdropPresets(liked)).toEqual([a, b])

    // Empty liked pool falls back to all presets.
    expect(milkdropPresetPool('liked', [])).toBe(MILKDROP_PRESETS)
    expect(milkdropPresetPool('all', liked)).toBe(MILKDROP_PRESETS)

    // Non-empty liked pool stays in catalog order and cycles cleanly.
    const pool = milkdropPresetPool('liked', [c.id, a.id, b.id])
    expect(pool).toEqual([a, b, c])
    expect(nextMilkdropPreset(a.id, 1, pool)).toBe(b)
    expect(nextMilkdropPreset(c.id, 1, pool)).toBe(a)
    expect(nextMilkdropPreset(a.id, -1, pool)).toBe(c)
    // Stepping from a preset outside the pool enters at its start or end.
    expect(nextMilkdropPreset(outside.id, 1, pool)).toBe(a)
    expect(nextMilkdropPreset(outside.id, -1, pool)).toBe(c)

    // Single-item pool stays on that item.
    expect(nextMilkdropPreset(a.id, 1, [a])).toBe(a)
    expect(randomMilkdropPreset(a.id, () => 0.5, [a])).toBe(a)
    expect(randomMilkdropPreset(outside.id, () => 0, [a])).toBe(a)

    // cycleMilkdropPreset supports sequential and randomized modes over the selected pool.
    expect(cycleMilkdropPreset(a.id, { source: 'liked', likedIds: [a.id, b.id, c.id], randomize: false })).toBe(b)
    expect(cycleMilkdropPreset(a.id, { source: 'liked', likedIds: [a.id, b.id, c.id], randomize: true, rng: () => 0.99 })).toBe(c)
    expect(cycleMilkdropPreset(a.id, { source: 'all', likedIds: [a.id, b.id], randomize: false })).toBe(MILKDROP_PRESETS[6])

    // Toggling off removes the preset.
    expect(toggleLikedMilkdropPreset(liked, b.id)).toEqual([a.id])
  })
})

describe('MilkdropWaveformSynth', () => {
  it('outputs centered silence (128) when bands and onset are zero', () => {
    const synth = new MilkdropWaveformSynth()
    const out = synth.synthesize({ bands: new Float32Array(32), onset: 0, width: 0 }, 1 / 60)
    expect(out.timeByteArray.length).toBe(MILKDROP_FFT_SIZE)
    expect(out.timeByteArray.every(v => v === 128)).toBe(true)
    expect(out.timeByteArrayL.every(v => v === 128)).toBe(true)
    expect(out.timeByteArrayR.every(v => v === 128)).toBe(true)
  })

  it('produces phase-coherent stereo waves that respond to bands and stereo width', () => {
    const synth = new MilkdropWaveformSynth()
    const bands = new Float32Array(32)
    bands[4] = 0.95 // bass
    bands[24] = 0.7 // highs
    const monoFrame = synth.synthesize({ bands, onset: 0.4, leftRms: 0.6, rightRms: 0.6, width: 0 }, 1 / 60)
    let monoEnergy = 0
    for (let i = 0; i < MILKDROP_FFT_SIZE; i++) {
      monoEnergy += Math.abs(monoFrame.timeByteArray[i]! - 128)
      expect(monoFrame.timeByteArrayL[i]).toBe(monoFrame.timeByteArrayR[i])
    }
    expect(monoEnergy / MILKDROP_FFT_SIZE).toBeGreaterThan(8)

    const stereoFrame = synth.synthesize({ bands, onset: 0.2, leftRms: 0.8, rightRms: 0.3, width: 0.85 }, 1 / 60)
    let stereoDiff = 0
    for (let i = 0; i < MILKDROP_FFT_SIZE; i++) {
      stereoDiff += Math.abs(stereoFrame.timeByteArrayL[i]! - stereoFrame.timeByteArrayR[i]!)
    }
    expect(stereoDiff / MILKDROP_FFT_SIZE).toBeGreaterThan(6)
  })

  it('advances smoothly across frames without resetting phase', () => {
    const synth = new MilkdropWaveformSynth()
    const bands = new Float32Array(64)
    bands[8] = 0.9
    const a = Uint8Array.from(synth.synthesize({ bands }, 1 / 60).timeByteArray)
    const b = Uint8Array.from(synth.synthesize({ bands }, 1 / 60).timeByteArray)
    let diff = 0
    for (let i = 0; i < MILKDROP_FFT_SIZE; i++) diff += Math.abs(a[i]! - b[i]!)
    expect(diff).toBeGreaterThan(100)
  })

  it('matches direct trigonometric synthesis within 0/255 across stereo frames and onset transients', () => {
    const BAND_COUNT = 32
    const SAMPLE_RATE = 44_100
    const TWO_PI = Math.PI * 2
    const freqs = Float64Array.from({ length: BAND_COUNT }, (_, i) => 20 * 800 ** ((i + 0.5) / BAND_COUNT))
    const refPhases = Float64Array.from({ length: BAND_COUNT }, (_, i) => (i * 2.399963229728653) % TWO_PI)
    const clampByte = (v: number) => {
      const r = Math.round(128 + v * 127)
      return r <= 0 ? 0 : r >= 255 ? 255 : r
    }

    const synth = new MilkdropWaveformSynth()
    const bands = Float32Array.from({ length: BAND_COUNT }, (_, i) => 0.25 + 0.65 * Math.sin(i * 0.45) ** 2)
    const frames = [
      { bands, onset: 0.7, leftRms: 0.4, rightRms: 0.6, width: 0.85, dt: 1 / 60 },
      { bands, onset: 0.0, leftRms: 0.5, rightRms: 0.5, width: 0.0, dt: 1 / 120 },
      { bands, onset: 0.35, leftRms: 0.7, rightRms: 0.3, width: 0.5, dt: 1 / 60 },
    ]

    for (const f of frames) {
      const out = synth.synthesize(f, f.dt)
      const amps = Float64Array.from(f.bands, v => v * v)
      let energy = 0
      for (let k = 0; k < BAND_COUNT; k++) energy += amps[k]!
      const norm = 0.85 / Math.max(1.8, Math.sqrt(energy * 2.2))
      const stereo = f.leftRms + f.rightRms
      const leftBal = Math.min(1.35, (2 * f.leftRms) / stereo)
      const rightBal = Math.min(1.35, (2 * f.rightRms) / stereo)
      for (let k = 0; k < BAND_COUNT; k++) refPhases[k] = (refPhases[k]! + TWO_PI * freqs[k]! * f.dt) % TWO_PI
      const onsetGain = f.onset * 0.28

      let maxDiff = 0
      for (let n = 0; n < MILKDROP_FFT_SIZE; n++) {
        const t = n / SAMPLE_RATE
        let sL = 0
        let sR = 0
        for (let k = 0; k < BAND_COUNT; k++) {
          const amp = amps[k]!
          if (amp < 1e-4) continue
          const base = refPhases[k]! + TWO_PI * freqs[k]! * t
          const shift = f.width * (0.15 + 1.15 * (k / (BAND_COUNT - 1))) * Math.PI * 0.5
          sL += amp * Math.sin(base - shift)
          sR += amp * Math.sin(base + shift)
        }
        if (onsetGain > 1e-4 && n < 256) {
          const tr = Math.sin(n * 0.37 + refPhases[18]!) * (1 - n / 256) * onsetGain
          sL += tr
          sR += tr * (1 - f.width * 0.35)
        }
        const l = Math.tanh(sL * norm * leftBal)
        const r = Math.tanh(sR * norm * rightBal)
        const m = 0.5 * (l + r)
        maxDiff = Math.max(
          maxDiff,
          Math.abs(out.timeByteArray[n]! - clampByte(m)),
          Math.abs(out.timeByteArrayL[n]! - clampByte(l)),
          Math.abs(out.timeByteArrayR[n]! - clampByte(r)),
        )
      }
      expect(maxDiff).toBe(0)
    }
  })
})
