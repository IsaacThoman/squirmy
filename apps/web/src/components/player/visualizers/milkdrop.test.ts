// @vitest-environment jsdom
import { MILKDROP_FFT_SIZE, MILKDROP_PRESETS } from '@squirmy/client-core'
import { describe, expect, it, vi } from 'vitest'
import { cloneMilkdropPreset, milkdropPresets } from '../../../../../../packages/visualizers/milkdrop/presets.js'
import { createMilkdropRenderer, createMilkdropStereoTap } from './milkdrop'

type MockAnalyser = {
  fftSize: number
  smoothingTimeConstant: number
  context: Record<string, unknown>
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  getByteTimeDomainData: ReturnType<typeof vi.fn>
}

function makeMockAnalyser(
  fillByte: number,
  options: { fftSize?: number; context?: Record<string, unknown> } = {},
): MockAnalyser {
  return {
    fftSize: options.fftSize ?? 2048,
    smoothingTimeConstant: 0,
    context: options.context ?? {},
    connect: vi.fn(),
    disconnect: vi.fn(),
    getByteTimeDomainData: vi.fn((target: Uint8Array) => {
      target.fill(fillByte)
    }),
  }
}

describe('MilkDrop precompiled presets (CSP safety)', () => {
  it('precompiles all 100 presets with functions and zero _eqs_str fields', () => {
    const ids = Object.keys(milkdropPresets)
    expect(ids).toHaveLength(100)
    expect(ids).toHaveLength(MILKDROP_PRESETS.length)

    for (const meta of MILKDROP_PRESETS) {
      const preset = milkdropPresets[meta.id]
      expect(preset, `missing preset ${meta.id}`).toBeDefined()
      expect(typeof preset.init_eqs).toBe('function')
      expect(typeof preset.frame_eqs).toBe('function')
      expect(preset.pixel_eqs === '' || typeof preset.pixel_eqs === 'function').toBe(true)

      for (const key of Object.keys(preset)) {
        expect(key.endsWith('_eqs_str'), `unexpected ${key} on ${meta.id}`).toBe(false)
      }

      for (const shape of preset.shapes) {
        for (const key of Object.keys(shape)) {
          expect(key.endsWith('_eqs_str'), `unexpected shape.${key} on ${meta.id}`).toBe(false)
        }
        if (shape.baseVals.enabled !== 0) {
          expect(typeof shape.init_eqs).toBe('function')
          expect(typeof shape.frame_eqs).toBe('function')
        }
      }

      for (const wave of preset.waves) {
        for (const key of Object.keys(wave)) {
          expect(key.endsWith('_eqs_str'), `unexpected wave.${key} on ${meta.id}`).toBe(false)
        }
        if (wave.baseVals.enabled !== 0) {
          expect(typeof wave.init_eqs).toBe('function')
          expect(typeof wave.frame_eqs).toBe('function')
          expect(wave.point_eqs === '' || typeof wave.point_eqs === 'function').toBe(true)
        }
      }
    }
  })

  it('cloneMilkdropPreset returns isolated baseVals copies for preset, shapes, and waves', () => {
    const id = MILKDROP_PRESETS[2]!.id
    const original = milkdropPresets[id]!
    const originalRating = original.baseVals.rating
    const originalShapeEnabled = original.shapes[0]!.baseVals.enabled
    const originalWaveEnabled = original.waves[0]!.baseVals.enabled

    const first = cloneMilkdropPreset(id)
    const second = cloneMilkdropPreset(id)

    expect(first).not.toBe(original)
    expect(first.baseVals).not.toBe(original.baseVals)
    expect(first.baseVals).not.toBe(second.baseVals)
    expect(first.shapes).not.toBe(original.shapes)
    expect(first.waves).not.toBe(original.waves)

    first.baseVals.rating = 999
    first.shapes[0]!.baseVals.enabled = 42
    first.waves[0]!.baseVals.enabled = 77

    expect(original.baseVals.rating).toBe(originalRating)
    expect(second.baseVals.rating).toBe(originalRating)
    expect(original.shapes[0]!.baseVals.enabled).toBe(originalShapeEnabled)
    expect(second.shapes[0]!.baseVals.enabled).toBe(originalShapeEnabled)
    expect(original.waves[0]!.baseVals.enabled).toBe(originalWaveEnabled)
    expect(second.waves[0]!.baseVals.enabled).toBe(originalWaveEnabled)

    const fallback = cloneMilkdropPreset('nonexistent-preset-id')
    expect(fallback.baseVals).toEqual(milkdropPresets[MILKDROP_PRESETS[0]!.id]!.baseVals)
  })
})

describe('createMilkdropStereoTap', () => {
  it('connects passive 1024-sample mono and stereo L/R analysers and disconnects cleanly', () => {
    const createdAnalysers = [
      makeMockAnalyser(140),
      makeMockAnalyser(160),
      makeMockAnalyser(100),
    ]
    let analyserIndex = 0
    const splitter = {
      connect: vi.fn(),
      disconnect: vi.fn(),
    }
    const context = {
      createAnalyser: vi.fn(() => createdAnalysers[analyserIndex++]!),
      createChannelSplitter: vi.fn(() => splitter),
    }
    const source = makeMockAnalyser(200, { fftSize: 2048, context })

    const tap = createMilkdropStereoTap(source as unknown as AnalyserNode)

    expect(tap.node).toBe(source)
    expect(source.fftSize).toBe(2048)
    expect(context.createAnalyser).toHaveBeenCalledTimes(3)
    expect(context.createChannelSplitter).toHaveBeenCalledWith(2)

    const [analyserM, analyserL, analyserR] = createdAnalysers
    for (const helper of createdAnalysers) {
      expect(helper.fftSize).toBe(MILKDROP_FFT_SIZE)
      expect(helper.smoothingTimeConstant).toBe(0)
    }

    expect(source.connect).toHaveBeenCalledWith(analyserM)
    expect(source.connect).toHaveBeenCalledWith(splitter)
    expect(splitter.connect).toHaveBeenCalledWith(analyserL, 0)
    expect(splitter.connect).toHaveBeenCalledWith(analyserR, 1)

    const levels = tap.read()
    expect(levels.timeByteArray).toHaveLength(MILKDROP_FFT_SIZE)
    expect(levels.timeByteArrayL).toHaveLength(MILKDROP_FFT_SIZE)
    expect(levels.timeByteArrayR).toHaveLength(MILKDROP_FFT_SIZE)
    expect(levels.timeByteArray[0]).toBe(140)
    expect(levels.timeByteArrayL[0]).toBe(160)
    expect(levels.timeByteArrayR[0]).toBe(100)

    tap.dispose()
    expect(source.disconnect).toHaveBeenCalledTimes(2)
    expect(source.disconnect).toHaveBeenCalledWith(analyserM)
    expect(source.disconnect).toHaveBeenCalledWith(splitter)
    expect(splitter.disconnect).toHaveBeenCalledTimes(1)
    expect(analyserM!.disconnect).toHaveBeenCalledTimes(1)
    expect(analyserL!.disconnect).toHaveBeenCalledTimes(1)
    expect(analyserR!.disconnect).toHaveBeenCalledTimes(1)

    // Disposing a second time is a safe no-op.
    tap.dispose()
    expect(source.disconnect).toHaveBeenCalledTimes(2)
  })

  it('falls back to mono copied to L/R when createChannelSplitter is absent', () => {
    const source = makeMockAnalyser(0, { fftSize: 2048, context: {} })
    source.getByteTimeDomainData.mockImplementation((target: Uint8Array) => {
      for (let i = 0; i < target.length; i++) {
        target[i] = i < 1024 ? 10 : 210
      }
    })

    const tap = createMilkdropStereoTap(source as unknown as AnalyserNode)
    expect(source.connect).not.toHaveBeenCalled()

    const levels = tap.read()
    expect(levels.timeByteArray).toHaveLength(MILKDROP_FFT_SIZE)
    expect(levels.timeByteArrayL).toHaveLength(MILKDROP_FFT_SIZE)
    expect(levels.timeByteArrayR).toHaveLength(MILKDROP_FFT_SIZE)
    // Takes the latest 1024 samples from a 2048-sample analyser and mirrors them to L and R.
    expect(levels.timeByteArray[0]).toBe(210)
    expect(levels.timeByteArray[MILKDROP_FFT_SIZE - 1]).toBe(210)
    expect(levels.timeByteArrayL).toEqual(levels.timeByteArray)
    expect(levels.timeByteArrayR).toEqual(levels.timeByteArray)

    tap.dispose()
    expect(source.disconnect).not.toHaveBeenCalled()
  })

  it('reads directly into 1024-byte buffers in fallback mode when source fftSize is 1024', () => {
    const source = makeMockAnalyser(175, { fftSize: MILKDROP_FFT_SIZE, context: {} })

    const tap = createMilkdropStereoTap(source as unknown as AnalyserNode)
    const levels = tap.read()

    expect(levels.timeByteArray[0]).toBe(175)
    expect(levels.timeByteArrayL[0]).toBe(175)
    expect(levels.timeByteArrayR[0]).toBe(175)
    tap.dispose()
  })
})

describe('createMilkdropRenderer', () => {
  it('throws cleanly when WebGL 2 is unavailable', () => {
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockReturnValue(null)
    expect(() => createMilkdropRenderer(canvas, MILKDROP_PRESETS[0]!.id)).toThrow('WebGL 2 unavailable')
  })
})
