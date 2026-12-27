// @vitest-environment jsdom
import { MILKDROP_FFT_SIZE, MILKDROP_PRESETS, nextMilkdropPreset, type MilkdropAudioLevels } from '@squirmy/client-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_MILKDROP_PRESET_ID,
  loadMilkdropPreset,
  milkdropPresetLoaders,
  peekMilkdropPreset,
  presetNeedsExtraImages,
  type MilkdropPresetData,
} from '../../../../../../packages/visualizers/milkdrop/manifest.js'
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

  it('exposes lazy per-preset loaders, extra-image flags, and isolated async clones in manifest.js', async () => {
    const loaderIds = Object.keys(milkdropPresetLoaders)
    expect(loaderIds).toHaveLength(MILKDROP_PRESETS.length)
    expect(DEFAULT_MILKDROP_PRESET_ID).toBe(MILKDROP_PRESETS[0]!.id)

    for (const meta of MILKDROP_PRESETS) {
      expect(typeof milkdropPresetLoaders[meta.id]).toBe('function')
      expect(typeof presetNeedsExtraImages(meta.id)).toBe('boolean')
    }
    expect(presetNeedsExtraImages('nonexistent-preset-id')).toBe(presetNeedsExtraImages(DEFAULT_MILKDROP_PRESET_ID))

    const targetId = MILKDROP_PRESETS[5]!.id
    const first = await loadMilkdropPreset(targetId)
    const second = await loadMilkdropPreset(targetId)
    const peeked = peekMilkdropPreset(targetId)

    expect(peeked).not.toBeNull()
    expect(first).not.toBe(second)
    expect(first.baseVals).not.toBe(second.baseVals)
    expect(first.baseVals).not.toBe(peeked!.baseVals)
    first.baseVals.rating = 12345
    expect(second.baseVals.rating).toBe(milkdropPresets[targetId]!.baseVals.rating)
    expect(peeked!.baseVals.rating).toBe(milkdropPresets[targetId]!.baseVals.rating)

    const fallback = await loadMilkdropPreset('nonexistent-preset-id')
    expect(fallback.baseVals).toEqual(milkdropPresets[DEFAULT_MILKDROP_PRESET_ID]!.baseVals)
  })

  it('optimizes large gmegabuf/megabuf zero-fill loops with .fill(0) while preserving exact buffer and variable state', () => {
    const g = globalThis as Record<string, unknown>
    const prevDiv = g.div
    const prevRandint = g.randint
    const prevPow = g.pow
    g.div = (x: number, y: number) => (y === 0 ? 0 : x / y)
    g.randint = () => 0
    g.pow = Math.pow
    try {
      // Full-buffer 1,048,576 zero-fill in Flexi - alien fish pond
      const alien = milkdropPresets['Flexi - alien fish pond']!
      expect(alien.init_eqs.toString()).toContain('.fill(0)')
      const fullBuf = new Array<number>(1_048_576).fill(7)
      const alienState: Record<string, unknown> = { ...alien.baseVals, gmegabuf: fullBuf, megabuf: new Array<number>(1_048_576).fill(9), fps: 60, time: 0, frame: 0 }
      alien.init_eqs(alienState)
      expect(alienState.i).toBe(1_048_576)
      expect(fullBuf[2000]).toBe(0)
      expect(fullBuf[1_048_575]).toBe(0)

      // Partial-buffer 200,000 zero-fill in Star Nova v7b preserves untouched tail slots
      const starNova = milkdropPresets['Fumbling_Foo & Flexi, Martin, Orb, Unchained - Star Nova v7b']!
      expect(starNova.init_eqs.toString()).toMatch(/\.fill\(\s*0\s*,\s*0\s*,\s*(?:200000|2e5)\s*\)/i)
      const partialG = new Array<number>(1_048_576).fill(7)
      const partialM = new Array<number>(1_048_576).fill(9)
      const starState: Record<string, unknown> = { ...starNova.baseVals, gmegabuf: partialG, megabuf: partialM, fps: 60, time: 0, frame: 0 }
      starNova.init_eqs(starState)
      expect(starState.index).toBe(200_000)
      expect(partialG[0]).toBe(0)
      expect(partialG[199_999]).toBe(0)
      expect(partialG[200_000]).toBe(7)
      expect(partialM[0]).toBe(0)
      expect(partialM[199_999]).toBe(0)
      expect(partialM[200_000]).toBe(9)
    } finally {
      g.div = prevDiv
      g.randint = prevRandint
      g.pow = prevPow
    }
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
  afterEach(() => {
    vi.doUnmock('butterchurn/lib/butterchurn.min.js')
    vi.doUnmock('butterchurn/lib/butterchurnExtraImages.min.js')
    vi.doUnmock('../../../../../../packages/visualizers/milkdrop/manifest.js')
    vi.resetModules()
  })

  it('throws cleanly when WebGL 2 is unavailable', () => {
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockReturnValue(null)
    expect(() => createMilkdropRenderer(canvas, MILKDROP_PRESETS[0]!.id)).toThrow('WebGL 2 unavailable')
  })

  it('lazily loads only the active preset, flushes a paused first draw, cancels stale loads, prefetches on blend, and skips extra images unless needed', async () => {
    vi.resetModules()

    const mockVisualizer = {
      loadPreset: vi.fn(),
      loadExtraImages: vi.fn(),
      setRendererSize: vi.fn(),
      render: vi.fn(),
    }
    const getExtraImages = vi.fn(() => ({ cells: { data: 'data:image/png;base64,', width: 1, height: 1 } }))

    const makeFakePreset = (tag: number): MilkdropPresetData => ({
      baseVals: { rating: tag },
      shapes: [],
      waves: [],
      init_eqs: a => a,
      frame_eqs: a => a,
      pixel_eqs: '',
      warp: '',
      comp: '',
    })

    const deferred = new Map<string, { promise: Promise<MilkdropPresetData>; resolve: (value: MilkdropPresetData) => void }>()
    const defer = (id: string) => {
      let resolve!: (value: MilkdropPresetData) => void
      const promise = new Promise<MilkdropPresetData>(res => { resolve = res })
      deferred.set(id, { promise, resolve })
      return promise
    }

    const firstId = MILKDROP_PRESETS[0]!.id
    const secondId = MILKDROP_PRESETS[1]!.id
    const extraId = MILKDROP_PRESETS[2]!.id
    const loadMilkdropPresetMock = vi.fn((id: string) => defer(id))
    const prefetchMilkdropPresetMock = vi.fn()

    vi.doMock('butterchurn/lib/butterchurn.min.js', () => ({
      default: { createVisualizer: vi.fn(() => mockVisualizer) },
    }))
    vi.doMock('butterchurn/lib/butterchurnExtraImages.min.js', () => ({
      default: { getImages: getExtraImages },
    }))
    vi.doMock('../../../../../../packages/visualizers/milkdrop/manifest.js', () => ({
      loadMilkdropPreset: loadMilkdropPresetMock,
      peekMilkdropPreset: () => null,
      prefetchMilkdropPreset: prefetchMilkdropPresetMock,
      presetNeedsExtraImages: (id: string) => id === extraId,
    }))

    const { createMilkdropRenderer: createMockedRenderer } = await import('./milkdrop')
    const canvas = document.createElement('canvas')
    const mockGl = {
      isContextLost: () => false,
      useProgram: vi.fn(),
      bindFramebuffer: vi.fn(),
      bindTexture: vi.fn(),
      getExtension: vi.fn(() => null),
    }
    vi.spyOn(canvas, 'getContext').mockReturnValue(mockGl as unknown as WebGL2RenderingContext)

    const levels: MilkdropAudioLevels = {
      timeByteArray: new Uint8Array(MILKDROP_FFT_SIZE).fill(128),
      timeByteArrayL: new Uint8Array(MILKDROP_FFT_SIZE).fill(128),
      timeByteArrayR: new Uint8Array(MILKDROP_FFT_SIZE).fill(128),
    }

    const renderer = createMockedRenderer(canvas, firstId)
    expect(loadMilkdropPresetMock).toHaveBeenCalledTimes(1)
    expect(loadMilkdropPresetMock).toHaveBeenCalledWith(firstId)
    expect(getExtraImages).not.toHaveBeenCalled()
    expect(prefetchMilkdropPresetMock).not.toHaveBeenCalled()

    // Draw before the initial preset resolves: deferred and flushed once loaded.
    renderer.draw(1 / 60, levels)
    expect(mockVisualizer.render).not.toHaveBeenCalled()

    deferred.get(firstId)!.resolve(makeFakePreset(1))
    await vi.waitFor(() => expect(mockVisualizer.loadPreset).toHaveBeenCalledTimes(1))
    expect(mockVisualizer.loadPreset).toHaveBeenLastCalledWith(expect.objectContaining({ baseVals: { rating: 1 } }), 0)
    expect(mockVisualizer.render).toHaveBeenCalledTimes(1)
    expect(mockVisualizer.loadExtraImages).not.toHaveBeenCalled()

    // Switch with blend to secondId, then supersede with extraId before secondId resolves.
    renderer.loadPreset(secondId, 2.7)
    expect(prefetchMilkdropPresetMock).toHaveBeenCalledWith(nextMilkdropPreset(secondId, 1).id)
    renderer.loadPreset(extraId, 2.7)

    // Resolving the stale secondId load must be ignored.
    deferred.get(secondId)!.resolve(makeFakePreset(2))
    await Promise.resolve()
    await Promise.resolve()
    expect(mockVisualizer.loadPreset).toHaveBeenCalledTimes(1)

    // Resolving extraId loads extra images on demand and applies extraId with the requested blend.
    deferred.get(extraId)!.resolve(makeFakePreset(3))
    await vi.waitFor(() => expect(mockVisualizer.loadPreset).toHaveBeenCalledTimes(2))
    expect(getExtraImages).toHaveBeenCalledTimes(1)
    expect(mockVisualizer.loadExtraImages).toHaveBeenCalledTimes(1)
    expect(mockVisualizer.loadPreset).toHaveBeenLastCalledWith(expect.objectContaining({ baseVals: { rating: 3 } }), 2.7)

    renderer.dispose()
  })
})
