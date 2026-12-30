import { crossfadePlan, type EngineEvent, type EngineLoad, type EngineMedia, type EnginePreload, type EngineStatus, type TransitionPlan } from '@squirmy/client-core'
import type { PlaybackQuery } from '@squirmy/contracts'
import { claimPlaybackAudioSession } from './audio-session'
import type { EqGains, EqualizerCurve } from './equalizer'
import { EngineOutput, supportsLimiter, type AttachOutput, type OutputOptions } from './output'
import type { BrowserEngine } from './types'

/** What `CrossfadeEngine` needs of the two engines it plays on. */
export type InnerEngine = BrowserEngine & {
  /** The loaded entry's length, when known. */
  entryDurationMs(): number | null
  /** Fires as playback progresses (`timeupdate`), so crossfades still trigger when background timers throttle. */
  onProgress?(listener: () => void): () => void
}

/** What `CrossfadeEngine` gives each inner engine: its shared context, and a stage of its graph to play into. */
export type InnerOptions = { createContext: () => AudioContext; attachOutput: AttachOutput }

export type CrossfadeEngineOptions = {
  /** Makes one of the two engines, with `options` added to its own. */
  createEngine: (options: InnerOptions) => InnerEngine
  createContext?: () => AudioContext
  /** The node the output chain plays into. Defaults to the context's destination; the dev page inserts its instruments. */
  output?: (context: AudioContext) => AudioNode
  /** Whether the limiter can run here. Defaults to whether AudioWorklet exists. */
  limiter?: boolean
  createLimiter?: OutputOptions['createLimiter']
  /** How often the end of a playing entry is looked for. */
  watchMs?: number
}

/** Crossfade lengths offered: off, or 2 to 12 seconds. */
export const CROSSFADE_SECONDS = [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const

const WATCH_MS = 100
/** The incoming entry is asked to play this long before its fade is due: an element takes tens of milliseconds to start. */
const START_LEAD_MS = 150
/** A fade cut short (a pause, seek or load mid-fade) settles over this long instead of clicking. */
const SETTLE_SECONDS = 0.01
/** Points on each fade curve, between which the audio clock interpolates linearly. */
const CURVE_POINTS = 256

type Slot = { engine: InnerEngine; fade: GainNode | null; limiterChanged: (() => void) | null }

/** The preloaded entry, loaded paused on the other engine at `startMs` (past its leading silence), ready to fade in. */
type Standby = { request: EnginePreload; startMs: number; ready: boolean; starting: boolean }

/** A fade under way: the outgoing slot, and the timer that stops it once it is silent. */
type Fade = { outgoing: Slot; timer: ReturnType<typeof setTimeout> }

/**
 * `PlayerEngine` that crossfades between songs, on two of the page's engines (`MseEngine` or
 * `WebPlayerEngine`) sharing one `AudioContext` and one `OutputChain`. Each engine plays into
 * a fade gain of its own in front of the chain, so the fade is mixed before the equalizer and
 * limited after it.
 *
 * With crossfade off, or when the next entry `continuesAlbum`, everything goes to the active
 * engine, which plays the preload gaplessly as it would on its own. Otherwise the preload is
 * loaded, paused at its start, on the other engine. When the active entry is the fade's length
 * from its end the other engine plays, and from its first `playing` both fade gains follow
 * equal-power curves (cosine out, sine in) on the audio clock, each entry at its own gain. At
 * that moment `ended` goes out for the outgoing entry and the incoming one becomes active, as
 * the client-core contract says of an engine that crossfades. A pause, seek, load or stop in
 * the middle of a fade ends it at once (10 ms), as a user's skip does.
 *
 * Where the fade lies follows client-core's `crossfadePlan` from the songs' `timing`: it ends
 * where the outgoing song falls silent, which then stops, and the incoming one starts past its
 * leading silence; with Smart transitions it also lasts as long as their outro and intro do.
 */
export class CrossfadeEngine implements BrowserEngine {
  readonly limiter: boolean
  readonly canBoost: boolean
  private readonly options: CrossfadeEngineOptions
  private readonly slots: [Slot, Slot]
  private active: Slot
  private readonly output = new EngineOutput()
  private context: AudioContext | null = null
  private seconds = 0
  private rate = 1
  private smart = false
  /** What the loaded entry's descriptor said, its timing above all. */
  private media: EngineMedia | undefined
  private preloaded: EnginePreload | null = null
  private standby: Standby | null = null
  private cancellingStandby = false
  private handingOver: Slot | null = null
  private fade: Fade | null = null
  private watcher: ReturnType<typeof setInterval> | null = null
  private beatWake: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<(event: EngineEvent) => void>()
  private readonly interruptedListeners = new Set<(entryId: string) => void>()
  private readonly detach: (() => void)[] = []

  constructor(options: CrossfadeEngineOptions) {
    this.options = options
    this.limiter = options.limiter ?? supportsLimiter()
    this.canBoost = this.limiter
    const make = (): Slot => {
      const slot: Slot = { engine: null as unknown as InnerEngine, fade: null, limiterChanged: null }
      slot.engine = options.createEngine({
        createContext: () => this.ensureContext(),
        attachOutput: (context, onLimiterChange) => this.attach(slot, context, onLimiterChange),
      })
      this.detach.push(slot.engine.subscribe(event => this.onEvent(slot, event)))
      if (slot.engine.onProgress) {
        this.detach.push(slot.engine.onProgress(() => {
          if (slot === this.active && this.standby) this.watch()
        }))
      }
      if (slot.engine.onInterrupted) {
        this.detach.push(slot.engine.onInterrupted(entryId => {
          if (slot !== this.active) return
          for (const listener of [...this.interruptedListeners]) listener(entryId)
        }))
      }
      return slot
    }
    this.slots = [make(), make()]
    this.active = this.slots[0]
  }

  /** The engine playing the loaded entry (the dev page inspects it). */
  activeEngine(): InnerEngine {
    return this.active.engine
  }

  playbackQuery(): Pick<PlaybackQuery, 'codecs' | 'containers' | 'engine'> {
    return this.active.engine.playbackQuery()
  }

  /** Crossfades over `seconds` from the next song on; 0 turns it off. */
  setCrossfade(seconds: number): void {
    const clamped = Math.max(0, seconds)
    if (clamped === this.seconds) return
    this.seconds = clamped
    this.route()
  }

  /** Fits each crossfade to the songs' outro and intro (`crossfadePlan`'s Smart transitions). */
  setSmartTransitions(on: boolean): void {
    if (on === this.smart) return
    this.smart = on
    if (this.standby?.starting && !this.fadeDue(this.standby)) this.cancelStandbyStart()
    this.watch()
  }

  load(request: EngineLoad): void {
    this.settle()
    const standby = this.standby
    if (standby?.request.entryId === request.entryId && standby.request.url === request.url) {
      // The preloaded entry, already loaded paused on the other engine: it takes over there.
      const previous = this.active
      this.active = this.other(previous)
      this.standby = null
      this.preloaded = null
      this.media = request.media ?? standby.request.media
      previous.engine.stop()
      this.setFadeGain(this.active, 1)
      const { engine } = this.active
      engine.setGain(request.gain)
      this.emit({ type: 'status', status: { entryId: request.entryId, state: 'loading', positionMs: request.startMs } })
      // It waits past its silence, for a fade; loaded, it starts where it is asked to.
      const seeking = request.startMs !== standby.startMs
      if (seeking) engine.seek(request.startMs)
      if (request.autoplay) {
        if (!seeking && engine.getStatus().state === 'playing') this.emit({ type: 'status', status: engine.getStatus() })
        else engine.play()
      } else {
        if (standby.starting) engine.pause()
        this.emit({ type: 'status', status: engine.getStatus() })
      }
      return this.sync()
    }
    this.media = request.media
    this.cancelStandbyStart()
    this.active.engine.load(request)
    this.sync()
  }

  preload(request: EnginePreload | null): void {
    this.preloaded = request
    this.route()
  }

  play(): void {
    this.settle()
    this.active.engine.play()
    this.sync()
  }

  pause(): void {
    this.settle()
    this.active.engine.pause()
    this.cancelStandbyStart()
    this.sync()
  }

  seek(positionMs: number): void {
    this.settle()
    this.cancelStandbyStart()
    this.active.engine.seek(positionMs)
    this.sync()
    this.watch()
  }

  setGain(gain: number): void {
    this.active.engine.setGain(gain)
  }

  setRate(rate: number): void {
    if (rate === this.rate) return
    this.settle()
    this.rate = rate
    for (const { engine } of this.slots) engine.setRate?.(rate)
    if (this.standby?.starting && !this.fadeDue(this.standby)) this.cancelStandbyStart()
    this.watch()
  }

  stop(): void {
    this.settle()
    this.dropStandby()
    this.preloaded = null
    this.other(this.active).engine.stop()
    this.active.engine.stop()
    this.sync()
  }

  getStatus(): EngineStatus {
    return this.active.engine.getStatus()
  }

  subscribe(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onInterrupted(listener: (entryId: string) => void): () => void {
    this.interruptedListeners.add(listener)
    return () => this.interruptedListeners.delete(listener)
  }

  isBlocked(): boolean {
    return this.active.engine.isBlocked()
  }

  unlock(): void {
    this.active.engine.unlock()
  }

  warm(): void | Promise<boolean> {
    return this.active.engine.warm()
  }

  analyser(): AnalyserNode | null {
    return this.output.analyser()
  }

  outputLatencyMs(): number {
    return this.output.outputLatencyMs()
  }

  setEqualizer(gains: EqGains | EqualizerCurve | null, preamp?: number | null): void {
    this.output.setEqualizer(gains, preamp)
  }

  setOutputDevice(sinkId: string, unavailable?: () => void): Promise<void> {
    return this.output.setSink(sinkId, unavailable)
  }

  dispose(): void {
    if (this.fade) clearTimeout(this.fade.timer)
    this.fade = null
    this.stopWatching()
    for (const detach of this.detach.splice(0)) detach()
    for (const slot of this.slots) slot.engine.dispose()
    this.output.dispose()
    void this.context?.close().catch(() => {})
    this.context = null
  }

  private ensureContext(): AudioContext {
    this.context ??= this.options.createContext?.() ?? new AudioContext()
    return this.context
  }

  /** One engine's stage: its fade gain, into the chain both share (made with the first). */
  private attach(slot: Slot, context: AudioContext, onLimiterChange: () => void) {
    const chain = this.output.chain ?? this.output.attach(context, this.options.output?.(context) ?? context.destination, {
      createLimiter: this.limiter ? this.options.createLimiter : null,
      onLimiterChange: () => { for (const each of this.slots) each.limiterChanged?.() },
    })
    slot.fade = context.createGain()
    slot.fade.connect(chain.input)
    slot.limiterChanged = onLimiterChange
    return { input: slot.fade, headroom: (gain: number) => chain.headroom(gain) }
  }

  private other(slot: Slot): Slot {
    return slot === this.slots[0] ? this.slots[1] : this.slots[0]
  }

  /** Where the preload goes: the active engine (gapless), or the other one, to fade in. */
  private route(): void {
    const request = this.preloaded
    if (!request || this.seconds === 0 || request.continuesAlbum) {
      this.dropStandby()
      this.active.engine.preload(request)
      return this.sync()
    }
    this.active.engine.preload(null)
    const standby = this.standby
    if (standby?.request.entryId === request.entryId && standby.request.url === request.url) {
      standby.request = request
      this.other(this.active).engine.setGain(request.gain)
      if (standby.starting && !this.fadeDue(standby)) this.cancelStandbyStart()
      this.sync()
      this.watch()
      return
    }
    this.dropStandby()
    // The other engine is still fading out: the preload waits for it.
    if (this.fade) return
    // Where it starts depends on its own timing alone, so the loaded entry's length need not be known yet.
    const startMs = this.plan(request, Infinity)!.incomingStartMs
    this.standby = { request, startMs, ready: false, starting: false }
    const { engine } = this.other(this.active)
    // Its fade gain must exist before it plays (an element engine joins the graph on its first play).
    engine.warm()
    engine.load({ ...request, startMs, autoplay: false })
    this.sync()
  }

  private dropStandby(): void {
    if (!this.standby) return
    this.standby = null
    if (!this.fade) {
      const other = this.other(this.active)
      other.engine.stop()
      this.setFadeGain(other, 1)
    }
  }

  private onEvent(slot: Slot, event: EngineEvent): void {
    if (slot === this.active) {
      if (event.type === 'ended') {
        if (this.standby) {
          this.handoverToStandby(event.entryId)
          return
        }
        if (this.preloaded && this.active.engine.getStatus().entryId === this.preloaded.entryId) {
          this.media = this.preloaded.media
          this.preloaded = null
        }
      } else if (this.standby?.starting) {
        if (event.type === 'error' || (event.type === 'status' && !this.fadeDue(this.standby))) {
          this.cancelStandbyStart()
        }
      }
      this.emit(event)
      return this.sync()
    }
    if (this.fade?.outgoing === slot || this.handingOver === slot) return
    const standby = this.standby
    if (!standby) {
      if (event.type === 'status' && (event.status.state === 'playing' || event.status.state === 'buffering')) {
        slot.engine.stop()
      }
      return
    }
    if (event.type === 'error') return this.standbyFailed()
    if (event.type !== 'status' || event.status.entryId !== standby.request.entryId) return
    if (event.status.state === 'paused' && !standby.starting) standby.ready = true
    if (event.status.state === 'playing') {
      if (standby.starting && this.fadeDue(standby)) {
        this.begin()
        return
      }
      if (!this.cancellingStandby) this.resetStandby(slot, standby)
    } else if (event.status.state === 'buffering' && !standby.starting && !this.cancellingStandby) {
      this.resetStandby(slot, standby)
    }
    if (!this.cancellingStandby) this.sync()
  }

  /**
   * The active entry ended before a crossfade began (for instance because background timers were
   * throttled past the fade window or standby finished loading right at the end): swap directly
   * to the standby deck so playback continues without waiting on a server round-trip.
   */
  private handoverToStandby(finishedEntryId: string): void {
    const outgoing = this.active
    const incoming = this.other(outgoing)
    const standby = this.standby!
    this.standby = null
    this.preloaded = null
    this.stopWatching()
    this.setFadeGain(incoming, 1)
    claimPlaybackAudioSession()
    const context = this.ensureContext()
    if (context.state !== 'running') void context.resume().catch(() => {})
    // Start incoming before swapping `active` so a synchronous `status` event never precedes `ended`.
    this.handingOver = incoming
    try {
      incoming.engine.play()
    } finally {
      this.handingOver = null
    }
    this.active = incoming
    this.media = standby.request.media
    outgoing.engine.stop()
    this.setFadeGain(outgoing, 1)
    this.emit({ type: 'ended', entryId: finishedEntryId })
    this.emit({ type: 'status', status: incoming.engine.getStatus() })
    this.sync()
  }

  /** The preload could not be loaded, or would not start: the active engine plays it after its end, as it would without a fade. */
  private standbyFailed(): void {
    const request = this.standby!.request
    this.standby = null
    const other = this.other(this.active)
    other.engine.stop()
    this.setFadeGain(other, 1)
    this.active.engine.preload(request)
    this.sync()
  }

  /** Plays the incoming entry when the fade is due, with a startup lead for ordinary fades. */
  private watch(): void {
    clearTimeout(this.beatWake)
    this.beatWake = undefined
    if (this.cancellingStandby) return
    const standby = this.standby
    if (!standby?.ready || standby.starting) return
    const status = this.active.engine.getStatus()
    const plan = this.plan(standby.request)
    if (status.state !== 'playing' || !plan) return
    const untilFade = (plan.outgoingEndMs - status.positionMs - plan.fadeMs) / this.rate
    if (plan.beatMatched && untilFade > 0) {
      // Wake between the usual polls. Read the playhead again in case playback paused or stalled.
      if (untilFade <= (this.options.watchMs ?? WATCH_MS)) {
        this.beatWake = setTimeout(() => this.watch(), Math.ceil(untilFade))
      }
      return
    }
    if (untilFade > START_LEAD_MS) return
    standby.starting = true
    const incoming = this.other(this.active)
    claimPlaybackAudioSession()
    if (this.context && this.context.state !== 'running') void this.context.resume().catch(() => {})
    // Mute the incoming slot before playback starts so no full-volume burst leaks before the fade curve begins.
    this.setFadeGain(incoming, 0)
    incoming.engine.play()
  }

  /** Whether a crossfade from the active entry into `standby` is currently due. */
  private fadeDue(standby: Standby): boolean {
    if (this.fade || this.seconds === 0 || standby.request.continuesAlbum) return false
    const status = this.active.engine.getStatus()
    const plan = this.plan(standby.request)
    if (status.state !== 'playing' || status.entryId === null || !plan) return false
    const untilFade = (plan.outgoingEndMs - status.positionMs - plan.fadeMs) / this.rate
    return plan.beatMatched ? untilFade <= 0 : untilFade <= START_LEAD_MS
  }

  /** Cancels an in-flight standby pre-roll while keeping the entry loaded and ready for a future fade. */
  private cancelStandbyStart(): void {
    const standby = this.standby
    if (!standby?.starting) return
    this.resetStandby(this.other(this.active), standby)
  }

  /** Pauses a standby deck (muted) and rewinds it to its planned fade-in point without dropping it. */
  private resetStandby(slot: Slot, standby: Standby): void {
    standby.starting = false
    this.setFadeGain(slot, 0)
    const wasCancelling = this.cancellingStandby
    this.cancellingStandby = true
    try {
      slot.engine.pause()
      if (this.standby === standby && slot.engine.getStatus().positionMs !== standby.startMs) {
        slot.engine.seek(standby.startMs)
      }
    } finally {
      this.cancellingStandby = wasCancelling
    }
  }

  /** The fade into `incoming` (`crossfadePlan`), once the loaded entry's length is known. */
  private plan(incoming: EnginePreload, unknownLength: number | null = null): TransitionPlan | null {
    const duration = this.active.engine.entryDurationMs() ?? unknownLength
    if (duration === null) return null
    return crossfadePlan(
      { durationMs: duration, timing: this.media?.timing },
      { durationMs: incoming.media?.durationMs, timing: incoming.media?.timing },
      { seconds: this.seconds * this.rate, smart: this.smart },
    )
  }

  /** The incoming entry plays: both fades start now, and the outgoing entry has ended as far as the session is concerned. */
  private begin(): void {
    const outgoing = this.active
    const incoming = this.other(outgoing)
    const status = outgoing.engine.getStatus()
    const request = this.standby!.request
    const plan = this.plan(request) ?? { fadeMs: 0, outgoingEndMs: status.positionMs }
    // Over what is left of the outgoing song's sound, which stops when the fade does.
    const seconds = Math.max(0.05, Math.min(plan.fadeMs, plan.outgoingEndMs - status.positionMs) / (1000 * this.rate))
    const context = this.ensureContext()
    claimPlaybackAudioSession()
    if (context.state !== 'running') void context.resume().catch(() => {})
    const now = context.currentTime
    curve(outgoing.fade, now, seconds, angle => Math.cos(angle))
    curve(incoming.fade, now, seconds, angle => Math.sin(angle))
    this.standby = null
    this.preloaded = null
    this.active = incoming
    this.media = request.media
    const timer = setTimeout(() => this.finishFade(), seconds * 1000 + 100)
    this.fade = { outgoing, timer }
    this.emit({ type: 'ended', entryId: status.entryId! })
    this.emit({ type: 'status', status: incoming.engine.getStatus() })
    this.sync()
  }

  /** The outgoing entry has faded out: its engine stops, ready for the next preload. */
  private finishFade(): void {
    const fade = this.fade
    if (!fade) return
    clearTimeout(fade.timer)
    this.fade = null
    fade.outgoing.engine.stop()
    this.setFadeGain(fade.outgoing, 1)
    // A preload that came during the fade waited for this engine.
    if (this.preloaded && !this.standby) this.route()
  }

  private setFadeGain(slot: Slot, value: number): void {
    const gain = slot.fade?.gain
    if (!gain || !this.context) return
    gain.cancelScheduledValues(this.context.currentTime)
    gain.setValueAtTime(value, this.context.currentTime)
  }

  /** Ends a fade at once (a user's pause, seek, load or stop), without a click. */
  private settle(): void {
    const fade = this.fade
    if (!fade || !this.context) return
    const now = this.context.currentTime
    for (const [slot, value] of [[fade.outgoing, 0], [this.active, 1]] as const) {
      const gain = slot.fade?.gain
      if (!gain) continue
      // Held where the curve is now; Firefox has no `cancelAndHoldAtTime`, so there the value is read.
      if (typeof gain.cancelAndHoldAtTime === 'function') {
        gain.cancelAndHoldAtTime(now)
      } else {
        const held = gain.value
        gain.cancelScheduledValues(now)
        gain.setValueAtTime(held, now)
      }
      gain.linearRampToValueAtTime(value, now + SETTLE_SECONDS)
    }
    clearTimeout(fade.timer)
    fade.timer = setTimeout(() => this.finishFade(), SETTLE_SECONDS * 1000 + 20)
  }

  /** Looks for the fade's start while there is one to make. */
  private sync(): void {
    const wanted = this.standby !== null && this.active.engine.getStatus().state === 'playing'
    if (wanted && !this.watcher) {
      this.watcher = setInterval(() => this.watch(), this.options.watchMs ?? WATCH_MS)
      this.watch()
    } else if (!wanted) {
      this.stopWatching()
    }
  }

  private stopWatching(): void {
    clearTimeout(this.beatWake)
    this.beatWake = undefined
    if (this.watcher) clearInterval(this.watcher)
    this.watcher = null
  }

  private emit(event: EngineEvent): void {
    for (const listener of [...this.listeners]) listener(event)
  }
}

/** Sets `node`'s gain along `shape` of a quarter turn (0 to π/2) over `seconds` from `at`, on the audio clock. */
function curve(node: GainNode | null, at: number, seconds: number, shape: (angle: number) => number): void {
  if (!node) return
  const values = new Float32Array(CURVE_POINTS)
  for (let index = 0; index < CURVE_POINTS; index += 1) values[index] = shape((index / (CURVE_POINTS - 1)) * Math.PI / 2)
  // The ends exactly: silent, and untouched.
  values[0] = shape(0) > 0.5 ? 1 : 0
  values[CURVE_POINTS - 1] = shape(Math.PI / 2) > 0.5 ? 1 : 0
  node.gain.cancelScheduledValues(at)
  node.gain.setValueCurveAtTime(values, at, seconds)
}
