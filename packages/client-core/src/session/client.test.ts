import type {
  AnySessionCommand,
  Session,
} from './reducer.js'
import type {
  CommandEnvelope,
  DeviceInfo,
  EngineReport,
  PlaybackDescriptor,
  QueueEntry,
  QueueSeed,
  ServerToClientEvents,
  SessionAttach,
  SessionCommand,
  SessionHello,
  SessionHelloAck,
  SignalPath,
  SignalReport,
} from '@squirmy/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type EngineEvent, FakeEngine, type ResolvedPlayback } from '../engine.js'
import { ApiError } from '../api/client.js'
import { LocalSessionTransport } from './local.js'
import { type SavedSession, SessionClient, type SessionClientOptions, type SessionPlayer } from './client.js'
import { diffQueue, queueLengths } from './queue-ops.js'
import { createInitialSession, positionAt, queueChanged, reduceSession, splitSession } from './reducer.js'
import { bringSession, forkSession } from './scope.js'
import type { AckCallback, AckEvent, AckPayload, AckReply, SessionTransport } from './transport.js'

const PHONE = 'phone-0001'
const WEB = 'web-00001'
const SERVER_OFFSET = 5000
const track = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const seeds = (...ns: number[]): QueueSeed[] => ns.map(n => ({ trackId: track(n), albumId: null, durationMs: 200_000 }))
const trackOf = (entry: QueueEntry | null | undefined) => entry && Number(entry.trackId.slice(-12))

/** A session the fake server holds: the shared one, or a detached device's own. */
type Held = { session: Session; version: number; queueVersion: number }

/**
 * The server side: the real reducer, versions, command de-duplication, ordered replies.
 * It is itself the shared session; `own` holds the sessions of detached devices.
 */
class FakeServer implements Held {
  session = createInitialSession()
  supportsGuestRemotes = true
  version = 1
  queueVersion = 1
  /** Own sessions of detached devices, by device id. */
  readonly own = new Map<string, Held>()
  readonly transports = new Set<FakeTransport>()
  readonly commands: CommandEnvelope[] = []
  readonly reports: EngineReport[] = []
  readonly hellos: SessionHello[] = []
  readonly signals: SignalReport[] = []
  /** The last signal path passed on, as the real server keeps it. */
  signal: SignalPath | null = null
  readonly seen = new Set<string>()
  rejecting = false
  supportsIfPlayback = true
  restartedFromAnchorAt?: number
  /** The server may drop, replace or mark tracks preparing when it checks a selection. */
  trustSelection?: (command: Extract<SessionCommand, { type: 'playTracks' }>) => SessionCommand | null
  /** Detaches and attaches but never answers, as when the answer comes too late. */
  silentMoves = false
  /** Never hears a detach or attach, as when the request is lost. */
  lostMoves = false
  /** What a hello claiming a detached session the server does not hold is told. */
  ended: 'expired' | 'missing' = 'missing'
  /** Queue operations not delivered, as if lost: each one sent is dropped while this is above 0. */
  loseOps = 0
  /** `session:sync` requests received. */
  syncs = 0
  /** Anchors the session at the active device's reports, as the real server's `applyReport` does. */
  applyReports = false
  private serial = 0

  now(): number {
    return Date.now() + SERVER_OFFSET
  }

  /** The session a device is in. */
  held(deviceId?: string): Held {
    return (deviceId !== undefined && this.own.get(deviceId)) || this
  }

  /** Applies a command as if another device (or the server itself) sent it; to the shared session unless told otherwise. */
  apply(command: AnySessionCommand, deviceId?: string, commandId = `server-${(this.serial += 1)}`, held: Held = this, now = this.now()): void {
    this.replace(held, reduceSession(held.session, { command, now, commandId, deviceId }))
  }

  /** Test helper: replaces the shared session and broadcasts state/queue updates. */
  replaceSession(next: Session): void {
    this.replace(this, next)
  }

  /** Makes `next` the session and tells the sockets in it. */
  private replace(held: Held, next: Session): void {
    const previous = held.session
    if (next === previous) return
    held.session = next
    held.version += 1
    const queue = queueChanged(previous, next)
    if (queue) held.queueVersion += 1
    const halves = splitSession(next)
    const ops = queue ? diffQueue(splitSession(previous).queue, halves.queue) : null
    const scope = held === this ? { type: 'shared' as const } : { type: 'device' as const, deviceId: [...this.own].find(([, own]) => own === held)![0] }
    for (const transport of this.transports) {
      if (this.held(transport.deviceId) !== held) continue
      if (queue && ops) {
        if (this.loseOps > 0) this.loseOps -= 1
        else {
          transport.push('session:queueOps', {
            version: held.version, queueVersion: held.queueVersion, baseQueueVersion: held.queueVersion - 1, scope, lengths: queueLengths(halves.queue), ops,
          })
        }
      } else if (queue) {
        transport.push('session:queue', { version: held.version, queueVersion: held.queueVersion, queue: halves.queue })
      }
      transport.push('session:state', { version: held.version, state: halves.state })
    }
  }

  /**
   * As the server does after failures in a row: tells the sockets why with
   * `playback.unavailable`, then pauses on the current entry marked failed.
   */
  pauseOnFailure(reason: string | null, kind: 'outage' | 'failures' | 'exhausted' = reason ? 'outage' : 'failures'): void {
    const trackId = this.session.current!.trackId
    for (const transport of this.transports) transport.push('event', { type: 'playback.unavailable', trackId, reason, kind })
    const paused = reduceSession(this.session, { command: { type: 'pause' }, now: this.now(), commandId: `server-${(this.serial += 1)}` })
    this.replace(this, { ...paused, current: { ...paused.current!, state: 'failed' } })
  }

  devices(): DeviceInfo[] {
    return [...new Set([...this.transports].flatMap(transport => transport.deviceId ?? []))].map((id) => {
      const own = this.own.get(id)?.session
      return {
        id, name: id, kind: 'other', canPlay: !own, isActive: this.session.activeDeviceId === id, isCurrent: false, lastSeenAt: this.now(),
        ...(own ? { detached: { playing: own.playing, trackId: own.current?.trackId ?? null, albumId: own.current?.albumId ?? null } } : {}),
      }
    })
  }

  /** Everything a hello is answered with, for the session the device is in. */
  private greeting(deviceId: string): SessionHelloAck {
    const held = this.held(deviceId)
    const { state, queue } = splitSession(held.session)
    const scope = held === this ? { type: 'shared' as const } : { type: 'device' as const, deviceId }
    const snapshot = { version: held.version, queueVersion: held.queueVersion, state, queue, scope }
    const signal = this.signal && this.signal.entryId === held.session.current?.id && this.signal.deviceId === held.session.activeDeviceId ? this.signal : null
    return {
      serverTime: this.now(), snapshot, devices: this.devices(),
      ...(this.supportsGuestRemotes ? { supportsGuestRemotes: true } : {}),
      ...(this.supportsIfPlayback ? { supportsIfPlayback: true } : {}),
      ...(signal ? { signal } : {}),
    }
  }

  /** As the server's `applyReport`: a report from the active device that disagrees with the clock by more than a second, or changes whether it is stalled, re-anchors it. */
  receiveReport(transport: FakeTransport, report: EngineReport): void {
    this.reports.push(report)
    if (!this.applyReports) return
    const held = this.held(transport.deviceId)
    const { session } = held
    if (session.activeDeviceId !== transport.deviceId || session.current?.id !== report.entryId || session.current.state !== 'ready') return
    const at = Math.min(report.at, this.now())
    if (at < session.anchorAt || (report.status !== 'paused') !== session.playing) return
    const stalled = report.status === 'buffering' || report.status === 'error'
    if (stalled === session.stalled && Math.abs(report.positionMs - positionAt(session, at)) <= 1000) return
    this.apply({ type: 'syncPosition', entryId: report.entryId, positionMs: report.positionMs, stalled }, transport.deviceId, undefined, held, at)
  }

  /** As the server: keeps the active device's report about the current entry and passes it on. */
  receiveSignal(transport: FakeTransport, report: SignalReport): void {
    this.signals.push(report)
    const held = this.held(transport.deviceId)
    if (held.session.activeDeviceId !== transport.deviceId || held.session.current?.id !== report.entryId) return
    this.signal = { ...report, deviceId: transport.deviceId! }
    for (const other of this.transports) if (this.held(other.deviceId) === held) other.push('session:signal', this.signal)
  }

  /** Tells the device's other sockets that it changed session, and everyone the new device list. */
  private moved(transport: FakeTransport): void {
    for (const other of this.transports) {
      if (other !== transport && other.deviceId === transport.deviceId) other.push('session:moved', this.greeting(transport.deviceId!))
      other.push('devices', this.devices())
    }
  }

  receive<E extends AckEvent>(transport: FakeTransport, event: E, payload: AckPayload<E>, reply: (value: AckReply<E>) => void): void {
    const send = reply as (value: unknown) => void
    if (event === 'session:hello') {
      const hello = payload as SessionHello
      this.hellos.push(hello)
      transport.deviceId = hello.device.id
      transport.canPlay = hello.canPlay
      const lost = hello.detached && !this.own.has(hello.device.id)
      send({ ...this.greeting(hello.device.id), restartedFromAnchorAt: this.restartedFromAnchorAt, ...(lost ? { detachedEnded: this.ended } : {}) })
      this.restartedFromAnchorAt = undefined
    } else if (event === 'time:sync') {
      send({ clientTime: payload, serverTime: this.now() })
    } else if (event === 'session:sync') {
      this.syncs += 1
      send({ ok: true, snapshot: this.greeting(transport.deviceId!).snapshot })
    } else if (event === 'session:detach' || event === 'session:attach') {
      if (this.lostMoves) return
      const deviceId = transport.deviceId!
      if (this.rejecting) return send({ ok: false, error: 'rejected' })
      const own = this.own.get(deviceId)
      if (event === 'session:detach' && !own) {
        this.own.set(deviceId, { session: forkSession(this.session, deviceId, this.now()), version: this.version, queueVersion: this.queueVersion })
        this.apply({ type: 'deviceLost', deviceId })
      } else if (event === 'session:attach' && own) {
        if ((payload as SessionAttach).bringQueue) {
          if (!own.session.current && !own.session.queue.length) return send({ ok: false, error: 'nothing_to_bring' })
          // The others hear of it before this device is one of them; its own answer is the ack.
          this.replace(this, bringSession(this.session, own.session, { now: this.now(), commandId: `server-${(this.serial += 1)}`, deviceId }))
        }
        this.own.delete(deviceId)
      }
      if (!this.silentMoves) send({ ok: true, ...this.greeting(deviceId) })
      this.moved(transport)
    } else {
      const envelope = payload as CommandEnvelope
      const held = this.held(transport.deviceId)
      this.commands.push(envelope)
      if (this.rejecting) return send({ ok: false, error: 'rejected' })
      if (this.seen.has(envelope.commandId)) return send({ ok: true, version: held.version })
      if (envelope.ifActiveEntryId !== undefined && (held.session.activeDeviceId !== transport.deviceId || held.session.current?.id !== envelope.ifActiveEntryId)) {
        return send({ ok: false, error: 'output_changed' })
      }
      const guard = this.supportsIfPlayback ? envelope.ifPlayback : undefined
      if (guard && (guard.activeDeviceId !== held.session.activeDeviceId || guard.entryId !== (held.session.current?.id ?? null)
        || (guard.trackId !== undefined && guard.trackId !== held.session.current?.trackId)
        || (guard.playing !== undefined && guard.playing !== held.session.playing)
        || (guard.anchorAt !== undefined && guard.anchorAt !== held.session.anchorAt)
        || (guard.positionMs !== undefined && guard.positionMs !== held.session.positionMs))) {
        return send({ ok: false, error: 'output_changed' })
      }
      const command = envelope.command.type === 'playTracks' && this.trustSelection ? this.trustSelection(envelope.command) : envelope.command
      if (!command) return send({ ok: false, error: 'nothing_playable' })
      // As the real server: only the active device may end a track.
      if (envelope.command.type === 'trackEnded' && held.session.activeDeviceId !== transport.deviceId) {
        return send({ ok: false, error: 'not_active_device' })
      }
      this.seen.add(envelope.commandId)
      const before = held.session
      const active = before.activeDeviceId
      const activeDeviceAway = active !== null && active !== transport.deviceId && !this.devices().some(device => device.id === active)
      const next = reduceSession(before, {
        command,
        now: this.now(),
        commandId: envelope.commandId,
        deviceId: transport.canPlay ? transport.deviceId : undefined,
        activeDeviceAway,
      })
      // The protocol acks before it broadcasts.
      send({ ok: true, version: next === before ? held.version : held.version + 1 })
      this.replace(held, next)
    }
  }
}

/** One socket: two ordered queues of messages, delivered only by `flush`. Disconnects lose what is in flight. */
class FakeTransport implements SessionTransport {
  connected = false
  deviceId: string | undefined
  canPlay = true
  private epoch = 0
  private toServer: (() => void)[] = []
  private toClient: (() => void)[] = []
  private readonly connectionListeners = new Set<(connected: boolean) => void>()
  private readonly listeners = new Map<string, Set<(update: never) => void>>()

  constructor(private readonly server: FakeServer) {}

  isConnected(): boolean {
    return this.connected
  }

  onConnectionChange(listener: (connected: boolean) => void): () => void {
    this.connectionListeners.add(listener)
    return () => this.connectionListeners.delete(listener)
  }

  request<E extends AckEvent>(event: E, payload: AckPayload<E>, timeoutMs: number, callback: AckCallback<E>): void {
    let done = false
    const timer = setTimeout(() => {
      if (!done) {
        done = true
        callback(new Error('timeout'))
      }
    }, timeoutMs)
    const epoch = this.epoch
    this.toServer.push(() => this.server.receive(this, event, payload, reply => {
      if (epoch !== this.epoch) return
      this.toClient.push(() => {
        if (done) return
        done = true
        clearTimeout(timer)
        callback(null, reply)
      })
    }))
  }

  report(report: EngineReport): void {
    this.toServer.push(() => this.server.receiveReport(this, report))
  }

  signal(report: SignalReport): void {
    this.toServer.push(() => this.server.receiveSignal(this, report))
  }

  on<E extends keyof ServerToClientEvents>(event: E, listener: ServerToClientEvents[E]): () => void {
    const set = this.listeners.get(event) ?? new Set()
    this.listeners.set(event, set)
    set.add(listener as (update: never) => void)
    return () => set.delete(listener as (update: never) => void)
  }

  /** Names of the server events pushed to this socket, in order. */
  readonly pushed: string[] = []

  push<E extends keyof ServerToClientEvents>(event: E, update: Parameters<ServerToClientEvents[E]>[0]): void {
    if (!this.connected) return
    this.pushed.push(event)
    this.toClient.push(() => {
      for (const listener of this.listeners.get(event) ?? []) (listener as (value: typeof update) => void)(update)
    })
  }

  connect(): void {
    this.connected = true
    this.server.transports.add(this)
    for (const listener of this.connectionListeners) listener(true)
  }

  disconnect(): void {
    this.connected = false
    this.epoch += 1
    this.toServer = []
    this.toClient = []
    this.server.transports.delete(this)
    for (const listener of this.connectionListeners) listener(false)
  }

  /** Delivers client-to-server messages only. */
  flushToServer(): void {
    while (this.toServer.length) this.toServer.shift()!()
  }

  /** Delivers the next server-to-client message. */
  deliverOne(): void {
    this.toClient.shift()?.()
  }

  /** Delivers everything in both directions until quiet. */
  flush(): void {
    while (this.toServer.length || this.toClient.length) {
      if (this.toServer.length) this.toServer.shift()!()
      else this.toClient.shift()!()
    }
  }
}

function descriptor(entry: QueueEntry): PlaybackDescriptor {
  return {
    trackId: entry.trackId,
    albumId: entry.albumId,
    fileId: track(900),
    url: `/api/v1/stream/${entry.trackId}`,
    expiresAt: new Date(Date.now() + 12 * 3600_000).toISOString(),
    profile: 'original',
    transcoded: false,
    mime: 'audio/flac',
    codec: 'flac',
    lossless: true,
    bitrate: null,
    sampleRate: 44100,
    bitDepth: 16,
    durationMs: entry.durationMs,
    bytes: null,
    normalization: { trackGainDb: -6, albumGainDb: null, trackPeak: null, albumPeak: null },
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: null, versionId: null },
    transcodeReason: null,
    timing: null,
  }
}

/**
 * The native engine on a phone under load: its status events reach JavaScript `lagMs` late
 * (a starved thread), a seek passes through `buffering` as a stream's does, and its clock can
 * run slower than real time (`speed`, as an audio output that stalls makes it).
 */
class LoadedEngine extends FakeEngine {
  lagMs = 0

  constructor(speed = 1) {
    const start = Date.now()
    super(() => start + (Date.now() - start) * speed)
  }

  subscribe(listener: (event: EngineEvent) => void): () => void {
    return super.subscribe((event) => {
      if (this.lagMs <= 0) return listener(event)
      setTimeout(() => listener(event), this.lagMs)
    })
  }

  seek(positionMs: number): void {
    super.seek(positionMs)
    if (this.getStatus().state !== 'playing') return
    this.buffer()
    setTimeout(() => this.resume(), 200)
  }
}

/** An engine that fades everything it plays itself (`setFade`), as the native one does across a crossfade. */
class FadingEngine extends FakeEngine {
  readonly fades: number[] = []
  setFade(level: number): void {
    this.calls.push(['setFade', level])
    this.fades.push(level)
  }
}

function setup({ canPlay = true, connect = true, restore, server = new FakeServer(), id = PHONE, onLoadError, onEntryReady, onCollectionPlay, systemVolume, canBoost, limiter, fading, clock, engine: given, prepareHandoffPaused, onEngineError, canPreload }: {
  canPlay?: boolean; connect?: boolean; restore?: SavedSession; server?: FakeServer; id?: string
  prepareHandoffPaused?: boolean
  onEngineError?: SessionPlayer['onEngineError']
  canPreload?: SessionPlayer['canPreload']
  onLoadError?: SessionPlayer['onLoadError']; onEntryReady?: SessionPlayer['onEntryReady']; systemVolume?: boolean; canBoost?: boolean; limiter?: boolean; fading?: boolean
  clock?: { now: () => number; steadyNow: () => number }
  engine?: FakeEngine
  onCollectionPlay?: SessionClientOptions['onCollectionPlay']
} = {}) {
  const transport = new FakeTransport(server)
  const engine = given ?? (fading ? new FadingEngine() : new FakeEngine())
  engine.durationMs = 200_000
  const resolvePlayback = vi.fn(async (entry: QueueEntry): Promise<ResolvedPlayback> => descriptor(entry))
  const ended = vi.fn()
  const client = new SessionClient({
    transport,
    device: { id, name: 'Phone', kind: 'ios' },
    player: canPlay ? {
      engine, resolvePlayback, baseUrl: 'https://music.test', normalization: 'off', onLoadError, onEntryReady, systemVolume, canBoost, limiter,
      prepareHandoffPaused, onEngineError, canPreload,
    } : undefined,
    restore,
    onDetachedEnded: ended,
    onCollectionPlay,
    ...clock,
  })
  client.start()
  const settle = async () => {
    for (let round = 0; round < 5; round += 1) {
      transport.flush()
      await vi.advanceTimersByTimeAsync(0)
    }
  }
  if (connect) transport.connect()
  const calls = (method: string) => engine.calls.filter(([name]) => name === method)
  return { server, transport, engine, client, resolvePlayback, settle, calls, ended }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
})
afterEach(() => vi.useRealTimers())

describe('SessionClient collection starts', () => {
  it('shows a row play and Continue from here before the server confirms either command', async () => {
    const confirmation = vi.fn()
    const onCollectionPlay = vi.fn(() => confirmation)
    const { client, server, settle } = setup({ onCollectionPlay })
    await settle()
    const album = { type: 'album' as const, id: track(10), title: 'Album' }
    client.dispatch({ type: 'playTracks', startedFrom: 'song', tracks: seeds(1, 2), startIndex: 1, seed: 1, context: album })
    expect(onCollectionPlay).toHaveBeenCalledWith(album)
    expect(confirmation).not.toHaveBeenCalled()
    expect(server.session.current).toBeNull()
    await settle()
    expect(confirmation).toHaveBeenCalledExactlyOnceWith(true)
    client.dispatch({ type: 'play' })
    expect(onCollectionPlay).toHaveBeenCalledTimes(1)

    const mix = { type: 'mix' as const, id: track(11), title: 'Mix' }
    client.dispatch({ type: 'continueFrom', tracks: seeds(1, 2), index: 1, seed: 1, context: mix })
    expect(onCollectionPlay).toHaveBeenLastCalledWith(mix)
    expect(confirmation).toHaveBeenCalledTimes(1)
    await settle()
    expect(confirmation.mock.calls).toEqual([[true], [true]])
  })

  it('holds a play dispatched offline until reconnect and settles a rejected command', async () => {
    const confirmation = vi.fn()
    const { client, server, transport, settle } = setup({ connect: false, onCollectionPlay: () => confirmation })
    client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1, shuffle: true, context: { type: 'liked', id: null, title: 'Liked Songs' } })
    await settle()
    expect(server.commands).toHaveLength(0)
    expect(confirmation).not.toHaveBeenCalled()
    transport.connect()
    await settle()
    expect(confirmation).toHaveBeenCalledExactlyOnceWith(true)

    server.rejecting = true
    client.dispatch({ type: 'playTracks', tracks: seeds(2), seed: 1, context: { type: 'artist', id: track(12), title: 'Artist' } })
    await settle()
    expect(confirmation.mock.calls).toEqual([[true], [false]])
  })
})

describe('SessionClient playback speed', () => {
  it('applies a speed change optimistically to the engine and preserves the playhead', async () => {
    const { server, client, engine, settle } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1), seed: 1 }, PHONE)
    await settle()
    await vi.advanceTimersByTimeAsync(4000)
    client.dispatch({ type: 'setRate', rate: 0.5 })
    expect(client.getSnapshot().session).toMatchObject({ positionMs: 4000, rate: 0.5 })
    expect(engine.getStatus().positionMs).toBe(4000)
    await settle()
    await vi.advanceTimersByTimeAsync(2000)
    expect(engine.getStatus().positionMs).toBe(5000)
    expect(server.session.rate).toBe(0.5)
  })

})

describe('SessionClient sync', () => {
  it('says hello, adopts the server snapshot and estimates the clock offset', async () => {
    const { server, client, settle } = setup()
    server.apply({ type: 'setRepeat', value: 'all' })
    expect(client.getSnapshot().connection).toBe('connecting')
    await settle()
    expect(client.getSnapshot()).toMatchObject({ connection: 'online', session: { repeat: 'all' }, isActiveDevice: false })
    expect(client.serverNow() - Date.now()).toBe(SERVER_OFFSET)
    expect(client.getSnapshot().devices.map(device => device.id)).toEqual([PHONE])
  })

  it('applies commands optimistically and converges with the server', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    expect(trackOf(client.getSnapshot().session.current)).toBe(1)
    expect(server.session.current).toBeNull()
    transport.flush()
    expect(server.session.current!.id).toBe(client.getSnapshot().session.current!.id)
    expect(splitSession(server.session)).toEqual({ state: client.getSnapshot().session, queue: client.getSnapshot().queue })
  })

  it('rebases pending commands on top of other devices\' changes', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    server.apply({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 }, WEB)
    await settle()
    client.dispatch({ type: 'enqueue', tracks: seeds(9), placement: 'last' })
    server.apply({ type: 'setRepeat', value: 'one' }, WEB)
    transport.deliverOne()
    const snapshot = client.getSnapshot()
    expect(snapshot.session.repeat).toBe('one')
    expect(snapshot.queue.manual.map(trackOf)).toEqual([9])
    expect(snapshot.queue.queue.map(trackOf)).toEqual([2, 3])
    transport.flush()
    expect(client.getSnapshot().queue.manual.map(entry => entry.id)).toEqual(server.session.manual.map(entry => entry.id))
  })

  it('keeps an acked command applied until the state that includes it arrives, without applying it twice', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    server.apply({ type: 'playTracks', tracks: seeds(1, 2, 3, 4), seed: 1 }, WEB)
    await settle()
    client.dispatch({ type: 'next' })
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    transport.flushToServer()
    transport.deliverOne() // the ack
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    transport.flush() // queue and state at the acked version
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    server.apply({ type: 'setAutoplay', value: false }, WEB)
    transport.flush()
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
  })

  it('drops a rejected command', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    await settle()
    server.rejecting = true
    client.dispatch({ type: 'setRepeat', value: 'all' })
    expect(client.getSnapshot().session.repeat).toBe('all')
    transport.flush()
    expect(client.getSnapshot().session.repeat).toBe('off')
  })

  it('drops a command whose ack times out while connected', async () => {
    const { client, settle } = setup({ canPlay: false })
    await settle()
    client.dispatch({ type: 'setRepeat', value: 'all' })
    await vi.advanceTimersByTimeAsync(15_000)
    // Still pending past the heartbeat disconnect window so a half-open socket disconnects first.
    expect(client.getSnapshot().session.repeat).toBe('all')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(client.getSnapshot().session.repeat).toBe('off')
  })

  it('replays a command if a half-open connection disconnects after 15 s', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    await settle()
    client.dispatch({ type: 'setRepeat', value: 'all' })
    await vi.advanceTimersByTimeAsync(15_000)
    transport.disconnect()
    transport.connect()
    await settle()
    expect(server.session.repeat).toBe('all')
    expect(client.getSnapshot().session.repeat).toBe('all')
  })

  it('throws on an invalid command', () => {
    const { client } = setup({ canPlay: false })
    expect(() => client.dispatch({ type: 'seek', positionMs: -1 })).toThrow()
  })

  it('keeps commands made offline and sends them in order after reconnecting', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    await settle()
    transport.disconnect()
    expect(client.getSnapshot().connection).toBe('offline')
    client.dispatch({ type: 'enqueue', tracks: seeds(7), placement: 'last' })
    client.dispatch({ type: 'setRepeat', value: 'all' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(client.getSnapshot().queue.manual.map(trackOf)).toEqual([7])
    expect(server.commands).toEqual([])
    transport.connect()
    await settle()
    expect(server.commands.map(envelope => envelope.command.type)).toEqual(['enqueue', 'setRepeat'])
    expect(server.session.manual.map(trackOf)).toEqual([7])
    expect(client.getSnapshot().session.repeat).toBe('all')
  })

  it('re-sends a command whose ack was lost, and the server applies it once', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    await settle()
    client.dispatch({ type: 'enqueue', tracks: seeds(5), placement: 'last' })
    transport.flushToServer()
    transport.disconnect()
    transport.connect()
    await settle()
    expect(server.commands).toHaveLength(2)
    expect(server.session.manual.map(trackOf)).toEqual([5])
    expect(client.getSnapshot().queue.manual.map(trackOf)).toEqual([5])
  })

  it('stays stable between changes and notifies subscribers', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    const listener = vi.fn()
    client.subscribe(listener)
    await settle()
    const snapshot = client.getSnapshot()
    expect(client.getSnapshot()).toBe(snapshot)
    listener.mockClear()
    server.apply({ type: 'setRepeat', value: 'one' }, WEB)
    transport.flush()
    expect(listener).toHaveBeenCalledOnce()
    const next = client.getSnapshot()
    expect(next).not.toBe(snapshot)
    expect(next.queue).toBe(snapshot.queue)
  })
  it('renames the device with a fresh hello and keeps its commands', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    const names: string[] = []
    const receive = server.receive.bind(server)
    server.receive = (from, event, payload, reply) => {
      if (event === 'session:hello') names.push((payload as AckPayload<'session:hello'>).device.name)
      receive(from, event, payload, reply)
    }
    await settle()
    client.dispatch({ type: 'setRepeat', value: 'one' })
    client.rename('Kitchen')
    client.rename('Kitchen')
    await settle()
    expect(names).toEqual(['Phone', 'Kitchen'])
    expect(client.getSnapshot()).toMatchObject({ connection: 'online', session: { repeat: 'one' } })
    expect(server.session.repeat).toBe('one')
    transport.disconnect()
    transport.connect()
    await settle()
    expect(names).toEqual(['Phone', 'Kitchen', 'Kitchen'])
  })

  it('reports atmosCapable in session:hello when configured on the player', async () => {
    const server = new FakeServer()
    const hellos: (boolean | undefined)[] = []
    const receive = server.receive.bind(server)
    server.receive = (from, event, payload, reply) => {
      if (event === 'session:hello') hellos.push((payload as AckPayload<'session:hello'>).atmosCapable)
      receive(from, event, payload, reply)
    }
    const basePlayer = { engine: new FakeEngine(), resolvePlayback: vi.fn(), baseUrl: '' }
    const transports = [new FakeTransport(server), new FakeTransport(server), new FakeTransport(server)]
    const clients = [
      new SessionClient({ transport: transports[0]!, device: { id: 'web-no-atmos', name: 'Web', kind: 'web' }, player: { ...basePlayer, atmosCapable: false } }),
      new SessionClient({ transport: transports[1]!, device: { id: 'ios-atmos', name: 'Phone', kind: 'ios' }, player: { ...basePlayer, atmosCapable: true } }),
      new SessionClient({ transport: transports[2]!, device: { id: 'legacy', name: 'Legacy', kind: 'ios' }, player: basePlayer }),
    ]
    for (let index = 0; index < clients.length; index += 1) {
      clients[index]!.start()
      transports[index]!.connect()
      transports[index]!.flush()
    }
    expect(hellos).toEqual([false, true, undefined])
    for (const client of clients) client.dispose()
  })
})

describe('SessionClient queue diffs', () => {
  const sameQueue = (client: SessionClient, server: FakeServer) => expect(client.getSnapshot().queue).toEqual(splitSession(server.session).queue)

  it('asks for operations and follows the queue with them', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    await settle()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2, 3, 4, 5, 6), seed: 1 }, WEB)
    server.apply({ type: 'next' }, WEB)
    server.apply({ type: 'enqueue', tracks: seeds(9), placement: 'next' }, WEB)
    server.apply({ type: 'moveInQueue', entryId: server.session.queue.at(-1)!.id, toIndex: 0 }, WEB)
    server.apply({ type: 'moveInQueue', entryId: server.session.queue[0]!.id, toIndex: 0, toList: 'manual' }, WEB)
    server.apply({ type: 'setEntryState', trackId: track(4), state: 'failed' })
    client.dispatch({ type: 'moveInQueue', entryId: server.session.manual[0]!.id, toIndex: 1, toList: 'queue' })
    client.dispatch({ type: 'removeFromQueue', entryId: server.session.queue[1]!.id })
    await settle()
    expect(transport.pushed).toContain('session:queueOps')
    expect(transport.pushed).not.toContain('session:queue')
    sameQueue(client, server)
    expect(server.syncs).toBe(0)
  })

  it('asks for the whole session after a gap, applying states meanwhile', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    server.apply({ type: 'playTracks', tracks: seeds(1, 2, 3, 4), seed: 1 }, WEB)
    await settle()
    const opsBefore = transport.pushed.filter(event => event === 'session:queueOps').length
    server.loseOps = 1
    server.apply({ type: 'next' }, WEB)
    server.apply({ type: 'enqueue', tracks: seeds(8), placement: 'last' }, WEB)
    transport.deliverOne() // the state of the lost operations
    transport.deliverOne() // operations on a version this client does not hold
    expect(transport.pushed.filter(event => event === 'session:queueOps')).toHaveLength(opsBefore + 1)
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    expect(client.getSnapshot().queue.queue.map(trackOf)).toEqual([2, 3, 4])
    transport.deliverOne() // its state: still applied
    server.apply({ type: 'setRepeat', value: 'all' }, WEB)
    transport.deliverOne()
    expect(client.getSnapshot().session.repeat).toBe('all')
    await settle()
    expect(server.syncs).toBe(1)
    sameQueue(client, server)
    // In step again: the next operations apply.
    server.apply({ type: 'next' }, WEB)
    await settle()
    sameQueue(client, server)
    expect(server.syncs).toBe(1)
  })

  it('asks again for operations of another session, or that do not apply', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    server.apply({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 }, WEB)
    await settle()
    const lengths = queueLengths(splitSession(server.session).queue)
    const base = { version: server.version + 1, queueVersion: server.queueVersion + 1, baseQueueVersion: server.queueVersion, lengths }
    transport.push('session:queueOps', { ...base, scope: { type: 'device', deviceId: 'tv' }, ops: [] })
    await settle()
    expect(server.syncs).toBe(1)
    transport.push('session:queueOps', { ...base, scope: { type: 'shared' }, ops: [{ op: 'splice', list: 'queue', at: 0, remove: 0, insert: [{ ref: 'nowhere' }] }] })
    await settle()
    expect(server.syncs).toBe(2)
    sameQueue(client, server)
  })

  it.each([false, true])('retries a refused sync only while still running (disposed: %s)', async disposed => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    server.apply({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 }, WEB)
    await settle()
    const receive = server.receive.bind(server)
    let refuse = true
    server.receive = (from, event, payload, reply) => {
      if (event === 'session:sync' && refuse) {
        refuse = false
        return (reply as (value: unknown) => void)({ ok: false, error: 'rate_limited' })
      }
      receive(from, event, payload, reply)
    }
    server.loseOps = 1
    server.apply({ type: 'next' }, WEB)
    server.apply({ type: 'next' }, WEB)
    transport.flush()
    expect(server.syncs).toBe(0)
    if (disposed) client.dispose()
    await vi.advanceTimersByTimeAsync(3000)
    await settle()
    expect(server.syncs).toBe(disposed ? 0 : 1)
    if (!disposed) sameQueue(client, server)
  })

  it('names each command it sends, and says when the server can undo', async () => {
    const { client, settle } = setup({ canPlay: false })
    expect(client.getSnapshot().canUndo).toBe(false)
    await settle()
    expect(client.getSnapshot().canUndo).toBe(true)
    const first = client.dispatch({ type: 'clearQueue' })
    const second = client.dispatch({ type: 'undo', commandId: first! })
    expect(first).toEqual(expect.any(String))
    expect(second).not.toBe(first)
  })

})

describe('SessionClient away', () => {
  /** The server's list as it is now, to every socket, as the real one sends it when a device comes or goes. */
  function relist(server: FakeServer) {
    for (const transport of server.transports) transport.push('devices', server.devices())
  }

  /** A phone that only controls, and a web player playing the shared session. */
  async function remoteAndPlayer() {
    const phone = setup({ canPlay: false })
    await phone.settle()
    const web = setup({ server: phone.server, id: WEB })
    await web.settle()
    relist(phone.server)
    web.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await web.settle()
    await phone.settle()
    return { phone, web, server: phone.server }
  }

  it('names the active device while the live list leaves it out, and forgets it once the session lets go', async () => {
    const { phone, web, server } = await remoteAndPlayer()
    expect(phone.client.getSnapshot()).toMatchObject({ away: null, session: { activeDeviceId: WEB } })

    web.transport.disconnect()
    relist(server)
    await phone.settle()
    expect(phone.client.getSnapshot().devices.map(device => device.id)).toEqual([PHONE])
    expect(phone.client.getSnapshot().away).toEqual({ id: WEB, device: expect.objectContaining({ id: WEB, name: WEB }) })
    // Kept while nothing about it changes, so screens reading it do not re-render.
    const away = phone.client.getSnapshot().away
    relist(server)
    await phone.settle()
    expect(phone.client.getSnapshot().away).toBe(away)

    // The grace period ran out.
    server.apply({ type: 'deviceLost', deviceId: WEB })
    await phone.settle()
    expect(phone.client.getSnapshot()).toMatchObject({ away: null, session: { activeDeviceId: null, playing: false } })
  })

  it('stops calling the device away when it comes back', async () => {
    const { phone, web, server } = await remoteAndPlayer()
    web.transport.disconnect()
    relist(server)
    await phone.settle()
    expect(phone.client.getSnapshot().away?.id).toBe(WEB)

    web.transport.connect()
    await web.settle()
    relist(server)
    await phone.settle()
    expect(phone.client.getSnapshot()).toMatchObject({ away: null, session: { activeDeviceId: WEB } })
  })

  it('has no name for a device it never saw listed, and says nothing while offline', async () => {
    const { phone, web, server } = await remoteAndPlayer()
    web.transport.disconnect()
    const late = setup({ server, id: 'tablet-0001', canPlay: false })
    await late.settle()
    expect(late.client.getSnapshot().away).toEqual({ id: WEB, device: null })

    phone.transport.disconnect()
    expect(phone.client.getSnapshot()).toMatchObject({ connection: 'offline', away: null })
  })

  it('never calls this device away', async () => {
    const { client, settle, server } = setup()
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1 })
    await settle()
    for (const transport of server.transports) transport.push('devices', [])
    await settle()
    expect(client.getSnapshot()).toMatchObject({ isActiveDevice: true, away: null })
  })
})

describe('SessionClient outage', () => {
  const REASON = 'The server can’t fetch music on demand right now.'

  async function paused() {
    const context = setup({ canPlay: false })
    await context.settle()
    context.server.apply({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await context.settle()
    const seen: { playing: boolean; outage: unknown }[] = []
    context.client.subscribe(() => {
      const { session, outage } = context.client.getSnapshot()
      seen.push({ playing: session.playing, outage })
    })
    context.server.pauseOnFailure(REASON)
    await context.settle()
    return { ...context, seen }
  }

  it('shows the pause and its reason in the same snapshot', async () => {
    const { client, seen } = await paused()
    // Told before the pause arrived, the outage waited for it.
    expect(seen).toEqual([{ playing: false, outage: { trackId: track(1), kind: 'outage', reason: REASON } }])
    expect(client.getSnapshot().outage).toEqual({ trackId: track(1), kind: 'outage', reason: REASON })
  })

  it('forgets the outage once the session plays again, here or elsewhere', async () => {
    const here = await paused()
    here.client.dispatch({ type: 'play' })
    expect(here.client.getSnapshot().outage).toBeNull()
    await here.settle()
    expect(here.client.getSnapshot().outage).toBeNull()

    const elsewhere = await paused()
    elsewhere.server.apply({ type: 'next' })
    await elsewhere.settle()
    expect(elsewhere.client.getSnapshot().outage).toBeNull()
    // Paused on the failed entry again, without being told why, is not the outage again.
    elsewhere.server.apply({ type: 'previous' })
    elsewhere.server.apply({ type: 'pause' })
    elsewhere.server.apply({ type: 'setEntryState', trackId: track(1), state: 'failed' })
    await elsewhere.settle()
    expect(elsewhere.client.getSnapshot().outage).toBeNull()
  })

  it('keeps a missing reason as null and ignores other events', async () => {
    const { server, client, transport, settle } = setup({ canPlay: false })
    await settle()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await settle()
    const before = client.getSnapshot()
    transport.push('event', { type: 'import.updated', importId: track(50), status: 'done' })
    await settle()
    expect(client.getSnapshot()).toBe(before)
    server.pauseOnFailure(null)
    await settle()
    expect(client.getSnapshot().outage).toEqual({ trackId: track(1), kind: 'failures', reason: null })
  })

  it('takes the kind the server gives', async () => {
    const { server, client, settle } = setup({ canPlay: false })
    await settle()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await settle()
    server.pauseOnFailure(null, 'exhausted')
    await settle()
    expect(client.getSnapshot().outage).toEqual({ trackId: track(1), kind: 'exhausted', reason: null })
  })
})

describe('SessionClient failureOf', () => {
  it('remembers why tracks failed, as the server said, keeping the most recent', async () => {
    const { client, transport, settle } = setup({ canPlay: false })
    await settle()
    expect(client.failureOf(track(1))).toBeUndefined()
    transport.push('event', { type: 'playback.failed', trackId: track(1), failure: 'unavailable' })
    transport.push('event', { type: 'playback.failed', trackId: track(2), failure: 'error' })
    await settle()
    expect(client.failureOf(track(1))).toBe('unavailable')
    expect(client.failureOf(track(2))).toBe('error')
    // Told again, the newer reason wins and counts as recent.
    transport.push('event', { type: 'playback.failed', trackId: track(1), failure: 'outage' })
    for (let n = 3; n < 202; n += 1) transport.push('event', { type: 'playback.failed', trackId: track(n), failure: 'unavailable' })
    await settle()
    expect(client.failureOf(track(1))).toBe('outage')
    expect(client.failureOf(track(2))).toBeUndefined()
    expect(client.failureOf(track(201))).toBe('unavailable')
  })
})

describe('SessionClient engine', () => {
  async function playingHere(count = 3) {
    const context = setup()
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(...Array.from({ length: count }, (_, i) => i + 1)), seed: 1 })
    await context.settle()
    return context
  }

  it('claims the session, loads the current entry and preloads the next', async () => {
    const { client, engine, calls } = await playingHere()
    const { session, queue } = client.getSnapshot()
    expect(client.getSnapshot().isActiveDevice).toBe(true)
    expect(calls('load')).toEqual([['load', {
      entryId: session.current!.id,
      url: `https://music.test/api/v1/stream/${track(1)}`,
      startMs: 0,
      autoplay: true,
      gain: 1,
      media: { transcoded: false, gapless: null, cacheKey: null, timing: null, profile: 'original', mime: 'audio/flac', codec: 'flac', sampleRate: 44100, durationMs: session.current!.durationMs },
    }]])
    expect(engine.preloaded).toMatchObject({ entryId: queue.queue[0]!.id, url: `https://music.test/api/v1/stream/${track(2)}`, media: { codec: 'flac' } })
  })

  it('tells the engine which streams are transcodes, for engines that decode them themselves', async () => {
    const context = setup()
    const gapless = { sampleRate: 44_100, primingFrames: 1_024, frames: 8_000_000 }
    context.resolvePlayback.mockImplementation(async entry => entry.trackId === track(2)
      ? { ...descriptor(entry), transcoded: true, profile: 'aac_256', gapless }
      : descriptor(entry))
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await context.settle()
    expect(context.calls('load').at(-1)?.[1]).toMatchObject({ media: { transcoded: false } })
    expect(context.calls('preload').at(-1)?.[1]).toMatchObject({ media: { transcoded: true, gapless } })
  })

  it('says when the preloaded entry is the next song of the album playing, which an engine never crossfades into', async () => {
    const context = setup()
    await context.settle()
    const ALBUM = '00000000-0000-4000-8000-0000000000a1'
    const album = (...ns: number[]) => seeds(...ns).map(seed => ({ ...seed, albumId: ALBUM }))
    context.client.dispatch({ type: 'playTracks', tracks: album(1, 2, 3), seed: 1, context: { type: 'album', id: ALBUM, title: 'One' } })
    await context.settle()
    expect(context.calls('preload').at(-1)?.[1]).toMatchObject({ continuesAlbum: true })
    context.client.dispatch({ type: 'playTracks', tracks: album(1, 2, 3), seed: 1, shuffle: true, context: { type: 'album', id: ALBUM, title: 'One' } })
    await context.settle()
    expect(context.calls('preload').at(-1)?.[1]).toMatchObject({ continuesAlbum: false })
    context.client.dispatch({ type: 'playTracks', tracks: album(1, 2, 3), seed: 1, context: { type: 'playlist', id: 'list-1', title: 'Mix' } })
    await context.settle()
    expect(context.calls('preload').at(-1)?.[1]).toMatchObject({ continuesAlbum: false })
  })

  it('passes the cache key the app gave a stream on to the engine', async () => {
    const context = setup()
    context.resolvePlayback.mockImplementation(async entry => ({ ...descriptor(entry), cacheKey: `${entry.trackId}:original` }))
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await context.settle()
    expect(context.calls('load').at(-1)?.[1]).toMatchObject({ media: { cacheKey: `${track(1)}:original` } })
    expect(context.calls('preload').at(-1)?.[1]).toMatchObject({ media: { cacheKey: `${track(2)}:original` } })
  })

  it('does nothing with the engine while another device is active', async () => {
    const { server, engine, settle } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    await settle()
    expect(engine.calls).toEqual([])
  })

  it.each([true, false])('decodes a handoff without starting the output until confirmed (playing: %s)', async playing => {
    const { server, transport, engine, settle, calls } = setup({ prepareHandoffPaused: true })
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    if (!playing) server.apply({ type: 'pause' }, WEB)
    await settle()
    const entry = server.session.current!
    engine.holdLoads = true
    transport.push('session:handoffPrepare', { ...server.session, id: 'move', entry, deadlineAt: server.now() + 12_000 })
    await settle()
    expect(calls('load')[0]?.[1]).toMatchObject({ autoplay: false, gain: 1 })
    expect(server.reports).toEqual([])
    await vi.advanceTimersByTimeAsync(2500)
    engine.ready()
    await settle()
    expect(engine.getStatus().state).toBe('paused')
    expect(server.reports).toEqual([expect.objectContaining({ handoffId: 'move', status: playing ? 'playing' : 'paused' })])
    expect(calls('play')).toEqual([])
    server.apply({ type: 'transfer', deviceId: PHONE }, WEB)
    transport.push('session:handoffEnd', { id: 'move' })
    await settle()
    expect(engine.getStatus()).toMatchObject({ state: playing ? 'playing' : 'paused', positionMs: playing ? 2500 : 0 })
    expect(engine.loaded?.gain).toBe(1)
    expect(calls('load')).toHaveLength(1)
  })

  it('reports a decoding failure only to the waiting handoff and unloads the cancelled receiver', async () => {
    const onEngineError = vi.fn()
    const { server, transport, engine, settle } = setup({ prepareHandoffPaused: true, onEngineError })
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    await settle()
    engine.holdLoads = true
    const entry = server.session.current!
    transport.push('session:handoffPrepare', { ...server.session, id: 'move', entry, deadlineAt: server.now() + 12_000 })
    await settle()
    engine.fail()
    await settle()
    expect(server.reports).toEqual([expect.objectContaining({ handoffId: 'move', status: 'error' })])
    expect(onEngineError).not.toHaveBeenCalled()
    transport.push('session:handoffEnd', { id: 'move' })
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: WEB, current: entry, playing: true })
    expect(server.commands).toEqual([])
    expect(engine.loaded).toBeNull()
  })

  it('keeps running handoff preparation muted on players that do not claim audio focus', async () => {
    const { server, transport, engine, settle } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    await settle()
    transport.push('session:handoffPrepare', { ...server.session, id: 'move', entry: server.session.current!, deadlineAt: server.now() + 12_000 })
    await settle()
    expect(engine.getStatus().state).toBe('playing')
    expect(engine.loaded?.gain).toBe(0)
    expect(server.reports).toEqual([expect.objectContaining({ handoffId: 'move', status: 'playing' })])
  })

  it.each(['pause', 'next'] as const)('guards an automatic %s against a transfer racing the engine failure', async type => {
    const { client, server, engine, settle } = setup({ onEngineError: () => { client.dispatch({ type }) } })
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, PHONE)
    await settle()
    const current = server.session.current!
    engine.fail()
    server.apply({ type: 'transfer', deviceId: WEB }, WEB)
    await settle()
    expect(server.commands).toEqual([expect.objectContaining({ command: { type }, ifActiveEntryId: current.id })])
    expect(server.session).toMatchObject({ activeDeviceId: WEB, current, playing: true })
  })

  it('follows pause, play and remote seeks', async () => {
    const { client, server, transport, engine, calls } = await playingHere()
    await vi.advanceTimersByTimeAsync(5000)
    client.dispatch({ type: 'pause' })
    expect(engine.getStatus().state).toBe('paused')
    client.dispatch({ type: 'play' })
    expect(engine.getStatus().state).toBe('playing')
    transport.flush()
    server.apply({ type: 'seek', positionMs: 90_000 }, WEB)
    transport.flush()
    expect(calls('seek').at(-1)).toEqual(['seek', 90_000])
    expect(engine.getStatus().positionMs).toBe(90_000)
  })

  it('seeks the engine on a local seek, however small', async () => {
    const { client, engine, calls } = await playingHere()
    await vi.advanceTimersByTimeAsync(2000)
    client.dispatch({ type: 'seek', positionMs: 2300 })
    expect(calls('seek')).toEqual([['seek', 2300]])
    expect(engine.getStatus().positionMs).toBe(2300)
  })

  it('ignores drift below the threshold', async () => {
    const { client, server, transport, calls } = await playingHere()
    await vi.advanceTimersByTimeAsync(5000)
    server.apply({ type: 'syncPosition', entryId: client.getSnapshot().session.current!.id, positionMs: 5400, stalled: false }, PHONE)
    transport.flush()
    expect(calls('seek')).toEqual([])
    server.apply({ type: 'syncPosition', entryId: client.getSnapshot().session.current!.id, positionMs: 9000, stalled: false }, PHONE)
    transport.flush()
    expect(calls('seek')).toEqual([['seek', 9000]])
  })

  /** Playing here on a `LoadedEngine`, with a server that anchors the session at this device's reports. */
  async function playingUnderLoad(speed = 1) {
    const engine = new LoadedEngine(speed)
    const context = setup({ engine })
    context.server.applyReports = true
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await context.settle()
    return { ...context, engine }
  }

  it('does not seek again on the echo of its own reports when its engine\'s events arrive late', async () => {
    const { server, transport, engine, calls } = await playingUnderLoad()
    engine.lagMs = 1500
    await vi.advanceTimersByTimeAsync(5000)
    server.apply({ type: 'seek', positionMs: 60_000 }, WEB)
    transport.flush()
    expect(calls('seek')).toEqual([['seek', 60_000]])
    // The seek's buffering and playing reach the client 1.5 s late, with the position they had then.
    for (let tick = 0; tick < 600; tick += 1) {
      await vi.advanceTimersByTimeAsync(100)
      transport.flush()
    }
    expect(calls('seek')).toEqual([['seek', 60_000]])
    // A minute on from the seek, less its 200 ms of buffering.
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 119_800 })
    expect(Math.abs(positionAt(server.session, server.now()) - engine.getStatus().positionMs)).toBeLessThanOrEqual(1000)
  })

  it('lets an engine that runs slow play on, rather than pulling it back and forth', async () => {
    // An emulator with no audio output plays at about 0.6 times real time, and its busy
    // JavaScript thread hears from the server a few seconds late.
    const { server, transport, engine, calls } = await playingUnderLoad(0.6)
    for (let tick = 1; tick <= 1200; tick += 1) {
      await vi.advanceTimersByTimeAsync(100)
      if (tick % 37 === 0) transport.flush()
      else transport.flushToServer()
    }
    expect(calls('seek')).toEqual([])
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 72_000 })
    // The server follows the engine at each report rather than the engine following the server.
    expect(server.session.positionMs).toBeGreaterThan(60_000)
  })

  it('does not seek back when the server anchors its own seek or play late, as a busy phone sends them', async () => {
    const { client, server, transport, engine, calls } = await playingUnderLoad()
    await vi.advanceTimersByTimeAsync(5000)
    transport.flush()
    // The seek moves the engine at once; the server hears of it 2.5 s later and anchors it then.
    client.dispatch({ type: 'seek', positionMs: 60_000 })
    expect(calls('seek')).toEqual([['seek', 60_000]])
    await vi.advanceTimersByTimeAsync(2500)
    transport.flush()
    expect(server.session.positionMs).toBe(60_000)
    expect(server.session.anchorAt).toBe(server.now())
    // The same for a play after a pause.
    client.dispatch({ type: 'pause' })
    transport.flush()
    client.dispatch({ type: 'play' })
    await vi.advanceTimersByTimeAsync(2500)
    transport.flush()
    await vi.advanceTimersByTimeAsync(1000)
    transport.flush()
    expect(calls('seek')).toEqual([['seek', 60_000]])
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 65_800 })
    // The engine's next report puts the server's clock where the audio is.
    await vi.advanceTimersByTimeAsync(10_000)
    transport.flush()
    expect(Math.abs(positionAt(server.session, server.now()) - engine.getStatus().positionMs)).toBeLessThanOrEqual(1000)
  })

  it('still seeks when another device seeks to where the clock is anchored, long after its own command', async () => {
    const { server, transport, engine, calls } = await playingUnderLoad()
    await vi.advanceTimersByTimeAsync(45_000)
    transport.flush()
    // Another device restarts from the session's anchored position, which looks like a late
    // anchor of this device's own play were it not long past.
    const anchored = server.session.positionMs
    server.apply({ type: 'seek', positionMs: anchored }, WEB)
    transport.flush()
    expect(calls('seek')).toEqual([['seek', anchored]])
    expect(Math.abs(engine.getStatus().positionMs - anchored)).toBeLessThanOrEqual(1000)
  })

  /** A phone whose own clock can be set (`skew`) and whose steady clock can stand still (`asleep`). */
  async function playingWithClock() {
    const clock = { skew: 0, asleep: 0, sleptAt: 0 }
    const context = setup({ clock: {
      now: () => Date.now() + clock.skew,
      steadyNow: () => (clock.sleptAt ? clock.sleptAt : Date.now()) - clock.asleep,
    } })
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await context.settle()
    return { ...context, clock }
  }

  it('asks the server the time again when the phone\'s clock is set, and does not seek on the way', async () => {
    const { client, server, transport, engine, calls, settle, clock } = await playingWithClock()
    await vi.advanceTimersByTimeAsync(5000)
    expect(client.serverNow()).toBe(server.now())
    clock.skew = 10_000
    // The engine's reports re-anchor the session at the server's time, where it plays: no seek,
    // neither before the server answers nor after.
    for (let report = 0; report < 3; report += 1) {
      server.apply({ type: 'syncPosition', entryId: client.getSnapshot().session.current!.id, positionMs: engine.getStatus().positionMs, stalled: false }, PHONE)
      transport.flush()
      await vi.advanceTimersByTimeAsync(2000)
    }
    expect(calls('seek')).toEqual([])
    expect(client.serverNow()).toBe(server.now())
    clock.skew = -20_000
    client.serverNow()
    await settle()
    expect(client.serverNow()).toBe(server.now())
  })

  it('keeps the server\'s time through a sleep, which the steady clock only seems to skip', async () => {
    const { client, server, settle, clock } = await playingWithClock()
    expect(client.serverNow()).toBe(server.now())
    // The steady clock stands still for a minute while the local one runs on.
    clock.sleptAt = Date.now()
    await vi.advanceTimersByTimeAsync(60_000)
    clock.asleep = 60_000
    clock.sleptAt = 0
    expect(client.serverNow()).toBe(server.now())
    await settle()
    expect(client.serverNow()).toBe(server.now())
  })

  it('advances by itself at the end of a track, gaplessly and without the server', async () => {
    const { client, transport, server, engine, calls, settle } = await playingHere()
    const second = client.getSnapshot().queue.queue[0]!
    transport.disconnect()
    engine.finish()
    expect(client.getSnapshot().session.current).toEqual(second)
    expect(engine.getStatus()).toMatchObject({ entryId: second.id, state: 'playing' })
    expect(calls('load')).toHaveLength(1)
    await settle()
    expect(engine.preloaded?.entryId).toBe(client.getSnapshot().queue.queue[0]!.id)
    transport.connect()
    await settle()
    // The engine's position follows the replayed end, which the server anchors on arrival.
    expect(server.commands.map(envelope => envelope.command.type)).toEqual(['playTracks', 'trackEnded', 'seek'])
    expect(server.session.current!.id).toBe(second.id)
  })

  it('starts the next song where a crossfade started it, past its silence', async () => {
    const { client, transport, server, engine, calls, settle } = await playingHere()
    const second = client.getSnapshot().queue.queue[0]!
    await settle()
    engine.preloadStartMs = 1800
    engine.finish()
    expect(client.getSnapshot().session.current!.id).toBe(second.id)
    // Not sought back to 0: the session follows the engine.
    expect(calls('seek')).toEqual([])
    expect(engine.getStatus().positionMs).toBe(1800)
    expect(client.getPositionMs()).toBe(1800)
    transport.flush()
    expect(server.commands.map(envelope => envelope.command.type)).toEqual(['playTracks', 'trackEnded', 'seek'])
    expect(server.session.positionMs).toBe(1800)
  })

  it('preloads the restarted entry under repeat one, with the id the server will allocate', async () => {
    const { client, transport, server, engine, calls, settle } = await playingHere()
    client.dispatch({ type: 'setRepeat', value: 'one' })
    await settle()
    const preloaded = engine.preloaded!
    expect(preloaded.url).toContain(track(1))
    engine.finish()
    expect(client.getSnapshot().session.current!.id).toBe(preloaded.entryId)
    expect(calls('load')).toHaveLength(1)
    transport.flush()
    expect(server.session.current!.id).toBe(preloaded.entryId)
  })

  it('stops at the end of the queue and restarts on play', async () => {
    const { client, engine, calls, settle } = await playingHere(1)
    client.dispatch({ type: 'setAutoplay', value: false })
    await settle()
    engine.finish()
    expect(client.getSnapshot().session).toMatchObject({ playing: false, positionMs: 200_000 })
    expect(engine.getStatus().state).toBe('ended')
    client.dispatch({ type: 'play' })
    expect(calls('seek').at(-1)).toEqual(['seek', 0])
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 0 })
  })

  it('stops again after replaying the last song under the same entry id', async () => {
    const { client, engine, server, settle } = await playingHere(1)
    client.dispatch({ type: 'setAutoplay', value: false })
    await settle()
    engine.finish()
    await settle()
    expect(server.session.playing).toBe(false)
    client.dispatch({ type: 'play' })
    await settle()
    engine.finish()
    await settle()
    const ends = server.commands.filter(({ command }) => command.type === 'trackEnded')
    expect(ends).toHaveLength(2)
    expect(ends[1]!.commandId).not.toBe(ends[0]!.commandId)
    expect(server.session).toMatchObject({ playing: false, positionMs: 200_000 })
    expect(engine.getStatus().state).toBe('ended')
  })

  it.each([false, true])('only advances to a newly queued song after restarting the stopped entry (restarted: %s)', async restarted => {
    const { client, engine, server, settle } = await playingHere(1)
    client.dispatch({ type: 'setAutoplay', value: false })
    await settle()
    engine.finish()
    await settle()
    if (restarted) client.dispatch({ type: 'play' })
    client.dispatch({ type: 'enqueue', tracks: seeds(2), placement: 'last' })
    await settle()
    engine.finish()
    await settle()
    expect(server.commands.filter(({ command }) => command.type === 'trackEnded')).toHaveLength(restarted ? 2 : 1)
    expect(server.session).toMatchObject({ playing: restarted, current: { trackId: track(restarted ? 2 : 1) } })
    expect(client.getSnapshot().session.current).toEqual(server.session.current)
    expect(engine.getStatus()).toMatchObject({ entryId: server.session.current!.id, state: restarted ? 'playing' : 'ended' })
  })

  it('retries a failed entry when asked to play again or to seek, not on its own', async () => {
    const { client, engine, resolvePlayback, calls, settle } = await playingHere()
    engine.fail('unreachable')
    await settle()
    expect(calls('load')).toHaveLength(1)
    client.dispatch({ type: 'pause' })
    client.dispatch({ type: 'play' })
    await settle()
    expect(calls('load')).toHaveLength(2)
    expect(resolvePlayback).toHaveBeenCalledTimes(3)
    expect(engine.getStatus().state).toBe('playing')
    engine.fail('unreachable')
    client.dispatch({ type: 'seek', positionMs: 30_000 })
    await settle()
    expect(calls('load').at(-1)).toMatchObject(['load', { startMs: 30_000, autoplay: true }])
  })

  it('gives up on an entry the server refuses: reports it, stops the audio and tells the caller', async () => {
    const onLoadError = vi.fn()
    const context = setup({ onLoadError })
    const { client, engine, resolvePlayback, server, settle } = context
    const refused = new ApiError(404, 'not_available', 'Not available')
    resolvePlayback.mockImplementation(async entry => {
      if (entry.trackId === track(2)) throw refused
      return descriptor(entry)
    })
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await settle()
    client.dispatch({ type: 'next' })
    await settle()
    const current = client.getSnapshot().session.current!
    expect(trackOf(current)).toBe(2)
    expect(onLoadError).toHaveBeenCalledTimes(1)
    expect(onLoadError).toHaveBeenCalledWith(current, refused, false)
    // The first track must not go on playing under the second one's title.
    expect(engine.getStatus().state).toBe('idle')
    expect(server.reports.at(-1)).toMatchObject({ entryId: current.id, status: 'error' })
    const asked = resolvePlayback.mock.calls.filter(([entry]) => entry.trackId === track(2)).length
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    expect(resolvePlayback.mock.calls.filter(([entry]) => entry.trackId === track(2))).toHaveLength(asked)
    expect(onLoadError).toHaveBeenCalledTimes(1)
    // Play asks again.
    client.dispatch({ type: 'pause' })
    client.dispatch({ type: 'play' })
    await settle()
    expect(resolvePlayback.mock.calls.filter(([entry]) => entry.trackId === track(2))).toHaveLength(asked + 1)
  })

  it('starts an entry that just became current at 0, though resolving it took a moment', async () => {
    const { client, resolvePlayback, settle, calls } = await playingHere()
    resolvePlayback.mockImplementation(async entry => {
      await new Promise(resolve => setTimeout(resolve, 150))
      return descriptor(entry)
    })
    client.forgetPlayback()
    client.dispatch({ type: 'next' })
    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(calls('load').at(-1)?.[1]).toMatchObject({ entryId: client.getSnapshot().session.current!.id, startMs: 0 })
  })

  it('still starts a restored entry where it was', async () => {
    const { client, engine, calls, settle } = await playingHere()
    client.dispatch({ type: 'seek', positionMs: 42_000 })
    engine.stop()
    client.dispatch({ type: 'next' })
    client.dispatch({ type: 'seek', positionMs: 42_000 })
    await settle()
    expect(calls('load').at(-1)?.[1]).toMatchObject({ startMs: 42_000 })
  })

  it('does not ask again for a preload the server refused on every session change', async () => {
    const context = setup()
    const { client, resolvePlayback, settle } = context
    resolvePlayback.mockImplementation(async entry => {
      if (entry.trackId === track(2)) throw new ApiError(403, 'forbidden', 'Not for you')
      return descriptor(entry)
    })
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await settle()
    const asked = () => resolvePlayback.mock.calls.filter(([entry]) => entry.trackId === track(2)).length
    expect(asked()).toBe(1)
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.5 })
    client.dispatch({ type: 'seek', positionMs: 10_000 })
    client.dispatch({ type: 'pause' })
    client.dispatch({ type: 'play' })
    await settle()
    expect(asked()).toBe(1)
    // Where it plays from changed: worth asking again.
    client.forgetPlayback()
    await settle()
    expect(asked()).toBe(2)
  })

  it('retries an entry it cannot reach, reporting a stall meanwhile', async () => {
    const onLoadError = vi.fn()
    const context = setup({ onLoadError })
    const { client, engine, resolvePlayback, server, settle } = context
    let failures = 2
    resolvePlayback.mockImplementation(async entry => {
      if (entry.trackId === track(2) && failures > 0) {
        failures -= 1
        throw new ApiError(0, 'network_error', 'Network request failed')
      }
      return descriptor(entry)
    })
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await settle()
    // The preload took the first failure; the load takes the second.
    client.dispatch({ type: 'next' })
    await settle()
    const current = client.getSnapshot().session.current!
    expect(onLoadError).toHaveBeenCalledWith(current, expect.any(ApiError), true)
    expect(server.reports.at(-1)).toMatchObject({ entryId: current.id, status: 'buffering' })
    await vi.advanceTimersByTimeAsync(3000)
    await settle()
    expect(engine.getStatus()).toMatchObject({ entryId: current.id, state: 'playing' })
    expect(server.reports.at(-1)).toMatchObject({ entryId: current.id, status: 'playing' })
  })

  it('starts a song it could not load offline from where it was asked, not from the time waited', async () => {
    const context = setup()
    const { client, engine, resolvePlayback, transport, settle, calls } = context
    let reachable = true
    resolvePlayback.mockImplementation(async entry => {
      if (!reachable && entry.trackId === track(3)) throw new ApiError(0, 'network_error', 'Network request failed')
      return descriptor(entry)
    })
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await settle()
    transport.disconnect()
    reachable = false
    client.dispatch({ type: 'next' })
    client.dispatch({ type: 'next' })
    await settle()
    const current = client.getSnapshot().session.current!
    expect(current.trackId).toBe(track(3))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(engine.getStatus().entryId).not.toBe(current.id)
    reachable = true
    await vi.advanceTimersByTimeAsync(3000)
    await settle()
    expect(calls('load').at(-1)![1]).toMatchObject({ entryId: current.id, startMs: 0 })
  })

  it('stops the engine when another device takes over', async () => {
    const { server, transport, client, engine } = await playingHere()
    server.apply({ type: 'transfer', deviceId: WEB }, WEB)
    transport.flush()
    expect(client.getSnapshot().isActiveDevice).toBe(false)
    expect(engine.getStatus().state).toBe('idle')
  })

  it('on reconnect after a takeover, drops pending playback commands but keeps queue edits', async () => {
    const { server, transport, client, engine, settle } = await playingHere()
    transport.disconnect()
    client.dispatch({ type: 'pause' })
    client.dispatch({ type: 'enqueue', tracks: seeds(8), placement: 'last' })
    server.apply({ type: 'transfer', deviceId: WEB }, WEB)
    transport.connect()
    await settle()
    expect(server.commands.map(envelope => envelope.command.type)).toEqual(['playTracks', 'enqueue'])
    expect(server.session).toMatchObject({ playing: true, activeDeviceId: WEB })
    expect(client.getSnapshot()).toMatchObject({ isActiveDevice: false, session: { playing: true } })
    expect(engine.getStatus().state).toBe('idle')
  })

  it.each([true, false])('keeps an explicit selection made during the first hello over a previous output (playing: %s)', async playing => {
    const { client, server, transport, calls, settle, engine } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    if (!playing) server.apply({ type: 'pause' }, WEB)
    const previous = server.session.current!
    transport.flushToServer()
    client.dispatch({ type: 'playTracks', tracks: seeds(3, 4), seed: 2, playHere: true })
    await vi.advanceTimersByTimeAsync(2700)
    const heard = engine.getStatus()
    expect(heard.state).toBe('playing')
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: true, current: { id: heard.entryId } })
    expect(server.commands[0]?.ifPlayback).toMatchObject({ activeDeviceId: WEB, entryId: previous.id })
    expect(calls('stop')).toEqual([])
    expect(calls('load')).toHaveLength(1)
    expect(engine.getStatus()).toEqual(heard)
  })

  it('replays a fresh queue selection offline but drops earlier playback controls', async () => {
    const { client, server, transport, engine, settle } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 }, WEB)
    await settle()
    const entryId = server.session.queue[1]!.id
    transport.disconnect()
    client.dispatch({ type: 'seek', positionMs: 5000 })
    client.dispatch({ type: 'enqueue', tracks: seeds(8), placement: 'last' })
    client.dispatch({ type: 'playQueueEntry', entryId, playHere: true })
    await settle()
    expect(engine.getStatus()).toMatchObject({ entryId, state: 'playing' })
    transport.connect()
    await settle()
    expect(server.commands.map(({ command }) => command.type)).toEqual(['enqueue', 'playQueueEntry'])
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: true, current: { id: entryId } })
    expect(client.save().pending).toEqual([])
  })

  it('keeps a preparing queue selection playing locally across hello without publishing local readiness', async () => {
    const onEntryReady = vi.fn()
    const { client, server, transport, engine, settle, calls } = setup({ onEntryReady })
    server.apply({ type: 'playTracks', tracks: [seeds(1)[0]!, { ...seeds(2)[0]!, state: 'preparing' }], seed: 1 }, WEB)
    await settle()
    const entryId = server.session.queue[0]!.id
    transport.disconnect()
    client.dispatch({ type: 'playQueueEntry', entryId, playHere: true })
    client.playLocalFile(entryId)
    await vi.advanceTimersByTimeAsync(2300)
    transport.connect()
    await settle()
    expect(client.getSnapshot().session).toMatchObject({ current: { id: entryId, state: 'ready' }, stalled: false })
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, current: { id: entryId, state: 'preparing' }, stalled: true })
    expect(client.save().state.current?.state).toBe('preparing')
    expect(engine.getStatus()).toMatchObject({ entryId, state: 'playing', positionMs: 2300 })
    expect(calls('load')).toHaveLength(1)
    expect(calls('stop')).toHaveLength(0)
    expect(onEntryReady).not.toHaveBeenCalled()
    server.apply({ type: 'transfer', deviceId: WEB }, WEB)
    await settle()
    expect(client.getSnapshot().session.current?.state).toBe('preparing')
    expect(engine.loaded).toBeNull()
  })

  it('keeps the downloaded file when the server needs to prepare a selection that started ready here', async () => {
    const { client, server, calls, settle, engine } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1), seed: 1 }, WEB)
    server.trustSelection = command => ({ ...command, tracks: command.tracks.map(seed => ({ ...seed, state: 'preparing' })) })
    client.dispatch({ type: 'playTracks', tracks: seeds(2), seed: 1, playHere: true })
    const entryId = client.getSnapshot().session.current!.id
    client.playLocalFile(entryId)
    await vi.advanceTimersByTimeAsync(1500)
    await settle()
    expect(server.session.current).toMatchObject({ id: entryId, state: 'preparing' })
    expect(engine.getStatus()).toMatchObject({ entryId, state: 'playing', positionMs: 1500 })
    expect(calls('stop')).toHaveLength(0)
    server.apply({ type: 'setEntryState', trackId: track(2), state: 'ready' })
    await settle()
    expect(calls('load')).toHaveLength(1)
    expect(engine.getStatus().positionMs).toBe(1500)
  })

  it.each(['restored', 'paused', 'sent', 'replaced', 'removed', 'automatic', 'moved'])('leaves a remote session alone for a %s selection', async reason => {
    const { client, server, transport, settle } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    server.apply({ type: 'pause' }, WEB)
    await settle()
    if (reason !== 'sent') transport.disconnect()
    const entryId = server.session.queue[0]!.id
    client.dispatch(reason === 'automatic' ? { type: 'play', playHere: true } : { type: 'playQueueEntry', entryId, playHere: true })
    if (reason === 'sent') transport.disconnect()
    if (reason === 'restored') {
      const restored = setup({ restore: client.save(), server })
      await restored.settle()
    } else {
      if (reason === 'paused') client.dispatch({ type: 'pause' })
      if (reason === 'removed') server.apply({ type: 'removeFromQueue', entryId }, WEB)
      if (reason === 'replaced') server.replaceSession({ ...server.session, queue: [{ ...server.session.queue[0]!, trackId: track(9) }] })
      if (reason === 'moved') server.own.set(PHONE, { session: createInitialSession(), version: 1, queueVersion: 1 })
      transport.connect()
      await settle()
    }
    expect(server.commands).toEqual([])
    expect(server.session).toMatchObject({ activeDeviceId: WEB, playing: false, current: { trackId: track(1) } })
  })

  it.each(['offline', 'during hello'])('does not overwrite a later takeover %s with a local selection or its position', async when => {
    const { client, server, transport, settle, engine } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    await settle()
    transport.disconnect()
    client.dispatch({ type: 'playTracks', tracks: seeds(3), seed: 2, playHere: true })
    await vi.advanceTimersByTimeAsync(2000)
    if (when === 'during hello') {
      transport.connect()
      transport.flushToServer()
    }
    server.apply({ type: 'transfer', deviceId: 'speaker-01' }, WEB)
    server.apply({ type: 'seek', positionMs: 74_000 }, WEB)
    if (when === 'offline') transport.connect()
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: 'speaker-01', positionMs: 74_000, current: { trackId: track(1) } })
    expect(engine.loaded).toBeNull()
    expect(client.save().pending).toEqual([])
  })

  it('reclaims the session at the engine position when the server gave up on it', async () => {
    const { server, transport, client, engine, calls, settle } = await playingHere()
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    server.apply({ type: 'deviceLost', deviceId: PHONE })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(engine.getStatus().state).toBe('playing')
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: true })
    expect(positionAt(server.session, server.now())).toBe(35_000)
    expect(client.getSnapshot().isActiveDevice).toBe(true)
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 35_000 })
    expect(calls('stop')).toEqual([])
  })

  it('reclaims the session when the server gave up on it while a song another device chose was still loading', async () => {
    const { server, transport, client, engine, calls, settle } = await playingHere()
    engine.holdLoads = true
    server.apply({ type: 'next' }, WEB)
    transport.flush()
    await settle()
    expect(engine.getStatus()).toMatchObject({ entryId: client.getSnapshot().session.current!.id, state: 'loading' })
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    server.apply({ type: 'deviceLost', deviceId: PHONE })
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: true })
    expect(trackOf(server.session.current)).toBe(2)
    expect(client.getSnapshot()).toMatchObject({ isActiveDevice: true, session: { playing: true } })
    engine.ready()
    expect(engine.getStatus().state).toBe('playing')
    expect(calls('stop')).toEqual([])
  })

  it('keeps the tracks it ended offline after the server gave up on it', async () => {
    const { server, transport, client, engine, settle } = await playingHere(4)
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    server.apply({ type: 'deviceLost', deviceId: PHONE })
    engine.finish()
    await vi.advanceTimersByTimeAsync(0)
    engine.finish()
    await vi.advanceTimersByTimeAsync(0)
    client.dispatch({ type: 'pause' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(trackOf(client.getSnapshot().session.current)).toBe(3)
    transport.connect()
    await settle()
    expect(trackOf(server.session.current)).toBe(3)
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: false })
    expect(trackOf(client.getSnapshot().session.current)).toBe(3)
    expect(client.getSnapshot().session.playing).toBe(false)
  })

  it('keeps the music where it is after commands made during a short disconnect', async () => {
    const { server, transport, client, engine, calls, settle } = await playingHere()
    transport.disconnect()
    client.dispatch({ type: 'next' })
    await settle()
    await vi.advanceTimersByTimeAsync(30_000)
    const seeks = calls('seek').length
    transport.connect()
    await settle()
    expect(trackOf(server.session.current)).toBe(2)
    expect(positionAt(server.session, server.now())).toBe(30_000)
    expect(engine.getStatus().positionMs).toBe(30_000)
    expect(calls('seek').length).toBe(seeks)
  })

  it('keeps the pause position after restarting an unclaimed entry offline', async () => {
    const server = new FakeServer()
    server.apply({ type: 'playTracks', tracks: seeds(1), seed: 1 }, WEB)
    server.apply({ type: 'seek', positionMs: 143_000 }, WEB)
    server.apply({ type: 'deviceLost', deviceId: WEB })
    const restore = { ...splitSession(server.session), version: server.version, savedAt: server.now(), pending: [] }
    const { client, transport, engine, settle } = setup({ restore, connect: false, server })
    const entryId = server.session.current!.id
    client.dispatch({ type: 'seek', positionMs: 0 })
    client.dispatch({ type: 'play' })
    await settle()
    await vi.advanceTimersByTimeAsync(28_000)
    client.dispatch({ type: 'pause' })
    expect(engine.getStatus()).toMatchObject({ entryId, state: 'paused', positionMs: 28_000 })

    transport.connect()
    await settle()
    expect(server.commands.map(envelope => envelope.command.type)).toEqual(['seek', 'play', 'pause', 'seek'])
    expect(server.session).toMatchObject({ current: { id: entryId }, activeDeviceId: PHONE, playing: false, positionMs: 28_000 })
    expect(engine.getStatus()).toMatchObject({ entryId, state: 'paused', positionMs: 28_000 })
  })

  it.each([false, true])('does not reclaim a newer output while hello is in flight (advanced offline: %s)', async advanced => {
    const { server, transport, client, engine, settle } = await playingHere()
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    server.apply({ type: 'deviceLost', deviceId: PHONE })
    if (advanced) {
      engine.finish()
      await settle()
    }
    client.dispatch({ type: 'enqueue', tracks: seeds(7), placement: 'last' })
    await vi.advanceTimersByTimeAsync(10_000)
    transport.connect()
    transport.flushToServer() // The hello saw no active output.
    server.apply({ type: 'transfer', deviceId: WEB, play: false }, WEB)
    server.apply({ type: 'seek', positionMs: 74_000 }, WEB)
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: WEB, playing: false, positionMs: 74_000, current: { trackId: track(1) } })
    expect(server.session.manual.map(trackOf)).toEqual([7])
    expect(engine.getStatus().state).toBe('idle')
    expect(client.save().pending).toEqual([])
  })

  it.each([false, true])('resumes after a lost track-end acknowledgement (another end offline: %s)', async again => {
    const { server, client, transport, engine, settle } = await playingHere(4)
    engine.finish()
    transport.flushToServer() // The first end arrived, but its acknowledgement did not.
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    server.apply({ type: 'deviceLost', deviceId: PHONE })
    if (again) {
      engine.finish()
      await settle()
    }
    await vi.advanceTimersByTimeAsync(10_000)
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: true, current: { trackId: track(again ? 3 : 2) } })
    expect(positionAt(server.session, server.now())).toBe(again ? 10_000 : 35_000)
    expect(engine.getStatus().state).toBe('playing')
    expect(client.save().pending).toEqual([])
  })

  it.each([false, true])('does not restart a stopped final song when its track-end acknowledgement was lost before disconnect (remote repeat: %s)', async remoteRepeat => {
    const { server, client, transport, engine, calls, settle } = await playingHere(1)
    client.dispatch({ type: 'setAutoplay', value: false })
    await settle()
    const plays = calls('play').length
    engine.finish()
    transport.flushToServer() // The terminal end arrived and was recorded, but its ack was lost.
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    server.apply({ type: 'deviceLost', deviceId: PHONE })
    if (remoteRepeat) server.apply({ type: 'setRepeat', value: 'one' }, WEB)
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ playing: false, positionMs: 200_000, current: { trackId: track(1) } })
    expect(client.getSnapshot().session).toMatchObject({ playing: false, positionMs: 200_000, current: { trackId: track(1) } })
    expect(engine.getStatus().state).toBe('ended')
    expect(calls('play')).toHaveLength(plays)
    expect(client.save().pending).toEqual([])
  })

  it('continues repeat-one when the server clock reached the end before the player went offline', async () => {
    const { server, client, transport, engine, settle } = await playingHere(1)
    client.dispatch({ type: 'setRepeat', value: 'one' })
    client.dispatch({ type: 'seek', positionMs: 195_000 })
    await settle()
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(5_000)
    engine.finish()
    await settle()
    await vi.advanceTimersByTimeAsync(20_000)
    server.apply({ type: 'deviceLost', deviceId: PHONE })
    expect(server.session.positionMs).toBe(200_000)
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: true, current: { trackId: track(1) } })
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 20_000 })
    expect(client.save().pending).toEqual([])
  })

  it('finishes an offline final song without starting playback', async () => {
    const offline = await playingHere(1)
    offline.client.dispatch({ type: 'setAutoplay', value: false })
    await offline.settle()
    const offlinePlays = offline.calls('play').length
    offline.transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    offline.server.apply({ type: 'deviceLost', deviceId: PHONE })
    offline.engine.finish()
    await offline.settle()
    offline.transport.connect()
    await offline.settle()
    expect(offline.server.session).toMatchObject({ activeDeviceId: PHONE, playing: false, positionMs: 200_000 })
    expect(offline.engine.getStatus().state).toBe('ended')
    expect(offline.calls('play')).toHaveLength(offlinePlays)
    expect(offline.server.commands.filter(({ command }) => command.type === 'seek')).toEqual([])
    expect(offline.client.save().pending).toEqual([])
  })

  it('honors an explicit offline replay after losing the acknowledgement for the final song', async () => {
    const replay = await playingHere(1)
    replay.client.dispatch({ type: 'setAutoplay', value: false })
    await replay.settle()
    replay.engine.finish()
    replay.transport.flushToServer()
    replay.transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    replay.server.apply({ type: 'deviceLost', deviceId: PHONE })
    replay.client.dispatch({ type: 'setRepeat', value: 'one' })
    replay.client.dispatch({ type: 'play' })
    await replay.settle()
    await vi.advanceTimersByTimeAsync(10_000)
    replay.transport.connect()
    await replay.settle()
    expect(replay.server.session).toMatchObject({ activeDeviceId: PHONE, playing: true, repeat: 'one', current: { trackId: track(1) } })
    expect(positionAt(replay.server.session, replay.server.now())).toBe(10_000)
    expect(replay.engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 10_000 })
    expect(replay.client.save().pending).toEqual([])
  })

  it('does not start a different unclaimed selection after the original output played on offline', async () => {
    const { server, transport, engine, settle } = await playingHere()
    transport.disconnect()
    server.apply({ type: 'deviceLost', deviceId: PHONE })
    server.apply({ type: 'playTracks', tracks: seeds(8), seed: 2 }, WEB)
    server.apply({ type: 'deviceLost', deviceId: WEB })
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: null, playing: false, current: { trackId: track(8) } })
    expect(engine.getStatus().state).toBe('idle')
  })

  it.each(['rejected', 'substituted'])('does not seek another recording when an offline choice is %s', async kind => {
    const { server, transport, client, settle } = await playingHere()
    transport.disconnect()
    client.dispatch({ type: 'playTracks', tracks: seeds(4, 5), seed: 1 })
    await settle()
    await vi.advanceTimersByTimeAsync(11_000)
    server.trustSelection = command => kind === 'rejected' ? null : { ...command, tracks: seeds(5) }
    transport.connect()
    await settle()
    expect(server.session.current?.trackId).toBe(track(kind === 'rejected' ? 1 : 5))
    expect(server.session.positionMs).toBe(0)
    expect(client.save().pending).toEqual([])
  })

  it('does not send the start of a crossfade to an output that took over before the track ended', async () => {
    const { server, engine, settle } = await playingHere()
    server.apply({ type: 'transfer', deviceId: WEB, play: false }, WEB)
    server.apply({ type: 'seek', positionMs: 74_000 }, WEB)
    engine.preloadStartMs = 1800
    engine.finish()
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: WEB, playing: false, positionMs: 74_000 })
  })

  it('keeps a pause during a short disconnect even when a queue edit follows it', async () => {
    const { server, transport, client, engine, settle } = await playingHere()
    transport.disconnect()
    client.dispatch({ type: 'next' })
    await settle()
    await vi.advanceTimersByTimeAsync(12_000)
    // The engine stops before the local session clock does.
    engine.buffer()
    await vi.advanceTimersByTimeAsync(500)
    client.dispatch({ type: 'pause' })
    expect(client.getPositionMs()).toBe(12_000)
    client.dispatch({ type: 'enqueue', tracks: seeds(8), placement: 'last' })
    await vi.advanceTimersByTimeAsync(2000)
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: false, positionMs: 12_000 })
    expect(server.session.manual.map(trackOf)).toEqual([8])
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 12_000 })
  })

  async function pastGrace() {
    const context = await playingHere()
    const { server, transport } = context
    await vi.advanceTimersByTimeAsync(3500)
    transport.disconnect()
    const lostAt = server.now()
    const entryId = server.session.current!.id
    // The server freezes the clock on disconnect and releases the output as of that moment.
    server.apply({ type: 'syncPosition', entryId, positionMs: 3500, stalled: true })
    await vi.advanceTimersByTimeAsync(20_000)
    server.apply({ type: 'deviceLost', deviceId: PHONE }, undefined, undefined, server, lostAt)
    return { ...context, lostAt, entryId }
  }

  it('keeps the position heard past grace without reclaiming the paused output', async () => {
    const { server, transport, client, settle, lostAt, entryId } = await pastGrace()
    client.dispatch({ type: 'enqueue', tracks: seeds(8), placement: 'last' })
    await vi.advanceTimersByTimeAsync(20_000)
    client.dispatch({ type: 'pause' })
    expect(client.getPositionMs()).toBe(43_500)
    transport.connect()
    await settle()
    expect(server.commands.slice(1)).toMatchObject([
      { command: { type: 'enqueue' } },
      {
        command: { type: 'seek', positionMs: 43_500 },
        ifPlayback: { activeDeviceId: null, entryId, trackId: track(1), playing: false, anchorAt: lostAt, positionMs: 3500 },
      },
    ])
    expect(server.session).toMatchObject({ activeDeviceId: null, playing: false, positionMs: 43_500 })
    expect(server.session.manual.map(trackOf)).toEqual([8])
    expect(client.getPositionMs()).toBe(43_500)
    expect(client.save().pending).toEqual([])
  })

  it.each(['seek', 'replacement', 'merge'])('leaves an unclaimed song alone after a remote %s during the disconnect', async change => {
    const { server, transport, client, settle } = await pastGrace()
    if (change === 'seek') server.apply({ type: 'seek', positionMs: 14_000 }, WEB)
    if (change === 'replacement') {
      server.apply({ type: 'playTracks', tracks: seeds(1), seed: 2 }, WEB)
      server.apply({ type: 'deviceLost', deviceId: WEB })
    }
    if (change === 'merge') server.apply({ type: 'updateTracks', tracks: [{ trackId: track(1), id: track(9), durationMs: 200_000 }] })
    const held = server.session
    await vi.advanceTimersByTimeAsync(20_000)
    client.dispatch({ type: 'pause' })
    transport.connect()
    await settle()
    expect(server.session).toBe(held)
    expect(server.commands.slice(1)).toEqual([])
    expect(client.getPositionMs()).toBe(held.positionMs)
  })

  it.each(['seek', 'takeover', 'merge'])('guards the unclaimed pause position against a %s racing the hello', async change => {
    const { server, transport, client, settle } = await pastGrace()
    client.dispatch({ type: 'pause' })
    transport.connect()
    transport.flushToServer()
    transport.deliverOne()
    if (change === 'takeover') server.apply({ type: 'transfer', deviceId: WEB, play: true }, WEB)
    if (change === 'seek') server.apply({ type: 'seek', positionMs: 14_000 }, WEB)
    if (change === 'merge') server.apply({ type: 'updateTracks', tracks: [{ trackId: track(1), id: track(9), durationMs: 200_000 }] })
    const held = server.session
    await settle()
    expect(server.commands.at(-1)).toMatchObject({ command: { type: 'seek', positionMs: 23_500 }, ifPlayback: { activeDeviceId: null } })
    expect(server.session).toBe(held)
    expect(client.getPositionMs()).toBe(held.positionMs)
    expect(client.save().pending).toEqual([])
  })

  it('keeps a remote seek while a queue edit delays the unclaimed position', async () => {
    const { server, transport, client, settle } = await pastGrace()
    client.dispatch({ type: 'enqueue', tracks: seeds(8), placement: 'last' })
    client.dispatch({ type: 'pause' })
    transport.connect()
    transport.flushToServer()
    transport.deliverOne()
    server.apply({ type: 'seek', positionMs: 14_000 }, WEB)
    await settle()
    expect(server.commands.map(({ command }) => command.type)).toEqual(['playTracks', 'enqueue'])
    expect(server.session.manual.map(trackOf)).toEqual([8])
    expect(client.getPositionMs()).toBe(14_000)
    expect(client.save().pending).toEqual([])
  })

  it.each([false, true])('never sends an unclaimed correction to an older server (saved retry: %s)', async saved => {
    let context: ReturnType<typeof setup> = await pastGrace()
    const { server, client, transport } = context
    client.dispatch({ type: 'pause' })
    if (saved) {
      transport.connect()
      transport.flushToServer()
      transport.deliverOne()
      transport.disconnect()
      const restore = JSON.parse(JSON.stringify(client.save())) as SavedSession
      expect(restore.pending[0]?.pausedEntry?.unclaimed).toBe(true)
      client.dispose()
      context = setup({ restore, server, connect: false })
    }
    server.supportsIfPlayback = false
    context.transport.connect()
    context.transport.flushToServer()
    context.transport.deliverOne()
    server.apply({ type: 'transfer', deviceId: WEB, play: false }, WEB)
    server.apply({ type: 'seek', positionMs: 74_000 }, WEB)
    await context.settle()
    expect(server.commands.slice(1)).toEqual([])
    expect(server.session).toMatchObject({ activeDeviceId: WEB, playing: false, positionMs: 74_000 })
    expect(context.client.save().pending).toEqual([])
  })

  it('keeps explicit commands guarded by active entry on an older server without sending an automatic seek', async () => {
    const { server, client, transport, settle } = await playingHere()
    const entryId = server.session.current!.id
    transport.disconnect()
    client.dispatch({ type: 'seek', positionMs: 15_000 })
    await vi.advanceTimersByTimeAsync(5000)
    client.dispatch({ type: 'pause' })
    server.supportsIfPlayback = false
    transport.connect()
    await settle()
    expect(server.commands.slice(1)).toMatchObject([
      { command: { type: 'seek', positionMs: 15_000 }, ifActiveEntryId: entryId },
      { command: { type: 'pause' }, ifActiveEntryId: entryId },
    ])
    expect(server.commands.some(command => command.ifPlayback)).toBe(false)
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: false, positionMs: 15_000 })
    expect(client.save().pending).toEqual([])
  })

  it.each([false, true])('retries an unclaimed position after relaunch only on the original clock (remote seek: %s)', async changed => {
    const { server, transport, client } = await pastGrace()
    client.dispatch({ type: 'pause' })
    transport.connect()
    transport.flushToServer()
    transport.deliverOne()
    transport.disconnect()
    const restore = JSON.parse(JSON.stringify(client.save())) as SavedSession
    client.dispose()
    if (changed) server.apply({ type: 'seek', positionMs: 14_000 }, WEB)
    const relaunched = setup({ restore, server })
    await relaunched.settle()
    expect(server.commands.slice(1).map(({ command }) => command.type)).toEqual(changed ? [] : ['seek'])
    expect(server.session).toMatchObject({ activeDeviceId: null, playing: false, positionMs: changed ? 14_000 : 23_500 })
    expect(relaunched.client.getPositionMs()).toBe(server.session.positionMs)
    expect(relaunched.client.save().pending).toEqual([])
  })

  it('leaves an explicit seek after an offline pause as the last position', async () => {
    const { server, transport, client, settle } = await playingHere()
    transport.disconnect()
    client.dispatch({ type: 'pause' })
    client.dispatch({ type: 'seek', positionMs: 42_000 })
    transport.connect()
    await settle()
    expect(server.commands.map(envelope => envelope.command.type)).toEqual(['playTracks', 'pause', 'seek'])
    expect(server.session).toMatchObject({ playing: false, positionMs: 42_000 })
  })

  async function pausedSelection(startIndex = 1) {
    const server = new FakeServer()
    server.apply({ type: 'playTracks', tracks: seeds(1), seed: 1 }, WEB)
    server.apply({ type: 'seek', positionMs: 5000 }, WEB)
    server.apply({ type: 'deviceLost', deviceId: WEB })
    const restore = { ...splitSession(server.session), version: server.version, savedAt: server.now(), pending: [] }
    const context = setup({ restore, connect: false, server })
    const { client, settle } = context
    client.dispatch({ type: 'playTracks', tracks: seeds(2, 3), seed: 1, startIndex })
    await settle()
    await vi.advanceTimersByTimeAsync(28_000)
    client.dispatch({ type: 'pause' })
    expect(client.getPositionMs()).toBe(28_000)
    return context
  }

  it('does not seek the previous entry when the server rejects an offline selection', async () => {
    const { server, transport, settle } = await pausedSelection()
    server.trustSelection = () => null
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ current: { trackId: track(1) }, activeDeviceId: null, playing: false, positionMs: 5000 })
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
  })

  it('keeps a seek made while the server is confirming the offline selection', async () => {
    const { server, transport, settle, client } = await pausedSelection()
    transport.connect()
    transport.flushToServer()
    transport.deliverOne()
    client.dispatch({ type: 'seek', positionMs: 42_000 })
    await settle()
    expect(server.commands.filter(({ command }) => command.type === 'seek').map(({ command }) => command))
      .toEqual([{ type: 'seek', positionMs: 42_000 }])
    expect(server.session).toMatchObject({ playing: false, positionMs: 42_000 })
  })

  it('follows the selected recording to its confirmed entry id when the server drops earlier songs', async () => {
    const { server, transport, settle, client } = await pausedSelection()
    const localId = client.getSnapshot().session.current!.id
    server.trustSelection = command => ({ ...command, tracks: seeds(3), startIndex: 0 })
    transport.connect()
    await settle()
    const entryId = server.session.current!.id
    expect(entryId).not.toBe(localId)
    expect(server.commands.slice(1)).toMatchObject([
      { command: { type: 'pause' }, ifActiveEntryId: entryId },
      { command: { type: 'seek', positionMs: 28_000 }, ifActiveEntryId: entryId },
    ])
    expect(server.session).toMatchObject({ current: { trackId: track(3) }, playing: false, positionMs: 28_000 })
    expect(client.getPositionMs()).toBe(28_000)
  })

  it.each(['dropped', 'blocked'])('keeps the replacement paused at zero when the first song is %s on reconnect', async reason => {
    const { server, transport, settle, client, engine, calls } = await pausedSelection(0)
    const localId = client.getSnapshot().session.current!.id
    server.trustSelection = command => reason === 'dropped'
      ? { ...command, tracks: seeds(3) }
      : { ...command, tracks: [{ ...command.tracks[0]!, blocked: true }, command.tracks[1]!], startIndex: 1 }
    transport.connect()
    await settle()
    const entryId = server.session.current!.id
    expect(entryId === localId).toBe(reason === 'dropped')
    expect(server.commands).toMatchObject([
      { command: { type: 'playTracks' } },
      { command: { type: 'pause' }, ifActiveEntryId: entryId },
    ])
    expect(server.session).toMatchObject({ current: { trackId: track(3) }, activeDeviceId: PHONE, playing: false, positionMs: 0 })
    expect(engine.getStatus()).toMatchObject({ entryId, state: 'paused', positionMs: 0 })
    expect(calls('load').at(-1)?.[1]).toMatchObject({ entryId, startMs: 0, autoplay: false })
    expect(calls('play')).toEqual([])
    expect(client.save().pending).toEqual([])
  })

  it.each([
    { action: 'next', song: 3, positionMs: 7000, seeks: [7000] },
    { action: 'seek', song: 2, positionMs: 37_000, seeks: [30_000, 37_000] },
    // The end and jump name old entry ids and no longer advance the server's queue.
    { action: 'trackEnded', song: 2, positionMs: 0, seeks: [] },
    { action: 'playQueueEntry', song: 2, positionMs: 0, seeks: [] },
  ])('stays paused after offline $action when the server drops an earlier row', async ({ action, song, positionMs, seeks }) => {
    const { server, transport, settle, client, engine, calls } = setup({ connect: false })
    const id = client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1, startIndex: 1 })
    await settle()
    if (action === 'next') client.dispatch({ type: 'next' })
    if (action === 'seek') client.dispatch({ type: 'seek', positionMs: 30_000 })
    if (action === 'trackEnded') engine.finish()
    if (action === 'playQueueEntry') client.dispatch({ type: 'playQueueEntry', entryId: `${id}.2` })
    await settle()
    await vi.advanceTimersByTimeAsync(7000)
    client.dispatch({ type: 'pause' })
    const loads = calls('load').length
    const played = vi.fn()
    client.subscribe(() => { if (client.getSnapshot().session.playing) played() })
    server.trustSelection = command => ({ ...command, tracks: seeds(2, 3), startIndex: 0 })
    transport.connect()
    await settle()
    expect(played).not.toHaveBeenCalled()
    for (const [, load] of calls('load').slice(loads)) expect(load).toMatchObject({ autoplay: false })
    expect(server.session).toMatchObject({ current: { trackId: track(song) }, playing: false, positionMs })
    expect(engine.getStatus()).toMatchObject({ entryId: server.session.current!.id, state: 'paused', positionMs })
    expect(server.commands.flatMap(({ command }) => command.type === 'seek' ? [command.positionMs] : [])).toEqual(seeks)
  })

  it('keeps the song inserted ahead of an offline Next paused without seeking it', async () => {
    const { server, transport, settle, client, engine, calls } = await playingHere()
    transport.disconnect()
    client.dispatch({ type: 'next' })
    await settle()
    await vi.advanceTimersByTimeAsync(7000)
    client.dispatch({ type: 'pause' })
    server.apply({ type: 'enqueue', tracks: seeds(8), placement: 'next' }, WEB)
    transport.connect()
    transport.flushToServer()
    transport.deliverOne() // hello, before the server has heard Next
    await vi.advanceTimersByTimeAsync(0)
    expect(client.getSnapshot().session).toMatchObject({ current: { trackId: track(8) }, playing: false, positionMs: 0 })
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 0 })
    await settle()
    expect(server.session).toMatchObject({ current: { trackId: track(8) }, playing: false, positionMs: 0 })
    expect(calls('play')).toEqual([])
    expect(server.commands.map(({ command }) => command.type)).toEqual(['playTracks', 'next', 'pause'])
  })

  it('keeps the result of Next paused if the connection drops before the acknowledgement', async () => {
    const { server, transport, settle, client, engine } = await playingHere()
    transport.disconnect()
    client.dispatch({ type: 'next' })
    await settle()
    await vi.advanceTimersByTimeAsync(7000)
    client.dispatch({ type: 'pause' })
    server.apply({ type: 'enqueue', tracks: seeds(8), placement: 'next' }, WEB)
    transport.connect()
    transport.flushToServer()
    transport.deliverOne()
    transport.flushToServer()
    transport.disconnect()
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ current: { trackId: track(8) }, playing: false, positionMs: 0 })
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 0 })
  })

  it.each([1, 2])('does not pause a remote selection when retrying the first of %i offline skips', async count => {
    const { server, transport, settle, client, engine } = await playingHere()
    transport.disconnect()
    for (let i = 0; i < count; i += 1) client.dispatch({ type: 'next' })
    await settle()
    await vi.advanceTimersByTimeAsync(7000)
    client.dispatch({ type: 'pause' })
    client.dispatch({ type: 'enqueue', tracks: seeds(6), placement: 'last' })
    transport.connect()
    transport.flushToServer()
    transport.deliverOne()
    transport.flushToServer() // The first skip reached the server, but the acknowledgement was lost.
    expect(trackOf(server.session.current)).toBe(2)
    transport.disconnect()
    transport.connect()
    transport.flushToServer()
    server.apply({ type: 'playTracks', tracks: seeds(8, 9), seed: 3 }, WEB)
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, current: { trackId: track(8) }, playing: true })
    expect(server.session.manual.map(trackOf)).toEqual([6])
    expect(engine.getStatus()).toMatchObject({ entryId: server.session.current!.id, state: 'playing' })
    expect(server.commands.map(({ command }) => command.type)).toEqual(['playTracks', 'next', 'next', 'enqueue'])
    expect(client.save().pending).toEqual([])
  })

  it('keeps the result paused when Previous goes back instead of restarting on replay', async () => {
    const { server, transport, settle, client, engine } = await playingHere()
    transport.disconnect()
    client.dispatch({ type: 'next' })
    await settle()
    await vi.advanceTimersByTimeAsync(4000)
    client.dispatch({ type: 'previous' })
    await vi.advanceTimersByTimeAsync(2000)
    client.dispatch({ type: 'pause' })
    expect(client.getSnapshot().session.current?.trackId).toBe(track(2))
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ current: { trackId: track(1) }, playing: false, positionMs: 0 })
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 0 })
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
  })

  it('preserves an offline pause but drops its seek when a recording was merged in place', async () => {
    const { server, transport, settle, client, engine } = await playingHere()
    const entryId = server.session.current!.id
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(4000)
    client.dispatch({ type: 'pause' })
    server.apply({ type: 'updateTracks', tracks: [{ trackId: track(1), id: track(9), durationMs: 200_000 }] })
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ current: { id: entryId, trackId: track(9) }, playing: false })
    expect(engine.getStatus()).toMatchObject({ entryId, state: 'paused' })
    expect(server.commands.map(({ command }) => command.type)).toEqual(['playTracks', 'pause'])
  })

  it('does not play the replacement when a new hello delivers the selection before its acknowledgement', async () => {
    const { server, transport, settle, client, engine, calls } = await pausedSelection(0)
    server.trustSelection = command => ({ ...command, tracks: seeds(3) })
    transport.connect()
    transport.flushToServer()
    transport.deliverOne()
    transport.flushToServer()
    transport.disconnect()
    transport.connect()
    transport.flushToServer()
    transport.deliverOne()
    await vi.advanceTimersByTimeAsync(0)
    expect(client.getSnapshot().session.playing).toBe(false)
    expect(engine.getStatus().state).toBe('paused')
    await settle()
    expect(server.session).toMatchObject({ current: { trackId: track(3) }, playing: false, positionMs: 0 })
    expect(calls('play')).toEqual([])
    const replacement = calls('load').slice(1)
    expect(replacement).toHaveLength(1)
    expect(replacement[0]?.[1]).toMatchObject({ autoplay: false, startMs: 0 })
  })

  async function preparingSelection() {
    const context = await pausedSelection()
    const { server, transport, settle } = context
    server.trustSelection = command => ({ ...command, tracks: command.tracks.map(seed => ({ ...seed, state: 'preparing' })) })
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ current: { trackId: track(3), state: 'preparing' }, playing: false })
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
    return context
  }

  it('keeps an offline pause until the server has prepared the selected song', async () => {
    const { server, settle, client, engine } = await preparingSelection()
    expect(client.getPositionMs()).toBe(28_000)
    server.apply({ type: 'setEntryState', trackId: track(3), state: 'ready' })
    await settle()
    expect(server.session).toMatchObject({ current: { trackId: track(3) }, activeDeviceId: PHONE, playing: false, positionMs: 28_000 })
    expect(client.getPositionMs()).toBe(28_000)
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 28_000 })
  })

  it('drops a waiting position when the same output reconnects to an older server', async () => {
    const { server, client, transport, settle } = await preparingSelection()
    transport.disconnect()
    server.supportsIfPlayback = false
    server.apply({ type: 'setEntryState', trackId: track(3), state: 'ready' })
    transport.connect()
    await settle()
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: false, positionMs: 0 })
    expect(client.save().pending).toEqual([])
  })

  it('keeps a waiting position scoped to its original entry after a relaunch', async () => {
    const first = await preparingSelection()
    first.transport.disconnect()
    const restore = JSON.parse(JSON.stringify(first.client.save())) as SavedSession
    first.client.dispose()
    const { server } = first
    server.apply({ type: 'playTracks', tracks: seeds(3), seed: 2 }, PHONE)
    server.apply({ type: 'seek', positionMs: 7000 }, PHONE)
    server.apply({ type: 'pause' }, PHONE)
    const { client, settle } = setup({ restore, server })
    await settle()
    expect(server.session).toMatchObject({ current: { trackId: track(3) }, playing: false, positionMs: 7000 })
    expect(client.getPositionMs()).toBe(7000)
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
  })

  it('cancels a waiting pause position when playback resumes before the song is ready', async () => {
    const { server, settle, client } = await preparingSelection()
    client.dispatch({ type: 'play' })
    await settle()
    server.apply({ type: 'setEntryState', trackId: track(3), state: 'ready' })
    await settle()
    expect(server.session).toMatchObject({ playing: true, positionMs: 0 })
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
  })

  it('forgets a waiting pause position when another device takes over and transfers back', async () => {
    const { server, settle, client } = await preparingSelection()
    server.apply({ type: 'transfer', deviceId: WEB }, WEB)
    server.apply({ type: 'transfer', deviceId: PHONE }, WEB)
    server.apply({ type: 'setEntryState', trackId: track(3), state: 'ready' })
    await settle()
    expect(server.session).toMatchObject({ playing: false, positionMs: 0 })
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
    expect(client.save().pending).toEqual([])
  })

  it('does not carry a waiting position across sessions', async () => {
    const { server, client, settle } = await preparingSelection()
    const detached = client.detach()
    await settle()
    expect(await detached).toEqual({ ok: true })
    server.apply({ type: 'setEntryState', trackId: track(3), state: 'ready' }, undefined, undefined, server.held(PHONE))
    await settle()
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
    expect(client.save().pending).toEqual([])
  })

  it('does not rewind another device that took over while a reconnect hello was in flight', async () => {
    const { server, transport, client, settle } = await playingHere()
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(28_000)
    client.dispatch({ type: 'pause' })
    transport.connect()
    transport.flushToServer()
    server.apply({ type: 'transfer', deviceId: WEB }, WEB)
    server.apply({ type: 'seek', positionMs: 74_000 }, WEB)
    await settle()
    expect(server.session).toMatchObject({ activeDeviceId: WEB, playing: true, positionMs: 74_000 })
  })

  it.each(['next', 'playTracks'])('guards the offline %s before a pause against a takeover while hello is in flight', async type => {
    const { server, transport, client, settle } = await playingHere()
    const web = setup({ id: WEB, server })
    await web.settle()
    const entryId = server.session.current!.id
    transport.disconnect()
    client.dispatch(type === 'next' ? { type } : { type: 'playTracks', tracks: seeds(4, 5), seed: 2 })
    await settle()
    await vi.advanceTimersByTimeAsync(7000)
    client.dispatch({ type: 'pause' })
    client.dispatch({ type: 'enqueue', tracks: seeds(8), placement: 'last' })
    if (type === 'playTracks') server.apply({ type: 'deviceLost', deviceId: PHONE })
    transport.connect()
    transport.flushToServer()
    server.apply({ type: 'transfer', deviceId: WEB, play: false }, WEB)
    server.apply({ type: 'seek', positionMs: 74_000 }, WEB)
    await settle()
    await web.settle()
    expect(server.session).toMatchObject({ current: { id: entryId }, activeDeviceId: WEB, playing: false, positionMs: 74_000 })
    expect(web.engine.getStatus()).toMatchObject({ entryId, state: 'paused', positionMs: 74_000 })
    expect(server.session.manual.map(trackOf)).toEqual([8])
    expect(server.commands.map(({ command }) => command.type)).toEqual(['playTracks', type, 'enqueue'])
    expect(server.commands[1]?.ifPlayback).toMatchObject({ activeDeviceId: type === 'next' ? PHONE : null, entryId })
    expect(client.save().pending).toEqual([])
  })

  it.each(['unacknowledged', 'offline', 'overlapping socket', 'late socket close'])('keeps a newer remote seek after a pause on this output (%s)', async kind => {
    const { server, transport, client, engine, settle } = await playingHere()
    server.applyReports = true
    await vi.advanceTimersByTimeAsync(5000)
    if (kind !== 'unacknowledged') transport.disconnect()
    // When sockets overlap during a network switch, the server clock never stopped.
    if (kind === 'offline') server.apply({ type: 'syncPosition', entryId: server.session.current!.id, positionMs: 5000, stalled: true })
    await vi.advanceTimersByTimeAsync(7000)
    client.dispatch({ type: 'pause' })
    if (kind === 'unacknowledged') {
      transport.flushToServer()
      transport.disconnect()
    }
    await vi.advanceTimersByTimeAsync(1000)
    server.apply({ type: 'seek', positionMs: 74_000 }, WEB)
    if (kind === 'late socket close') {
      server.restartedFromAnchorAt = server.session.anchorAt
      await vi.advanceTimersByTimeAsync(500)
      server.apply({ type: 'syncPosition', entryId: server.session.current!.id, positionMs: 74_000, stalled: false })
    }
    transport.connect()
    await settle()
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: false, positionMs: 74_000 })
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 74_000 })
  })

  it('corrects the position when hello itself restarted the clock after the offline pause', async () => {
    const { server, transport, client, engine, settle } = await playingHere()
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(12_000)
    client.dispatch({ type: 'pause' })
    await vi.advanceTimersByTimeAsync(500)
    server.apply({ type: 'syncPosition', entryId: server.session.current!.id, positionMs: 5000, stalled: false })
    server.restartedFromAnchorAt = client.save().state.anchorAt
    transport.connect()
    await settle()
    expect(server.commands.slice(1).map(({ command }) => command)).toEqual([{ type: 'pause' }, { type: 'seek', positionMs: 12_000 }])
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: false, positionMs: 12_000 })
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 12_000 })
  })

  it('keeps a newer remote seek made while the offline pause confirmation is in flight', async () => {
    const { server, transport, client, engine, settle } = await playingHere()
    server.applyReports = true
    const entryId = server.session.current!.id
    await vi.advanceTimersByTimeAsync(5000)
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(7000)
    client.dispatch({ type: 'pause' })
    await vi.advanceTimersByTimeAsync(1000)
    server.apply({ type: 'syncPosition', entryId, positionMs: 5000, stalled: false })
    server.restartedFromAnchorAt = client.save().state.anchorAt
    transport.connect()
    transport.flushToServer()
    transport.deliverOne()
    transport.flushToServer()
    const { anchorAt, positionMs } = server.session
    await vi.advanceTimersByTimeAsync(50)
    server.apply({ type: 'seek', positionMs: 74_000 }, WEB)
    await settle()
    expect(server.commands.at(-1)).toMatchObject({
      command: { type: 'seek', positionMs: 12_000 },
      ifActiveEntryId: entryId,
      ifPlayback: { activeDeviceId: PHONE, entryId, trackId: track(1), playing: false, anchorAt, positionMs },
    })
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: false, positionMs: 74_000 })
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 74_000 })
    expect(client.save().pending).toEqual([])
  })

  it.each(['before the pause', 'after losing the correction'])('keeps a remote seek made %s on reconnect', async when => {
    const { server, transport, client, engine, settle } = await playingHere()
    server.applyReports = true
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(12_000)
    if (when === 'before the pause') client.dispatch({ type: 'enqueue', tracks: seeds(8), placement: 'last' })
    client.dispatch({ type: 'pause' })
    server.apply({ type: 'syncPosition', entryId: server.session.current!.id, positionMs: 5000, stalled: false })
    server.restartedFromAnchorAt = client.save().state.anchorAt
    transport.connect()
    transport.flushToServer()
    if (when === 'after losing the correction') {
      transport.deliverOne() // hello
      transport.flushToServer()
      transport.deliverOne() // signal
      transport.deliverOne() // pause ack
      transport.deliverOne() // paused state
      expect(client.save().pending.map(item => item.command.type)).toEqual(['seek'])
      transport.disconnect()
    }
    await vi.advanceTimersByTimeAsync(50)
    server.apply({ type: 'seek', positionMs: 74_000 }, WEB)
    if (!transport.isConnected()) transport.connect()
    await settle()
    expect(server.commands.some(({ command }) => command.type === 'seek')).toBe(false)
    expect(server.session).toMatchObject({ activeDeviceId: PHONE, playing: false, positionMs: 74_000 })
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 74_000 })
  })

  it('leaves the session alone on reconnect when it was paused here and nothing ended', async () => {
    const { server, transport, client, settle } = await playingHere()
    client.dispatch({ type: 'pause' })
    await settle()
    transport.disconnect()
    server.apply({ type: 'deviceLost', deviceId: PHONE })
    transport.connect()
    await settle()
    expect(server.session.activeDeviceId).toBeNull()
    expect(client.getSnapshot().isActiveDevice).toBe(false)
  })

  it('tells the server in its hello where its player is, when it played on through a dropped connection', async () => {
    const { server, transport, client, settle } = await playingHere()
    await vi.advanceTimersByTimeAsync(12_000)
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(3000)
    transport.connect()
    await settle()
    const entryId = client.getSnapshot().session.current!.id
    expect(server.hellos.at(-1)).toMatchObject({ playing: { entryId, positionMs: 15_000, at: server.now() } })

    // A device that plays nothing says nothing: the server resumes it where it stopped.
    client.dispatch({ type: 'pause' })
    await settle()
    transport.disconnect()
    transport.connect()
    await settle()
    expect(server.hellos.at(-1)!.playing).toBeUndefined()
  })

  it('saves and restores the session with its unsent commands, paused where it was', async () => {
    const first = await playingHere(3)
    await vi.advanceTimersByTimeAsync(40_000)
    first.transport.disconnect()
    const lostAt = first.server.now()
    first.client.dispatch({ type: 'next' })
    await vi.advanceTimersByTimeAsync(20_000)
    const saved = JSON.parse(JSON.stringify(first.client.save())) as SavedSession
    first.client.dispose()

    const { server, transport, client, calls, settle } = setup({ restore: saved, connect: false, server: first.server })
    expect(client.getSnapshot()).toMatchObject({ isActiveDevice: true, session: { playing: false } })
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    expect(client.getPositionMs()).toBe(20_000)
    await settle()
    expect(calls('load')[0]![1]).toMatchObject({ startMs: 20_000, autoplay: false })

    // As the server does, as of when the device went away: before the save, made offline.
    server.apply({ type: 'deviceLost', deviceId: PHONE }, undefined, undefined, server, lostAt)
    transport.connect()
    await settle()
    expect(trackOf(server.session.current)).toBe(2)
    expect(server.session).toMatchObject({ playing: false, positionMs: 20_000 })
  })

  it('does not rewind a session the server paused after the save when this device went away', async () => {
    const first = await playingHere(3)
    await vi.advanceTimersByTimeAsync(10_000)
    const saved = JSON.parse(JSON.stringify(first.client.save())) as SavedSession
    // The app goes on playing for 15 s after its last save, then is killed.
    await vi.advanceTimersByTimeAsync(15_000)
    first.transport.disconnect()
    first.client.dispose()
    first.server.apply({ type: 'deviceLost', deviceId: PHONE })
    const paused = first.server.session
    expect(paused.positionMs).toBe(25_000)

    const { server, transport, client, settle } = setup({ restore: saved, connect: false, server: first.server })
    expect(client.getSnapshot().session).toMatchObject({ playing: false, positionMs: 10_000 })
    transport.connect()
    await settle()
    expect(server.session).toBe(paused)
    expect(client.getSnapshot().session).toMatchObject({ playing: false, positionMs: 25_000, activeDeviceId: null })
    expect(client.save().pending).toEqual([])
  })

  it('comes back paused where the server stopped its clock when relaunched within the grace period', async () => {
    const first = await playingHere(3)
    await vi.advanceTimersByTimeAsync(10_000)
    const saved = JSON.parse(JSON.stringify(first.client.save())) as SavedSession
    // Killed 5 s after its last save. As the server does in the grace period, the clock
    // stops where the device went away, then runs on again when the device says hello.
    await vi.advanceTimersByTimeAsync(5_000)
    first.transport.disconnect()
    first.client.dispose()
    const entryId = first.server.session.current!.id
    first.server.apply({ type: 'syncPosition', entryId, positionMs: 15_000, stalled: true })
    await vi.advanceTimersByTimeAsync(1_500)
    first.server.apply({ type: 'syncPosition', entryId, positionMs: 15_000, stalled: false })
    expect(first.server.session).toMatchObject({ playing: true, activeDeviceId: PHONE })

    const { server, transport, client, engine, calls, settle } = setup({ restore: saved, connect: false, server: first.server })
    await settle()
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 10_000 })
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ playing: false, positionMs: 15_000, activeDeviceId: PHONE })
    expect(client.getSnapshot().session).toMatchObject({ playing: false, positionMs: 15_000 })
    expect(engine.getStatus()).toMatchObject({ entryId, state: 'paused' })
    expect(calls('load').every(([, load]) => (load as { autoplay: boolean }).autoplay === false)).toBe(true)
    expect(calls('play')).toEqual([])
  })

  it.each(['later', 'unchanged', 'withinGrace'] as const)('does not autoplay or rewind on cold launch from a saved automatic reclaim (%s)', async scenario => {
    const first = await playingHere(3)
    const entryId = first.server.session.current!.id
    first.transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    first.server.apply({ type: 'deviceLost', deviceId: PHONE })
    await vi.advanceTimersByTimeAsync(15_000)
    // Reconnect just long enough for hello to queue automatic reclaim + seek, without delivering their acks.
    first.transport.connect()
    first.transport.flushToServer()
    first.transport.deliverOne()
    if (scenario === 'withinGrace') first.transport.flushToServer()
    const saved = JSON.parse(JSON.stringify(first.client.save())) as SavedSession
    expect(saved.pending.some(pending => pending.engineEntry && pending.command.type === 'transfer')).toBe(true)
    first.transport.disconnect()
    first.client.dispose()

    if (scenario === 'later') {
      await vi.advanceTimersByTimeAsync(5_000)
      first.server.apply({ type: 'transfer', deviceId: WEB, play: true }, WEB)
      first.server.apply({ type: 'seek', positionMs: 90_000 }, WEB)
      first.server.apply({ type: 'deviceLost', deviceId: WEB })
    } else if (scenario === 'withinGrace') {
      await vi.advanceTimersByTimeAsync(5_000)
      first.server.apply({ type: 'syncPosition', entryId, positionMs: 45_000, stalled: false })
    }

    const commandsBefore = first.server.commands.length
    const { server, transport, client, engine, calls, settle } = setup({ restore: saved, connect: false, server: first.server })
    await settle()
    transport.connect()
    await settle()
    expect(server.commands.slice(commandsBefore).map(({ command }) => command.type)).toEqual(scenario === 'withinGrace' ? ['pause'] : [])
    expect(server.session.playing).toBe(false)
    expect(server.session.positionMs).toBe(scenario === 'later' ? 90_000 : scenario === 'withinGrace' ? 45_000 : 25_000)
    expect(server.session.activeDeviceId).toBe(scenario === 'withinGrace' ? PHONE : null)
    expect(client.getSnapshot().session.playing).toBe(false)
    expect(calls('play')).toEqual([])
    expect(engine.getStatus().state).not.toBe('playing')
    expect(client.save().pending).toEqual([])
  })

  it('keeps an explicit offline action paused on cold launch after later server changes, while honoring a new live play', async () => {
    const first = await playingHere(3)
    first.transport.disconnect()
    first.client.dispatch({ type: 'next' })
    await first.settle()
    await vi.advanceTimersByTimeAsync(15_000)
    first.transport.connect()
    first.transport.flushToServer()
    first.transport.deliverOne() // Queues automatic engine seek behind explicit next.
    const saved = JSON.parse(JSON.stringify(first.client.save())) as SavedSession
    first.transport.disconnect()
    first.client.dispose()

    await vi.advanceTimersByTimeAsync(5_000)
    first.server.apply({ type: 'transfer', deviceId: WEB, play: true }, WEB)
    first.server.apply({ type: 'seek', positionMs: 90_000 }, WEB)
    first.server.apply({ type: 'deviceLost', deviceId: WEB })

    const paused = setup({ restore: saved, connect: false, server: first.server })
    await paused.settle()
    paused.transport.connect()
    await paused.settle()
    expect(paused.server.session).toMatchObject({ activeDeviceId: PHONE, playing: false, current: { trackId: track(2) } })
    expect(paused.calls('play')).toEqual([])
    expect(paused.engine.getStatus().state).toBe('paused')
    expect(paused.client.save().pending).toEqual([])
    paused.client.dispose()

    // A user explicitly tapping play offline after cold launch must not be paused by restore.
    const liveServer = new FakeServer()
    liveServer.replaceSession({ ...first.server.session, activeDeviceId: null, playing: false, current: first.server.session.playedInCycle[0] ?? first.server.session.current })
    const live = setup({ restore: saved, connect: false, server: liveServer })
    await live.settle()
    live.client.dispatch({ type: 'play' })
    await live.settle()
    live.transport.connect()
    await live.settle()
    expect(live.server.session).toMatchObject({ activeDeviceId: PHONE, playing: true })
    expect(live.engine.getStatus().state).toBe('playing')
  })

  it('drops a saved command that is no longer valid, keeping the rest', async () => {
    const { client } = setup({ connect: false })
    client.dispatch({ type: 'enqueue', tracks: seeds(1), placement: 'last' })
    const saved = client.save()
    const broken = { ...saved.pending[0]!, commandId: 'broken', command: { type: 'enqueue', tracks: 'nope' } as unknown as SessionCommand }
    const restored = new SessionClient({
      transport: new FakeTransport(new FakeServer()),
      device: { id: PHONE, name: 'Phone', kind: 'ios' },
      restore: { ...saved, pending: [broken, ...saved.pending] },
    })
    expect(restored.save().pending.map(pending => pending.commandId)).toEqual([saved.pending[0]!.commandId])
    expect(trackOf(restored.getSnapshot().queue.manual[0])).toBe(1)
  })

  it('restores a session another device plays as it was', async () => {
    const { server, client, settle } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    await settle()
    const saved = client.save()
    const restored = new SessionClient({ transport: new FakeTransport(server), device: { id: PHONE, name: 'Phone', kind: 'ios' }, restore: saved })
    expect(restored.getSnapshot()).toMatchObject({ isActiveDevice: false, session: { playing: true, activeDeviceId: WEB } })
    expect(restored.save().pending).toEqual([])
  })

  it('resolves entries again after forgetting descriptors', async () => {
    const { client, resolvePlayback } = await playingHere()
    const count = resolvePlayback.mock.calls.length
    client.forgetPlayback()
    await vi.advanceTimersByTimeAsync(0)
    expect(resolvePlayback.mock.calls.length).toBe(count + 1)
  })

  it('goes back to the song before from ⏮ within three seconds of the song heard, though the session reckons more', async () => {
    const { client, engine } = await playingHere()
    client.dispatch({ type: 'next' })
    await vi.advanceTimersByTimeAsync(0)
    // The song takes a while to start: the session's clock runs on while the engine waits.
    engine.holdLoads = true
    client.dispatch({ type: 'next' })
    await vi.advanceTimersByTimeAsync(2500)
    engine.ready()
    await vi.advanceTimersByTimeAsync(1000)
    expect(engine.getStatus().positionMs).toBeLessThan(3000)
    client.dispatch({ type: 'previous' })
    await vi.advanceTimersByTimeAsync(0)
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
  })

  it('restarts the song from ⏮ once three seconds of it have played', async () => {
    const { client, engine } = await playingHere()
    client.dispatch({ type: 'next' })
    await vi.advanceTimersByTimeAsync(3500)
    expect(engine.getStatus().positionMs).toBeGreaterThanOrEqual(3000)
    client.dispatch({ type: 'previous' })
    await vi.advanceTimersByTimeAsync(0)
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    expect(client.getSnapshot().session.positionMs).toBe(0)
    expect(client.getPositionMs()).toBe(0)
  })

  it('hears a remote restart early in the song even after a local command', async () => {
    const { client, server, engine, settle } = await playingHere()
    await vi.advanceTimersByTimeAsync(5000)
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.4 })
    await settle()
    server.apply({ type: 'previous' }, WEB)
    await settle()
    expect(server.session.positionMs).toBe(0)
    expect(engine.getStatus().positionMs).toBe(0)
  })

  it('restarts immediately within the drift threshold when there is no earlier song', async () => {
    const { client, engine, calls } = await playingHere()
    await vi.advanceTimersByTimeAsync(700)
    client.dispatch({ type: 'previous', restart: false })
    expect(calls('seek')).toEqual([])
    client.dispatch({ type: 'previous' })
    expect(engine.getStatus().positionMs).toBe(0)
  })

  it('keeps the gain of what plays when descriptors are forgotten', async () => {
    const { client, engine } = await playingHere()
    client.setNormalization('track')
    const gain = 10 ** (-6 / 20)
    expect(engine.loaded!.gain).toBeCloseTo(gain)
    client.forgetPlayback()
    await vi.advanceTimersByTimeAsync(0)
    client.dispatch({ type: 'setRepeat', value: 'all' })
    expect(engine.loaded!.gain).toBeCloseTo(gain)
    // The preloaded entry takes over: its gain holds as well.
    engine.finish()
    client.forgetPlayback()
    client.dispatch({ type: 'setRepeat', value: 'off' })
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    expect(engine.loaded!.gain).toBeCloseTo(gain)
  })

  it('forgets one track without aiming the preload of another again', async () => {
    const { client, engine, resolvePlayback, calls } = await playingHere()
    const resolved = resolvePlayback.mock.calls.length
    const preloads = calls('preload').length
    client.forgetPlayback(track(3))
    client.forgetPlayback(track(1))
    await vi.advanceTimersByTimeAsync(0)
    expect(resolvePlayback.mock.calls.length).toBe(resolved)
    expect(calls('preload').length).toBe(preloads)

    resolvePlayback.mockImplementation(async entry => ({ ...descriptor(entry), url: `file:///cache/${entry.trackId}.flac` }))
    client.forgetPlayback(track(2))
    await vi.advanceTimersByTimeAsync(0)
    expect(resolvePlayback.mock.calls.length).toBe(resolved + 1)
    expect(engine.preloaded).toMatchObject({ url: `file:///cache/${track(2)}.flac` })
    // Track 1 was forgotten too: it is resolved again when it next loads.
    client.dispatch({ type: 'next' })
    await vi.advanceTimersByTimeAsync(0)
    client.dispatch({ type: 'previous' })
    await vi.advanceTimersByTimeAsync(0)
    expect(calls('load').at(-1)![1]).toMatchObject({ url: `file:///cache/${track(1)}.flac` })
  })

  it('drops a removed preload immediately even when its replacement cannot be resolved', async () => {
    const { client, engine, resolvePlayback, settle } = await playingHere()
    const [removed, replacement] = client.getSnapshot().queue.queue
    expect(engine.preloaded?.entryId).toBe(removed!.id)
    resolvePlayback.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 500))
      throw new ApiError(404, 'not_available', 'Gone')
    })
    client.dispatch({ type: 'removeFromQueue', entryId: removed!.id })
    expect(engine.preloaded).toBeNull()
    await vi.advanceTimersByTimeAsync(500)
    await settle()
    expect(engine.preloaded).toBeNull()
    engine.finish()
    expect(engine.getStatus().state).toBe('ended')
    await settle()
    expect(engine.getStatus()).toMatchObject({ entryId: replacement!.id, state: 'playing' })
  })

  it('discards a blocked preload before the replacement is ready and ignores a superseded lookup', async () => {
    const { client, server, engine, resolvePlayback, settle } = await playingHere(4)
    const [, third, fourth] = client.getSnapshot().queue.queue
    resolvePlayback.mockImplementationOnce(async entry => {
      await new Promise(resolve => setTimeout(resolve, 500))
      return descriptor(entry)
    })
    server.apply({ type: 'setBlockedTracks', trackIds: [track(2)], blocked: true })
    await settle()
    expect(engine.preloaded).toBeNull()
    client.dispatch({ type: 'removeFromQueue', entryId: third!.id })
    await settle()
    await vi.advanceTimersByTimeAsync(500)
    await settle()
    engine.finish()
    expect(engine.getStatus()).toMatchObject({ entryId: fourth!.id, state: 'playing' })
  })

  it('plays the corrected recording when the server replaces a preload under the same entry id', async () => {
    const { server, engine, resolvePlayback, settle } = await playingHere()
    const second = engine.preloaded!.entryId
    resolvePlayback.mockImplementationOnce(async entry => {
      await new Promise(resolve => setTimeout(resolve, 500))
      return descriptor(entry)
    })
    server.apply({ type: 'updateTracks', tracks: [{ trackId: track(2), id: track(4), durationMs: 200_000 }] })
    await settle()
    engine.finish()
    await vi.advanceTimersByTimeAsync(500)
    await settle()
    expect(engine.loaded).toMatchObject({ entryId: second, url: expect.stringContaining(track(4)) })
  })

  it('loads the corrected recording if clearing a preload synchronously reports crossing into the old one', async () => {
    const { server, engine, client, settle } = await playingHere()
    const second = engine.preloaded!.entryId
    const preload = engine.preload.bind(engine)
    // MseEngine reports the crossed boundary before accepting a preload change.
    engine.preload = request => {
      if (!request && engine.preloaded?.entryId === second) return engine.finish()
      preload(request)
    }
    server.apply({ type: 'updateTracks', tracks: [{ trackId: track(2), id: track(4), durationMs: 200_000 }] })
    await settle()
    expect(client.getSnapshot().session.current?.trackId).toBe(track(4))
    expect(server.session.current?.trackId).toBe(track(4))
    expect(engine.loaded).toMatchObject({ entryId: second, url: expect.stringContaining(track(4)) })
    expect(engine.preloaded?.url).toContain(track(3))
  })

  it('disarms a restricted preload immediately and ignores its previous lookup when it resolves late', async () => {
    let restricted: string | null = null
    const { client, engine, resolvePlayback, settle } = setup({ canPreload: id => id !== restricted })
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await settle()
    const first = engine.loaded
    const second = engine.preloaded
    expect(second?.url).toContain(track(2))
    let finish!: () => void
    resolvePlayback.mockImplementationOnce(entry => new Promise(resolve => {
      finish = () => resolve(descriptor(entry))
    }))
    client.forgetPlayback(track(2))
    expect(engine.preloaded).toBe(second)
    restricted = track(2)
    resolvePlayback.mockClear()
    client.forgetPlayback(restricted)
    expect(engine.preloaded).toBeNull()
    finish()
    await settle()
    expect(engine.preloaded).toBeNull()
    expect(resolvePlayback).not.toHaveBeenCalled()
    expect(engine.loaded).toBe(first)
    restricted = null
    client.forgetPlayback(track(2))
    await settle()
    expect(engine.preloaded?.url).toContain(track(2))
  })

  it('waits for a newly exposed restricted song to be allowed before its first preload', async () => {
    let blocked = true
    const { client, engine, resolvePlayback, settle } = setup({ canPreload: id => !blocked || id !== track(3) })
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await settle()
    const second = engine.preloaded!.entryId
    resolvePlayback.mockClear()
    client.dispatch({ type: 'removeFromQueue', entryId: second })
    await settle()
    expect(engine.preloaded).toBeNull()
    expect(resolvePlayback).not.toHaveBeenCalled()
    blocked = false
    client.forgetPlayback(track(3))
    await settle()
    expect(engine.preloaded?.url).toContain(track(3))
  })

  it('disarms a buffered song when the server forbids it during refresh', async () => {
    const { client, engine, resolvePlayback, settle } = await playingHere()
    expect(engine.preloaded?.url).toContain(track(2))
    resolvePlayback.mockRejectedValueOnce(new ApiError(403, 'track_blocked', 'Song blocked'))
    client.forgetPlayback()
    await settle()
    expect(engine.preloaded).toBeNull()
    expect(engine.loaded?.url).toContain(track(1))
  })

  it('ignores a late refusal for a preload that was replaced', async () => {
    const { client, engine, resolvePlayback, settle } = await playingHere()
    let refuse!: () => void
    resolvePlayback.mockImplementationOnce(() => new Promise((_, reject) => {
      refuse = () => reject(new ApiError(403, 'track_blocked', 'Song blocked'))
    }))
    client.forgetPlayback()
    client.dispatch({ type: 'removeFromQueue', entryId: engine.preloaded!.entryId })
    await settle()
    expect(engine.preloaded?.url).toContain(track(3))
    refuse()
    await settle()
    expect(engine.preloaded?.url).toContain(track(3))
  })

  it('ignores a late cache notification after the player has been disposed', async () => {
    const { client, engine, resolvePlayback, settle } = await playingHere()
    client.dispose()
    resolvePlayback.mockClear()
    engine.calls.length = 0
    client.forgetPlayback()
    await settle()
    expect(resolvePlayback).not.toHaveBeenCalled()
    expect(engine.calls).toEqual([])
  })

  it('keeps a usable preload through a same-entry refresh, then clears it if the queue changes', async () => {
    const { client, engine, resolvePlayback, settle } = await playingHere()
    const kept = engine.preloaded!
    resolvePlayback.mockRejectedValueOnce(new Error('Offline'))
    client.forgetPlayback(track(2))
    await settle()
    expect(engine.preloaded).toBe(kept)
    client.dispatch({ type: 'removeFromQueue', entryId: kept.entryId })
    expect(engine.preloaded).toBeNull()
  })

  it('disarms a skipped preload while the selected song is still resolving', async () => {
    const { client, engine, resolvePlayback, settle } = await playingHere()
    resolvePlayback.mockImplementationOnce(async entry => {
      await new Promise(resolve => setTimeout(resolve, 500))
      return descriptor(entry)
    })
    const third = client.getSnapshot().queue.queue[1]!
    client.dispatch({ type: 'playQueueEntry', entryId: third.id })
    expect(engine.preloaded).toBeNull()
    engine.finish()
    expect(engine.getStatus().state).toBe('ended')
    await vi.advanceTimersByTimeAsync(500)
    await settle()
    expect(engine.getStatus()).toMatchObject({ entryId: third.id, state: 'playing' })
  })

  it('pauses the old audio while a new selection is still resolving', async () => {
    const { client, engine, resolvePlayback, settle } = await playingHere()
    resolvePlayback.mockImplementationOnce(async entry => {
      await new Promise(resolve => setTimeout(resolve, 3000))
      return descriptor(entry)
    })
    const third = client.getSnapshot().queue.queue[1]!
    client.dispatch({ type: 'playQueueEntry', entryId: third.id })
    client.dispatch({ type: 'pause' })
    await settle()
    expect(engine.getStatus().state).toBe('paused')
    await vi.advanceTimersByTimeAsync(3000)
    expect(engine.getStatus()).toMatchObject({ entryId: third.id, state: 'paused' })
  })

  it('ignores a late refusal after returning to the song still loaded', async () => {
    const { client, engine, resolvePlayback, settle } = await playingHere()
    const { session, queue } = client.getSnapshot()
    resolvePlayback.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 500))
      throw new ApiError(403, 'forbidden', 'Unavailable')
    })
    client.dispatch({ type: 'playQueueEntry', entryId: queue.queue[1]!.id })
    client.dispatch({ type: 'playQueueEntry', entryId: session.current!.id })
    await settle()
    await vi.advanceTimersByTimeAsync(500)
    expect(engine.getStatus()).toMatchObject({ entryId: session.current!.id, state: 'playing' })
  })

  it.each(['success', 'error'])('ignores a late %s after abandoning a load and promoting the same song gaplessly', async outcome => {
    const onLoadError = vi.fn()
    const { client, server, engine, resolvePlayback, calls, settle } = setup({ onLoadError })
    server.applyReports = true
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await settle()
    const first = client.getSnapshot().session.current!
    const second = client.getSnapshot().queue.queue[0]!

    // Force the skip to request a new descriptor while the engine still has the next song buffered.
    let answerLate!: () => void
    resolvePlayback.mockImplementationOnce(entry => new Promise((resolve, reject) => {
      answerLate = () => outcome === 'success' ? resolve(descriptor(entry)) : reject(new ApiError(403, 'forbidden', 'Unavailable'))
    }))
    client.forgetPlayback(second.trackId)
    client.dispatch({ type: 'next' })
    client.dispatch({ type: 'previous' })
    await settle()
    expect(engine.loaded?.entryId).toBe(first.id)
    expect(engine.preloaded?.entryId).toBe(second.id)

    // Promote before the abandoned lookup's stall timer fires.
    await vi.advanceTimersByTimeAsync(200)
    const loads = calls('load').length
    const reports = server.reports.length
    engine.finish()
    await settle()
    await vi.advanceTimersByTimeAsync(15_000)
    await settle()
    expect(engine.getStatus()).toMatchObject({ entryId: second.id, state: 'playing', positionMs: 15_000 })

    answerLate()
    await settle()
    expect(calls('load')).toHaveLength(loads)
    expect(onLoadError).not.toHaveBeenCalled()
    expect(engine.getStatus()).toMatchObject({ entryId: second.id, state: 'playing', positionMs: 15_000 })
    expect(server.session.stalled).toBe(false)
    expect(server.reports.slice(reports).filter(r => r.entryId === second.id && ['buffering', 'error'].includes(r.status))).toEqual([])
  })

  it('keeps the newer preload when an older resolve of the same entry answers late', async () => {
    const { client, engine, resolvePlayback } = await playingHere()
    let answerLate: (value: PlaybackDescriptor) => void = () => undefined
    resolvePlayback.mockImplementationOnce(entry => new Promise(resolve => { answerLate = () => resolve(descriptor(entry)) }))
    client.forgetPlayback(track(2))
    resolvePlayback.mockImplementation(async entry => ({ ...descriptor(entry), url: `file:///cache/${entry.trackId}.flac` }))
    client.forgetPlayback(track(2))
    await vi.advanceTimersByTimeAsync(0)
    answerLate(undefined as never)
    await vi.advanceTimersByTimeAsync(0)
    expect(engine.preloaded).toMatchObject({ url: `file:///cache/${track(2)}.flac` })
  })

  it('keeps a descriptor resolved while another track was forgotten', async () => {
    const { client, resolvePlayback } = await playingHere()
    let answer: () => void = () => undefined
    resolvePlayback.mockImplementationOnce(entry => new Promise(resolve => { answer = () => resolve(descriptor(entry)) }))
    client.forgetPlayback(track(2))
    client.forgetPlayback(track(3))
    answer()
    await vi.advanceTimersByTimeAsync(0)
    const resolved = resolvePlayback.mock.calls.length
    client.dispatch({ type: 'next' })
    await vi.advanceTimersByTimeAsync(0)
    expect(resolvePlayback.mock.calls.slice(resolved).map(([entry]) => entry.trackId)).not.toContain(track(2))
  })

  it('loads at the current position when the session is transferred here', async () => {
    const { server, transport, client, calls, settle } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    await settle()
    await vi.advanceTimersByTimeAsync(12_000)
    client.dispatch({ type: 'transfer', deviceId: PHONE })
    await settle()
    transport.flush()
    expect(calls('load')[0]![1]).toMatchObject({ startMs: 12_000, autoplay: true })
  })

  it('buffers the current entry ahead of a takeover, and reuses it when the session comes here', async () => {
    const { server, transport, client, engine, calls, settle, resolvePlayback } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    await settle()
    client.prepareTakeover()
    client.prepareTakeover()
    await settle()
    const current = client.getSnapshot().session.current!
    expect(engine.preloaded).toMatchObject({ entryId: current.id, url: `https://music.test/api/v1/stream/${track(1)}` })
    expect(calls('load')).toEqual([])
    expect(resolvePlayback).toHaveBeenCalledTimes(1)
    client.dispatch({ type: 'transfer', deviceId: PHONE })
    await settle()
    transport.flush()
    expect(calls('load')[0]![1]).toMatchObject({ entryId: current.id, autoplay: true })
    // Resolved once for the takeover; the load took the same answer.
    expect(resolvePlayback.mock.calls.filter(([entry]) => entry.id === current.id)).toHaveLength(1)
  })

  it('drops what it buffered for a takeover once another song plays elsewhere', async () => {
    const { server, transport, client, engine, settle } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, WEB)
    await settle()
    client.prepareTakeover()
    await settle()
    expect(engine.preloaded).not.toBeNull()
    server.apply({ type: 'next' }, WEB)
    transport.flush()
    await settle()
    expect(engine.preloaded).toBeNull()
    expect(client.getSnapshot().isActiveDevice).toBe(false)
  })

  it('prepares no takeover on the device that plays', async () => {
    const { client, engine, settle } = setup()
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await settle()
    const preloaded = engine.preloaded
    client.prepareTakeover()
    await settle()
    expect(engine.preloaded).toBe(preloaded)
  })

  it('waits for a preparing entry, then loads it', async () => {
    const { server, transport, client, calls, settle } = setup()
    await settle()
    client.dispatch({ type: 'playTracks', tracks: [{ ...seeds(1)[0]!, state: 'preparing' }], seed: 1 })
    await settle()
    expect(calls('load')).toEqual([])
    server.apply({ type: 'setEntryState', trackId: track(1), state: 'ready' })
    transport.flush()
    await settle()
    expect(calls('load')).toHaveLength(1)
  })

  it('applies volume times normalization gain', async () => {
    const { client, engine, calls, settle } = await playingHere()
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.5 })
    expect(calls('setGain').at(-1)).toEqual(['setGain', 0.5])
    client.setNormalization('track')
    expect(engine.loaded!.gain).toBeCloseTo(0.5 * 10 ** (-6 / 20))
    await settle()
  })

  it('leaves the volume out of the gain when the system applies it', async () => {
    const { client, engine, calls, settle } = setup({ systemVolume: true })
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await settle()
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.5 })
    expect(client.getSnapshot().session.volumes[PHONE]).toBe(0.5)
    expect(calls('setGain')).toEqual([])
    client.setNormalization('track')
    expect(engine.loaded!.gain).toBeCloseTo(10 ** (-6 / 20))
    await settle()
  })

  it('switches between engine gain and unity when system volume availability changes', async () => {
    const { client, engine, calls, settle } = await playingHere()
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.5 })
    client.setNormalization('track')
    const norm = 10 ** (-6 / 20)
    expect(engine.loaded!.gain).toBeCloseTo(0.5 * norm)

    client.setSystemVolume(true)
    expect(engine.loaded!.gain).toBeCloseTo(norm)
    const count = calls('setGain').length
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.25 })
    expect(calls('setGain')).toHaveLength(count)

    client.setSystemVolume(false)
    expect(engine.loaded!.gain).toBeCloseTo(0.25 * norm)
    await settle()
  })

  it('reports on status changes and every 10 seconds, only while active', async () => {
    const { server, transport, client, engine } = await playingHere()
    const entryId = client.getSnapshot().session.current!.id
    expect(server.reports.map(report => report.status)).toEqual(['buffering', 'playing'])
    engine.buffer()
    engine.resume()
    transport.flush()
    expect(server.reports.map(report => report.status)).toEqual(['buffering', 'playing', 'buffering', 'playing'])
    await vi.advanceTimersByTimeAsync(10_000)
    transport.flush()
    expect(server.reports.at(-1)).toMatchObject({ entryId, status: 'playing', at: Date.now() + SERVER_OFFSET })
    const count = server.reports.length
    server.apply({ type: 'transfer', deviceId: WEB }, WEB)
    transport.flush()
    await vi.advanceTimersByTimeAsync(30_000)
    transport.flush()
    expect(server.reports).toHaveLength(count)
  })

  it('reads the position from the engine while active', async () => {
    const { client, engine } = await playingHere()
    await vi.advanceTimersByTimeAsync(4000)
    engine.seek(1234)
    expect(client.getPositionMs()).toBe(1234)
  })

  it('stops the engine on dispose', async () => {
    const { client, engine } = await playingHere()
    client.dispose()
    expect(engine.getStatus().state).toBe('idle')
  })

  it.each(['rejected', 'acknowledged', 'timed out'])('stays stopped when a command is %s after disposal', async result => {
    const { client, server, transport, engine, calls, settle } = await playingHere()
    server.rejecting = result === 'rejected'
    if (result === 'acknowledged') client.dispatch({ type: 'setRepeat', value: 'off' })
    else client.dispatch({ type: 'pause' })
    if (result !== 'timed out') transport.flushToServer()
    const loads = calls('load').length
    client.dispose()
    if (result === 'timed out') await vi.advanceTimersByTimeAsync(21_000)
    await settle()
    expect(engine.getStatus().state).toBe('idle')
    expect(calls('load')).toHaveLength(loads)
  })

  it.each([true, false])('discards a takeover on disposal (already buffered: %s)', async buffered => {
    const { server, client, engine, settle } = setup()
    server.apply({ type: 'playTracks', tracks: seeds(1), seed: 1 }, WEB)
    await settle()
    client.prepareTakeover()
    if (buffered) {
      await settle()
      expect(engine.preloaded).not.toBeNull()
    }
    client.dispose()
    await settle()
    expect(engine.preloaded).toBeNull()
  })

  it('accepts new replies after restarting on a connected transport', async () => {
    const { client, server, engine, settle } = await playingHere()
    client.dispose()
    expect(client.dispatch({ type: 'next' })).toBeNull()
    client.start()
    await settle()
    expect(client.isDisposed()).toBe(false)
    const tracker = client.trackCommands()
    tracker.capture(() => client.dispatch({ type: 'next' }))
    await settle()
    expect(tracker.status()).toBe('acked')
    tracker.dispose()
    expect(server.session.current?.trackId).toBe(track(2))
    expect(engine.getStatus()).toMatchObject({ entryId: server.session.current!.id, state: 'playing' })
    expect(client.save().pending).toEqual([])
  })
})

describe('SessionClient signal path', () => {
  async function playingHere(server = new FakeServer(), player: { canBoost?: boolean; limiter?: boolean } = {}) {
    const context = setup({ server, ...player })
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await context.settle()
    return context
  }

  it('shows what this device plays once it is loaded, and tells the server', async () => {
    const { client, server } = await playingHere()
    const { signal, session } = client.getSnapshot()
    expect(signal).toMatchObject({
      entryId: session.current!.id,
      deviceId: PHONE,
      source: { codec: 'flac', lossless: true, sampleRate: 44100, bitDepth: 16 },
      delivery: { profile: 'original', transcoded: false, reason: null, local: false },
      normalization: { mode: 'off', applied: null, gainDb: null },
    })
    expect(server.signals).toHaveLength(1)
    expect(server.signals[0]!.entryId).toBe(session.current!.id)
  })

  it('reports again when the next entry plays and when normalization changes, and not otherwise', async () => {
    const { client, server, engine, settle } = await playingHere()
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.5 })
    await settle()
    expect(server.signals).toHaveLength(1)
    client.setNormalization('track')
    await settle()
    expect(server.signals.at(-1)!.normalization).toEqual({ mode: 'track', applied: 'track', gainDb: -6, targetLufs: -18 })
    engine.finish()
    await settle()
    expect(server.signals.at(-1)!.entryId).toBe(client.getSnapshot().session.current!.id)
    expect(server.signals).toHaveLength(3)
  })

  it('moves the gain and the report with the target, and says what the limiter does', async () => {
    const { client, server, engine, settle } = await playingHere(new FakeServer(), { canBoost: true, limiter: true })
    client.setNormalization('track')
    client.setNormalizationTarget(-14)
    await settle()
    // -6 dB toward -18 LUFS is -2 dB toward -14; the song's peak is unknown.
    expect(engine.loaded!.gain).toBeCloseTo(10 ** (-2 / 20))
    expect(server.signals.at(-1)!.normalization).toEqual({ mode: 'track', applied: 'track', gainDb: -2, targetLufs: -14, limitDb: null })
    const reports = server.signals.length
    client.setNormalizationTarget(-14)
    await settle()
    expect(server.signals).toHaveLength(reports)
  })

  it('reports again after a reconnect', async () => {
    const { server, transport, settle } = await playingHere()
    transport.disconnect()
    transport.connect()
    await settle()
    expect(server.signals).toHaveLength(2)
  })

  it('reports the signal again after transferring the same song away and back', async () => {
    const phone = await playingHere()
    const { server } = phone
    const web = setup({ server, id: WEB })
    await web.settle()
    server.apply({ type: 'transfer', deviceId: WEB }, WEB)
    await phone.settle()
    await web.settle()
    await phone.settle()
    expect(phone.client.getSnapshot().signal?.deviceId).toBe(WEB)
    server.apply({ type: 'transfer', deviceId: PHONE }, WEB)
    await web.settle()
    await phone.settle()
    await web.settle()
    expect(web.client.getSnapshot().signal?.deviceId).toBe(PHONE)
    expect(server.signals).toHaveLength(3)
  })

  it('shows a remote device the active device\'s report, from the hello and as it changes', async () => {
    const phone = await playingHere()
    const web = setup({ server: phone.server, id: WEB, canPlay: false })
    await web.settle()
    expect(web.client.getSnapshot().signal).toMatchObject({ deviceId: PHONE, entryId: phone.client.getSnapshot().session.current!.id })
    phone.engine.finish()
    await phone.settle()
    await web.settle()
    expect(web.client.getSnapshot().signal?.entryId).toBe(web.client.getSnapshot().session.current!.id)
  })

  it('shows none while the report is about another entry or device', async () => {
    const phone = await playingHere()
    const web = setup({ server: phone.server, id: WEB, canPlay: false })
    await web.settle()
    phone.transport.disconnect()
    phone.server.apply({ type: 'next' }, WEB)
    await web.settle()
    expect(web.client.getSnapshot().signal).toBeNull()
  })

  it('says when a stream is a local copy', async () => {
    const context = setup()
    context.resolvePlayback.mockImplementation(async entry => ({ ...descriptor(entry), url: 'file:///downloads/1.flac' }))
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1 })
    await context.settle()
    expect(context.client.getSnapshot().signal?.delivery.local).toBe(true)
  })

  it('takes over and sends signal when starting playback while the previous active device is away', async () => {
    const first = await playingHere()
    first.transport.disconnect()

    const second = setup({ server: first.server, id: WEB })
    await second.settle()
    expect(second.client.getSnapshot().away?.id).toBe(PHONE)

    second.client.dispatch({ type: 'playTracks', tracks: seeds(3, 4), seed: 2 })
    // Optimistically active right away while the server confirms.
    expect(second.client.getSnapshot().isActiveDevice).toBe(true)
    await second.settle()

    const snapshot = second.client.getSnapshot()
    expect(snapshot.isActiveDevice).toBe(true)
    expect(snapshot.away).toBeNull()
    expect(snapshot.signal).toMatchObject({ deviceId: WEB, entryId: snapshot.session.current!.id })
    expect(first.server.signals.at(-1)!.entryId).toBe(snapshot.session.current!.id)
  })
})

describe('SessionClient detaching', () => {
  type Context = ReturnType<typeof setup>

  async function playingHere(count = 3, server = new FakeServer()) {
    const context = setup({ server })
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(...Array.from({ length: count }, (_, i) => i + 1)), seed: 1 })
    await context.settle()
    return context
  }

  /** Another device of the same user, connected to the same server. */
  async function another(server: FakeServer, id = WEB) {
    const context = setup({ server, id })
    await context.settle()
    return context
  }

  /** Lets every given client and the server finish talking. */
  async function quiet(...contexts: Context[]) {
    for (let round = 0; round < 3; round += 1) for (const context of contexts) await context.settle()
  }

  async function detached(context: Context, ...others: Context[]) {
    const done = context.client.detach()
    await quiet(context, ...others)
    expect(await done).toEqual({ ok: true })
  }

  it('offers detaching to a device that can play, once the server has answered a hello', async () => {
    const player = setup()
    expect(player.client.getSnapshot()).toMatchObject({ detached: false, canDetach: false })
    expect(await player.client.detach()).toEqual({ ok: false, error: 'offline' })
    await player.settle()
    expect(player.client.getSnapshot()).toMatchObject({ detached: false, canDetach: true, canJam: true })
    expect(player.server.hellos).toEqual([{ device: { id: PHONE, name: 'Phone', kind: 'ios' }, canPlay: true, detached: false, prepareHandoff: true }])
    expect(await player.client.attach()).toEqual({ ok: true })

    const remote = setup({ canPlay: false })
    await remote.settle()
    expect(remote.client.getSnapshot().canDetach).toBe(false)
    expect(await remote.client.detach()).toEqual({ ok: false, error: 'unsupported' })
  })

  it('goes on playing in its own session when the playing device detaches, and leaves the shared one paused', async () => {
    const phone = await playingHere()
    const { server, client, engine, calls } = phone
    const web = await another(server)
    await vi.advanceTimersByTimeAsync(30_000)
    const entryId = client.getSnapshot().session.current!.id
    const loads = calls('load').length

    await detached(phone, web)
    expect(client.getSnapshot()).toMatchObject({ detached: true, canJam: false, isActiveDevice: true, session: { playing: true, activeDeviceId: PHONE, current: { id: entryId } } })
    expect(engine.getStatus()).toMatchObject({ state: 'playing', entryId, positionMs: 30_000 })
    expect(calls('load')).toHaveLength(loads)
    expect(calls('stop')).toEqual([])
    expect(calls('seek')).toEqual([])
    // The shared session stopped where it was, and the other device lists this one as playing on its own.
    expect(web.client.getSnapshot()).toMatchObject({ detached: false, isActiveDevice: false, session: { playing: false, activeDeviceId: null, positionMs: 30_000, current: { id: entryId } } })
    expect(web.client.getSnapshot().devices.find(device => device.id === PHONE)).toMatchObject({ canPlay: false, detached: { playing: true, trackId: track(1) } })

    // From here the two sessions go their own ways.
    client.dispatch({ type: 'next' })
    web.client.dispatch({ type: 'playTracks', tracks: seeds(7, 8), seed: 1 })
    await quiet(phone, web)
    expect(trackOf(server.own.get(PHONE)!.session.current)).toBe(2)
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    expect(client.getSnapshot().isActiveDevice).toBe(true)
    expect(trackOf(server.session.current)).toBe(7)
    expect(web.client.getSnapshot()).toMatchObject({ isActiveDevice: true, session: { activeDeviceId: WEB } })
    expect(web.engine.getStatus().state).toBe('playing')
    expect(engine.getStatus().state).toBe('playing')
  })

  it('starts a remote’s own session paused where the shared one was, and plays there when asked', async () => {
    const server = new FakeServer()
    const web = await another(server)
    web.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await web.settle()
    const phone = setup({ server })
    await phone.settle()
    await vi.advanceTimersByTimeAsync(15_000)

    await detached(phone, web)
    expect(phone.client.getSnapshot()).toMatchObject({ detached: true, isActiveDevice: false, session: { playing: false, positionMs: 15_000, activeDeviceId: null } })
    expect(trackOf(phone.client.getSnapshot().session.current)).toBe(1)
    expect(phone.client.getSnapshot().queue.queue.map(trackOf)).toEqual([2, 3])
    expect(phone.calls('load')).toEqual([])
    expect(web.client.getSnapshot().session).toMatchObject({ playing: true, activeDeviceId: WEB })

    phone.client.dispatch({ type: 'play' })
    await quiet(phone, web)
    expect(phone.client.getSnapshot().isActiveDevice).toBe(true)
    expect(phone.calls('load')[0]![1]).toMatchObject({ startMs: 15_000, autoplay: true })
    expect(web.client.getSnapshot().session).toMatchObject({ playing: true, activeDeviceId: WEB })
    expect(web.engine.getStatus().state).toBe('playing')
  })

  it('does not try a transfer out of its own session or into another device’s', async () => {
    const phone = await playingHere()
    const web = await another(phone.server)
    await detached(phone, web)
    const sent = phone.server.commands.length
    phone.client.dispatch({ type: 'transfer', deviceId: WEB })
    web.client.dispatch({ type: 'transfer', deviceId: PHONE })
    await quiet(phone, web)
    expect(phone.server.commands).toHaveLength(sent)
    expect(phone.engine.getStatus().state).toBe('playing')
    expect(phone.calls('stop')).toEqual([])
    expect(phone.client.getSnapshot().isActiveDevice).toBe(true)
  })

  it('rejoins the shared session as a remote and stops what it played on its own', async () => {
    const phone = await playingHere()
    const { server, client, engine } = phone
    const web = await another(server)
    await detached(phone, web)
    web.client.dispatch({ type: 'playTracks', tracks: seeds(7, 8), seed: 1 })
    await quiet(phone, web)

    const done = client.attach()
    await quiet(phone, web)
    expect(await done).toEqual({ ok: true })
    expect(server.own.has(PHONE)).toBe(false)
    expect(client.getSnapshot()).toMatchObject({ detached: false, isActiveDevice: false, session: { activeDeviceId: WEB, playing: true } })
    expect(trackOf(client.getSnapshot().session.current)).toBe(7)
    expect(engine.getStatus().state).toBe('idle')
    expect(web.client.getSnapshot().devices.find(device => device.id === PHONE)).toMatchObject({ canPlay: true })
    expect(web.engine.getStatus().state).toBe('playing')

    // An ordinary remote again: its commands reach the shared session.
    client.dispatch({ type: 'pause' })
    await quiet(phone, web)
    expect(server.session.playing).toBe(false)
  })

  it('brings its own session back with it and carries on as the active device', async () => {
    const phone = await playingHere()
    const { server, client, calls } = phone
    const web = await another(server)
    await detached(phone, web)
    web.client.dispatch({ type: 'playTracks', tracks: seeds(7, 8), seed: 1 })
    client.dispatch({ type: 'next' })
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.4 })
    await quiet(phone, web)
    await vi.advanceTimersByTimeAsync(20_000)
    const entryId = client.getSnapshot().session.current!.id
    const loads = calls('load').length

    const done = client.attach({ bringQueue: true })
    await quiet(phone, web)
    expect(await done).toEqual({ ok: true })
    expect(server.own.has(PHONE)).toBe(false)
    expect(client.getSnapshot()).toMatchObject({ detached: false, isActiveDevice: true, session: { playing: true, activeDeviceId: PHONE, current: { id: entryId } } })
    expect(calls('load')).toHaveLength(loads)
    expect(calls('stop')).toEqual([])
    expect(client.getPositionMs()).toBe(20_000)
    // The other devices now follow what this one brought, and whatever they played stopped.
    expect(web.client.getSnapshot()).toMatchObject({ isActiveDevice: false, session: { activeDeviceId: PHONE, playing: true, current: { id: entryId } } })
    expect(web.client.getSnapshot().queue.queue.map(trackOf)).toEqual([3])
    expect(web.client.getSnapshot().session.volumes).toEqual({ [PHONE]: 0.4 })
    expect(positionAt(server.session, server.now())).toBe(20_000)
    expect(web.engine.getStatus().state).toBe('idle')
  })

  it('stays detached when there is nothing to bring', async () => {
    const phone = setup()
    await phone.settle()
    await detached(phone)
    const done = phone.client.attach({ bringQueue: true })
    await phone.settle()
    expect(await done).toEqual({ ok: false, error: 'nothing_to_bring' })
    expect(phone.client.getSnapshot().detached).toBe(true)
  })

  it('refuses to detach or attach offline, and while one is under way', async () => {
    const phone = await playingHere()
    const { server, client, transport } = phone
    transport.disconnect()
    expect(await client.detach()).toEqual({ ok: false, error: 'offline' })
    transport.connect()
    await phone.settle()
    expect(client.getSnapshot().detached).toBe(false)
    expect(server.own.size).toBe(0)

    const first = client.detach()
    expect(await client.detach()).toEqual({ ok: false, error: 'busy' })
    expect(await client.attach()).toEqual({ ok: false, error: 'busy' })
    await phone.settle()
    expect(await first).toEqual({ ok: true })
  })

  it('reports what the server refused and a request it never answered', async () => {
    const phone = await playingHere()
    phone.server.rejecting = true
    const refused = phone.client.detach()
    await phone.settle()
    expect(await refused).toEqual({ ok: false, error: 'rejected' })

    phone.server.rejecting = false
    phone.server.lostMoves = true
    const unanswered = phone.client.detach()
    await phone.settle()
    await vi.advanceTimersByTimeAsync(10_000)
    await phone.settle()
    expect(await unanswered).toEqual({ ok: false, error: 'timeout' })
    expect(phone.client.getSnapshot()).toMatchObject({ detached: false, isActiveDevice: true })
    expect(phone.engine.getStatus().state).toBe('playing')
  })

  it('asks again where it is when a move went unanswered, and takes the answer', async () => {
    const phone = await playingHere()
    phone.server.silentMoves = true
    const hellos = phone.server.hellos.length
    const late = phone.client.detach()
    await phone.settle()
    await vi.advanceTimersByTimeAsync(10_000)
    await phone.settle()
    expect(phone.server.hellos.length).toBe(hellos + 1)
    expect(await late).toEqual({ ok: true })
    expect(phone.client.getSnapshot()).toMatchObject({ detached: true, isActiveDevice: true, connection: 'online' })
    expect(phone.engine.getStatus().state).toBe('playing')
  })

  it('forgets commands made before the request and sends those made after it to the new session', async () => {
    const phone = await playingHere()
    const { server, client } = phone
    client.dispatch({ type: 'setRepeat', value: 'all' })
    const done = client.detach()
    client.dispatch({ type: 'setShuffle', value: true, seed: 3 })
    expect(client.getSnapshot().session).toMatchObject({ repeat: 'all', shuffle: true })
    await phone.settle()
    expect(await done).toEqual({ ok: true })
    // Repeat reached the shared session before it was copied; shuffle only this device's own.
    expect(server.session).toMatchObject({ repeat: 'all', shuffle: false })
    expect(server.own.get(PHONE)!.session).toMatchObject({ repeat: 'all', shuffle: true })
    expect(client.getSnapshot().session).toMatchObject({ repeat: 'all', shuffle: true })
    expect(client.save().pending).toEqual([])
  })

  it('learns from the next hello that a detach whose answer was lost did happen', async () => {
    const phone = await playingHere()
    const { server, client, transport, engine } = phone
    let result: unknown
    void client.detach().then((value) => { result = value })
    transport.flushToServer()
    transport.disconnect()
    client.dispatch({ type: 'setRepeat', value: 'one' })
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toBeUndefined()
    expect(server.own.has(PHONE)).toBe(true)

    transport.connect()
    await phone.settle()
    // Keep the player's progress without sending a revision from the old session.
    expect(server.hellos.at(-1)?.playing).toBeDefined()
    expect(server.hellos.at(-1)?.playing?.revision).toBeUndefined()
    expect(result).toEqual({ ok: true })
    expect(client.getSnapshot()).toMatchObject({ detached: true, isActiveDevice: true, session: { repeat: 'one' } })
    expect(server.own.get(PHONE)!.session.repeat).toBe('one')
    expect(server.session.repeat).toBe('off')
    expect(engine.getStatus().state).toBe('playing')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(client.getSnapshot().detached).toBe(true)
  })

  it('reports a detach that never reached the server', async () => {
    const phone = await playingHere()
    const done = phone.client.detach()
    phone.transport.disconnect()
    phone.transport.connect()
    await phone.settle()
    expect(await done).toEqual({ ok: false, error: 'disconnected' })
    expect(phone.client.getSnapshot()).toMatchObject({ detached: false, isActiveDevice: true })
    expect(phone.server.own.size).toBe(0)
  })

  it('saves that it was detached, shows it on relaunch and resumes its own session with what it did offline', async () => {
    const first = await playingHere()
    await detached(first)
    first.transport.disconnect()
    first.client.dispatch({ type: 'next' })
    const saved = JSON.parse(JSON.stringify(first.client.save())) as SavedSession
    expect(saved.detached).toBe(true)
    first.client.dispose()

    const { server, client, transport, settle, ended } = setup({ restore: saved, connect: false, server: first.server })
    expect(client.getSnapshot()).toMatchObject({ detached: true, connection: 'offline', session: { playing: false } })
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    transport.connect()
    await settle()
    expect(server.hellos.at(-1)).toMatchObject({ detached: true })
    expect(client.getSnapshot()).toMatchObject({ detached: true, connection: 'online' })
    expect(trackOf(server.own.get(PHONE)!.session.current)).toBe(2)
    expect(trackOf(server.session.current)).toBe(1)
    expect(ended).not.toHaveBeenCalled()
  })

  it('lands in the shared session with the reason when its own is gone, and sends nothing made for the other', async () => {
    const first = await playingHere()
    await detached(first)
    first.transport.disconnect()
    first.client.dispatch({ type: 'next' })
    first.client.dispatch({ type: 'setRepeat', value: 'one' })
    const saved = first.client.save()
    first.client.dispose()
    first.server.own.clear()
    first.server.ended = 'expired'
    const shared = first.server.session

    const { server, client, transport, engine, settle, ended } = setup({ restore: saved, connect: false, server: first.server })
    transport.connect()
    await settle()
    expect(ended.mock.calls).toEqual([['expired']])
    expect(client.getSnapshot()).toMatchObject({ detached: false, isActiveDevice: false, canDetach: true })
    expect(server.session).toBe(shared)
    expect(client.save().pending).toEqual([])
    expect(engine.getStatus().state).toBe('idle')
  })

  it('follows the server when it holds an own session this client did not know of', async () => {
    const server = new FakeServer()
    const first = await playingHere(3, server)
    await detached(first)
    first.transport.disconnect()
    first.client.dispose()

    // The same device with nothing saved: a reinstall, or a sign-out and back in.
    const { client, transport, settle, ended } = setup({ server, connect: false })
    client.dispatch({ type: 'setRepeat', value: 'one' })
    transport.connect()
    await settle()
    expect(server.hellos.at(-1)).toMatchObject({ detached: false })
    expect(client.getSnapshot().detached).toBe(true)
    expect(trackOf(client.getSnapshot().session.current)).toBe(1)
    // What it did while it took itself to be in the shared session went nowhere.
    expect(server.own.get(PHONE)!.session.repeat).toBe('off')
    expect(server.session.repeat).toBe('off')
    expect(ended).not.toHaveBeenCalled()
  })

  it('follows its device when another socket of it detaches and attaches', async () => {
    const phone = await playingHere()
    const twin = await another(phone.server, PHONE)
    await detached(phone, twin)
    expect(twin.client.getSnapshot()).toMatchObject({ detached: true, session: { activeDeviceId: PHONE } })
    twin.client.dispatch({ type: 'setRepeat', value: 'all' })
    await quiet(phone, twin)
    expect(phone.client.getSnapshot().session.repeat).toBe('all')
    expect(phone.server.session.repeat).toBe('off')

    const done = twin.client.attach()
    await quiet(phone, twin)
    expect(await done).toEqual({ ok: true })
    expect(phone.client.getSnapshot()).toMatchObject({ detached: false, session: { repeat: 'off' } })
    expect(phone.engine.getStatus().state).toBe('idle')
  })

  it('takes its own session back after playing on through a long disconnect', async () => {
    const phone = await playingHere()
    const { server, client, transport, engine } = phone
    await detached(phone)
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(25_000)
    server.apply({ type: 'deviceLost', deviceId: PHONE }, undefined, undefined, server.own.get(PHONE)!)
    await vi.advanceTimersByTimeAsync(10_000)
    transport.connect()
    await phone.settle()
    const own = server.own.get(PHONE)!.session
    expect(own).toMatchObject({ activeDeviceId: PHONE, playing: true })
    expect(positionAt(own, server.now())).toBe(35_000)
    expect(server.session).toMatchObject({ activeDeviceId: null, playing: false })
    expect(client.getSnapshot()).toMatchObject({ detached: true, isActiveDevice: true })
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 35_000 })
  })
})

describe('SessionClient sleep timer', () => {
  async function playingHere(count = 3) {
    const context = setup()
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(...Array.from({ length: count }, (_, i) => i + 1)), seed: 1 })
    await context.settle()
    return context
  }

  it('offers the timer once the server has answered a hello', async () => {
    const current = setup()
    expect(current.client.getSnapshot().canSetSleepTimer).toBe(false)
    await current.settle()
    expect(current.client.getSnapshot().canSetSleepTimer).toBe(true)
  })

  it('fades this device out over the last seconds, and comes back to full volume with the server’s pause', async () => {
    const { client, server, transport, engine, settle } = await playingHere()
    client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } })
    await settle()
    await vi.advanceTimersByTimeAsync(45_000)
    expect(engine.loaded!.gain).toBe(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(engine.loaded!.gain).toBeCloseTo(0.5, 1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(engine.loaded!.gain).toBe(0)
    // The session's volume is the listener's: only the output fades.
    expect(client.getSnapshot().session.volumes[PHONE]).toBeUndefined()
    server.apply({ type: 'endSleepTimer' })
    transport.flush()
    expect(engine.getStatus().state).toBe('paused')
    expect(engine.loaded!.gain).toBe(1)
    expect(client.getSnapshot().session.sleepTimer).toBeUndefined()
    await settle()
  })

  it('at the end of the song, fades with the engine, preloads nothing and loads the next song paused', async () => {
    const { client, server, transport, engine, calls, settle } = await playingHere()
    client.dispatch({ type: 'setSleepTimer', timer: { kind: 'track' } })
    await settle()
    expect(engine.preloaded).toBeNull()
    await vi.advanceTimersByTimeAsync(195_000)
    expect(engine.loaded!.gain).toBeCloseTo(0.5, 1)
    engine.finish()
    await settle()
    expect(client.getSnapshot().session).toMatchObject({ playing: false, positionMs: 0 })
    expect(trackOf(client.getSnapshot().session.current)).toBe(2)
    expect(calls('load').at(-1)).toMatchObject([ 'load', { autoplay: false, gain: 1 }])
    transport.flush()
    expect(server.session).toMatchObject({ playing: false })
    expect(server.session.sleepTimer).toBeUndefined()
  })

  it('hands an engine that fades everything the fade on its own, leaving it out of the gains', async () => {
    const context = setup({ fading: true })
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await context.settle()
    const { client, server, transport, settle } = context
    const engine = context.engine as FadingEngine
    expect(engine.fades).toEqual([1])
    client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } })
    await settle()
    await vi.advanceTimersByTimeAsync(55_000)
    expect(engine.fades.at(-1)).toBeCloseTo(0.5, 1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(engine.fades.at(-1)).toBe(0)
    // The gains never had it: in a crossfade both entries keep theirs, under the engine's fade.
    expect(context.calls('setGain')).toEqual([])
    expect(engine.loaded!.gain).toBe(1)
    server.apply({ type: 'endSleepTimer' })
    transport.flush()
    expect(engine.getStatus().state).toBe('paused')
    expect(engine.fades.at(-1)).toBe(1)
  })

  it('keeps fading through a skip, loading the next song at its own gain', async () => {
    const context = setup({ fading: true })
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await context.settle()
    const engine = context.engine as FadingEngine
    context.client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } })
    await context.settle()
    await vi.advanceTimersByTimeAsync(57_500)
    context.client.dispatch({ type: 'next' })
    await context.settle()
    expect(trackOf(context.client.getSnapshot().session.current)).toBe(2)
    expect(context.calls('load').at(-1)).toMatchObject(['load', { gain: 1 }])
    expect(engine.fades.at(-1)).toBeCloseTo(0.25, 1)
  })

  it('pauses itself past the end while offline, where the server’s pause cannot reach it', async () => {
    const { client, transport, engine, settle } = await playingHere()
    client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } })
    await settle()
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(61_000)
    expect(engine.getStatus().state).toBe('playing')
    expect(engine.loaded!.gain).toBe(0)
    await vi.advanceTimersByTimeAsync(1500)
    expect(client.getSnapshot().session.playing).toBe(false)
    expect(engine.getStatus().state).toBe('paused')
    expect(engine.loaded!.gain).toBe(1)
    expect(client.getSnapshot().session.sleepTimer).toBeUndefined()
  })

  it.each(['play', 'next'] as const)(
    'lets a deliberate offline %s resume audibly after a server-set timer expires and supports replacing the timer',
    async action => {
      const context = setup({ fading: false })
      await context.settle()
      context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
      await context.settle()
      context.client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } })
      await context.settle()
      context.transport.disconnect()

      await vi.advanceTimersByTimeAsync(62_500)
      expect(context.client.getSnapshot().session.playing).toBe(false)
      expect(context.client.getSnapshot().session.sleepTimer).toBeUndefined()
      expect(context.engine.getStatus().state).toBe('paused')
      expect(context.engine.loaded!.gain).toBe(1)

      context.client.dispatch({ type: action })
      await context.settle()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(context.client.getSnapshot().session.playing).toBe(true)
      expect(context.client.getSnapshot().session.sleepTimer).toBeUndefined()
      expect(context.engine.getStatus().state).toBe('playing')
      expect(context.engine.loaded!.gain).toBe(1)
      if (action === 'next') expect(trackOf(context.client.getSnapshot().session.current)).toBe(2)

      // Replacing with a new timer offline fades and expires normally.
      context.client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 10_000 } })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(context.client.getSnapshot().session.sleepTimer?.kind).toBe('time')
      expect(context.engine.loaded!.gain).toBeCloseTo(0.5, 1)
      await vi.advanceTimersByTimeAsync(7_500)
      expect(context.client.getSnapshot().session.playing).toBe(false)
      expect(context.engine.getStatus().state).toBe('paused')
      expect(context.engine.loaded!.gain).toBe(1)
      context.client.dispose()
    },
  )

  it('restores engine fade and stays audible on offline resume with a FadingEngine and an offline-queued timer', async () => {
    const context = setup({ fading: true })
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await context.settle()
    const engine = context.engine as FadingEngine
    context.transport.disconnect()

    context.client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 10_000 } })
    await vi.advanceTimersByTimeAsync(11_000)
    expect(engine.fades.at(-1)).toBe(0)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(context.client.getSnapshot().session.playing).toBe(false)
    expect(context.client.getSnapshot().session.sleepTimer).toBeUndefined()
    expect(engine.getStatus().state).toBe('paused')
    expect(engine.fades.at(-1)).toBe(1)

    context.client.dispatch({ type: 'play' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(context.client.getSnapshot().session.playing).toBe(true)
    expect(engine.getStatus().state).toBe('playing')
    expect(engine.fades.at(-1)).toBe(1)

    // Replacing with a track timer offline still stops at end of song.
    context.client.dispatch({ type: 'setSleepTimer', timer: { kind: 'track' } })
    expect(context.client.getSnapshot().session.sleepTimer).toEqual({ kind: 'track' })
    engine.finish()
    await context.settle()
    expect(context.client.getSnapshot().session.playing).toBe(false)
    expect(context.client.getSnapshot().session.sleepTimer).toBeUndefined()
    context.client.dispose()
  })

  it('preserves ordinary manual pause fade before deadline and lets Play resume audibly once past deadline', async () => {
    const { client, transport, engine, settle } = await playingHere()
    client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } })
    await settle()
    transport.disconnect()

    // Pause manually during the fade window before the deadline: fade & timer stay intact.
    await vi.advanceTimersByTimeAsync(55_000)
    expect(engine.loaded!.gain).toBeCloseTo(0.5, 1)
    client.dispatch({ type: 'pause' })
    expect(client.getSnapshot().session.playing).toBe(false)
    expect(client.getSnapshot().session.sleepTimer?.kind).toBe('time')
    expect(engine.loaded!.gain).toBeCloseTo(0.5, 1)

    // Resuming BEFORE the deadline keeps the timer and still fades.
    await vi.advanceTimersByTimeAsync(2_000)
    client.dispatch({ type: 'play' })
    expect(client.getSnapshot().session.playing).toBe(true)
    expect(client.getSnapshot().session.sleepTimer?.kind).toBe('time')
    expect(engine.loaded!.gain).toBeCloseTo(0.3, 1)

    // Pause manually again before deadline, wait PAST deadline, then resume audibly.
    client.dispatch({ type: 'pause' })
    await vi.advanceTimersByTimeAsync(10_000)
    client.dispatch({ type: 'play' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(client.getSnapshot().session.playing).toBe(true)
    expect(client.getSnapshot().session.sleepTimer).toBeUndefined()
    expect(engine.getStatus().state).toBe('playing')
    expect(engine.loaded!.gain).toBe(1)
    client.dispose()
  })

  it.each(['playTracks', 'playQueueEntry', 'transfer'] as const)(
    'starts audibly on offline %s when the timer on another output has expired',
    async action => {
      const { client, server, transport, engine, settle } = setup()
      await settle()
      server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1, playHere: true }, WEB)
      server.apply({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } }, WEB)
      await settle()
      expect(client.getSnapshot().session).toMatchObject({ activeDeviceId: WEB, playing: true })
      transport.disconnect()
      await vi.advanceTimersByTimeAsync(90_000)

      if (action === 'playTracks') client.dispatch({ type: action, tracks: seeds(3), seed: 2, playHere: true })
      else if (action === 'playQueueEntry') client.dispatch({ type: action, entryId: client.getSnapshot().queue.queue[0]!.id, playHere: true })
      else client.dispatch({ type: action, deviceId: PHONE, play: true })
      await settle()
      expect(engine.loaded!.gain).toBe(1)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(client.getSnapshot().session).toMatchObject({ activeDeviceId: PHONE, playing: true })
      expect(client.getSnapshot().session.sleepTimer).toBeUndefined()
      expect(engine.getStatus().state).toBe('playing')
      client.dispose()
    },
  )

  it('keeps the remaining fade when taking over before the deadline offline', async () => {
    const { client, server, transport, engine, settle } = setup()
    await settle()
    server.apply({ type: 'playTracks', tracks: seeds(1), seed: 1, playHere: true }, WEB)
    server.apply({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } }, WEB)
    await settle()
    const timer = client.getSnapshot().session.sleepTimer
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(55_000)
    client.dispatch({ type: 'transfer', deviceId: PHONE, play: true })
    await settle()
    expect(client.getSnapshot().session.sleepTimer).toEqual(timer)
    expect(engine.loaded!.gain).toBeCloseTo(0.5, 1)
    await vi.advanceTimersByTimeAsync(7_500)
    expect(engine.getStatus().state).toBe('paused')
    client.dispose()
  })

  it.each(['saved after expiry', 'remounted after expiry', 'saved before expiry then relaunched past deadline'] as const)(
    'lets deliberate Play resume audibly after an offline relaunch past the timer deadline (%s)',
    async mode => {
      const first = await playingHere(3)
      first.client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } })
      await first.settle()
      first.transport.disconnect()
      const savedBeforeExpiry = mode === 'saved before expiry then relaunched past deadline'
      if (!savedBeforeExpiry) {
        await vi.advanceTimersByTimeAsync(62_500)
        expect(first.client.getSnapshot().session.playing).toBe(false)
      } else {
        await vi.advanceTimersByTimeAsync(30_000)
      }
      const restore = JSON.parse(JSON.stringify(first.client.save())) as SavedSession
      first.client.dispose()

      if (savedBeforeExpiry) await vi.advanceTimersByTimeAsync(40_000)
      const second = setup({ server: first.server, restore, connect: false })
      await second.settle()
      if (mode === 'remounted after expiry') {
        // The saved server clock is five seconds ahead of the offline local clock.
        second.client.dispose()
        second.client.start()
        await second.settle()
        expect(second.client.getSnapshot().session.sleepTimer).toBeUndefined()
      }
      second.client.dispatch({ type: 'play' })
      await second.settle()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(second.client.getSnapshot().session.playing).toBe(true)
      expect(second.client.getSnapshot().session.sleepTimer).toBeUndefined()
      expect(second.engine.getStatus().state).toBe('playing')
      expect(second.engine.loaded!.gain).toBe(1)
      second.client.dispose()
    },
  )

  it.each(['new web timer', 'web takeover'] as const)(
    'preserves server authority on reconnect after offline expiry and resume (%s)',
    async mode => {
      const { client, server, transport, engine, settle } = await playingHere()
      client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } })
      await settle()
      transport.disconnect()

      await vi.advanceTimersByTimeAsync(62_500)
      expect(client.getSnapshot().session.playing).toBe(false)
      client.dispatch({ type: 'play' })
      await vi.advanceTimersByTimeAsync(3_000)
      expect(engine.getStatus().state).toBe('playing')
      expect(engine.loaded!.gain).toBe(1)
      // No synthetic setSleepTimer(null) is queued.
      expect(client.save().pending.some(item => item.command.type === 'setSleepTimer')).toBe(false)

      if (mode === 'new web timer') {
        server.apply({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 30 * 60_000 } }, WEB)
      } else {
        server.apply({ type: 'transfer', deviceId: WEB, play: true }, WEB)
        server.apply({ type: 'setSleepTimer', timer: { kind: 'queue' } }, WEB)
      }
      const expectedTimer = server.session.sleepTimer

      transport.connect()
      await settle()
      expect(server.session.sleepTimer).toEqual(expectedTimer)
      if (mode === 'new web timer') {
        expect(server.session.playing).toBe(true)
        expect(engine.getStatus().state).toBe('playing')
        expect(engine.loaded!.gain).toBe(1)
      } else {
        expect(server.session.activeDeviceId).toBe(WEB)
        expect(server.session.playing).toBe(true)
        expect(engine.getStatus().state).toBe('idle')
      }
      client.dispose()
    },
  )
})

describe('SessionClient crossfade', () => {
  const album = track(700)
  const fromAlbum = (...ns: number[]): QueueSeed[] => ns.map(n => ({ trackId: track(n), albumId: album, durationMs: 200_000 }))
  const albumContext = { type: 'album' as const, id: album, title: 'An album' }

  async function preloaded(command: SessionCommand, then: SessionCommand[] = []) {
    const context = setup()
    await context.settle()
    context.client.dispatch(command)
    for (const next of then) context.client.dispatch(next)
    await context.settle()
    return context.engine.preloaded as (FakeEngine['preloaded'] & { continuesAlbum?: boolean }) | null
  }

  it('marks the next song of the album it plays in order, which is never crossfaded into', async () => {
    const preload = await preloaded({ type: 'playTracks', tracks: fromAlbum(1, 2, 3), seed: 1, context: albumContext })
    expect(preload).toMatchObject({ continuesAlbum: true })
  })

  it('crossfades anything else: another context, shuffle, a song slotted in with Play next', async () => {
    expect(await preloaded({ type: 'playTracks', tracks: fromAlbum(1, 2, 3), seed: 1, context: { type: 'playlist', id: 'p', title: 'P' } }))
      .toMatchObject({ continuesAlbum: false })
    expect(await preloaded({ type: 'playTracks', tracks: fromAlbum(1, 2, 3), seed: 1, shuffle: true, context: albumContext }))
      .toMatchObject({ continuesAlbum: false })
    expect(await preloaded({ type: 'playTracks', tracks: fromAlbum(1, 2, 3), seed: 1, context: albumContext }, [
      { type: 'enqueue', tracks: fromAlbum(3), placement: 'next' },
    ])).toMatchObject({ continuesAlbum: false })
  })
})

describe('SessionClient playback reliability', () => {
  it('defers a 404 on an optimistic playTracks until the server acks, allowing on-demand preparing', async () => {
    const onLoadError = vi.fn()
    const { server, client, transport, resolvePlayback, settle } = setup({ onLoadError })
    await settle()
    resolvePlayback.mockRejectedValue(new ApiError(404, 'not_available', 'not available'))

    // Dispatch playTracks optimistically marked ready (stale client cache) before server responds.
    client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1 })
    await Promise.resolve()
    await Promise.resolve()
    expect(resolvePlayback).toHaveBeenCalledTimes(1)
    // Must not abort playback yet because the command is still unacknowledged.
    expect(onLoadError).not.toHaveBeenCalled()

    // Now the server handles it and transitions the track to preparing (on-demand acquisition).
    transport.flushToServer()
    server.replaceSession({
      ...server.session,
      current: { ...server.session.current!, state: 'preparing' },
    })
    transport.flush()
    await Promise.resolve()
    expect(client.getSnapshot().session.current?.state).toBe('preparing')
    expect(onLoadError).not.toHaveBeenCalled()
  })

  it('keeps deferring a 404 on an optimistic playTracks after ack arrives before session:state', async () => {
    const onLoadError = vi.fn()
    const { client, transport, resolvePlayback, settle } = setup({ onLoadError })
    await settle()

    // Hold resolvePlayback until after the server acks the command (but before session:state is delivered).
    let rejectPlayback!: (error: Error) => void
    resolvePlayback.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPlayback = reject }))

    client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1 })
    expect(resolvePlayback).toHaveBeenCalledTimes(1)

    // Hold pushed state/queue events while letting the command ack reach the client first.
    const held: (() => void)[] = []
    const realPush = transport.push.bind(transport)
    transport.push = ((event: Parameters<typeof transport.push>[0], payload: Parameters<typeof transport.push>[1]) => {
      if (event === 'session:state' || event === 'session:queue' || event === 'session:queueOps') {
        if (event === 'session:state') {
          const update = payload as { version: number; state: ReturnType<typeof splitSession>['state'] }
          const adjusted = { ...update, state: { ...update.state, current: { ...update.state.current!, state: 'preparing' as const } } }
          held.push(() => realPush(event, adjusted))
          return
        }
        held.push(() => realPush(event, payload as never))
        return
      }
      realPush(event, payload as never)
    }) as typeof transport.push

    transport.flush()
    // Now the optimistic GET /tracks/:id/playback returns 404 before session:state arrives.
    rejectPlayback(new ApiError(404, 'not_available', 'not available'))
    await Promise.resolve()
    await Promise.resolve()
    // Must still defer instead of aborting playback as a real refusal.
    expect(onLoadError).not.toHaveBeenCalled()

    // Deliver the held session:state (`preparing`): entry transitions cleanly with no error.
    for (const deliver of held) deliver()
    transport.flush()
    await Promise.resolve()
    expect(client.getSnapshot().session.current?.state).toBe('preparing')
    expect(onLoadError).not.toHaveBeenCalled()
  })

  it('reloads when the server substitutes a different trackId for the same entryId', async () => {
    const { server, client, transport, calls, settle } = setup()
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1 })
    await settle()
    const entryId = client.getSnapshot().session.current!.id
    expect(calls('load')).toHaveLength(1)

    // Server replaces trackId while keeping the same entryId (e.g. trustSeeds clean substitution).
    server.replaceSession({
      ...server.session,
      current: { ...server.session.current!, trackId: track(2) },
    })
    transport.flush()
    await Promise.resolve()
    await Promise.resolve()

    expect(calls('load')).toHaveLength(2)
    expect(calls('load')[1]![1]).toMatchObject({ entryId, url: expect.stringContaining(track(2)) })
  })

  it('starts a paused song while the seek back to its beginning is buffering', async () => {
    const { server, client, transport, engine, calls, settle } = setup()
    await settle()
    server.apply({ type: 'playTracks', tracks: seeds(1), seed: 1 }, PHONE)
    server.apply({ type: 'seek', positionMs: 13_000 }, PHONE)
    server.apply({ type: 'pause' }, PHONE)
    await settle()
    transport.disconnect()
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 13_000 })
    const plays = calls('play').length

    // Tapping the current song seeks and then resumes. Media3 buffers the seek
    // even with playWhenReady false, so it needs an explicit play.
    client.dispatch({ type: 'seek', positionMs: 0 })
    engine.buffer()
    client.dispatch({ type: 'play' })
    expect(calls('play')).toHaveLength(plays + 1)
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 0 })

    // A normal underrun during playback needs no extra play command.
    engine.buffer()
    client.dispatch({ type: 'setRepeat', value: 'one' })
    expect(calls('play')).toHaveLength(plays + 1)
  })

  it('calls engine.play() when play arrives while the engine is still loading paused', async () => {
    const { server, client, engine, calls, settle } = setup()
    await settle()
    // Start a paused session on the server and hold the engine in `loading` while paused.
    engine.holdLoads = true
    server.apply({ type: 'playTracks', tracks: seeds(1), seed: 1 }, PHONE)
    server.apply({ type: 'pause' }, PHONE)
    await settle()
    expect(client.getSnapshot().session.playing).toBe(false)
    expect(engine.getStatus().state).toBe('loading')
    const playsBefore = calls('play').length

    client.dispatch({ type: 'play' })
    expect(calls('play')).toHaveLength(playsBefore + 1)
  })

  it('invokes onEntryReady and clears cached descriptors before loading a track that became ready', async () => {
    const events: string[] = []
    const onEntryReady = vi.fn((trackIds: readonly string[]) => { events.push(`ready:${trackIds.join(',')}`) })
    const { server, client, resolvePlayback, calls, settle } = setup({ onEntryReady })
    resolvePlayback.mockImplementation(async (entry) => {
      events.push(`resolve:${entry.trackId}`)
      return descriptor(entry)
    })
    await settle()

    // Track 1 plays once (populating the descriptor cache), then transitions to preparing (format switch) and back to ready.
    client.dispatch({ type: 'playTracks', tracks: [{ trackId: track(1), albumId: track(500), durationMs: 200_000 }], seed: 1 })
    await settle()
    expect(resolvePlayback).toHaveBeenCalledTimes(1)
    events.length = 0

    server.apply({ type: 'setEntryState', trackId: track(1), state: 'preparing' })
    await settle()
    server.apply({ type: 'setEntryState', trackId: track(1), state: 'ready' })
    await settle()

    expect(onEntryReady).toHaveBeenCalledWith([track(1)])
    expect(events).toEqual([`ready:${track(1)}`, `resolve:${track(1)}`])
    expect(calls('load')).toHaveLength(2)
  })

  it('reloads the active playing entry in place when forgetPlayback asks for reloadCurrent on a matching album', async () => {
    const albumA = track(501)
    const albumB = track(502)
    const { client, resolvePlayback, calls, settle } = setup()
    await settle()
    client.dispatch({ type: 'playTracks', tracks: [{ trackId: track(1), albumId: albumA, durationMs: 200_000 }], seed: 1 })
    await settle()
    expect(calls('load')).toHaveLength(1)
    expect(resolvePlayback).toHaveBeenCalledTimes(1)

    // Forgetting another album does not reload the current song.
    client.forgetPlayback(undefined, { reloadCurrent: true, albumId: albumB })
    await settle()
    expect(calls('load')).toHaveLength(1)

    // Forgetting the playing album reloads the current song at its current playhead.
    await vi.advanceTimersByTimeAsync(5000)
    client.forgetPlayback(undefined, { reloadCurrent: true, albumId: albumA })
    await settle()
    expect(resolvePlayback).toHaveBeenCalledTimes(2)
    expect(calls('load')).toHaveLength(2)
    expect(calls('load')[1]![1]).toMatchObject({ startMs: 5000, autoplay: true })
  })

  it('starts a delayed on-demand track at 0 even when resolving playback takes 25 seconds', async () => {
    const { server, transport, client, resolvePlayback, calls, settle } = setup()
    let resolveDescriptor!: (value: PlaybackDescriptor) => void
    resolvePlayback.mockImplementation(() => new Promise(resolve => { resolveDescriptor = resolve }))
    await settle()

    client.dispatch({ type: 'playTracks', tracks: [{ ...seeds(1)[0]!, state: 'preparing' }], seed: 1 })
    await settle()
    const entry = client.getSnapshot().session.current!
    expect(entry.state).toBe('preparing')

    server.apply({ type: 'setEntryState', trackId: track(1), state: 'ready' })
    transport.flush()
    await Promise.resolve()
    expect(resolvePlayback).toHaveBeenCalledTimes(1)

    // Resolving playback stalls the session clock at 0 rather than ticking through silence.
    await vi.advanceTimersByTimeAsync(500)
    transport.flush()
    expect(server.reports.at(-1)).toMatchObject({ entryId: entry.id, status: 'buffering', positionMs: 0 })
    server.apply({ type: 'syncPosition', entryId: entry.id, positionMs: 0, stalled: true })
    transport.flush()

    await vi.advanceTimersByTimeAsync(24_500)
    expect(client.getPositionMs()).toBe(0)

    resolveDescriptor(descriptor(entry))
    await settle()
    expect(calls('load').at(-1)![1]).toMatchObject({ entryId: entry.id, startMs: 0, autoplay: true })
  })

  it('still respects a seek made while playback resolution is taking a long time', async () => {
    const { client, resolvePlayback, calls, settle } = setup()
    let resolveDescriptor!: (value: PlaybackDescriptor) => void
    resolvePlayback.mockImplementation(() => new Promise(resolve => { resolveDescriptor = resolve }))
    await settle()

    client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1 })
    await Promise.resolve()
    const entry = client.getSnapshot().session.current!

    await vi.advanceTimersByTimeAsync(5_000)
    client.dispatch({ type: 'seek', positionMs: 42_000 })
    resolveDescriptor(descriptor(entry))
    await settle()
    expect(calls('load').at(-1)![1]).toMatchObject({ entryId: entry.id, startMs: 42_000 })
  })

  it('does not advance the start position when an online playback resolve times out and retries', async () => {
    const { server, transport, client, resolvePlayback, calls, settle } = setup()
    let attempt = 0
    resolvePlayback.mockImplementation(async entry => {
      attempt += 1
      if (attempt === 1) {
        await new Promise(resolve => setTimeout(resolve, 15_000))
        throw new ApiError(0, 'network_error', 'Request timed out')
      }
      return descriptor(entry)
    })
    await settle()

    client.dispatch({ type: 'playTracks', tracks: [{ ...seeds(1)[0]!, state: 'preparing' }], seed: 1 })
    await settle()
    const entry = client.getSnapshot().session.current!
    server.apply({ type: 'setEntryState', trackId: track(1), state: 'ready' })
    transport.flush()

    // First attempt stalls and fails after 15 seconds; the buffering report must hold at 0.
    await vi.advanceTimersByTimeAsync(15_000)
    transport.flush()
    const buffering = server.reports.find(report => report.entryId === entry.id && report.status === 'buffering')
    expect(buffering).toMatchObject({ entryId: entry.id, status: 'buffering', positionMs: 0 })
    // Simulate the server applying the buffering report.
    server.apply({ type: 'syncPosition', entryId: entry.id, positionMs: buffering!.positionMs, stalled: true })
    transport.flush()

    await vi.advanceTimersByTimeAsync(3_000)
    await settle()
    expect(calls('load').at(-1)![1]).toMatchObject({ entryId: entry.id, startMs: 0, autoplay: true })
  })

  it('starts a preparing entry that becomes ready at 0 despite positive client clock skew', async () => {
    const { server, transport, client, calls, settle } = setup()
    await settle()
    client.dispatch({ type: 'playTracks', tracks: [{ ...seeds(1)[0]!, state: 'preparing' }], seed: 1 })
    await settle()

    // Server stamps anchorAt 5 seconds behind what the client thinks serverNow() is.
    server.apply({ type: 'setEntryState', trackId: track(1), state: 'ready' }, undefined, undefined, server, server.now() - 5_000)
    transport.flush()
    await settle()
    expect(calls('load').at(-1)![1]).toMatchObject({ startMs: 0, autoplay: true })
  })

  it('clamps report timestamps to session.anchorAt so negative clock skew does not drop buffering reports', async () => {
    const { server, transport, client, engine, settle } = setup()
    engine.holdLoads = true
    await settle()
    client.dispatch({ type: 'playTracks', tracks: [{ ...seeds(1)[0]!, state: 'preparing' }], seed: 1 })
    await settle()
    const entry = client.getSnapshot().session.current!

    // Server anchorAt is 500ms ahead of the client's estimated serverNow().
    const aheadAnchor = server.now() + 500
    server.apply({ type: 'setEntryState', trackId: track(1), state: 'ready' }, undefined, undefined, server, aheadAnchor)
    transport.flush()
    await settle()

    const report = server.reports.find(item => item.entryId === entry.id && item.status === 'buffering')
    expect(report).toBeDefined()
    expect(report!.at).toBeGreaterThanOrEqual(aheadAnchor)
  })

  it('does not seek a loading or buffering engine to restartClock on reconnect, and reports its real state immediately', async () => {
    const { server, transport, client, engine, calls, settle } = setup()
    engine.holdLoads = true
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1 })
    await settle()
    const entry = client.getSnapshot().session.current!
    expect(engine.getStatus()).toMatchObject({ entryId: entry.id, state: 'loading', positionMs: 0 })

    // Disconnect while still loading at 0; server guesses the clock ran on for 15s (restartClock).
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(15_000)
    server.apply({ type: 'syncPosition', entryId: entry.id, positionMs: 15_000, stalled: false })
    const reportsBefore = server.reports.length
    const seeksBefore = calls('seek').length

    transport.connect()
    await settle()

    // Engine was not sought to the server's 15s guess, and immediately re-reported buffering at 0.
    expect(calls('seek')).toHaveLength(seeksBefore)
    expect(engine.getStatus()).toMatchObject({ entryId: entry.id, state: 'loading', positionMs: 0 })
    expect(server.reports.slice(reportsBefore)).toContainEqual(expect.objectContaining({ entryId: entry.id, status: 'buffering', positionMs: 0 }))

    // A genuine remote seek during disconnect still seeks the engine.
    transport.disconnect()
    server.apply({ type: 'seek', positionMs: 90_000 }, WEB)
    transport.connect()
    await settle()
    expect(calls('seek').at(-1)).toEqual(['seek', 90_000])
  })

  it('holds getPositionMs at the engine target while loading instead of advancing through silence', async () => {
    const { client, engine, settle } = setup()
    engine.holdLoads = true
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1 })
    await settle()
    expect(engine.getStatus()).toMatchObject({ state: 'loading', positionMs: 0 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(client.getPositionMs()).toBe(0)
  })

  it('re-applies engine gain on gapless transition when volume changed after preload', async () => {
    const { client, engine, calls, settle } = setup()
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await settle()
    expect(engine.preloaded).toMatchObject({ gain: 1 })

    // Lower volume while track 1 is playing and track 2 is already preloaded at gain 1.
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.5 })
    await settle()
    const gainCallsBeforeEnd = calls('setGain').length

    // Engine moves gaplessly into track 2 (whose preload still carried gain 1).
    engine.finish()
    await settle()
    expect(calls('setGain').length).toBeGreaterThan(gainCallsBeforeEnd)
    expect(calls('setGain').at(-1)).toEqual(['setGain', 0.5])
  })
})

describe('SessionClient hosting a shared remote', () => {
  it('never starts or presents the retired streaming room on an older server', async () => {
    const server = new FakeServer()
    server.supportsGuestRemotes = false
    const legacy = { id: track(3), hostUserId: track(4), members: [], startedAt: 1, role: 'member' }
    server.session = { ...server.session, jam: legacy }
    const { client, settle } = setup({ server })
    await settle()
    expect(client.getSnapshot().canJam).toBe(false)
    expect(client.getSnapshot().session.jam).toBeUndefined()
    expect(await client.jam({ action: 'start' })).toEqual({ ok: false, error: 'unsupported' })
    server.apply({ type: 'setAutoplay', value: false })
    await settle()
    expect(client.getSnapshot().session.jam).toBeUndefined()
  })

  it('uses the live host session for library permissions and keeps them out of playback commands and offline saves', async () => {
    const server = new FakeServer()
    const jam = { id: track(3), hostUserId: track(4), members: [{ userId: track(4), name: 'Host', joinedAt: 1 }], startedAt: 1 }
    server.session = { ...server.session, jam }
    const { client, transport, settle } = setup({ server })
    await settle()
    const request = vi.spyOn(transport, 'request')
    const viewOnly = { action: 'setLibraryEdits', allowed: false } as const
    expect(await client.jam(viewOnly)).toEqual({ ok: false, error: 'unsupported' })
    expect(request).not.toHaveBeenCalled()

    server.replaceSession({ ...server.session, jam: { ...jam, allowLibraryEdits: true } })
    await settle()
    const updated = { ...jam, allowLibraryEdits: false }
    request.mockImplementationOnce((_event, _payload, _timeout, reply) => reply(null, { ok: true, jam: updated }))
    expect(await client.jam(viewOnly)).toEqual({ ok: true, jam: updated })
    expect(request).toHaveBeenCalledWith('session:jam', viewOnly, expect.any(Number), expect.any(Function))
    expect(client.getSnapshot().session.jam?.allowLibraryEdits).toBe(true)
    server.replaceSession({ ...server.session, jam: updated })
    await settle()
    expect(client.getSnapshot().session.jam?.allowLibraryEdits).toBe(false)
    expect(client.save().state.jam).toBeUndefined()
    expect(server.commands).toEqual([])
  })

  it('keeps playback controls local to the output and leaves ephemeral guests out of offline saves', async () => {
    const server = new FakeServer()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, PHONE)
    const jam = { id: track(3), hostUserId: track(4), members: [{ userId: track(4), name: 'Host', joinedAt: 1 }], startedAt: 1 }
    server.session = { ...server.session, jam }
    const { client, settle } = setup({ server })
    await settle()
    expect(client.getSnapshot()).toMatchObject({ session: { jam }, canSetSleepTimer: true, canUndo: true, isActiveDevice: true })
    expect(client.save().state.jam).toBeUndefined()
    expect(client.dispatch({ type: 'next' })).not.toBeNull()
    await settle()
    expect(server.session.current?.trackId).toBe(track(2))
  })
})

describe('SessionClient command settlement notifications', () => {
  it('notifies onCommandSettled and clears hasUnackedCommands even when the ack leaves the visible snapshot unchanged', async () => {
    const server = new FakeServer()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, PHONE)
    server.apply({ type: 'pause' }, PHONE)
    const { client, settle } = setup({ server })
    await settle()
    expect(client.hasUnackedCommands()).toBe(false)

    const snapshotListener = vi.fn()
    const commandListener = vi.fn()
    client.subscribe(snapshotListener)
    client.onCommandSettled(commandListener)

    // Pausing an already paused session is a no-op on the visible snapshot, so `subscribe`
    // stays quiet while `onCommandSettled` still fires once the server acknowledges it.
    expect(client.dispatch({ type: 'pause' })).not.toBeNull()
    expect(client.hasUnackedCommands()).toBe(true)
    await settle()
    expect(client.hasUnackedCommands()).toBe(false)
    expect(commandListener).toHaveBeenCalled()
    expect(snapshotListener).not.toHaveBeenCalled()
  })

  it('matches a full rebase identically across a burst of offline commands and device presence updates', async () => {
    const server = new FakeServer()
    server.apply({ type: 'playTracks', tracks: seeds(...Array.from({ length: 40 }, (_, i) => i + 1)), seed: 7 }, PHONE)
    const { client, transport, settle } = setup({ server })
    await settle()
    transport.disconnect()

    for (let i = 0; i < 20; i += 1) {
      const q = client.getSnapshot().queue.queue
      client.dispatch({ type: 'removeFromQueue', entryId: q[Math.floor(q.length / 2)]!.id })
    }
    client.dispatch({ type: 'enqueue', tracks: seeds(101, 102), placement: 'next' })
    const moved = client.getSnapshot().queue.queue[5]!
    client.dispatch({ type: 'moveInQueue', entryId: moved.id, toIndex: 0 })
    client.dispatch({ type: 'setRepeat', value: 'all' })
    client.dispatch({ type: 'next' })

    // Pause so restore() does not inject an extra restore-pause, then compare incremental local state against a full rebase.
    client.dispatch({ type: 'pause' })
    const saved = client.save()
    const rebuilt = new SessionClient({
      transport: new FakeTransport(server),
      device: { id: PHONE, name: 'Phone', kind: 'ios' },
      restore: saved,
      now: () => saved.savedAt,
    })
    expect(client.getSnapshot().session).toEqual(rebuilt.getSnapshot().session)
    expect(client.getSnapshot().queue).toEqual(rebuilt.getSnapshot().queue)
    rebuilt.dispose()
  })
})

describe('SessionClient per-request command tracking', () => {
  it('composes with onCollectionPlay and notifies both on ack and on rejection', async () => {
    const confirmations: boolean[] = []
    const { client, server, settle } = setup({ onCollectionPlay: () => ok => confirmations.push(ok) })
    await settle()

    const accepted = client.trackCommands()
    const commandNotified = vi.fn()
    const stopNotified = client.onCommandSettled(commandNotified)
    accepted.capture(() => {
      client.dispatch({
        type: 'playTracks',
        tracks: seeds(1),
        seed: 1,
        context: { type: 'album', id: track(10), title: 'Album' },
      })
    })
    expect(accepted.count).toBe(1)
    expect(accepted.status()).toBe('pending')
    await settle()
    expect(accepted.status()).toBe('acked')
    expect(commandNotified).toHaveBeenCalledOnce()
    expect(confirmations).toEqual([true])
    stopNotified()
    accepted.dispose()

    server.rejecting = true
    const rejected = client.trackCommands()
    const rejectedSnapshots: (string | null)[] = []
    const stopRejected = client.onCommandSettled(() => rejectedSnapshots.push(client.getSnapshot().session.current?.trackId ?? null))
    rejected.capture(() => {
      client.dispatch({
        type: 'playTracks',
        tracks: seeds(2),
        seed: 2,
        context: { type: 'album', id: track(11), title: 'Album 2' },
      })
    })
    expect(rejected.status()).toBe('pending')
    await settle()
    expect(rejected.status()).toBe('failed')
    expect(confirmations).toEqual([true, false])
    // onCommandSettled runs after rollback recompute.
    expect(rejectedSnapshots).toEqual([track(1)])
    stopRejected()
    rejected.dispose()
  })

  it('records synchronous ack and synchronous rejection before subscribe()', () => {
    const local = new LocalSessionTransport()
    const client = new SessionClient({ transport: local, device: { id: PHONE, name: 'Phone', kind: 'ios' } })
    client.start()

    const accepted = client.trackCommands()
    accepted.capture(() => {
      client.dispatch({ type: 'setRepeat', value: 'all' })
    })
    expect(accepted.count).toBe(1)
    expect(accepted.status()).toBe('acked')

    const noop = client.trackCommands()
    noop.capture(() => {
      client.dispatch({ type: 'setRepeat', value: 'all' })
    })
    expect(noop.count).toBe(1)
    expect(noop.status()).toBe('acked')

    const rejected = client.trackCommands()
    rejected.capture(() => {
      client.dispatch({ type: 'undo', commandId: 'missing' })
    })
    expect(rejected.count).toBe(1)
    expect(rejected.status()).toBe('failed')

    client.dispose()
  })

  it('tracks multiple dispatches in one intent and fails if any command is rejected or times out', async () => {
    const { client, server, settle } = setup()
    await settle()

    const both = client.trackCommands()
    both.capture(() => {
      client.dispatch({ type: 'playTracks', tracks: seeds(1), seed: 1, playHere: true })
    })
    both.capture(() => {
      client.dispatch({ type: 'setRepeat', value: 'one' })
    })
    expect(both.count).toBe(2)
    expect(both.status()).toBe('pending')
    await settle()
    expect(both.status()).toBe('acked')
    both.dispose()

    // First command succeeds, second command times out while online.
    const timedOut = client.trackCommands()
    timedOut.capture(() => {
      client.dispatch({ type: 'playTracks', tracks: seeds(2), seed: 2, playHere: true })
    })
    await settle()
    expect(timedOut.status()).toBe('acked')
    timedOut.capture(() => {
      client.dispatch({ type: 'setRepeat', value: 'all' })
    })
    expect(timedOut.status()).toBe('pending')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(timedOut.status()).toBe('failed')
    timedOut.dispose()

    // Rejection of first command keeps tracker failed even if second command succeeds.
    const partialReject = client.trackCommands()
    server.rejecting = true
    partialReject.capture(() => {
      client.dispatch({ type: 'enqueue', tracks: seeds(3), placement: 'next' })
    })
    await settle()
    expect(partialReject.status()).toBe('failed')
    server.rejecting = false
    partialReject.capture(() => {
      client.dispatch({ type: 'setRepeat', value: 'off' })
    })
    await settle()
    expect(partialReject.status()).toBe('failed')
    partialReject.dispose()
  })

  it('isolates unrelated concurrent commands, re-entrant dispatches, and survives reconnect resends', async () => {
    const { client, server, transport, settle } = setup()
    await settle()

    // An unrelated command rejected after our tracked command succeeds does not poison it,
    // and a synchronous re-entrant dispatch from a subscriber is not captured by the outer tracker.
    const isolated = client.trackCommands()
    let triggeredReentrant = false
    const stopSub = client.subscribe(() => {
      if (triggeredReentrant) return
      triggeredReentrant = true
      client.dispatch({ type: 'enqueue', tracks: seeds(9), placement: 'next' })
    })
    isolated.capture(() => {
      client.dispatch({ type: 'setRepeat', value: 'one' })
    })
    stopSub()
    expect(isolated.count).toBe(1)
    await settle()
    expect(isolated.status()).toBe('acked')
    server.rejecting = true
    client.dispatch({ type: 'enqueue', tracks: seeds(8), placement: 'next' })
    await settle()
    expect(isolated.status()).toBe('acked')
    isolated.dispose()

    // Reconnect resend: disconnect before ack, reconnect, resend succeeds.
    server.rejecting = false
    transport.disconnect()
    const resent = client.trackCommands()
    resent.capture(() => {
      client.dispatch({ type: 'enqueue', tracks: seeds(4), placement: 'next' })
    })
    expect(resent.status()).toBe('pending')
    transport.connect()
    await settle()
    expect(resent.status()).toBe('acked')
    resent.dispose()

    // Reconnect resend where server rejects the resent command -> failed.
    transport.disconnect()
    const resentRejected = client.trackCommands()
    resentRejected.capture(() => {
      client.dispatch({ type: 'enqueue', tracks: seeds(7), placement: 'next' })
    })
    expect(resentRejected.status()).toBe('pending')
    server.rejecting = true
    transport.connect()
    await settle()
    expect(resentRejected.status()).toBe('failed')
    resentRejected.dispose()

    // Reconnect where another device took over later discards pending playback commands.
    server.rejecting = false
    transport.disconnect()
    const takeover = client.trackCommands()
    takeover.capture(() => {
      client.dispatch({ type: 'playTracks', tracks: seeds(5), seed: 5, playHere: true })
    })
    expect(takeover.status()).toBe('pending')
    vi.advanceTimersByTime(1000)
    server.apply({ type: 'playTracks', tracks: seeds(6), seed: 6, playHere: true }, WEB)
    transport.connect()
    await settle()
    expect(takeover.status()).toBe('failed')
    takeover.dispose()
  })

  it('fails pending tracked commands on dispose and marks local dispatch refusals as failed (including multi-command)', async () => {
    const { client, transport, settle } = setup()
    await settle()

    // Detach so transferring to another device is refused locally by outOfSession().
    const detach = client.detach()
    await settle()
    expect(await detach).toEqual({ ok: true })

    // Single-command local dispatch refusal.
    const singleRefused = client.trackCommands()
    singleRefused.capture(() => {
      expect(client.dispatch({ type: 'transfer', deviceId: WEB })).toBeNull()
    })
    expect(singleRefused.count).toBe(0)
    expect(singleRefused.status()).toBe('failed')
    singleRefused.dispose()

    // Multi-command intent where first succeeds and second is locally refused must stay failed.
    const multiRefused = client.trackCommands()
    multiRefused.capture(() => {
      expect(client.dispatch({ type: 'setRepeat', value: 'all' })).not.toBeNull()
      expect(client.dispatch({ type: 'transfer', deviceId: WEB })).toBeNull()
    })
    await settle()
    expect(multiRefused.status()).toBe('failed')
    multiRefused.dispose()

    transport.disconnect()
    const tracker = client.trackCommands()
    const notified = vi.fn()
    const stop = client.onCommandSettled(notified)
    tracker.capture(() => {
      client.dispatch({ type: 'enqueue', tracks: seeds(1), placement: 'next' })
    })
    expect(tracker.status()).toBe('pending')
    expect(client.isDisposed()).toBe(false)

    client.dispose()
    expect(client.isDisposed()).toBe(true)
    expect(tracker.status()).toBe('failed')
    expect(notified).toHaveBeenCalledOnce()
    stop()
    expect(client.dispatch({ type: 'pause' })).toBeNull()
    tracker.dispose()
  })

  async function playingHere() {
    const context = setup()
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await context.settle()
    return context
  }

  it('shows the offline session without a discarded Next to command listeners on disposal', async () => {
    const { client } = await playingHere()
    client.dispatch({ type: 'next' })
    expect(client.getSnapshot().session.current?.trackId).toBe(track(2))
    const listener = vi.fn(() => {
      const { connection, session } = client.getSnapshot()
      return { connection, trackId: session.current?.trackId, pending: client.hasUnackedCommands() }
    })
    const stop = client.onCommandSettled(listener)
    client.dispose()
    stop()
    expect(listener).toHaveReturnedWith({ connection: 'offline', trackId: track(1), pending: false })
  })

  it('does not repeat a failed Next across restarts even if the server applied it before disposal', async () => {
    const { client, transport, server, engine, settle } = await playingHere()
    const tracker = client.trackCommands()
    tracker.capture(() => client.dispatch({ type: 'next' }))
    transport.flushToServer()
    expect(server.session.current?.trackId).toBe(track(2))
    const sent = server.commands.length

    client.dispose()
    expect(tracker.status()).toBe('failed')
    expect(client.hasUnackedCommands()).toBe(false)
    client.start()
    await settle()
    expect(tracker.status()).toBe('failed')
    expect(server.commands).toHaveLength(sent)
    expect(client.getSnapshot().session.current?.trackId).toBe(track(2))
    expect(engine.getStatus()).toMatchObject({ entryId: server.session.current!.id, state: 'playing' })
    tracker.dispose()
  })

  it('keeps saved offline commands across remounts but drops commands failed by the disposing instance', async () => {
    const first = await playingHere()
    const { server } = first
    first.transport.disconnect()
    first.client.dispatch({ type: 'enqueue', tracks: seeds(4), placement: 'next' })
    first.client.dispatch({ type: 'setRepeat', value: 'all' })
    const saved = JSON.parse(JSON.stringify(first.client.save())) as SavedSession
    first.client.dispose()

    const { client, engine, settle, transport } = setup({ server, connect: false, restore: saved })
    await settle()
    const pending = client.save().pending
    client.dispose()
    client.start()
    await settle()
    expect(client.save().pending).toEqual(pending)
    expect(engine.getStatus().state).toBe('paused')
    expect(client.getSnapshot().session.current?.trackId).toBe(track(1))
    const tracker = client.trackCommands()
    tracker.capture(() => client.dispatch({ type: 'setShuffle', value: true, seed: 9 }))
    client.dispose()
    expect(tracker.status()).toBe('failed')
    client.start()
    await settle()
    expect(client.getSnapshot().session).toMatchObject({ playing: false, shuffle: false, repeat: 'all' })
    expect(client.getSnapshot().queue.manual.map(entry => entry.trackId)).toEqual([track(4)])
    transport.connect()
    await settle()
    expect(server.session).toMatchObject({ playing: false, shuffle: false, repeat: 'all' })
    expect(server.session.manual.map(entry => entry.trackId)).toEqual([track(4)])
    expect(client.save().pending).toEqual([])
    tracker.dispose()
  })

  it.each(['play', 'reconnect'])('keeps disconnected restarts paused until %s', async action => {
    const { client, transport, server, engine, settle, calls } = await playingHere()
    await vi.advanceTimersByTimeAsync(1000)
    client.dispose()
    transport.disconnect()
    const loads = calls('load').length
    client.start()
    await settle()
    expect(client.getSnapshot()).toMatchObject({ connection: 'offline', session: { playing: false } })
    const position = client.getPositionMs()
    const tracker = client.trackCommands()
    tracker.capture(() => client.dispatch({ type: 'setRepeat', value: 'all' }))
    await vi.advanceTimersByTimeAsync(25_000)
    expect(tracker.status()).toBe('pending')
    expect(client.getPositionMs()).toBe(position)
    expect(calls('load')).toHaveLength(loads)
    expect(engine.getStatus().state).toBe('idle')
    expect(server.commands.some(entry => entry.command.type === 'setRepeat')).toBe(false)
    client.dispatch({ type: 'seek', positionMs: 2400 })
    await settle()
    expect(engine.getStatus().state).not.toBe('playing')
    expect(client.getSnapshot().session.playing).toBe(false)

    if (action === 'play') {
      client.dispatch({ type: 'play' })
      await settle()
      expect(engine.getStatus().state).toBe('playing')
    } else {
      server.apply({ type: 'pause' }, WEB)
      transport.connect()
      await settle()
      expect(tracker.status()).toBe('acked')
      expect(server.session).toMatchObject({ repeat: 'all', playing: false })
      expect(engine.getStatus().state).not.toBe('playing')
    }
    tracker.dispose()
  })

  it.each(['same song', 'takeover', 'expired session', 'changed song'])('settles an offline Pause against the right session (%s)', async scenario => {
    const { client, transport, server, settle } = await playingHere()
    if (scenario === 'expired session') {
      const detach = client.detach()
      await settle()
      expect(await detach).toEqual({ ok: true })
    }
    transport.disconnect()
    if (scenario === 'expired session') server.own.delete(PHONE)
    if (scenario === 'takeover' || scenario === 'changed song') {
      server.apply({ type: 'playTracks', tracks: seeds(4), seed: 3, playHere: true }, WEB)
    }
    if (scenario === 'same song' || scenario === 'changed song') {
      server.apply({ type: 'deviceLost', deviceId: scenario === 'same song' ? PHONE : WEB })
    }
    const tracker = client.trackCommands()
    const notified = vi.fn()
    const stop = client.onCommandSettled(notified)
    tracker.capture(() => client.dispatch({ type: 'pause' }))
    expect(tracker.status()).toBe('pending')
    transport.connect()
    await settle()
    expect(tracker.status()).toBe(scenario === 'same song' ? 'acked' : 'failed')
    expect(notified).toHaveBeenCalled()
    if (scenario === 'same song') expect(server.session).toMatchObject({ playing: false, activeDeviceId: null })
    if (scenario === 'takeover') expect(server.session).toMatchObject({ playing: true, activeDeviceId: WEB })
    stop()
    tracker.dispose()
  })

  it('keeps the playback position across repeated stops and a seek before reconnect', async () => {
    const { client, transport, engine, settle } = await playingHere()
    await vi.advanceTimersByTimeAsync(1000)
    client.dispose()
    transport.disconnect()
    for (const play of [false, true]) {
      client.start()
      await settle()
      if (play) client.dispatch({ type: 'play' })
      await vi.advanceTimersByTimeAsync(5000)
      client.dispose()
    }
    client.start()
    await settle()
    expect(client.getPositionMs()).toBe(1000)
    expect(engine.getStatus().state).toBe('idle')

    client.dispatch({ type: 'setRepeat', value: 'all' })
    await vi.advanceTimersByTimeAsync(25_000)
    transport.connect()
    client.dispatch({ type: 'setRate', rate: 2 })
    expect(client.getPositionMs()).toBe(1000)
    client.dispatch({ type: 'seek', positionMs: 2400 })
    expect(client.getSnapshot().session.playing).toBe(false)
    expect(engine.getStatus().state).toBe('idle')
    transport.disconnect()
    transport.connect()
    client.dispatch({ type: 'play' })
    await vi.advanceTimersByTimeAsync(0)
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 2400 })
  })

  it('keeps a pending Pause and Play at the stopped position across two connection attempts', async () => {
    const { client, engine, server, transport, settle } = await playingHere()
    server.apply({ type: 'seek', positionMs: 6000 }, WEB)
    await settle()
    client.dispose()
    transport.disconnect()
    client.start()
    client.dispatch({ type: 'setRepeat', value: 'all' })
    await vi.advanceTimersByTimeAsync(25_000)
    transport.connect()
    client.dispatch({ type: 'pause' })
    await vi.advanceTimersByTimeAsync(0)
    expect(engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 6000 })
    client.dispatch({ type: 'play' })
    await vi.advanceTimersByTimeAsync(0)
    transport.disconnect()
    transport.connect()
    client.dispatch({ type: 'setShuffle', value: true, seed: 3 })
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 6000 })
  })

  it('uses the stopped position for Previous locally and when the server catches up', async () => {
    const { client, transport, server, settle } = setup()
    await settle()
    client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1, startIndex: 1 })
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    client.dispose()
    transport.disconnect()
    client.start()
    client.dispatch({ type: 'setRepeat', value: 'all' })
    await vi.advanceTimersByTimeAsync(25_000)
    transport.connect()
    client.dispatch({ type: 'previous' })
    expect(client.getSnapshot().session.current?.trackId).toBe(track(1))
    await settle()
    expect(server.session.current?.trackId).toBe(track(1))
  })

  it.each([true, false])('restores the position saved after a disconnected restart (resumed: %s)', async resumed => {
    const { client, transport, server, settle } = await playingHere()
    await vi.advanceTimersByTimeAsync(1000)
    client.dispose()
    transport.disconnect()
    client.start()
    await vi.advanceTimersByTimeAsync(25_000)
    if (resumed) client.dispatch({ type: 'play' })
    await settle()
    await vi.advanceTimersByTimeAsync(2000)
    const saved = JSON.parse(JSON.stringify(client.save())) as SavedSession
    client.dispose()
    const restored = setup({ restore: saved, connect: false, server })
    await restored.settle()
    expect(restored.client.getSnapshot().session.playing).toBe(false)
    expect(restored.client.getPositionMs()).toBe(resumed ? 3000 : 1000)
    restored.transport.connect()
    await restored.settle()
    expect(server.session).toMatchObject({ playing: false, positionMs: resumed ? 3000 : 1000 })
  })

  it.each(['idle', 'pause', 'play then pause'])('keeps a newer remote seek when saving a stopped player later (%s)', async action => {
    const { client, transport, server } = await playingHere()
    await vi.advanceTimersByTimeAsync(1000)
    client.dispose()
    transport.disconnect()
    client.start()
    await vi.advanceTimersByTimeAsync(1000)
    if (action === 'play then pause') {
      client.dispatch({ type: 'play' })
      await vi.advanceTimersByTimeAsync(2000)
    }
    if (action !== 'idle') client.dispatch({ type: 'pause' })
    await vi.advanceTimersByTimeAsync(2000)
    server.apply({ type: 'pause' }, WEB)
    server.apply({ type: 'seek', positionMs: 75_000 }, WEB)
    await vi.advanceTimersByTimeAsync(10_000)
    const restored = setup({ restore: client.save(), server })
    await restored.settle()
    expect(server.session).toMatchObject({ playing: false, positionMs: 75_000 })
    expect(restored.client.getPositionMs()).toBe(75_000)
  })

  it('ignores a stopped timestamp on a snapshot that is already paused', async () => {
    const { client, server, settle } = await playingHere()
    client.dispatch({ type: 'pause' })
    await settle()
    const saved = { ...client.save(), stoppedAt: server.now() - 1000 }
    const restored = setup({ restore: saved, server, connect: false })
    expect(restored.client.save().pending).toEqual([])
  })

  it('does not freeze playback on another device when this client stops', async () => {
    const { client, transport, server, engine, settle } = setup()
    await settle()
    server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1, playHere: true }, WEB)
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    client.dispose()
    transport.disconnect()
    client.start()
    await vi.advanceTimersByTimeAsync(5000)
    expect(client.getSnapshot().session).toMatchObject({ playing: true, activeDeviceId: WEB })
    expect(engine.getStatus().state).toBe('idle')
    expect(client.getPositionMs()).toBe(6000)
  })
})

describe('SessionClient offline no-op play', () => {
  async function playingHere() {
    const context = setup()
    await context.settle()
    context.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2, 3), seed: 1 })
    await context.settle()
    return context
  }

  it.each([
    ['seek', false, 'offline', 'playing'],
    ['seek', true, 'offline', 'playing'],
    ['pause', false, 'offline', 'playing'],
    ['pause', true, 'offline', 'playing'],
    ['seek', false, 'connecting', 'playing'],
    ['seek', false, 'offline', 'buffering'],
  ] as const)('settles redundant offline play locally so reconnect preserves remote %s (playHere: %s, phase: %s, engine: %s)', async (remote, playHere, phase, engineState) => {
    const { client, transport, server, engine, settle } = await playingHere()
    await vi.advanceTimersByTimeAsync(5000)
    transport.disconnect()
    if (engineState === 'buffering') engine.buffer()
    server.apply(remote === 'seek' ? { type: 'seek', positionMs: 23_000 } : { type: 'pause' }, WEB)
    await vi.advanceTimersByTimeAsync(2000)
    if (phase === 'connecting') transport.connect()

    const sentBefore = server.commands.length
    const tracker = client.trackCommands()
    const observed: string[] = []
    const stop = client.onCommandSettled(() => observed.push(`${tracker.count}:${tracker.status()}`))
    const id = tracker.capture(() => client.dispatch(playHere ? { type: 'play', playHere: true } : { type: 'play' }))
    stop()

    expect(id).toBeTruthy()
    expect(tracker.count).toBe(1)
    expect(tracker.status()).toBe('acked')
    expect(observed).toEqual(['1:acked'])
    expect(client.hasUnackedCommands()).toBe(false)
    expect(client.save().pending).toEqual([])

    if (phase === 'offline') transport.connect()
    await settle()
    expect(server.commands.slice(sentBefore)).toEqual([])
    if (remote === 'seek') {
      expect(server.session.playing).toBe(true)
      expect(positionAt(server.session, server.now())).toBe(25_000)
      expect(engine.getStatus().positionMs).toBe(25_000)
    } else {
      expect(server.session.playing).toBe(false)
      expect(engine.getStatus().state).toBe('paused')
    }
    tracker.dispose()
  })

  it('defers settlement notification across mixed captures with pending commands and local refusals', async () => {
    const { client, transport, server, settle } = await playingHere()
    transport.disconnect()
    await vi.advanceTimersByTimeAsync(2000)

    const observed: string[] = []
    const mixed = client.trackCommands()
    const stop = client.onCommandSettled(() => observed.push(`${mixed.count}:${mixed.status()}`))
    mixed.capture(() => {
      client.dispatch({ type: 'play' })
      client.dispatch({ type: 'setRepeat', value: 'all' })
    })
    stop()

    expect(mixed.count).toBe(2)
    expect(mixed.status()).toBe('pending')
    expect(observed).toEqual(['2:pending'])
    expect(client.save().pending.map(item => item.command.type)).toEqual(['setRepeat'])

    transport.connect()
    await settle()
    expect(mixed.status()).toBe('acked')
    expect(server.session.repeat).toBe('all')
    mixed.dispose()

    // A rejected real command in a mixed capture marks the tracker failed.
    transport.disconnect()
    const failing = client.trackCommands()
    failing.capture(() => {
      client.dispatch({ type: 'play' })
      client.dispatch({ type: 'setRepeat', value: 'one' })
    })
    expect(failing.status()).toBe('pending')
    server.rejecting = true
    transport.connect()
    await settle()
    expect(failing.status()).toBe('failed')
    server.rejecting = false
    failing.dispose()

    // A local refusal after a redundant offline play marks the tracker failed after capture.
    const detach = client.detach()
    await settle()
    expect(await detach).toEqual({ ok: true })
    transport.disconnect()
    const refusedObserved: string[] = []
    const refused = client.trackCommands()
    const stopRefused = client.onCommandSettled(() => refusedObserved.push(`${refused.count}:${refused.status()}`))
    refused.capture(() => {
      expect(client.dispatch({ type: 'play' })).toBeTruthy()
      expect(client.dispatch({ type: 'transfer', deviceId: WEB })).toBeNull()
    })
    stopRefused()
    expect(refused.count).toBe(1)
    expect(refused.status()).toBe('failed')
    expect(refusedObserved).toEqual(['1:failed'])
    refused.dispose()
  })

  it('still queues meaningful offline plays: explicit play after pause, playHere takeover, and non-playing states', async () => {
    // 1. Explicit offline play after offline pause resumes playback and syncs on reconnect.
    const afterPause = await playingHere()
    afterPause.transport.disconnect()
    afterPause.client.dispatch({ type: 'pause' })
    await afterPause.settle()
    const resumeTracker = afterPause.client.trackCommands()
    resumeTracker.capture(() => afterPause.client.dispatch({ type: 'play' }))
    expect(resumeTracker.status()).toBe('pending')
    expect(afterPause.client.save().pending.map(item => item.command.type)).toEqual(['pause', 'play'])
    afterPause.transport.connect()
    await afterPause.settle()
    expect(resumeTracker.status()).toBe('acked')
    expect(afterPause.server.session.playing).toBe(true)
    expect(afterPause.engine.getStatus().state).toBe('playing')
    resumeTracker.dispose()
    afterPause.client.dispose()

    // 2. Offline playHere when another device is paused (or playing) is not treated as a no-op.
    for (const remotePlaying of [false, true]) {
      const remote = setup()
      await remote.settle()
      remote.server.apply({ type: 'playTracks', tracks: seeds(1, 2), seed: 1, playHere: true }, WEB)
      if (!remotePlaying) remote.server.apply({ type: 'pause' }, WEB)
      await remote.settle()
      remote.transport.disconnect()
      const tracker = remote.client.trackCommands()
      tracker.capture(() => remote.client.dispatch({ type: 'play', playHere: true }))
      expect(tracker.status()).toBe('pending')
      expect(remote.client.save().pending.map(item => item.command.type)).toEqual(['play'])
      tracker.dispose()
      remote.client.dispose()
    }

    // 3. Offline play when engine is errored, loading, paused, refused, or stopped/held still queues.
    const errored = await playingHere()
    errored.transport.disconnect()
    errored.engine.fail('decode')
    await errored.settle()
    errored.client.dispatch({ type: 'play' })
    expect(errored.client.save().pending.map(item => item.command.type)).toEqual(['play'])
    errored.client.dispose()

    const loading = setup()
    await loading.settle()
    loading.engine.holdLoads = true
    loading.client.dispatch({ type: 'playTracks', tracks: seeds(1, 2), seed: 1 })
    await loading.settle()
    loading.transport.disconnect()
    loading.client.dispatch({ type: 'play' })
    expect(loading.client.save().pending.map(item => item.command.type)).toEqual(['play'])
    loading.client.dispose()

    const stopped = await playingHere()
    stopped.client.dispose()
    stopped.transport.disconnect()
    stopped.client.start()
    await stopped.settle()
    stopped.client.dispatch({ type: 'play' })
    expect(stopped.client.save().pending.map(item => item.command.type)).toEqual(['play'])
    stopped.client.dispose()

    // 4. Offline play when current entry is preparing or failed still queues.
    const preparing = setup()
    await preparing.settle()
    preparing.server.apply({ type: 'playTracks', tracks: [{ trackId: track(1), albumId: null, durationMs: 200_000, state: 'preparing' }], seed: 1 }, PHONE)
    await preparing.settle()
    preparing.transport.disconnect()
    preparing.client.dispatch({ type: 'play' })
    expect(preparing.client.save().pending.map(item => item.command.type)).toEqual(['play'])
    preparing.client.dispose()

    // 5. Online play while already playing keeps sending to the server.
    const online = await playingHere()
    const sentBefore = online.server.commands.length
    const onlineTracker = online.client.trackCommands()
    onlineTracker.capture(() => online.client.dispatch({ type: 'play' }))
    expect(onlineTracker.status()).toBe('pending')
    await online.settle()
    expect(onlineTracker.status()).toBe('acked')
    expect(online.server.commands.slice(sentBefore).map(env => env.command.type)).toEqual(['play'])
    onlineTracker.dispose()
    online.client.dispose()
  })
})
