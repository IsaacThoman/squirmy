import { describe, expect, it } from 'vitest'
import {
  MILKDROP_FFT_SIZE,
  MILKDROP_PRESETS,
  MilkdropWaveformSynth,
  milkdropPreset,
  nextMilkdropPreset,
  randomMilkdropPreset,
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
  it('exposes all 100 curated presets with featured legends first', () => {
    expect(MILKDROP_PRESETS.length).toBe(100)
    expect(MILKDROP_PRESETS[0]!.featured).toBe(true)
    expect(MILKDROP_PRESETS[0]!.id).toBe('Flexi, martin + geiss - dedicated to the sherwin maxawow')
    const ids = new Set(MILKDROP_PRESETS.map(p => p.id))
    expect(ids.size).toBe(100)
  })

  it('resolves by id or index and wraps cleanly on next/previous', () => {
    const first = MILKDROP_PRESETS[0]!
    const last = MILKDROP_PRESETS[MILKDROP_PRESETS.length - 1]!
    expect(milkdropPreset(first.id)).toBe(first)
    expect(milkdropPreset(last.index)).toBe(last)
    expect(milkdropPreset('missing')).toBe(first)
    expect(nextMilkdropPreset(last.id, 1)).toBe(first)
    expect(nextMilkdropPreset(first.id, -1)).toBe(last)
  })

  it('excludes the current preset when picking a random preset', () => {
    const first = MILKDROP_PRESETS[0]!
    expect(randomMilkdropPreset(first.id, () => 0)).not.toBe(first)
    expect(randomMilkdropPreset(first.id, () => 0.999)).not.toBe(first)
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
