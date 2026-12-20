import { biquadCoefficients } from '@squirmy/client-core'
import type { ParametricFilter } from '@squirmy/contracts'
import { EQ_BANDS, EQ_Q, isFlat, resolvePreampDb, type EqGains, type EqualizerCurve } from './equalizer'
import { LIMITER_PROCESSOR } from './limiter-worklet.js'

/** The analyser's window, in frames, as the native engines' (`SpectrumMeter`): about 43 ms at 48 kHz. */
export const ANALYSER_FFT_SIZE = 2048
/** The stereo waveform analysers' window, used lazily by stereo visualizers (vectorscope / dual scope). */
export const STEREO_ANALYSER_FFT_SIZE = 512

/** Ref-counted handle to stereo L/R analysers tapped off the post-EQ output bus. */
export type StereoAnalysers = {
  readonly left: AnalyserNode
  readonly right: AnalyserNode
  release: () => void
}

/** An equalizer change, or one between the filters and none, settles over this long instead of clicking. */
const EQ_RAMP_SECONDS = 0.01
/** Retired parametric branches stay connected through the crossfade, then disconnect. */
const RETIRE_MS = Math.ceil(EQ_RAMP_SECONDS * 1000) + 20
/** Shelf Q values within this of 1/√2 match Web Audio's built-in shelf `BiquadFilterNode`. */
const SHELF_Q_TOLERANCE = 0.02

type ParametricBranch = {
  preamp: GainNode
  filters: AudioNode[]
  wet: GainNode
}

type RetiringBranch = {
  branch: ParametricBranch
  timer: ReturnType<typeof setTimeout>
}

/** `AudioContext.setSinkId`, in Chromium 110 and later; not in TypeScript's DOM types yet. */
type SinkContext = BaseAudioContext & { setSinkId?: (sinkId: string) => Promise<void> }

export type OutputOptions = {
  /**
   * Makes the limiter node once its module has loaded. Defaults to the AudioWorklet in
   * limiter-worklet.js; null leaves the limiter out (no AudioWorklet: an insecure context).
   */
  createLimiter?: ((context: BaseAudioContext) => Promise<AudioNode>) | null
  /** The limiter came into the chain, or could not: gains above 1 are allowed only with it. */
  onLimiterChange?: () => void
}

/** Whether this page can run the limiter: AudioWorklet exists only in secure contexts (HTTPS, localhost). */
export function supportsLimiter(): boolean {
  return typeof AudioWorkletNode === 'function'
}

/** Whether this browser can send Web Audio to an output device of the page's choosing. */
export function supportsOutputDevice(): boolean {
  return typeof AudioContext === 'function' && 'setSinkId' in AudioContext.prototype
}

/** The default limiter: limiter-worklet.js, served from the app's own assets as the CSP's `script-src 'self'` requires. */
async function workletLimiter(context: BaseAudioContext): Promise<AudioNode> {
  await context.audioWorklet.addModule(new URL('./limiter-worklet.js', import.meta.url))
  return new AudioWorkletNode(context, LIMITER_PROCESSOR, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' })
}

/**
 * The end of the browser engines' audio graph, after each entry's own gain:
 *
 *     input ─┬──────────── dry ─┬─ limiter ─ destination
 *            └ preamp ─ 10 peaking filters ─ wet ┘
 *
 * With the equalizer flat the filters are faded out (`wet` 0, `dry` 1), so what plays is the
 * entry's samples as they are. An analyser listens to `bus` for the playing bars (`analyser`). The true-peak limiter is an AudioWorklet that loads after the
 * context starts; until it is in the chain, and if it never is, `headroom` holds gains to 1,
 * so nothing is turned up without it. The output device is the context's (`setSinkId`).
 */
export class OutputChain {
  /** Where each entry's gain node connects. */
  readonly input: GainNode
  private readonly context: SinkContext
  private readonly bus: GainNode
  private readonly dry: GainNode
  private readonly wet: GainNode
  private readonly preamp: GainNode | null
  private readonly filters: BiquadFilterNode[]
  /** What the playing bars read (`player/visualizer.ts`): the music as heard, after the equalizer. Null where the context has none (a test's). */
  readonly analyser: AnalyserNode | null
  private limiter: AudioNode | null = null
  private limiterState: 'loading' | 'ready' | 'none' = 'none'
  private mode: 'dry' | 'graphic' | 'parametric' = 'dry'
  private graphicConnected = false
  private graphicRetireTimer: ReturnType<typeof setTimeout> | null = null
  private parametric: ParametricBranch | null = null
  private parametricKey: string | null = null
  private readonly retiring = new Set<RetiringBranch>()
  private stereo: { splitter: ChannelSplitterNode; left: AnalyserNode; right: AnalyserNode; refs: number } | null = null
  private disposed = false

  constructor(context: BaseAudioContext, destination: AudioNode, options: OutputOptions = {}) {
    this.context = context
    this.input = context.createGain()
    this.bus = context.createGain()
    this.dry = context.createGain()
    this.wet = context.createGain()
    this.wet.gain.value = 0
    this.input.connect(this.dry).connect(this.bus)
    // A context without filters (a test's) plays without the equalizer.
    // The 10-band graphic branch stays disconnected while dry/parametric so Web Audio skips it.
    const filters = typeof context.createBiquadFilter === 'function'
    this.preamp = filters ? context.createGain() : null
    this.filters = filters ? EQ_BANDS.map(frequency => {
      const filter = context.createBiquadFilter()
      filter.type = 'peaking'
      filter.frequency.value = frequency
      filter.Q.value = EQ_Q
      filter.gain.value = 0
      return filter
    }) : []
    this.analyser = typeof context.createAnalyser === 'function' ? context.createAnalyser() : null
    if (this.analyser) {
      this.analyser.fftSize = ANALYSER_FFT_SIZE
      // The bars smooth over time themselves, the same way on every platform.
      this.analyser.smoothingTimeConstant = 0
      this.bus.connect(this.analyser)
    }
    // Until the limiter loads the output plays without it, held to unity gain.
    this.bus.connect(destination)
    const createLimiter = options.createLimiter === undefined ? (supportsLimiter() ? workletLimiter : null) : options.createLimiter
    if (!createLimiter) return
    this.limiterState = 'loading'
    createLimiter(context).then(
      node => {
        if (this.disposed) return
        this.limiter = node
        this.bus.disconnect(destination)
        this.bus.connect(node).connect(destination)
        this.limiterState = 'ready'
        options.onLimiterChange?.()
      },
      () => {
        if (this.disposed) return
        this.limiterState = 'none'
        options.onLimiterChange?.()
      },
    )
  }

  /** The limiter is in the chain, so a gain above 1 cannot clip. */
  get limiting(): boolean {
    return this.limiterState === 'ready'
  }

  /** `gain`, or 1 if it is more than that and the limiter is not in the chain. */
  headroom(gain: number): number {
    return this.limiting ? gain : Math.min(gain, 1)
  }

  /** Sets the equalizer curve (or legacy graphic bands in dB); flat or null bypasses to the dry path. Ramped, so a change mid-song does not click. */
  setEqualizer(gains: EqGains | EqualizerCurve | null, preamp?: number | null): void {
    if (this.disposed || !this.preamp) return
    const curve = normalizeCurve(gains, preamp)
    const now = this.context.currentTime
    const sampleRate = Number.isFinite(this.context.sampleRate) && this.context.sampleRate > 0 ? this.context.sampleRate : 48_000
    if (!curve) {
      this.fadeToDry(now)
      return
    }
    if (curve.mode === 'graphic') {
      const on = !isFlat(curve.bandsDb) || Boolean(curve.preampDb)
      if (!on) {
        this.fadeToDry(now)
        return
      }
      // Out of the chain, the filters take their values at once; in it, they glide to them.
      const glide = this.mode === 'graphic'
      this.filters.forEach((filter, index) => setParam(filter.gain, curve.bandsDb[index] ?? 0, now, glide))
      setParam(this.preamp.gain, 10 ** (resolvePreampDb(curve, sampleRate) / 20), now, glide)
      if (this.mode === 'graphic') return
      this.connectGraphic()
      if (this.mode === 'parametric') this.retireParametric(now)
      else fade(this.dry.gain, 0, now)
      fade(this.wet.gain, 1, now)
      this.mode = 'graphic'
      return
    }

    const active = curve.filters.filter(filter =>
      filter.enabled !== false
      && filter.gainDb !== 0
      && Number.isFinite(filter.frequencyHz)
      && Number.isFinite(filter.gainDb)
      && Number.isFinite(filter.q)
      && filter.q > 0
      && filter.frequencyHz > 0
      && filter.frequencyHz < sampleRate * 0.49,
    )
    const preampGainDb = resolvePreampDb(curve, sampleRate)
    if (active.length === 0 && preampGainDb === 0) {
      this.fadeToDry(now)
      return
    }
    const key = parametricSignature(active, preampGainDb, sampleRate)
    if (this.mode === 'parametric' && this.parametricKey === key) return

    const branch = this.buildParametricBranch(active, preampGainDb, sampleRate)
    if (this.mode === 'parametric') this.retireParametric(now)
    else if (this.mode === 'graphic') this.retireGraphic(now)
    else fade(this.dry.gain, 0, now)
    fade(branch.wet.gain, 1, now)
    this.parametric = branch
    this.parametricKey = key
    this.mode = 'parametric'
  }

  /** Plays through the output device `sinkId` ('' is the system's default). Rejects when it is gone or not allowed. */
  async setSink(sinkId: string): Promise<void> {
    if (!this.context.setSinkId) throw new Error('This browser cannot choose an output device')
    await this.context.setSinkId(sinkId)
  }

  /**
   * Lazily taps a 2-channel splitter and L/R analysers off the post-EQ bus while acquired.
   * Leaves `bus` untouched when not in use and disconnects cleanly on the final `release()`.
   */
  acquireStereoAnalysers(): StereoAnalysers | null {
    if (this.disposed) return null
    if (typeof this.context.createChannelSplitter !== 'function' || typeof this.context.createAnalyser !== 'function') return null
    if (!this.stereo) {
      const splitter = this.context.createChannelSplitter(2)
      const left = this.context.createAnalyser()
      const right = this.context.createAnalyser()
      left.fftSize = STEREO_ANALYSER_FFT_SIZE
      left.smoothingTimeConstant = 0
      right.fftSize = STEREO_ANALYSER_FFT_SIZE
      right.smoothingTimeConstant = 0
      this.bus.connect(splitter)
      splitter.connect(left, 0)
      splitter.connect(right, 1)
      this.stereo = { splitter, left, right, refs: 0 }
    }
    const handle = this.stereo
    handle.refs += 1
    let released = false
    return {
      left: handle.left,
      right: handle.right,
      release: () => {
        if (released) return
        released = true
        if (this.stereo !== handle) return
        handle.refs -= 1
        if (handle.refs <= 0) this.disconnectStereo()
      },
    }
  }

  dispose(): void {
    this.disposed = true
    this.disconnectStereo()
    if (this.graphicRetireTimer !== null) {
      clearTimeout(this.graphicRetireTimer)
      this.graphicRetireTimer = null
    }
    this.graphicConnected = false
    for (const entry of this.retiring) {
      clearTimeout(entry.timer)
      this.disconnectBranch(entry.branch)
    }
    this.retiring.clear()
    if (this.parametric) {
      this.disconnectBranch(this.parametric)
      this.parametric = null
      this.parametricKey = null
    }
    for (const node of [this.input, this.bus, this.dry, this.wet, this.preamp, ...this.filters, this.analyser, this.limiter]) node?.disconnect()
  }

  private disconnectStereo(): void {
    const stereo = this.stereo
    if (!stereo) return
    this.stereo = null
    try {
      this.bus.disconnect(stereo.splitter)
    } catch {
      // Already disconnected (e.g. during dispose).
    }
    stereo.splitter.disconnect()
    stereo.left.disconnect()
    stereo.right.disconnect()
  }

  private fadeToDry(now: number): void {
    if (this.mode === 'dry') return
    if (this.mode === 'graphic') this.retireGraphic(now)
    else this.retireParametric(now)
    // A linear ramp ends on its value exactly: dry at 1 and wet at 0 are the entry's samples untouched.
    fade(this.dry.gain, 1, now)
    this.mode = 'dry'
  }

  private connectGraphic(): void {
    if (this.graphicRetireTimer !== null) {
      clearTimeout(this.graphicRetireTimer)
      this.graphicRetireTimer = null
    }
    if (this.graphicConnected || !this.preamp) return
    let previous: AudioNode = this.input.connect(this.preamp)
    for (const filter of this.filters) previous = previous.connect(filter)
    previous.connect(this.wet).connect(this.bus)
    this.graphicConnected = true
  }

  private retireGraphic(now: number): void {
    fade(this.wet.gain, 0, now)
    if (!this.graphicConnected) return
    if (this.graphicRetireTimer !== null) clearTimeout(this.graphicRetireTimer)
    this.graphicRetireTimer = setTimeout(() => {
      this.graphicRetireTimer = null
      this.disconnectGraphic()
    }, RETIRE_MS)
  }

  private disconnectGraphic(): void {
    if (!this.graphicConnected || !this.preamp) return
    this.graphicConnected = false
    try {
      this.input.disconnect(this.preamp)
    } catch {
      // Already disconnected (e.g. during dispose).
    }
    this.preamp.disconnect()
    for (const filter of this.filters) filter.disconnect()
    this.wet.disconnect()
  }

  private buildParametricBranch(filters: readonly ParametricFilter[], preampGainDb: number, sampleRate: number): ParametricBranch {
    const preamp = this.context.createGain()
    preamp.gain.value = 10 ** (preampGainDb / 20)
    const nodes: AudioNode[] = []
    for (const filter of filters) {
      const node = this.createParametricFilterNode(filter, sampleRate)
      if (node) nodes.push(node)
    }
    const wet = this.context.createGain()
    wet.gain.value = 0
    let previous: AudioNode = this.input.connect(preamp)
    for (const node of nodes) previous = previous.connect(node)
    previous.connect(wet).connect(this.bus)
    return { preamp, filters: nodes, wet }
  }

  private createParametricFilterNode(filter: ParametricFilter, sampleRate: number): AudioNode | null {
    if (filter.type !== 'peaking' && Math.abs(filter.q - Math.SQRT1_2) > SHELF_Q_TOLERANCE && typeof this.context.createIIRFilter === 'function') {
      const coeffs = biquadCoefficients(filter, sampleRate)
      if (!coeffs) return null
      const [b0, b1, b2, a1, a2] = coeffs
      return this.context.createIIRFilter([b0, b1, b2], [1, a1, a2])
    }
    const node = this.context.createBiquadFilter()
    node.type = filter.type
    node.frequency.value = filter.frequencyHz
    if (filter.type === 'peaking') node.Q.value = filter.q
    node.gain.value = filter.gainDb
    return node
  }

  private retireParametric(now: number): void {
    const branch = this.parametric
    this.parametric = null
    this.parametricKey = null
    if (!branch) return
    fade(branch.wet.gain, 0, now)
    const entry: RetiringBranch = {
      branch,
      timer: setTimeout(() => {
        this.retiring.delete(entry)
        this.disconnectBranch(branch)
      }, RETIRE_MS),
    }
    this.retiring.add(entry)
  }

  private disconnectBranch(branch: ParametricBranch): void {
    try {
      this.input.disconnect(branch.preamp)
    } catch {
      // Already disconnected (e.g. during dispose).
    }
    branch.preamp.disconnect()
    for (const filter of branch.filters) filter.disconnect()
    branch.wet.disconnect()
  }
}

function normalizeCurve(input: EqGains | EqualizerCurve | null, preamp?: number | null): EqualizerCurve | null {
  if (input === null) return null
  if ('mode' in input) return input
  return { mode: 'graphic', bandsDb: input, preampDb: preamp ?? null }
}

function parametricSignature(filters: readonly ParametricFilter[], preampGainDb: number, sampleRate: number): string {
  return `${sampleRate}|${preampGainDb}|${filters.map(filter => `${filter.type}:${filter.frequencyHz}:${filter.gainDb}:${filter.q}`).join(';')}`
}

function setParam(param: AudioParam, value: number, now: number, glide: boolean): void {
  param.cancelScheduledValues(now)
  if (glide) param.setTargetAtTime(value, now, EQ_RAMP_SECONDS / 3)
  else param.setValueAtTime(value, now)
}

function fade(param: AudioParam, value: number, now: number): void {
  param.cancelScheduledValues(now)
  param.setValueAtTime(param.value, now)
  param.linearRampToValueAtTime(value, now + EQ_RAMP_SECONDS)
}

/** Where an engine's gain connects, and what it may turn up: an `OutputChain`, or a stage in front of one. */
export type OutputStage = {
  readonly input: AudioNode
  headroom(gain: number): number
}

/**
 * Hands an engine a stage of a graph another owns (`CrossfadeEngine`'s), instead of its own
 * chain; `onLimiterChange` is called when that graph's limiter comes in or fails.
 */
export type AttachOutput = (context: AudioContext, onLimiterChange: () => void) => OutputStage

/**
 * An engine's output settings, kept from before its audio context exists (it is made on the
 * first play) and applied to the chain once it does.
 */
export class EngineOutput {
  chain: OutputChain | null = null
  /** The chain, or a stage of another engine's graph it was given. */
  private stage: OutputStage | null = null
  private equalizer: EqGains | EqualizerCurve | null = null
  private preamp?: number | null
  private unavailable?: () => void
  private sinkId = ''

  /** Builds the chain into `destination` with the settings so far. */
  attach(context: BaseAudioContext, destination: AudioNode, options: OutputOptions): OutputChain {
    const chain = new OutputChain(context, destination, options)
    this.chain = chain
    this.stage = chain
    chain.setEqualizer(this.equalizer, this.preamp)
    // A device that is gone leaves the default playing; the setting stays for when it is back.
    if (this.sinkId) chain.setSink(this.sinkId).catch(this.unavailable ?? (() => {}))
    return chain
  }

  /** Plays into `stage`, another graph's, whose owner applies the equalizer and the output device. */
  adopt(stage: OutputStage): void {
    this.stage = stage
  }

  /** `gain` as the chain allows it now: at most 1 until the limiter is in. */
  headroom(gain: number): number {
    return this.stage ? this.stage.headroom(gain) : Math.min(gain, 1)
  }

  setEqualizer(gains: EqGains | EqualizerCurve | null, preamp?: number | null): void {
    this.equalizer = gains
    this.preamp = preamp
    this.chain?.setEqualizer(gains, preamp)
  }

  /** The chain's analyser, once the chain exists; null for an engine that plays into another's graph. */
  analyser(): AnalyserNode | null {
    return this.chain?.analyser ?? null
  }

  /** Lazily acquires stereo L/R analysers from the output chain; null until the chain exists. */
  acquireStereoAnalysers(): StereoAnalysers | null {
    return this.chain?.acquireStereoAnalysers() ?? null
  }

  async setSink(sinkId: string, unavailable?: () => void): Promise<void> {
    this.unavailable = unavailable
    this.sinkId = sinkId
    await this.chain?.setSink(sinkId)
  }

  dispose(): void {
    this.chain?.dispose()
    this.chain = null
    this.stage = null
  }
}
