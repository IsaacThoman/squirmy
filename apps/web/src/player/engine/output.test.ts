import { automaticParametricPreamp, biquadCoefficients } from '@squirmy/client-core'
import type { ParametricFilter } from '@squirmy/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_EQUALIZER, EQ_BANDS, EQ_PRESETS, eqGains, equalizerCurve, FLAT, isFlatParametric, parseEqualizer, preampDb, resolvePreampDb,
  type EqualizerCurve,
} from './equalizer'
import { EngineOutput, OutputChain, STEREO_ANALYSER_FFT_SIZE } from './output'

type Event = [kind: string, value: number, at: number]

/** An `AudioParam` that records its automation and takes each value as soon as it is asked for. */
class FakeParam {
  value: number
  readonly events: Event[] = []
  constructor(value: number) { this.value = value }
  setValueAtTime(value: number, at: number) { this.events.push(['set', value, at]); this.value = value }
  setTargetAtTime(value: number, at: number) { this.events.push(['target', value, at]); this.value = value }
  linearRampToValueAtTime(value: number, at: number) { this.events.push(['ramp', value, at]); this.value = value }
  cancelScheduledValues() {}
}

class FakeNode {
  readonly outputs = new Set<FakeNode>()
  readonly channelOutputs = new Map<number, Set<FakeNode>>()
  readonly name: string
  constructor(name: string) { this.name = name }
  connect(next: FakeNode, output?: number) {
    this.outputs.add(next)
    if (output !== undefined) {
      if (!this.channelOutputs.has(output)) this.channelOutputs.set(output, new Set())
      this.channelOutputs.get(output)!.add(next)
    }
    return next
  }
  disconnect(next?: FakeNode) {
    if (next) {
      this.outputs.delete(next)
      for (const set of this.channelOutputs.values()) set.delete(next)
    } else {
      this.outputs.clear()
      this.channelOutputs.clear()
    }
  }
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam(1)
}

class FakeFilter extends FakeNode {
  type = 'lowpass'
  readonly frequency = new FakeParam(350)
  readonly Q = new FakeParam(1)
  readonly gain = new FakeParam(0)
}

class FakeIIRFilter extends FakeNode {
  readonly feedforward: number[]
  readonly feedback: number[]
  constructor(name: string, feedforward: number[], feedback: number[]) {
    super(name)
    this.feedforward = feedforward
    this.feedback = feedback
  }
}

class FakeAnalyser extends FakeNode {
  fftSize = 2048
  smoothingTimeConstant = 0.8
}

class FakeSplitter extends FakeNode {
  readonly channelCount: number
  constructor(name: string, channels: number) {
    super(name)
    this.channelCount = channels
  }
}

class FakeContext {
  currentTime = 5
  sampleRate = 48_000
  analyser: FakeAnalyser | null = null
  readonly analysers: FakeAnalyser[] = []
  readonly splitters: FakeSplitter[] = []
  readonly destination = new FakeNode('destination')
  readonly gains: FakeGain[] = []
  readonly filters: FakeFilter[] = []
  readonly iirFilters: FakeIIRFilter[] = []
  setSinkId = vi.fn(async (_id: string) => {})
  createGain() {
    const node = new FakeGain(`gain ${this.gains.length}`)
    this.gains.push(node)
    return node
  }
  createBiquadFilter() {
    const node = new FakeFilter(`filter ${this.filters.length}`)
    this.filters.push(node)
    return node
  }
  createIIRFilter(feedforward: number[], feedback: number[]) {
    const node = new FakeIIRFilter(`iir ${this.iirFilters.length}`, feedforward, feedback)
    this.iirFilters.push(node)
    return node
  }
  createAnalyser() {
    const node = new FakeAnalyser(`analyser ${this.analysers.length}`)
    this.analysers.push(node)
    this.analyser = node
    return node
  }
  createChannelSplitter(channels = 2) {
    const node = new FakeSplitter(`splitter ${this.splitters.length}`, channels)
    this.splitters.push(node)
    return node
  }
}

const limiterNode = () => new FakeNode('limiter')

function chainOn(context: FakeContext, createLimiter: (() => Promise<FakeNode>) | null = async () => limiterNode(), onLimiterChange = () => {}) {
  return new OutputChain(context as unknown as BaseAudioContext, context.destination as unknown as AudioNode, {
    createLimiter: createLimiter as unknown as (context: BaseAudioContext) => Promise<AudioNode>,
    onLimiterChange,
  })
}

/** Every node `from` reaches. */
function reach(from: FakeNode, seen = new Set<FakeNode>()): Set<FakeNode> {
  for (const next of from.outputs) {
    if (seen.has(next)) continue
    seen.add(next)
    reach(next, seen)
  }
  return seen
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('OutputChain', () => {
  it('lets the playing bars listen after the equalizer, unsmoothed, without being heard', async () => {
    const context = new FakeContext()
    const chain = chainOn(context)
    await flush()
    const analyser = context.analyser!
    expect(chain.analyser).toBe(analyser)
    expect(analyser.smoothingTimeConstant).toBe(0)
    expect(analyser.outputs.size).toBe(0)
    const [input] = context.gains
    expect(reach(input!).has(analyser)).toBe(true)
    const filters = context.filters.at(-1)!
    // Graphic filters stay disconnected while dry, and feed the analyser once enabled.
    expect(reach(filters).has(analyser)).toBe(false)
    chain.setEqualizer(eqGains({ preset: 'bassBoost', custom: [] }))
    expect(reach(filters).has(analyser)).toBe(true)
    const output = new EngineOutput()
    expect(output.analyser()).toBeNull()
    output.attach(context as unknown as BaseAudioContext, context.destination as unknown as AudioNode, { createLimiter: null })
    expect(output.analyser()).toBe(context.analyser)
  })

  it('connects the graphic EQ filters lazily and disconnects them after fading back to dry', () => {
    vi.useFakeTimers()
    try {
      const context = new FakeContext()
      const chain = chainOn(context)
      const [input, , , , preamp] = context.gains
      const lastFilter = context.filters.at(-1)!
      expect(input!.outputs.has(preamp!)).toBe(false)
      expect(lastFilter.outputs.size).toBe(0)

      chain.setEqualizer(eqGains({ preset: 'bassBoost', custom: [] }))
      expect(input!.outputs.has(preamp!)).toBe(true)
      expect(reach(preamp!).has(context.analyser!)).toBe(true)

      chain.setEqualizer(null)
      // Still connected while the crossfade finishes.
      expect(input!.outputs.has(preamp!)).toBe(true)
      vi.advanceTimersByTime(50)
      expect(input!.outputs.has(preamp!)).toBe(false)
      expect(lastFilter.outputs.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs ten peaking filters an octave apart, out of what plays while the equalizer is flat', () => {
    const context = new FakeContext()
    const chain = chainOn(context)
    expect(context.filters.map(filter => [filter.type, filter.frequency.value])).toEqual(EQ_BANDS.map(frequency => ['peaking', frequency]))
    const [, , dry, wet] = context.gains
    expect([dry!.gain.value, wet!.gain.value]).toEqual([1, 0])
    chain.setEqualizer(null)
    expect([dry!.gain.value, wet!.gain.value]).toEqual([1, 0])
    expect(context.filters.every(filter => filter.gain.events.length === 0)).toBe(true)
  })

  it('fades the filters in with a preamp of minus the largest boost, and glides between settings', () => {
    const context = new FakeContext()
    const chain = chainOn(context)
    const [, , dry, wet, preamp] = context.gains
    const bass = eqGains({ preset: 'bassBoost', custom: [] })
    chain.setEqualizer(bass)
    // Out of the chain until now, the filters take their gains at once; the paths cross over 10 ms.
    expect(context.filters.map(filter => filter.gain.events)).toEqual(bass.map(gain => [['set', gain, 5]]))
    expect(preamp!.gain.value).toBeCloseTo(10 ** (-6 / 20), 6)
    expect(wet!.gain.events).toEqual([['set', 0, 5], ['ramp', 1, 5.01]])
    expect(dry!.gain.events).toEqual([['set', 1, 5], ['ramp', 0, 5.01]])
    context.currentTime = 6
    chain.setEqualizer(eqGains({ preset: 'trebleBoost', custom: [] }))
    expect(context.filters.at(-1)!.gain.events.at(-1)).toEqual(['target', 6, 6])
    expect(wet!.gain.events).toHaveLength(2)
    // Flat again: the filters fade out, and the samples pass as they are.
    chain.setEqualizer(EQ_PRESETS[0]!.gains)
    expect(wet!.gain.events.at(-1)).toEqual(['ramp', 0, 6.01])
    expect(dry!.gain.events.at(-1)).toEqual(['ramp', 1, 6.01])
  })

  it('holds gains to 1 until the limiter is in the chain, then lets them through', async () => {
    const context = new FakeContext()
    const changed = vi.fn()
    const limiter = limiterNode()
    const chain = chainOn(context, async () => limiter, changed)
    const [input, bus] = context.gains
    expect(chain.limiting).toBe(false)
    expect(chain.headroom(2)).toBe(1)
    expect(chain.headroom(0.5)).toBe(0.5)
    // Meanwhile the output plays without it.
    expect([...bus!.outputs]).toEqual([context.analyser, context.destination])
    await flush()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(chain.limiting).toBe(true)
    expect(chain.headroom(2)).toBe(2)
    expect([...bus!.outputs]).toEqual([context.analyser, limiter])
    expect([...limiter.outputs]).toEqual([context.destination])
    expect(reach(input!).has(context.destination as FakeNode)).toBe(true)
  })

  it('stays at unity gain when the limiter cannot load, or cannot run here', async () => {
    const context = new FakeContext()
    const changed = vi.fn()
    const failed = chainOn(context, () => Promise.reject(new Error('blocked')), changed)
    await flush()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(failed.headroom(2)).toBe(1)
    const none = chainOn(new FakeContext(), null)
    expect(none.limiting).toBe(false)
    expect(none.headroom(3)).toBe(1)
  })

  it('plays through the output device asked for', async () => {
    const context = new FakeContext()
    const chain = chainOn(context)
    await chain.setSink('speakers')
    expect(context.setSinkId).toHaveBeenCalledWith('speakers')
    const without = new FakeContext() as Partial<FakeContext>
    delete without.setSinkId
    await expect(chainOn(without as FakeContext).setSink('speakers')).rejects.toThrow(/cannot choose/)
  })

  it('attaches stereo L/R analysers lazily on demand with ref counting and disconnects on final release', () => {
    const context = new FakeContext()
    const chain = chainOn(context, null)
    const [, bus] = context.gains
    // Default bus outputs are untouched until stereo analysers are acquired.
    expect([...bus!.outputs]).toEqual([chain.analyser, context.destination])
    expect(context.splitters).toHaveLength(0)

    const first = chain.acquireStereoAnalysers()
    expect(first).not.toBeNull()
    expect(context.splitters).toHaveLength(1)
    const splitter = context.splitters[0]!
    expect(splitter.channelCount).toBe(2)
    expect([...bus!.outputs]).toEqual([chain.analyser, context.destination, splitter])
    expect((first!.left as unknown as FakeAnalyser).fftSize).toBe(STEREO_ANALYSER_FFT_SIZE)
    expect((first!.left as unknown as FakeAnalyser).smoothingTimeConstant).toBe(0)
    expect((first!.right as unknown as FakeAnalyser).fftSize).toBe(STEREO_ANALYSER_FFT_SIZE)
    expect((first!.right as unknown as FakeAnalyser).smoothingTimeConstant).toBe(0)
    expect([...(splitter.channelOutputs.get(0) ?? [])]).toEqual([first!.left])
    expect([...(splitter.channelOutputs.get(1) ?? [])]).toEqual([first!.right])

    // Concurrent acquire reuses the same nodes.
    const second = chain.acquireStereoAnalysers()
    expect(second).not.toBeNull()
    expect(context.splitters).toHaveLength(1)
    expect(second!.left).toBe(first!.left)
    expect(second!.right).toBe(first!.right)

    // Releasing the first handle (even twice) keeps the splitter connected for the second holder.
    first!.release()
    first!.release()
    expect(bus!.outputs.has(splitter)).toBe(true)

    // Final release cleanly disconnects the splitter and restores default bus outputs.
    second!.release()
    expect([...bus!.outputs]).toEqual([chain.analyser, context.destination])
    expect(splitter.outputs.size).toBe(0)

    // Disposing while acquired disconnects everything and refuses further acquires.
    const third = chain.acquireStereoAnalysers()
    expect(third).not.toBeNull()
    expect(context.splitters).toHaveLength(2)
    chain.dispose()
    expect(context.splitters[1]!.outputs.size).toBe(0)
    expect(chain.acquireStereoAnalysers()).toBeNull()

    // Contexts without createChannelSplitter gracefully return null.
    const noSplitter = new FakeContext() as Partial<FakeContext>
    noSplitter.createChannelSplitter = undefined
    expect(chainOn(noSplitter as FakeContext, null).acquireStereoAnalysers()).toBeNull()
  })

  describe('parametric mode', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('builds peaking, standard-Q shelf, and custom-Q IIR shelf filters and skips bypassed/Nyquist filters', () => {
      vi.useFakeTimers()
      const context = new FakeContext()
      const chain = chainOn(context, null)
      const [input, bus, dry, wet] = context.gains
      const customLowShelf: ParametricFilter = { type: 'lowshelf', frequencyHz: 105, gainDb: 5.5, q: 0.5 }
      const filters: ParametricFilter[] = [
        customLowShelf,
        { type: 'peaking', frequencyHz: 1400, gainDb: -2.8, q: 1.83 },
        { type: 'highshelf', frequencyHz: 8000, gainDb: 3.0, q: 0.71 },
        { type: 'peaking', frequencyHz: 500, gainDb: 4, q: 1.0, enabled: false },
        { type: 'peaking', frequencyHz: 2000, gainDb: 0, q: 1.0 },
        { type: 'peaking', frequencyHz: 23_800, gainDb: 6, q: 2.0 },
      ]

      chain.setEqualizer({ mode: 'parametric', filters, preampDb: null })

      // Graphic wet stays 0; dry fades to 0; parametric wet fades to 1.
      expect(wet!.gain.value).toBe(0)
      expect(dry!.gain.events).toEqual([['set', 1, 5], ['ramp', 0, 5.01]])
      const paramPreamp = context.gains[5]!
      const paramWet = context.gains[6]!
      expect(paramWet.gain.events).toEqual([['set', 0, 5], ['ramp', 1, 5.01]])
      expect(paramPreamp.gain.value).toBeCloseTo(10 ** (automaticParametricPreamp(filters, 48_000) / 20), 6)

      // Custom-Q lowshelf uses IIRFilterNode with exact RBJ coefficients.
      expect(context.iirFilters).toHaveLength(1)
      const [b0, b1, b2, a1, a2] = biquadCoefficients(customLowShelf, 48_000)!
      expect(context.iirFilters[0]!.feedforward).toEqual([b0, b1, b2])
      expect(context.iirFilters[0]!.feedback).toEqual([1, a1, a2])

      // Peaking and near-SQRT1_2 highshelf use BiquadFilterNode (after the 10 graphic bands).
      const extraBiquads = context.filters.slice(EQ_BANDS.length)
      expect(extraBiquads).toHaveLength(2)
      expect(extraBiquads[0]!.type).toBe('peaking')
      expect(extraBiquads[0]!.frequency.value).toBe(1400)
      expect(extraBiquads[0]!.Q.value).toBe(1.83)
      expect(extraBiquads[0]!.gain.value).toBe(-2.8)
      expect(extraBiquads[1]!.type).toBe('highshelf')
      expect(extraBiquads[1]!.frequency.value).toBe(8000)
      expect(extraBiquads[1]!.gain.value).toBe(3.0)

      // Graph topology: input -> paramPreamp -> iir -> peak -> highshelf -> paramWet -> bus.
      expect(input!.outputs.has(paramPreamp)).toBe(true)
      expect([...paramPreamp.outputs]).toEqual([context.iirFilters[0]])
      expect([...context.iirFilters[0]!.outputs]).toEqual([extraBiquads[0]])
      expect([...extraBiquads[0]!.outputs]).toEqual([extraBiquads[1]])
      expect([...extraBiquads[1]!.outputs]).toEqual([paramWet])
      expect([...paramWet.outputs]).toEqual([bus])
      chain.dispose()
    })

    it('falls back to BiquadFilterNode for custom-Q shelves when createIIRFilter is unavailable', () => {
      const context = new FakeContext() as Partial<FakeContext>
      context.createIIRFilter = undefined
      const full = context as FakeContext
      const chain = chainOn(full, null)
      chain.setEqualizer({
        mode: 'parametric',
        filters: [{ type: 'highshelf', frequencyHz: 6000, gainDb: -3, q: 1.5 }],
        preampDb: -1,
      })
      const extraBiquads = full.filters.slice(EQ_BANDS.length)
      expect(extraBiquads).toHaveLength(1)
      expect(extraBiquads[0]!.type).toBe('highshelf')
      expect(extraBiquads[0]!.frequency.value).toBe(6000)
      expect(extraBiquads[0]!.gain.value).toBe(-3)
      expect(full.gains[5]!.gain.value).toBeCloseTo(10 ** (-1 / 20), 6)
      chain.dispose()
    })

    it('bypasses to dry when parametric filters are all flat or disabled and preamp is 0', () => {
      vi.useFakeTimers()
      const context = new FakeContext()
      const chain = chainOn(context, null)
      const [input, , dry] = context.gains

      chain.setEqualizer({
        mode: 'parametric',
        filters: [
          { type: 'peaking', frequencyHz: 1000, gainDb: 0, q: 1.41 },
          { type: 'lowshelf', frequencyHz: 100, gainDb: 4, q: 0.71, enabled: false },
        ],
        preampDb: null,
      })
      expect(dry!.gain.value).toBe(1)
      expect(context.gains).toHaveLength(5)

      // Activate parametric, then return to disabled/zero filters -> fades back to dry and retires nodes.
      chain.setEqualizer({
        mode: 'parametric',
        filters: [{ type: 'peaking', frequencyHz: 1000, gainDb: 3, q: 1.41 }],
        preampDb: -3,
      })
      const paramPreamp = context.gains[5]!
      const paramWet = context.gains[6]!
      expect(dry!.gain.value).toBe(0)
      expect(paramWet.gain.value).toBe(1)

      context.currentTime = 6
      chain.setEqualizer({
        mode: 'parametric',
        filters: [{ type: 'peaking', frequencyHz: 1000, gainDb: 3, q: 1.41, enabled: false }],
        preampDb: 0,
      })
      expect(dry!.gain.events.at(-1)).toEqual(['ramp', 1, 6.01])
      expect(paramWet.gain.events.at(-1)).toEqual(['ramp', 0, 6.01])
      // Still connected during the 10 ms fade-out, then disconnected once the timer fires.
      expect(input!.outputs.has(paramPreamp)).toBe(true)
      vi.advanceTimersByTime(50)
      expect(input!.outputs.has(paramPreamp)).toBe(false)
      expect(paramPreamp.outputs.size).toBe(0)
      expect(paramWet.outputs.size).toBe(0)
      chain.dispose()
    })

    it('switches smoothly between graphic and parametric modes and disconnects retired branches', () => {
      vi.useFakeTimers()
      const context = new FakeContext()
      const chain = chainOn(context, null)
      const [input, , dry, graphicWet] = context.gains

      // Dry -> Graphic
      chain.setEqualizer({ mode: 'graphic', bandsDb: eqGains({ preset: 'bassBoost', custom: FLAT }), preampDb: null })
      expect(dry!.gain.value).toBe(0)
      expect(graphicWet!.gain.value).toBe(1)

      // Graphic -> Parametric 1
      context.currentTime = 6
      chain.setEqualizer({
        mode: 'parametric',
        filters: [{ type: 'peaking', frequencyHz: 1000, gainDb: 4, q: 2 }],
        preampDb: -4,
      })
      const param1Preamp = context.gains[5]!
      const param1Wet = context.gains[6]!
      const param1Filter = context.filters[EQ_BANDS.length]!
      expect(graphicWet!.gain.events.at(-1)).toEqual(['ramp', 0, 6.01])
      expect(param1Wet.gain.events).toEqual([['set', 0, 6], ['ramp', 1, 6.01]])
      expect(dry!.gain.value).toBe(0)

      // Parametric 1 -> Parametric 2
      context.currentTime = 7
      chain.setEqualizer({
        mode: 'parametric',
        filters: [{ type: 'peaking', frequencyHz: 2500, gainDb: -3, q: 1.5 }],
        preampDb: 0,
      })
      const param2Preamp = context.gains[7]!
      const param2Wet = context.gains[8]!
      expect(param1Wet.gain.events.at(-1)).toEqual(['ramp', 0, 7.01])
      expect(param2Wet.gain.events).toEqual([['set', 0, 7], ['ramp', 1, 7.01]])
      vi.advanceTimersByTime(50)
      expect(input!.outputs.has(param1Preamp)).toBe(false)
      expect(param1Filter.outputs.size).toBe(0)
      expect(param1Wet.outputs.size).toBe(0)
      expect(input!.outputs.has(param2Preamp)).toBe(true)

      // Parametric 2 -> Graphic
      context.currentTime = 8
      chain.setEqualizer({ mode: 'graphic', bandsDb: eqGains({ preset: 'vocal', custom: FLAT }), preampDb: null })
      expect(param2Wet.gain.events.at(-1)).toEqual(['ramp', 0, 8.01])
      expect(graphicWet!.gain.events.at(-1)).toEqual(['ramp', 1, 8.01])
      vi.advanceTimersByTime(50)
      expect(input!.outputs.has(param2Preamp)).toBe(false)
      expect(param2Wet.outputs.size).toBe(0)
      chain.dispose()
    })

    it('disconnects active and retiring parametric nodes immediately on dispose() without leaked timers', () => {
      vi.useFakeTimers()
      const context = new FakeContext()
      const chain = chainOn(context, null)
      const [input] = context.gains

      chain.setEqualizer({
        mode: 'parametric',
        filters: [{ type: 'peaking', frequencyHz: 1000, gainDb: 3, q: 1.41 }],
        preampDb: -3,
      })
      const param1Preamp = context.gains[5]!
      const param1Wet = context.gains[6]!
      const param1Filter = context.filters[EQ_BANDS.length]!

      // Trigger a crossfade so param1 is retiring while param2 is active.
      context.currentTime = 6
      chain.setEqualizer({
        mode: 'parametric',
        filters: [{ type: 'lowshelf', frequencyHz: 100, gainDb: 5, q: 0.4 }],
        preampDb: -5,
      })
      const param2Preamp = context.gains[7]!
      const param2Wet = context.gains[8]!
      const param2Iir = context.iirFilters[0]!

      expect(vi.getTimerCount()).toBe(1)
      chain.dispose()
      expect(vi.getTimerCount()).toBe(0)
      for (const node of [input!, param1Preamp, param1Filter, param1Wet, param2Preamp, param2Iir, param2Wet]) {
        expect(node.outputs.size).toBe(0)
      }
      // Subsequent calls after dispose are ignored and schedule no timers.
      chain.setEqualizer({ mode: 'parametric', filters: [{ type: 'peaking', frequencyHz: 500, gainDb: 2, q: 1 }], preampDb: -2 })
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})

describe('EngineOutput', () => {
  it('preserves a manual preamp even when all ten bands are flat, then returns to automatic', () => {
    const output = new EngineOutput()
    output.setEqualizer(Array(10).fill(0), -4)
    const context = new FakeContext()
    output.attach(context as unknown as BaseAudioContext, context.destination as unknown as AudioNode, { createLimiter: null })
    const [, , dry, wet, preamp] = context.gains
    expect([dry!.gain.value, wet!.gain.value]).toEqual([0, 1])
    expect(preamp!.gain.value).toBeCloseTo(10 ** (-4 / 20), 6)
    output.setEqualizer(EQ_PRESETS[1]!.gains, null)
    expect(preamp!.gain.value).toBeCloseTo(10 ** (-6 / 20), 6)
    output.setEqualizer(null)
    expect([dry!.gain.value, wet!.gain.value]).toEqual([1, 0])
  })

  it('applies what was set before the audio context existed once it does', async () => {
    const output = new EngineOutput()
    output.setEqualizer(eqGains({ preset: 'vocal', custom: [] }))
    const unavailable = vi.fn()
    await output.setSink('headphones', unavailable)
    expect(output.headroom(2)).toBe(1)
    const context = new FakeContext()
    context.setSinkId.mockRejectedValueOnce(new Error('gone'))
    output.attach(context as unknown as BaseAudioContext, context.destination as unknown as AudioNode, { createLimiter: async () => limiterNode() as unknown as AudioNode })
    expect(context.filters[6]!.gain.value).toBe(3.5)
    expect(context.setSinkId).toHaveBeenCalledWith('headphones')
    await flush()
    expect(output.headroom(2)).toBe(2)
    expect(unavailable).toHaveBeenCalledOnce()
  })
})

describe('equalizer', () => {
  it('has the iOS app\'s presets, and the user\'s own bands', () => {
    expect(EQ_PRESETS.map(preset => preset.label)).toEqual(['Off', 'Bass boost', 'Bass reducer', 'Treble boost', 'Vocal', 'Late night'])
    expect(EQ_PRESETS.every(preset => preset.gains.length === EQ_BANDS.length)).toBe(true)
    const custom = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    expect(eqGains({ preset: 'custom', custom })).toBe(custom)
    expect(eqGains({ preset: 'off', custom })).toEqual(Array(10).fill(0))
    expect(preampDb([-3, 2, 5])).toBe(-5)
    expect(preampDb([-3, -2])).toBe(0)
  })

  it('reads a stored setting safely', () => {
    expect(parseEqualizer(null)).toBe(DEFAULT_EQUALIZER)
    expect(parseEqualizer({ preset: 'bassBoost', custom: [1, 2] })).toEqual({ preset: 'bassBoost', custom: Array(10).fill(0) })
    // A choice stored under an earlier name is kept.
    expect(parseEqualizer({ preset: 'loudness', custom: [] }).preset).toBe('lateNight')
    expect(parseEqualizer({ preset: 'loud', custom: [20, -20, 0, 0, 0, 0, 0, 0, 0, 1] })).toEqual({ preset: 'off', custom: [12, -12, 0, 0, 0, 0, 0, 0, 0, 1] })
    expect(parseEqualizer({ preset: 'custom', custom: [0, 0, 0, 0, Number.NaN, 0, 0, 0, 0, 0] })).toEqual({ preset: 'custom', custom: Array(10).fill(0) })
    expect(parseEqualizer({
      preset: 'custom',
      mode: 'parametric',
      custom: FLAT,
      filters: [
        { type: 'peaking', frequencyHz: 1000, gainDb: 3, q: 1.41 },
        { type: 'peaking', frequencyHz: 999_999, gainDb: 3, q: 1.41 },
      ],
      preampDb: -16.5,
      source: 'oratory1990',
    })).toEqual({
      preset: 'custom',
      mode: 'parametric',
      custom: FLAT,
      filters: [{ type: 'peaking', frequencyHz: 1000, gainDb: 3, q: 1.41 }],
      preampDb: -16.5,
      source: 'oratory1990',
    })
  })

  it('resolves graphic and parametric curves and preamps', () => {
    const filters: ParametricFilter[] = [{ type: 'peaking', frequencyHz: 1000, gainDb: 4, q: 1.41 }]
    expect(isFlatParametric([])).toBe(true)
    expect(isFlatParametric([{ ...filters[0]!, enabled: false }])).toBe(true)
    expect(isFlatParametric(filters)).toBe(false)

    expect(equalizerCurve(DEFAULT_EQUALIZER)).toBeNull()
    expect(equalizerCurve({ preset: 'bassBoost', custom: FLAT })).toEqual({
      mode: 'graphic',
      bandsDb: EQ_PRESETS[1]!.gains,
      preampDb: null,
    })
    const paramCurve: EqualizerCurve = { mode: 'parametric', filters, preampDb: null }
    expect(equalizerCurve({ preset: 'custom', mode: 'parametric', custom: FLAT, filters, preampDb: null })).toEqual(paramCurve)
    expect(equalizerCurve({ preset: 'custom', mode: 'parametric', custom: FLAT, filters: [], preampDb: 0 })).toBeNull()
    expect(equalizerCurve({ preset: 'custom', mode: 'parametric', custom: FLAT, filters: [], preampDb: -3 })).toEqual({
      mode: 'parametric',
      filters: [],
      preampDb: -3,
    })
    expect(resolvePreampDb(paramCurve)).toBe(automaticParametricPreamp(filters))
    expect(resolvePreampDb({ ...paramCurve, preampDb: -6.5 })).toBe(-6.5)
    expect(resolvePreampDb({ mode: 'graphic', bandsDb: EQ_PRESETS[1]!.gains, preampDb: null })).toBe(-6)
  })
})

