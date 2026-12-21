import type {
  CommandAck, CommandEnvelope, EngineReport, QueueSeed, ServerToClientEvents, SessionHello,
  SessionHelloAck, SessionSnapshot,
} from '@squirmy/contracts'
import type { ExternalPlay } from '../external/types.js'
import { clearTimer, setTimer } from '../timers.js'
import type { SavedSession } from './client.js'
import {
  createInitialSession, joinSession, positionAt, queueChanged, reduceParsedSession, splitSession,
  type Session, withoutSleepTimer,
} from './core.js'
import type { AckCallback, AckEvent, AckPayload, AckReply, SessionTransport } from './transport.js'
import { applyUndo, fresh, pushUndo, undoStepFor, type UndoStep } from './undo.js'
import { parseSessionCommand } from './validate.js'

export type LocalSessionOptions = {
  /** Pass the previous save here instead of SessionClient.restore. There is no remote state to reconcile. */
  restore?: SavedSession
  report?: (play: ExternalPlay) => void
  suggest?: (trackId: string) => Promise<QueueSeed[]>
  now?: () => number
}

type Events = ServerToClientEvents

const LOCAL_AUTOPLAY_TARGET = 10
const LOCAL_AUTOPLAY_LOW_WATER = 5
const LOCAL_AUTOPLAY_DISMISSED_LIMIT = 100

/**
 * The session authority for a music server with no Squirmy socket. The engine, reducer and
 * optimistic client stay the same. Connection here means that the device can edit its own
 * queue, independent of whether the server can currently deliver music.
 */
export class LocalSessionTransport implements SessionTransport {
  readonly singleDevice = true
  private readonly now: () => number
  private readonly listeners = new Map<keyof Events, Set<Events[keyof Events]>>()
  private session = createInitialSession()
  private version = 1
  private queueVersion = 1
  private deviceId?: string
  private disposed = false
  private timer?: unknown
  private edits: UndoStep[] = []
  private autoplayGeneration = 0
  private autoplayInFlight: number | null = null
  private autoplayExhaustedFor?: string
  private readonly autoplayDismissed = new Set<string>()
  private play?: ExternalPlay
  private heardAt = 0

  constructor(private readonly options: LocalSessionOptions = {}) {
    this.now = options.now ?? Date.now
  }

  isConnected() { return !this.disposed }
  onConnectionChange() { return () => undefined }
  signal() { /* The local signal is already visible to the only listener. */ }

  on<E extends keyof Events>(event: E, listener: Events[E]) {
    let set = this.listeners.get(event)
    if (!set) this.listeners.set(event, set = new Set())
    set.add(listener)
    return () => { set.delete(listener) }
  }

  private emit<E extends keyof Events>(event: E, value: Parameters<Events[E]>[0]) {
    for (const listener of this.listeners.get(event) ?? []) (listener as (payload: typeof value) => void)(value)
  }

  request<E extends AckEvent>(event: E, payload: AckPayload<E>, _timeout: number, callback: AckCallback<E>) {
    if (this.disposed) return callback(new Error('Session closed'))
    const answer = (reply: AckReply<AckEvent>) => callback(null, reply as AckReply<E>)
    switch (event) {
      case 'session:hello': return answer(this.hello(payload as SessionHello))
      case 'session:sync': return answer({ ok: true, snapshot: this.snapshot() })
      case 'time:sync': return answer({ clientTime: payload as number, serverTime: this.now() })
      case 'session:command': return this.command(payload as CommandEnvelope, answer)
      default: return answer({ ok: false, error: 'unsupported' })
    }
  }

  private hello({ device, canPlay }: SessionHello): SessionHelloAck {
    const now = this.now()
    if (!this.deviceId) {
      this.deviceId = device.id
      const saved = this.options.restore
      if (saved) {
        let session = joinSession(saved.state, saved.queue)
        for (const { command, commandId, at } of saved.pending) {
          const parsed = parseSessionCommand(command)
          if (parsed) session = reduceParsedSession(session, { command: parsed, commandId, now: at, deviceId: device.id })
        }
        this.session = {
          ...withoutSleepTimer(session), playing: false, stalled: false, anchorAt: now,
          positionMs: positionAt(session, saved.savedAt), activeDeviceId: session.current ? device.id : null,
        }
        this.version = saved.version + 1
      }
    }
    return {
      serverTime: now, snapshot: this.snapshot(),
      devices: [{ ...device, canPlay, isCurrent: true, isActive: true, lastSeenAt: now }],
    }
  }

  private snapshot(): SessionSnapshot {
    return { version: this.version, queueVersion: this.queueVersion, scope: { type: 'shared' }, ...splitSession(this.session) }
  }

  private command({ commandId, command, ifActiveEntryId }: CommandEnvelope, ack: (result: CommandAck) => void) {
    const before = this.session
    const now = this.now()
    if (ifActiveEntryId && before.current?.id !== ifActiveEntryId) return ack({ ok: false, error: 'stale_entry' })
    if (command.type === 'transfer' && command.deviceId !== this.deviceId) return ack({ ok: false, error: 'unsupported' })
    let next: Session
    if (command.type === 'undo') {
      this.edits = fresh(this.edits, now)
      const step = this.edits.find(item => item.commandId === command.commandId)
      if (!step) return ack({ ok: false, error: 'nothing_to_undo' })
      const result = applyUndo(before, step, now, commandId)
      if (result !== 'queue_full') this.edits = this.edits.filter(item => item !== step)
      if (typeof result === 'string') return ack({ ok: false, error: result })
      next = result
      if (next.autoplayQueue !== before.autoplayQueue) {
        const had = new Set(before.autoplayQueue.map(entry => entry.id))
        for (const entry of next.autoplayQueue) {
          if (!had.has(entry.id)) this.autoplayDismissed.delete(entry.trackId)
        }
      }
    } else {
      next = reduceParsedSession(before, { command, commandId, now, deviceId: this.deviceId })
      if (next === before) return ack({ ok: true, version: this.version })
      if (command.type === 'playTracks' || command.type === 'continueFrom') {
        this.edits = []
        this.autoplayGeneration += 1
        this.autoplayInFlight = null
        this.autoplayExhaustedFor = undefined
        this.autoplayDismissed.clear()
      }
      if (command.type === 'removeFromQueue') {
        const removed = before.autoplayQueue.find(entry => entry.id === command.entryId)
        if (removed) {
          this.autoplayDismissed.delete(removed.trackId)
          this.autoplayDismissed.add(removed.trackId)
          while (this.autoplayDismissed.size > LOCAL_AUTOPLAY_DISMISSED_LIMIT) {
            const oldest = this.autoplayDismissed.values().next().value
            if (oldest === undefined) break
            this.autoplayDismissed.delete(oldest)
          }
        }
      }
      const step = undoStepFor(command, commandId, before, next, now)
      if (step) this.edits = pushUndo(this.edits, step)
    }
    const ended = command.type === 'trackEnded'
    const left = before.current?.id !== next.current?.id || ended || command.type === 'next'
    if (left) this.stopPlay(ended ? before.current?.durationMs : undefined)
    else if (this.play && (command.type === 'seek' || command.type === 'previous' || command.type === 'setRate')) {
      this.updatePlay(next.positionMs, now)
      this.options.report?.({ ...this.play })
    }
    ack({ ok: true, version: this.version + 1 })
    this.commit(next)
  }

  private commit(next: Session) {
    const previous = this.session
    if (this.disposed || next === previous) return
    this.session = next
    const version = ++this.version
    const { state, queue } = splitSession(next)
    if (queueChanged(previous, next)) {
      this.emit('session:queue', { version, queueVersion: ++this.queueVersion, queue })
    }
    this.emit('session:state', { version, state })
    if (previous.sleepTimer !== next.sleepTimer) this.armTimer()
    this.suggest()
  }

  private armTimer() {
    clearTimer(this.timer)
    const timer = this.session.sleepTimer
    if (timer?.kind !== 'time') return
    this.timer = setTimer(() => {
      if (this.disposed) return
      if (this.now() < timer.endsAt) return this.armTimer()
      this.commit(reduceParsedSession(this.session, { command: { type: 'endSleepTimer' }, commandId: 'sleep', now: this.now() }))
    }, Math.max(0, timer.endsAt - this.now()))
  }

  /** Reaching the server again can make radio available for the currently playing download. */
  retrySuggestions() {
    if (this.disposed) return
    this.autoplayExhaustedFor = undefined
    this.autoplayInFlight = null
    this.suggest()
  }

  /** Keep autoplay topped up near the end of the queue without disturbing preloaded head entries. */
  private suggest() {
    const { current, manual, queue, autoplay, autoplayQueue, playing } = this.session
    if (!autoplay) {
      this.autoplayExhaustedFor = undefined
      return
    }
    const playableAutoplay = autoplayQueue.filter(entry => entry.state !== 'failed' && !entry.blocked).length
    if (!current || !playing || !this.options.suggest || manual.length + queue.length > 2
      || playableAutoplay > LOCAL_AUTOPLAY_LOW_WATER
      || this.autoplayInFlight === this.autoplayGeneration
      || this.autoplayExhaustedFor === current.id) return
    const seed = autoplayQueue.at(-1) ?? queue.at(-1) ?? manual.at(-1) ?? current
    const generation = this.autoplayGeneration
    const neededAtStart = LOCAL_AUTOPLAY_TARGET - playableAutoplay
    this.autoplayInFlight = generation
    void this.options.suggest(seed.trackId).then(results => {
      if (this.autoplayInFlight === generation) this.autoplayInFlight = null
      const latest = this.session
      if (this.disposed || this.autoplayGeneration !== generation || !latest.current || !latest.autoplay) return
      const seen = new Set<string>([
        ...latest.history.map(entry => entry.trackId),
        ...latest.queue.map(entry => entry.trackId),
        ...latest.manual.map(entry => entry.trackId),
        ...latest.autoplayQueue.map(entry => entry.trackId),
        latest.current.trackId,
        ...this.autoplayDismissed,
      ])
      const unique: QueueSeed[] = []
      for (const track of results) {
        if (track.blocked || track.state === 'preparing' || seen.has(track.trackId)) continue
        seen.add(track.trackId)
        unique.push(track)
      }
      const playableNow = latest.autoplayQueue.filter(entry => entry.state !== 'failed' && !entry.blocked).length
      const needed = Math.max(0, LOCAL_AUTOPLAY_TARGET - playableNow)
      const tracks = unique.slice(0, needed)
      if (unique.length < neededAtStart || (needed > 0 && tracks.length === 0)) {
        this.autoplayExhaustedFor = latest.current.id
      } else {
        this.autoplayExhaustedFor = undefined
      }
      if (!tracks.length) return
      this.commit(reduceParsedSession(latest, { command: { type: 'appendAutoplayQueue', tracks }, commandId: 'radio-' + this.version, now: this.now() }))
    }).catch(() => {
      if (this.autoplayInFlight === generation) {
        this.autoplayInFlight = null
        if (this.session.current) this.autoplayExhaustedFor = this.session.current.id
      }
      /* Recommendations are optional and must never interrupt playback. */
    })
  }

  report(report: EngineReport) {
    // A synchronous engine can report before the optimistic command that started it reaches us.
    void Promise.resolve().then(() => this.consume(report))
  }

  private consume({ entryId, status, positionMs, at }: EngineReport) {
    const { current, anchorAt, playing } = this.session
    if (this.disposed || !current || current.id !== entryId) return
    if (status === 'playing' && !playing) return
    // A synchronous engine may have paused/resumed a few milliseconds before our command
    // reached the reducer. Keep that transition without overwriting a newer seek.
    if (at < anchorAt) {
      if ((status === 'paused' && playing) || status === 'buffering' || status === 'error') return
      at = anchorAt
      positionMs = this.session.positionMs
    }
    // Only actual audio starts a play. Paused restores, preloads and failed opens never do.
    if (status === 'playing' && !this.play) {
      this.play = {
        state: 'playing', entryId, trackId: current.trackId, durationMs: current.durationMs,
        positionMs, startedAt: at, listenedMs: 0,
      }
      this.heardAt = at
    }
    if (this.play) {
      this.updatePlay(positionMs, at)
      const state = status === 'playing' ? 'playing' : 'paused'
      if (state !== 'paused' || this.play.state !== state) {
        this.play.state = state
        this.options.report?.({ ...this.play })
      }
    }
    this.commit(reduceParsedSession(this.session, {
      command: { type: 'syncPosition', entryId, positionMs, stalled: status === 'buffering' || status === 'error' },
      commandId: 'engine', now: at,
    }))
  }

  /** Elapsed listening time excludes pauses, buffering and the distance covered by seeks. */
  private updatePlay(positionMs: number, at: number) {
    if (!this.play) return
    if (this.play.state === 'playing') this.play.listenedMs += Math.round(Math.max(0, at - this.heardAt) * this.session.rate)
    this.heardAt = at
    this.play.positionMs = Math.round(positionMs)
  }

  private stopPlay(endMs?: number) {
    if (!this.play) return
    const now = this.now()
    this.updatePlay(endMs || positionAt(this.session, now), now)
    this.options.report?.({ ...this.play, state: 'stopped' })
    this.play = undefined
  }

  dispose() {
    this.disposed = true
    this.stopPlay()
    clearTimer(this.timer)
    this.listeners.clear()
  }
}
