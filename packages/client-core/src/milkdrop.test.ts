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
})
