import type {
  ClientDevice,
  CommandAck,
  CommandEnvelope,
  DeviceInfo,
  EntryFailure,
  EngineReport,
  JamAck,
  JamRequest,
  NormalizationMode,
  PlaybackContext,
  PlaybackDescriptor,
  QueueEntry,
  SessionCommand,
  SessionHandoffPrepare,
  SessionHello,
  SessionHelloAck,
  SessionMoveAck,
  SessionQueue,
  SessionQueueOps,
  SessionScope,
  SessionSnapshot,
  SessionState,
  SessionSyncAck,
  SignalPath,
} from '@squirmy/contracts'
import { HEARTBEAT_INTERVAL_MS, HEARTBEAT_TIMEOUT_MS } from '@squirmy/contracts/runtime'
import { ApiError, streamUrl } from '../api/unvalidated.js'
import type { EngineEvent, EngineMedia, EngineState, EngineStatus, PlayerEngine, ResolvedPlayback } from '../engine.js'
import { appliedGain, REFERENCE_LUFS, type GainContext } from '../normalization.js'
import { signalReport } from '../signal.js'
import { clearRepeating, clearTimer, setRepeating, setTimer } from '../timers.js'
import { withoutJam } from './jam.js'
import { applyQueueOps } from './queue-ops.js'
import { createInitialSession, joinSession, peekNextEntry, playheadRevisionOf, positionAt, PREVIOUS_RESTART_MS, reduceParsedSession, type Session, splitSession, withoutSleepTimer } from './core.js'
import { sleepFade } from './sleep.js'
import type { SessionTransport } from './transport.js'
import { isValidSessionQueueOps, parseSessionCommand } from './validate.js'

/** Track failures remembered for `failureOf`: far more than are ever near the current entry. */
const FAILURES_KEPT = 200

/**
 * - `offline`: no connection. Commands still apply locally and wait to be sent.
 * - `connecting`: connected, waiting for the `session:hello` ack.
 * - `online`: in sync with the server.
 */
export type ConnectionStatus = 'offline' | 'connecting' | 'online'

/** Aggregate settlement status of commands captured by a `CommandTracker`. */
export type CommandSettlement = 'idle' | 'pending' | 'acked' | 'failed'

/**
 * Bounded per-request outcome tracker for commands dispatched synchronously inside `capture(fn)`.
 * Outcomes are attached before `flush()`, so synchronous acks, locally accepted offline no-ops
 * (already playing the same ready entry), and rejections are recorded without retaining command
 * history. Callers observe transitions via `SessionClient.onCommandSettled`.
 */
export type CommandTracker = {
  /** Runs `fn` synchronously, capturing every command `SessionClient.dispatch` handles during `fn`. */
  capture: <T>(fn: () => T) => T
  status: () => CommandSettlement
  readonly count: number
  dispose: () => void
}

/** What `getSnapshot()` returns. Each field keeps its identity until its content changes. */
export type SessionClientSnapshot = {
  /** The session's small half, with this client's unacknowledged commands applied. */
  session: SessionState
  queue: SessionQueue
  devices: readonly DeviceInfo[]
  connection: ConnectionStatus
  /** This device outputs the audio. */
  isActiveDevice: boolean
  /**
   * This device is detached: `session` and `queue` are its own session, which no other
   * device sees or controls, and not the user's shared one.
   */
  detached: boolean
  /** Detaching is possible: this device can play. False until the first hello is answered. */
  canDetach: boolean
  /**
   * `undo` (see "Undo" in the session contract) can be offered for this session. False until
   * the first hello is answered.
   */
  canUndo: boolean
  /** A sleep timer can be set. False until the first hello is answered. */
  canSetSleepTimer: boolean
  /** The local output can change playback speed for this session. False until the first hello is answered. */
  canSetRate: boolean
  /** Only shared sessions on servers supporting guest remotes can host Listen Together. */
  canJam: boolean
  /**
   * Why the session paused on its failed current entry, when the server said so with
   * `playback.unavailable`. Set in the same snapshot as the pause (the server sends the
   * event first), and null again once the session plays or moves on.
   */
  outage: SessionOutage | null
  /**
   * The shared session's active device while it is away: the session names it, the server's
   * list of live devices does not, and the server is waiting for it to come back (see
   * "Presence" in the session contract). Null while this client is not online, and when the
   * active device is listed or is this one.
   */
  away: AwayDevice | null
  /**
   * What the active device plays, as it plays it (see "Signal path" in the session contract):
   * this device's own while it plays here, once the current entry is loaded; otherwise the
   * active device's last report, while it is about the current entry. Null when there is
   * none: nothing loaded yet, or the active device has not reported.
   */
  signal: SignalPath | null
}

/**
 * An active device that went away. `device` is how it was last listed, so it can be named;
 * null when this client never saw it listed (it opened while the device was away).
 */
export type AwayDevice = { id: string; device: DeviceInfo | null }

/** How many devices `SessionClient` remembers after they leave the list, to name one that is away. */
const REMEMBERED_DEVICES = 32

/**
 * What a `playback.unavailable` said: the track playback stopped on, why (`kind`, see the
 * event), and the server's sentence for it, if it has one.
 */
export type SessionOutage = { trackId: string | null; kind: 'outage' | 'failures' | 'exhausted' | 'unavailable'; reason: string | null }

/**
 * How `detach` and `attach` end. Errors from this client: `offline` (they need the
 * server), `unsupported` (see `canDetach`), `busy` (another one is under way), `timeout`,
 * `disconnected` (the connection dropped and the next hello showed it had not happened),
 * `disposed`. Others are the server's; see `SessionMoveAck`.
 */
export type SessionMoveResult = { ok: true } | { ok: false; error: string }

/**
 * A `JamAck` from the server or a local `offline`, `unsupported` or `timeout` error.
 */
export type JamResult = JamAck

/** Audio output of a device that can play. */
export type SessionPlayer = {
  engine: PlayerEngine
  /** A paused load decodes the first samples without taking audio focus. Start on confirmation. */
  prepareHandoffPaused?: boolean
  /**
   * Fetches `GET /tracks/:id/playback` for an entry (with the entry's album and the device's
   * quality and codecs), with the stream's cache key when the app keeps what the engine streams.
   */
  resolvePlayback: (entry: QueueEntry) => Promise<ResolvedPlayback>
  /** Local restrictions can change before the queue updates. Call forgetPlayback when they change. */
  canPreload?: (trackId: string) => boolean
  /** Server root the descriptor's `url` is relative to; see `streamUrl`. */
  baseUrl: string
  /** Initial normalization mode (the user's setting). Defaults to `auto`. */
  normalization?: NormalizationMode
  /** Initial normalization target in LUFS (the user's setting). Defaults to -18. */
  normalizationTarget?: number
  /** The engine can amplify above unity. Defaults to false. */
  canBoost?: boolean
  /**
   * The engine limits true peaks after the gain, so normalization is not held back to a
   * song's peak (see `GainContext.limiter`). Defaults to false.
   */
  limiter?: boolean
  /**
   * This device's entry in the session's `volumes` is the system's output volume, which the
   * platform applies and keeps in step itself (iOS, and Apple TV on routes with controllable
   * output volume): the engine's gain leaves it out and plays at full volume, with only
   * normalization applied. Can be changed later with `setSystemVolume`. Defaults to false.
   */
  systemVolume?: boolean
  /**
   * Whether this playback device can natively decode Dolby Atmos (E-AC-3). Sent in `session:hello`
   * when specified so the server knows whether to fetch Atmos on demand for this device.
   */
  atmosCapable?: boolean
  /**
   * `resolvePlayback` failed for the current entry. `willRetry` is true for a failure that
   * may pass (no connection, a server error), which is retried every few seconds while the
   * session reports a stall; false when the server refused the track (a 4xx), which the
   * client gives up on until play or a seek: the caller should move on, as for an engine
   * `error`.
   */
  onLoadError?: (entry: QueueEntry, error: unknown, willRetry: boolean) => void
  /** A decode or playback failure on the current output, excluding silent handoff preparation. */
  onEngineError?: (entry: QueueEntry, message: string) => void
  /**
   * Called synchronously before `syncEngine` when one or more preparing entries just became
   * `ready` (the server finished acquiring or settling them), so callers can evict any
   * stale cached copy of a previous format before `resolvePlayback` runs.
   */
  onEntryReady?: (trackIds: readonly string[]) => void
}

/**
 * What `save()` returns and `restore` takes: the last server state this client saw and
 * its own commands that state does not include yet, so a relaunch shows the same session
 * and still sends what was done offline.
 */
export type SavedSession = {
  version: number
  state: SessionState
  queue: SessionQueue
  pending: Pick<Pending, 'commandId' | 'command' | 'at' | 'ackVersion' | 'pausedEntry' | 'fromEntryId' | 'engineEntry'>[]
  /** Estimated server time of the save. */
  savedAt: number
  /** When this output stopped, before commands made during a disconnected restart. */
  stoppedAt?: number
  /** The saved session is this device's own: it was detached. Absent in saves made before detaching existed. */
  detached?: boolean
}

export type SessionClientOptions = {
  transport: SessionTransport
  device: ClientDevice
  /** Omit on a device that only controls other devices. */
  player?: SessionPlayer
  /**
   * A session saved by an earlier run, shown until the server answers. If this device was
   * playing it, it comes back paused at the saved position: the audio stopped with the app.
   */
  restore?: SavedSession
  /**
   * Called when this device was detached and a hello finds it back in the shared session
   * without having asked: the server no longer holds its own session (`expired`: it was
   * away past the server's keep time; `missing`: cleaned up earlier or ended elsewhere).
   */
  onDetachedEnded?: (reason: 'expired' | 'missing') => void
  /** Shows a local collection start and returns its callback for when the command settles. */
  onCollectionPlay?: (context: PlaybackContext) => ((ok: boolean) => void) | undefined
  /** Local clock. Defaults to `Date.now`. */
  now?: () => number
  /**
   * A clock that only runs forward at a steady rate, to notice the local clock being set.
   * Defaults to `performance.now` where there is one, unless `now` is given.
   */
  steadyNow?: () => number
  /** After the session's position moves, the engine is re-seeked only when it is further off than this. Defaults to 1000. */
  driftThresholdMs?: number
  /** Engine reports are sent on status changes and at this interval. Defaults to 10000. */
  reportIntervalMs?: number
}

/** Dropped from the unsent commands when the server says another device took over. */
const PLAYBACK_COMMANDS = new Set<SessionCommand['type']>([
  'play', 'pause', 'next', 'previous', 'seek', 'playTracks', 'playQueueEntry', 'transfer', 'trackEnded',
])
const REQUEST_TIMEOUT_MS = 10_000
/** Longer than the socket.io ping disconnect window so a half-open connection disconnects before dropping a user command. */
const COMMAND_TIMEOUT_MS = HEARTBEAT_INTERVAL_MS + HEARTBEAT_TIMEOUT_MS + 5_000
/** How often the gain follows a sleep timer's fade while one is set and this device plays. */
const FADE_TICK_MS = 200
/**
 * Past a sleep timer's end, how long a device that plays offline waits for the server's pause
 * before it pauses itself: the server cannot reach it, and it would go on playing silence.
 */
const SLEEP_OFFLINE_GRACE_MS = 2000
const CLOCK_SAMPLES = 5
/**
 * The local clock moving this much further or less far than the steady clock between two
 * readings was set (by network time, or an emulator catching up with its host), not slewed.
 */
const CLOCK_STEP_MS = 1000
const RETRY_MS = 3000
/** How many of its own reports a device recognises when the server's state comes back anchored at one. */
const REPORTS_KEPT = 4
/** How long playback resolution may wait before stalling the session clock so other devices do not tick through silence. */
const DESCRIBE_STALL_MS = 500
/** Signed URLs are refreshed this long before they expire. */
const DESCRIPTOR_MARGIN_MS = 5 * 60_000
const DESCRIPTOR_CACHE_SIZE = 50
/** A song the engine moved to this far in skipped its silence; a start this near 0 is only the engine's latency. */
const SKIPPED_START_MS = 250
/** Tracks `forgetPlayback` remembers forgetting, for resolves still in flight. */
const FORGOTTEN_TRACKS_SIZE = 64
const REPORTED: Partial<Record<EngineState, EngineReport['status']>> = {
  playing: 'playing',
  paused: 'paused',
  loading: 'buffering',
  buffering: 'buffering',
  error: 'error',
}

type Pending = {
  commandId: string
  command: SessionCommand
  /** Estimated server time of the dispatch; the command is replayed at this time. */
  at: number
  /** Session version that includes the command, once acked. */
  ackVersion: number | null
  /** Connection epoch it was last sent on. */
  sentEpoch: number | null
  /** A live selection on a reconnecting player. Never restore the right to take over another output. */
  selectedHereAt?: number
  ifPlayback?: CommandEnvelope['ifPlayback']
  /** The entry a replayed playback command was allowed to change before an offline pause. */
  fromEntryId?: string | null
  /** An offline pause follows the confirmed selection. Its position stays with the recording heard here. */
  pausedEntry?: Pick<QueueEntry, 'id' | 'trackId'> & { clock?: Pick<SessionState, 'anchorAt' | 'positionMs'>; unclaimed?: true }
  /** An automatic reclaim or seek belongs to this recording, even across retries. */
  engineEntry?: Pick<QueueEntry, 'id' | 'trackId'>
  /** Loaded from `restore`, not dispatched by this client instance. */
  restored?: true
  settled?: (ok: boolean) => void
}

/** A `detach` or `attach` the server has not answered yet. */
type Move = {
  /** Whether the device is detached once it succeeds. */
  detached: boolean
  /** Commands made before the request: they were for the session being left. */
  before: Set<Pending>
  /** The server did not answer in time; a fresh hello is finding out whether it happened. */
  timedOut: boolean
  resolve: (result: SessionMoveResult) => void
}

/**
 * One client's view of the user's playback session: keeps it in sync with the server,
 * applies commands optimistically, and drives the audio engine while this device is the
 * active one.
 *
 * **Sync.** The client keeps the last server state and the list of its own commands the
 * server has not yet included. What it shows is the server state with those commands
 * replayed on top (at their original dispatch times), recomputed on every server update.
 * A command leaves the list once its ack has arrived and a server state at or past the
 * acked version has too, so its effect never flickers out. A rejected or timed-out ack
 * drops it.
 *
 * **Offline and reconnect.** Unsent and unacknowledged commands survive disconnects and
 * are re-sent in order after the next `session:hello` (the server ignores duplicates by
 * command id). If the hello reply shows another device active, pending playback commands
 * are dropped except for a fresh, explicit selection here against an older output.
 * Queue edits and settings are still sent. If no device is active and this one was
 * playing when it lost the connection, it reclaims the session at the engine's position.
 * It does the same when it ended tracks by itself while
 * offline, placing the transfer before the first of them so the server accepts them.
 * Playback commands made offline are followed by the engine's position, even when paused
 * here, so the music does not jump back to where they were replayed.
 *
 * **Detaching.** `detach()` moves this device into a session of its own and `attach()`
 * back into the shared one (see "Detaching" in the session contract). Both need the
 * server and resolve once it has answered; nothing is applied optimistically, and the
 * audio is not touched unless the session the device lands in says so. The answer
 * replaces the server state held here; commands made before the request are forgotten
 * (the server had them when it copied or discarded the session) and commands made after
 * it go to the new session. The server remembers which session a device is in, so every
 * hello may answer with either: when it is not the one this client held, the commands
 * waiting to be sent are dropped, because they were made for the other session. While
 * detached, everything above applies to the device's own session unchanged.
 *
 * **Queue diffs.** The server sends most queue changes as operations on the queue held here (see "Queue diffs" in the session contract).
 * The client tracks the `queueVersion` it holds; operations for another version or session,
 * or that do not apply, make it ask for the whole session with `session:sync`. Until the
 * answer it applies states with the queue it has, and drops further operations.
 *
 * **Engine.** While active, the client loads the current entry, preloads the one that
 * would follow it, follows play/pause/seek, applies `volumes[device] × normalization`,
 * and on the engine's `ended` advances locally with `trackEnded` without waiting for the
 * server. Position changes from elsewhere re-seek the engine only past the drift
 * threshold. While not active, the engine is stopped.
 */
export class SessionClient {
  private readonly transport: SessionTransport
  private device: ClientDevice
  private readonly player: SessionPlayer | undefined
  private readonly now: () => number
  private readonly steadyNow: (() => number) | null
  /** The local and steady clocks when the server's time was last reckoned (`followClockStep`). */
  private clockMark: { local: number; steady: number } | null = null
  /** The local clock moved against the steady one and the server has not given its time since (`followClockStep`). */
  private clockSettling = false
  private readonly driftThresholdMs: number
  private readonly reportIntervalMs: number
  private readonly onDetachedEnded: SessionClientOptions['onDetachedEnded']
  private readonly onCollectionPlay: SessionClientOptions['onCollectionPlay']

  private server: { version: number; session: Session } | null = null
  /** The server state held is this device's own session. */
  private detached = false
  /** A hello has been answered since `start`. */
  private greeted = false
  private supportsGuestRemotes = false
  private supportsIfPlayback = false
  /** The last signal path the server passed on, from whichever device sent it. */
  private remoteSignal: SignalPath | null = null
  /** What this device last reported since the last hello, so a report goes out only when it changes. */
  private sentSignal: SignalPath | null = null
  private airPlay = false
  private engineRate: number | null = null
  /** Moves the gain along a sleep timer's fade; see `followFade`. */
  private fadeTimer: unknown = null
  /** Timed sleep timer already consumed offline; suppressed locally until replaced or back online. */
  private offlineExpiredTimer: { endsAt: number; durationMs: number } | null = null
  /** The fade last given to an engine with `setFade`; null when it has to be given again. */
  private fade: number | null = null
  private move: Move | null = null
  private heldQueue: { version: number; queue: SessionQueue } | null = null
  /** The `queueVersion` of the newest queue held (`heldQueue`'s, else the server state's). Null before the first hello. */
  private queueVersion: number | null = null
  /** Queue operations did not apply: the whole session has been asked for (`session:sync`). */
  private outOfSync = false
  /** A `session:sync` is waiting for its answer. */
  private syncing = false
  private pending: Pending[] = []
  /** True when device presence or connection changed while pending commands exist, invalidating incremental replay. */
  private rebaseNeeded = false
  /**
   * The pause and seek `restore` adds for a session this device was playing, and the
   * version of the saved state they were made against. Dropped at the first hello when the
   * server has moved on since: it then knows better where the music stopped.
   */
  private restored: {
    initial: Set<Pending>
    pause: Pending
    seek?: Pending
    version: number
    savedAt: number
  } | null = null
  private local: Session = createInitialSession()
  /** The file being heard while the server is still preparing this entry. Never saved or sent. */
  private localFile: { entry: QueueEntry; anchorAt: number } | null = null
  private devices: DeviceInfo[] = []
  /** Every device listed lately, the latest last, as last listed: an away device is named from here. */
  private readonly seen = new Map<string, DeviceInfo>()
  private connection: ConnectionStatus = 'offline'
  /** Why tracks failed, from `playback.failed`, oldest first. */
  private readonly failures = new Map<string, EntryFailure>()
  /** The last `playback.unavailable`, and whether the pause it explains has been shown. */
  private told: { outage: SessionOutage; shown: boolean } | null = null
  private snapshot: SessionClientSnapshot
  private readonly listeners = new Set<() => void>()
  private readonly commandListeners = new Set<() => void>()
  private readonly cleanup: (() => void)[] = []
  private disposed = false
  /** Freeze this output's last playing snapshot until a new hello, holding the engine until a playback choice. */
  private stopped: { at: number; holdEngine: boolean } | null = null
  private activeTracker: ((pending: Pending | 'local' | null) => void) | null = null
  private captureDepth = 0
  private deferredLocalSettled = false
  /** Bumped on every connect and disconnect; stale async work checks it. */
  private attempt = 0
  /** Bumped on every completed hello. */
  private epoch = 0
  private offset = 0
  private bestRtt = Infinity
  private serial = 0

  private normalization: NormalizationMode
  private normalizationTarget: number
  private systemVolume: boolean
  private loadToken = 0
  private describeStallTimer: unknown = null
  private loadingTarget: { entryId: string; trackId: string; startMs: number; anchorMs: number; anchorAt: number } | null = null
  private loadedTrack: { entryId: string; trackId: string } | null = null
  /** An optimistic entry whose `resolvePlayback` got a 4xx before the server acked its command. */
  private deferredRefusalEntryId: string | null = null
  /** The entry whose stream could not be had yet (offline), and where its first try would have started. */
  private unloaded: { entryId: string; anchorAt: number; anchorMs: number; startMs: number } | null = null
  /** The entry whose descriptor the server refused; not loaded again until play or a seek. */
  private refusedEntryId: string | null = null
  /** The entry whose playback error callback is running. */
  private failedEntryId: string | null = null
  private preloadTarget: string | null = null
  /** The entry `prepareTakeover` buffered while another device played. */
  private takeover: string | null = null
  private preparation: SessionHandoffPrepare | null = null
  private preloadTrackId: string | null = null
  /** Retry the same target without losing track of the buffer the engine can still play. */
  private refreshPreload = false
  /** Bumped each time the preload is aimed; a resolve begun for an earlier aim is dropped. */
  private preloadToken = 0
  /** Bumped by `forgetPlayback`; a resolve begun before a forget of its track serves its load but is not kept. */
  private forgotten = 0
  /** The value of `forgotten` when everything was last forgotten. */
  private allForgottenAt = 0
  /** The value of `forgotten` when each track was last forgotten, the most recent last. */
  private readonly forgottenAt = new Map<string, number>()
  private engineState: EngineState = 'idle'
  private gain: number | null = null
  private lastReport: string | null = null
  /**
   * Positions this device last reported, the newest last. The server anchors the session where
   * the engine said it was (`syncPosition`), and seeing that come back is no reason to seek.
   */
  private readonly reported: { entryId: string; positionMs: number; stalled: boolean; at: number }[] = []
  /** Command id the next `trackEnded` of this entry will use, fixed in advance so the preload predicts its entry ids. */
  private endCommand: { entryId: string; commandId: string } | null = null
  private readonly descriptors = new Map<string, ResolvedPlayback>()
  /** In-flight `resolvePlayback` promises keyed by forget generation + descriptor key to avoid duplicate requests. */
  private readonly describing = new Map<string, Promise<ResolvedPlayback>>()
  /**
   * What the engine's loaded and preloaded entries were resolved to, by entry id. Their gain
   * comes from here, so it holds while they play, whatever is forgotten meanwhile.
   */
  private readonly inEngine = new Map<string, PlaybackDescriptor>()

  constructor(options: SessionClientOptions) {
    this.transport = options.transport
    this.device = options.device
    this.player = options.player
    this.airPlay = this.player?.engine.getStatus().airPlay ?? false
    this.now = options.now ?? (() => Date.now())
    // A local clock passed in (a test's) has no steady clock to compare with unless one is passed too.
    const performance = (globalThis as { performance?: { now?: () => number } }).performance
    const steady = !options.now && typeof performance?.now === 'function' ? () => performance.now!() : null
    this.steadyNow = options.steadyNow ?? steady
    this.driftThresholdMs = options.driftThresholdMs ?? 1000
    this.reportIntervalMs = options.reportIntervalMs ?? 10_000
    this.normalization = options.player?.normalization ?? 'auto'
    this.normalizationTarget = options.player?.normalizationTarget ?? REFERENCE_LUFS
    this.systemVolume = options.player?.systemVolume ?? false
    this.onDetachedEnded = options.onDetachedEnded
    this.onCollectionPlay = options.onCollectionPlay
    if (options.restore) this.restore(options.restore)
    const { state, queue } = splitSession(this.local)
    this.snapshot = {
      session: state, queue, devices: this.devices, connection: this.connection, isActiveDevice: this.isActive(),
      detached: this.detached, canDetach: this.canDetach(), canSetSleepTimer: false, canSetRate: false, canUndo: false, canJam: false, outage: null, away: null, signal: null,
    }
  }

  /**
   * Why the server could not fetch a track, as it said (`playback.failed`) just before the
   * state that marked it failed. Undefined when it is not known (the event was missed): word
   * that as an `error`.
   */
  failureOf(trackId: string): EntryFailure | undefined {
    return this.failures.get(trackId)
  }

  /** Subscribes to the transport and the engine. Dispose before starting the client again. */
  start(): void {
    this.disposed = false
    const { transport, player } = this
    this.cleanup.push(
      transport.onConnectionChange(connected => (connected ? this.connect() : this.disconnected())),
      transport.on('session:state', update => this.onState(update)),
      transport.on('session:handoffPrepare', request => void this.prepareHandoff(request)),
      transport.on('session:handoffEnd', ({ id }) => {
        if (this.preparation?.id === id) this.stopEngine()
      }),
      transport.on('session:queue', update => this.onQueue(update)),
      transport.on('session:queueOps', update => this.onQueueOps(update)),
      transport.on('session:moved', update => {
        // Before the hello is answered there is nothing to replace; its answer says the same.
        if (this.connection === 'online') this.onMoved(update)
      }),
      transport.on('session:signal', signal => {
        this.remoteSignal = signal
        this.publish()
      }),
      transport.on('devices', devices => {
        this.setDevices(devices)
        this.publish()
      }),
      transport.on('event', event => {
        if (event.type === 'playback.failed') {
          this.failures.delete(event.trackId)
          this.failures.set(event.trackId, event.failure)
          for (const trackId of this.failures.keys()) {
            if (this.failures.size <= FAILURES_KEPT) break
            this.failures.delete(trackId)
          }
          return
        }
        if (event.type !== 'playback.unavailable') return
        this.told = { outage: { trackId: event.trackId, kind: event.kind, reason: event.reason }, shown: false }
        this.publish()
      }),
    )
    if (player) {
      this.cleanup.push(player.engine.subscribe(event => this.onEngineEvent(event)))
      const timer = setRepeating(() => this.report(player.engine.getStatus(), true), this.reportIntervalMs)
      this.cleanup.push(() => clearRepeating(timer))
      // A restored session this device was playing loads paused, ready to resume offline.
      this.syncEngine(this.local, false)
    }
    if (transport.isConnected()) this.connect()
    else this.publish()
  }

  /** Unsubscribes everything and stops the engine. */
  dispose(): void {
    this.disposed = true
    for (const undo of this.cleanup.splice(0)) undo()
    this.attempt += 1
    // Disconnecting can synchronously settle outstanding requests. Invalidate
    // them before the transport closes so a late reply cannot reload the engine.
    this.epoch += 1
    this.transport.dispose?.()
    this.settleMove({ ok: false, error: 'disposed' })
    this.stopEngine(true)
    this.followFade(false)
    this.connection = 'offline'
    this.syncing = false
    this.localFile = null
    // Don't resend a command we just reported as failed. Saved commands still
    // belong to the previous run, even across a StrictMode cleanup and remount.
    this.discardCommands(pending => !pending.restored)
    if (this.stopped) this.stopped.holdEngine = true
    // Keep the expired timer marker so rebasing on remount cannot revive it.
    this.local = this.rebase()
    if (!this.stopped && this.isActive() && this.local.playing) {
      this.stopped = { at: this.serverNow(), holdEngine: true }
      this.local = this.rebase()
    }
    // Command listeners must see the offline session without discarded edits.
    this.publish()
    this.notifyCommandSettled()
  }

  /** True between disposal and the next start. */
  isDisposed(): boolean {
    return this.disposed
  }

  /** Whether playback resolution for `entryId` is currently in flight. */
  isLoadingEntry(entryId: string): boolean {
    return this.loadingTarget?.entryId === entryId
  }

  /**
   * Creates a bounded per-request tracker for commands dispatched synchronously inside `capture(fn)`.
   */
  trackCommands(): CommandTracker {
    let total = 0
    let pendingCount = 0
    let failed = false
    let disposed = false
    const status = (): CommandSettlement => {
      if (failed) return 'failed'
      if (pendingCount > 0) return 'pending'
      return total > 0 ? 'acked' : 'idle'
    }
    const attach = (pending: Pending | 'local' | null) => {
      if (disposed) return
      if (!pending) {
        failed = true
        return
      }
      total += 1
      if (pending === 'local') return
      pendingCount += 1
      this.onPendingSettled(pending, ok => {
        pendingCount = Math.max(0, pendingCount - 1)
        if (!ok) failed = true
      })
    }
    return {
      capture: <T>(fn: () => T): T => {
        if (disposed) return fn()
        const previous = this.activeTracker
        this.activeTracker = attach
        this.captureDepth += 1
        try {
          return fn()
        } finally {
          this.activeTracker = previous
          this.captureDepth -= 1
          if (this.captureDepth === 0 && this.deferredLocalSettled) {
            this.deferredLocalSettled = false
            if (!this.disposed) this.notifyCommandSettled()
          }
        }
      },
      status,
      get count() { return total },
      dispose: () => { disposed = true },
    }
  }

  /**
   * Applies a command locally at once and sends it (now, or after reconnecting). Returns
   * the command's id, which `undo` names it by; null when it was not accepted.
   * An offline `play` while this device's engine is already playing that same ready, unblocked
   * entry is accepted and settled locally (returning an id and marking any active tracker
   * `acked`) without queuing or persisting a stale `play` to replay on reconnect.
   * Throws when the command does not match `SessionCommand`.
   */
  dispatch(command: SessionCommand): string | null {
    const valid = parseSessionCommand(command)
    if (!valid) throw new RangeError('Invalid session command')
    if (this.disposed) {
      this.activeTracker?.(null)
      return null
    }
    const parsed = this.previousAsHeard(valid)
    if (parsed.type === 'setRate' && parsed.rate !== 1 && this.airPlay) {
      this.activeTracker?.(null)
      return null
    }
    // The server refuses these. Applying one until it does would stop this device's audio
    // for the round trip, so it is not tried at all.
    if (parsed.type === 'transfer' && this.outOfSession(parsed.deviceId)) {
      this.activeTracker?.(null)
      return null
    }
    const commandId = this.newCommandId()
    if (this.isRedundantOfflinePlay(parsed)) {
      this.activeTracker?.('local')
      if (this.captureDepth > 0) this.deferredLocalSettled = true
      else this.notifyCommandSettled()
      return commandId
    }
    if (this.failedEntryId && this.connection === 'online' && (parsed.type === 'pause' || parsed.type === 'next' || parsed.type === 'playQueueEntry')) {
      // An automatic skip or pause belongs to this output and entry. The error report
      // may already have moved the output by the time the command arrives.
      this.transport.request('session:command', { commandId, command: parsed, ifActiveEntryId: this.failedEntryId }, REQUEST_TIMEOUT_MS, () => {})
      return commandId
    }
    if (this.stopped && PLAYBACK_COMMANDS.has(parsed.type) && parsed.type !== 'seek') this.stopped.holdEngine = false
    if (parsed.type === 'setSleepTimer') this.offlineExpiredTimer = null
    const beforeCount = this.pending.length
    const pending = this.enqueue(parsed, commandId)
    if (this.connection !== 'online' && (parsed.type === 'playTracks' || parsed.type === 'playQueueEntry') && parsed.playHere) {
      pending.selectedHereAt = this.now()
    }
    const appended = this.pending.length === beforeCount + 1 ? pending : undefined
    if ((parsed.type === 'playTracks' || parsed.type === 'continueFrom') && parsed.context) {
      const collectionSettled = this.onCollectionPlay?.(parsed.context)
      if (collectionSettled) this.onPendingSettled(pending, collectionSettled)
    }
    this.activeTracker?.(pending)
    // Suspend capture while recompute/flush run so synchronous side-effect dispatches
    // (such as an engine load-error pause) are not attached to the caller's tracker.
    const savedTracker = this.activeTracker
    this.activeTracker = null
    try {
      const seek = parsed.type === 'seek' || (parsed.type === 'previous' && parsed.restart !== false)
      this.recompute({ seek, appended })
      this.flush()
    } finally {
      this.activeTracker = savedTracker
    }
    return commandId
  }

  /**
   * True when `command` is an offline `play` while this device's engine is already actively
   * playing or buffering the same ready, unblocked entry. Settling it locally avoids queuing
   * or persisting a stale resume that could overwrite a newer remote seek or pause on reconnect.
   */
  private isRedundantOfflinePlay(command: SessionCommand): boolean {
    if (this.connection === 'online' || command.type !== 'play') return false
    const current = this.local.current
    if (!this.isActive() || !this.local.playing || this.stopped?.holdEngine
      || current?.state !== 'ready' || current.blocked
      || this.refusedEntryId === current.id || this.failedEntryId === current.id
      || this.loadedTrack?.entryId !== current.id || this.loadedTrack.trackId !== current.trackId) {
      return false
    }
    const status = this.player?.engine.getStatus()
    return status?.entryId === current.id && (status.state === 'playing' || status.state === 'buffering')
  }

  /**
   * Previous restarts the song once three seconds of it have played (`PREVIOUS_RESTART_MS`),
   * and the session reckons that from its anchor, which runs ahead of what is heard while the
   * song loads and until the engine's next report corrects it (up to a second). On the device
   * that plays, the choice is made here from the engine's position, the one the player shows:
   * ⏮ at 0:02 went back to the song before, not to 0:00.
   */
  private previousAsHeard(command: SessionCommand): SessionCommand {
    if (command.type !== 'previous' || command.restart === false || !this.isActive()) return command
    const status = this.player?.engine.getStatus()
    const current = this.local.current
    if (!current) return command
    const positionMs = status && status.entryId === current.id && status.state !== 'error'
      ? status.positionMs
      : (this.stopped && !this.local.playing ? this.local.positionMs : null)
    if (positionMs === null || positionMs >= PREVIOUS_RESTART_MS) return command
    // With nothing before it, the song still starts again, as the reducer has it.
    const before = this.local.playedInCycle.some(entry => entry.state !== 'failed' && !entry.blocked)
    return before ? { ...command, restart: false } : command
  }

  /**
   * Moves this device out of the shared session into a session of its own, which starts
   * as a copy of the shared one. If this device was playing, it keeps playing there and
   * the shared session pauses; otherwise the copy is paused. Resolves once the server has
   * answered; resolves `ok` at once when already detached.
   */
  detach(): Promise<SessionMoveResult> {
    return this.requestMove('session:detach', {}, true)
  }

  /**
   * Moves this device back into the shared session as a remote; its own session stops and
   * is discarded. With `bringQueue` the shared session becomes what this device's own was
   * and this device its active device, so it carries on playing and the user's other
   * devices follow it (refused with `nothing_to_bring` when there is nothing in it).
   * Resolves `ok` at once when not detached.
   */
  attach(options: { bringQueue?: boolean } = {}): Promise<SessionMoveResult> {
    return this.requestMove('session:attach', options.bringQueue ? { bringQueue: true } : {}, false)
  }

  /**
   * Starts, manages or ends a jam (see "Listen together" in the session
   * contract). The shared state update can arrive before the acknowledgement.
   */
  jam(request: JamRequest): Promise<JamResult> {
    if (this.connection !== 'online') return Promise.resolve({ ok: false, error: 'offline' })
    // Older servers can host a remote without sharing the library.
    if (!this.supportsGuestRemotes || (request.action === 'setLibraryEdits' && this.snapshot.session.jam?.allowLibraryEdits === undefined)) {
      return Promise.resolve({ ok: false, error: 'unsupported' })
    }
    return new Promise(resolve => {
      this.transport.request('session:jam', request, REQUEST_TIMEOUT_MS, (_error, reply) => resolve(reply ?? { ok: false, error: 'timeout' }))
    })
  }

  /** For `useSyncExternalStore`. Returns the same object until something changes. */
  getSnapshot = (): SessionClientSnapshot => this.snapshot

  /** For `useSyncExternalStore`. Returns an unsubscribe function. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Whether any dispatched command is still waiting for a server acknowledgement. */
  hasUnackedCommands(): boolean {
    return this.pending.some(pending => pending.ackVersion === null)
  }

  /**
   * Runs `listener` whenever a pending command is acknowledged, dropped, or cleared by a
   * session reconnect/move — even when the visible snapshot did not change (e.g. a no-op
   * command or an ack matching the optimistic state).
   */
  onCommandSettled(listener: () => void): () => void {
    this.commandListeners.add(listener)
    return () => this.commandListeners.delete(listener)
  }

  private notifyCommandSettled(): void {
    for (const listener of [...this.commandListeners]) listener()
  }

  /**
   * Position of the current entry now. The engine's own position while this device
   * plays the entry, otherwise computed from the session anchor. Poll it (e.g. per
   * animation frame); it does not notify.
   */
  getPositionMs(): number {
    const status = this.isActive() ? this.player?.engine.getStatus() : undefined
    if (status && status.entryId === this.local.current?.id && status.state !== 'error') {
      return status.positionMs
    }
    const loading = this.loadingTarget
    if (
      this.isActive()
      && loading
      && loading.entryId === this.local.current?.id
      && (this.local.positionMs === loading.anchorMs || (this.local.stalled && this.local.positionMs === loading.startMs))
    ) {
      return loading.startMs
    }
    return positionAt(this.local, this.serverNow())
  }

  /** Current server time in epoch milliseconds, estimated from `time:sync` round trips. */
  serverNow(): number {
    this.followClockStep()
    return this.now() + this.offset
  }

  /**
   * The offset holds only for the local clock it was measured against. When that clock is set
   * while the app runs (network time, an emulator catching up with its host), every position
   * reckoned from the session's anchor is off by the step: the engine is seeked there, its
   * report re-anchors the session at a server time that is off by the step again, and
   * playback jumps back and forth on every update.
   *
   * A step against the steady clock is not corrected here, because a device that slept looks
   * the same (the steady clock stops while it sleeps; the local one, and so the offset, stay
   * right). The server is asked the time again instead, and until it answers
   * (`clockSettling`) no position is trusted enough to seek the engine or to report.
   */
  private followClockStep(): void {
    if (!this.steadyNow) return
    const mark = { local: this.now(), steady: this.steadyNow() }
    const last = this.clockMark
    this.clockMark = mark
    if (!last) return
    const step = (mark.local - last.local) - (mark.steady - last.steady)
    if (Math.abs(step) < CLOCK_STEP_MS) return
    this.clockSettling = true
    // Offline, the next connection's hello samples the clock afresh.
    if (this.connection !== 'online') return
    this.bestRtt = Infinity
    this.syncClock(this.attempt, CLOCK_SAMPLES)
  }

  /** The session as `restore` takes it. */
  save(): SavedSession {
    const { state: { jam: _jam, ...state }, queue } = splitSession(this.server?.session ?? createInitialSession())
    return {
      version: this.server?.version ?? 0,
      state,
      queue,
      pending: this.pending.map(({ commandId, command, at, ackVersion, pausedEntry, fromEntryId, engineEntry }) => ({
        commandId, command, at, ackVersion, ...(pausedEntry ? { pausedEntry } : {}), ...(fromEntryId !== undefined ? { fromEntryId } : {}),
        ...(engineEntry ? { engineEntry } : {}),
      })),
      savedAt: this.serverNow(),
      ...(this.stopped && { stoppedAt: this.stopped.at }),
      detached: this.detached,
    }
  }

  /**
   * Forgets resolved playback descriptors, so each entry is resolved again when it next
   * loads. For when the place an entry plays from has changed: a download finished or was
   * removed. With `trackId` only that track's are forgotten, and the preload is aimed again
   * only when it is that track, so a cache that fills as the queue plays never restarts the
   * preload of another entry. What the engine already holds keeps playing, with its gain.
   */
  forgetPlayback(trackId?: string, options?: { reloadCurrent?: boolean; albumId?: string }): void {
    this.forgotten += 1
    if (trackId === undefined) {
      this.allForgottenAt = this.forgotten
      this.forgottenAt.clear()
      this.descriptors.clear()
    } else {
      this.forgottenAt.delete(trackId)
      this.forgottenAt.set(trackId, this.forgotten)
      if (this.forgottenAt.size > FORGOTTEN_TRACKS_SIZE) {
        // The oldest is let go as if everything had been forgotten then, which only ever keeps less.
        const [oldest, at] = this.forgottenAt.entries().next().value!
        this.forgottenAt.delete(oldest)
        this.allForgottenAt = Math.max(this.allForgottenAt, at)
      }
      for (const key of [...this.descriptors.keys()]) if (key.startsWith(`${trackId}:`)) this.descriptors.delete(key)
    }
    // An outgoing account may deliver one last cache notification during teardown.
    if (this.disposed) return
    const reloadCurrent = Boolean(options?.reloadCurrent && this.isActive())
    if (reloadCurrent) {
      const current = this.local.current
      const matches = current && current.state === 'ready' && !current.blocked
        && (trackId !== undefined ? current.trackId === trackId : !options?.albumId || current.albumId === options.albumId)
      if (matches) {
        this.refreshPreload = true
        this.preloadToken += 1
        void this.load(current)
        return
      }
    }
    if (trackId !== undefined && this.preloadTrackId !== trackId) return
    this.refreshPreload = true
    if (this.isActive()) this.preloadNext()
  }

  /** Renames this device. The server and the user's other devices learn the name from a fresh hello. */
  rename(name: string): void {
    if (name === this.device.name) return
    this.device = { ...this.device, name }
    if (this.transport.isConnected()) this.connect()
  }

  /** The player has an allowed local copy. Keep it playing in place even if the
   * server is still preparing that entry when it confirms the selection. */
  playLocalFile(entryId: string): void {
    const previous = this.local
    const current = previous.current
    if (!this.isActive() || !previous.playing || current?.id !== entryId || current.blocked || current.state === 'failed') return
    if (current.state === 'ready') {
      this.localFile = { entry: current, anchorAt: previous.anchorAt }
      return
    }
    this.forgetPlayback(current.trackId)
    this.localFile = { entry: { ...current, state: 'ready' }, anchorAt: this.serverNow() }
    this.local = this.withLocalFile(previous)
    this.publish()
    this.syncEngine(previous, false)
  }

  private withLocalFile(session: Session): Session {
    const file = this.localFile
    const current = session.current
    if (!file || session.activeDeviceId !== this.device.id || current?.id !== file.entry.id || current.trackId !== file.entry.trackId
      || current.blocked || current.state !== 'preparing') return session
    return { ...session, current: file.entry, stalled: false, anchorAt: file.anchorAt }
  }

  /**
   * Gets this device ready to take playback over: resolves the current entry and has the
   * engine buffer it, so a `transfer` here starts without waiting for either. For a pointer
   * on "Play here", which is most often pressed next. Does nothing while this device plays,
   * or when it has nothing to play.
   */
  prepareTakeover(): void {
    const player = this.player
    const current = this.local.current
    if (!player || this.isActive() || !current || current.state !== 'ready' || this.takeover === current.id) return
    this.takeover = current.id
    this.describe(current).then(
      descriptor => {
        // The engine keeps what it buffers as the preload, which `load` reuses when the entry is the same.
        if (this.isActive() || this.local.current?.id !== current.id || this.takeover !== current.id) return
        player.engine.preload({
          entryId: current.id, url: streamUrl(player.baseUrl, descriptor), gain: this.gainOf(current, descriptor, this.local), media: mediaOf(descriptor),
        })
      },
      () => {
        // The load after a transfer asks again and reports what fails.
        if (this.takeover === current.id) this.takeover = null
      },
    )
  }

  /** Changes the normalization mode (the user's setting) and applies it at once. */
  setNormalization(mode: NormalizationMode): void {
    this.normalization = mode
    if (this.isActive() && this.local.current) this.applyGain(this.local.current)
    this.publish()
  }

  /** Changes the loudness normalization brings songs to, in LUFS (the user's setting), at once. */
  setNormalizationTarget(targetLufs: number): void {
    if (targetLufs === this.normalizationTarget) return
    this.normalizationTarget = targetLufs
    if (this.isActive() && this.local.current) this.applyGain(this.local.current)
    this.publish()
  }

  /**
   * Changes whether this device's volume is applied by the system rather than the engine
   * (e.g. on Apple TV as audio routes gain or lose controllable system volume), at once.
   */
  setSystemVolume(enabled: boolean): void {
    if (!this.player || this.systemVolume === enabled) return
    this.systemVolume = enabled
    if (this.isActive() && this.local.current) this.applyGain(this.local.current)
  }

  // Sync

  private restore(saved: SavedSession): void {
    // Hosting is live only. Old saves can also contain a now-obsolete follower session.
    const { jam: _jam, ...state } = saved.state
    this.server = { version: saved.version, session: joinSession(state, saved.queue) }
    this.detached = saved.detached ?? false
    // Replays skip validation, so what comes from storage is checked once here.
    this.pending = saved.pending.flatMap(pending => {
      const parsed = parseSessionCommand(pending.command)
      const entry = pending.pausedEntry
      const engine = pending.engineEntry
      if (engine && (typeof engine.id !== 'string' || typeof engine.trackId !== 'string'
        || (parsed?.type !== 'transfer' && parsed?.type !== 'seek'))) return []
      if (pending.fromEntryId != null && typeof pending.fromEntryId !== 'string') return []
      if (entry && (typeof entry.id !== 'string' || typeof entry.trackId !== 'string')) return []
      if (entry?.clock && (!Number.isFinite(entry.clock.anchorAt) || !Number.isFinite(entry.clock.positionMs))) return []
      if (entry?.unclaimed !== undefined && (entry.unclaimed !== true || !entry.clock || parsed?.type !== 'seek')) return []
      return parsed ? [{ ...pending, command: parsed, sentEpoch: null, restored: true }] : []
    })
    // Reconstruct the local clock without changing the last confirmed server snapshot.
    const stoppedAt = this.player && state.playing && state.activeDeviceId === this.device.id && Number.isFinite(saved.stoppedAt)
      ? saved.stoppedAt : undefined
    const savedSession = this.rebase(stoppedAt)
    // Automatic reclaims and seeks describe the previous process's live player.
    const hasEngineCommands = this.pending.some(item => item.engineEntry)
    if (hasEngineCommands) this.pending = this.pending.filter(item => !item.engineEntry)
    const session = hasEngineCommands ? this.rebase(stoppedAt) : savedSession
    const playingHere = (session.playing || stoppedAt !== undefined) && session.activeDeviceId === this.device.id
    if (playingHere || (savedSession.playing && savedSession.activeDeviceId === this.device.id)) {
      const pause: Pending = { commandId: this.newCommandId(), command: { type: 'pause' }, at: saved.savedAt, ackVersion: null, sentEpoch: null, restored: true }
      // A stopped position dates from the last pause, even if we saved it after a remote seek.
      const savedAt = stoppedAt !== undefined && !session.playing ? session.anchorAt : saved.savedAt
      this.restored = { initial: new Set(this.pending), pause, version: saved.version, savedAt }
      // A dropped reclaim may have reached the server. In that case only pause if the
      // first hello confirms playback here, without seeking or claiming an idle output.
      if (playingHere) {
        const positionMs = positionAt(savedSession, saved.savedAt)
        const seek: Pending = { ...pause, commandId: this.newCommandId(), command: { type: 'seek', positionMs } }
        this.restored.seek = seek
        this.pending.push(pause, seek)
      }
    }
    this.local = this.restored?.seek ? this.rebase() : session
    if (this.player && !this.local.playing && this.local.activeDeviceId === this.device.id
      && this.local.sleepTimer?.kind === 'time' && Number.isFinite(saved.savedAt) && saved.savedAt >= this.local.sleepTimer.endsAt) {
      this.offlineExpiredTimer = { endsAt: this.local.sleepTimer.endsAt, durationMs: this.local.sleepTimer.durationMs }
      this.local = this.withoutExpiredOfflineTimer(this.local)
    }
  }

  private connect(): void {
    const attempt = ++this.attempt
    this.setConnection('connecting')
    const sentAt = this.now()
    const playing = this.playingHere()
    const hello: SessionHello = {
      device: this.device,
      canPlay: Boolean(this.player),
      detached: this.detached,
      ...(this.player ? { prepareHandoff: true } : {}),
      ...(this.player?.atmosCapable !== undefined ? { atmosCapable: this.player.atmosCapable } : {}),
      ...(playing ? { playing } : {}),
    }
    this.transport.request('session:hello', hello, REQUEST_TIMEOUT_MS, (_error, reply) => {
      if (attempt !== this.attempt) return
      if (reply) return this.onHello(reply, sentAt, attempt)
      setTimer(() => {
        if (attempt === this.attempt && this.transport.isConnected()) this.connect()
      }, RETRY_MS)
    })
  }

  /**
   * What this device's player plays for the session, for a hello: an active device back
   * within the server's grace period resumes from it when its music played on.
   */
  private playingHere(): SessionHello['playing'] {
    const status = this.player?.engine.getStatus()
    if (!status?.entryId || !this.isActive() || (status.state !== 'playing' && status.state !== 'buffering')) return undefined
    // A selection or seek can be playing ahead of the last server snapshot.
    // A detach or attach may also have taken effect without its reply, in
    // which case our revision belongs to a different session.
    const confirmed = this.server?.session
    const pendingPlayback = this.pending.some(item => PLAYBACK_COMMANDS.has(item.command.type))
    return {
      entryId: status.entryId, positionMs: Math.max(0, status.positionMs), at: this.serverNow(),
      ...(confirmed && !this.move && !pendingPlayback ? { revision: playheadRevisionOf(confirmed) } : {}),
    }
  }

  private onHello(reply: SessionHelloAck, sentAt: number, attempt: number): void {
    const hadClock = this.greeted
    this.bestRtt = Infinity
    this.addClockSample(sentAt, reply.serverTime, this.now())
    this.epoch += 1
    const wasPlayingHere = this.isActive() && this.engineIsPlaying()
    const wasDetached = this.detached
    const previous = this.server?.session
    this.adopt(reply)
    this.connection = 'online'
    this.offlineExpiredTimer = null

    // The server says which session this device is in. When it is not the one held here,
    // what waits to be sent was made for the other one.
    const moved = this.detached !== wasDetached
    if (moved) this.localFile = null
    const asked = this.move
    if (asked) {
      // The answer to a detach or attach was lost with the connection; this is it.
      this.move = null
      if (moved) this.discardCommands(pending => asked.before.has(pending) || !!pending.pausedEntry)
      asked.resolve(moved ? { ok: true } : { ok: false, error: asked.timedOut ? 'timeout' : 'disconnected' })
    } else if (moved) {
      this.discardCommands(() => true)
    }

    const restored = this.restored
    this.restored = null
    // The save is from up to several seconds before the app stopped. A server that changed
    // the session after it (it paused it when this device went away, or another device
    // played) holds a later position: seeking back to the save would rewind every device.
    // One that last changed before the save, as when this device played on offline, does not.
    const active = reply.snapshot.state.activeDeviceId
    const later = reply.snapshot.version > (restored?.version ?? Infinity) && reply.snapshot.state.anchorAt > (restored?.savedAt ?? Infinity)
    if (restored && (moved || later || !restored.seek)) {
      this.pending = this.pending.filter(item => item !== restored.pause && item !== restored.seek)
      if (!moved && (active === null || active === this.device.id)) {
        // Replaying saved choices can itself start playback. Pause after those choices
        // but before any new Play command the listener made since relaunch.
        let projected = this.server!.session
        let insertAt = 0
        for (const [index, pending] of this.pending.entries()) {
          if (!restored.initial.has(pending)) continue
          projected = this.replay(projected, pending)
          insertAt = index + 1
        }
        if (projected.playing && projected.activeDeviceId === this.device.id) {
          this.pending.splice(insertAt, 0, restored.pause)
        }
      }
    }
    if (active !== null && active !== this.device.id) {
      // Before the first clock sample, use the upper bound on server time at dispatch:
      // the hello's timestamp includes its trip to the server, but not the trip back.
      const selection = moved ? null : this.liveSelection(hadClock ? this.offset : reply.serverTime - sentAt)
      this.discardCommands(pending => pending !== selection && PLAYBACK_COMMANDS.has(pending.command.type))
    }
    this.prune()
    // After a change of session there is nothing to take back: what played here while
    // offline belonged to the session this device is no longer in.
    const lastPlayback = this.pending.findLast(pending => PLAYBACK_COMMANDS.has(pending.command.type))
    if (!moved && (active === null || active === this.device.id)) {
      const reclaimed = active === null && this.reclaim(wasPlayingHere)
      // Replaying play and pause together loses the time heard in between. A later seek
      // already says where to stop, and a restore's pause must keep the server's newer position.
      const current = this.local.current
      const status = this.player?.engine.getStatus()
      if (lastPlayback?.command.type === 'pause' && !lastPlayback.pausedEntry && lastPlayback !== restored?.pause && this.isActive()
        && current && status?.entryId === current.id && status.state === 'paused' && this.loadedTrack?.trackId === current.trackId) {
        this.replayPause(lastPlayback, current, status.positionMs, previous, reply)
      } else if (!lastPlayback?.pausedEntry && (reclaimed || (wasPlayingHere && lastPlayback))) this.sendEnginePosition()
    }
    // A remote restart can have the same position as the previous anchor.
    // Treating it as a clock adjustment would immediately report our stale position.
    this.recompute({ allowRetime: moved || !!lastPlayback || !reply.playheadChanged })
    this.flush()
    this.notifyCommandSettled()
    if (!moved && active === this.device.id && !lastPlayback && this.isActive()) {
      const status = this.player?.engine.getStatus()
      if (status && status.entryId === this.local.current?.id) this.report(status, false)
    }
    this.syncClock(attempt, CLOCK_SAMPLES - 1)
    if (moved && wasDetached && !asked) this.onDetachedEnded?.(reply.detachedEnded ?? 'missing')
  }

  /** A fresh Play Here can replace an existing output. Never replay a resume, a restored
   * or already sent choice, or controls that might now affect somebody else's playback. */
  private liveSelection(offset: number): Pending | null {
    const pending = this.pending.findLast(item => PLAYBACK_COMMANDS.has(item.command.type))
    const held = this.server!.session
    if (!this.supportsIfPlayback || !this.isActive() || !this.local.playing || !this.local.current
      || pending?.selectedHereAt === undefined || pending.sentEpoch !== null || pending.ackVersion !== null
      || held.anchorAt > pending.selectedHereAt + offset) return null
    // The selected queue row may have disappeared, been blocked, or changed recording.
    const selected = this.replay(held, pending)
    if (selected.activeDeviceId !== this.device.id || selected.current?.id !== this.local.current.id
      || selected.current.trackId !== this.local.current.trackId) return null
    // A later takeover or seek can reach the server even while hello is in flight.
    pending.ifPlayback = {
      activeDeviceId: held.activeDeviceId, entryId: held.current?.id ?? null, playing: held.playing,
      ...(held.current ? { trackId: held.current.trackId } : {}),
      anchorAt: held.anchorAt, positionMs: held.positionMs,
    }
    return pending
  }

  /** A legacy streaming room cannot be managed as a guest remote. */
  private serverSession(state: SessionState, queue: SessionQueue): Session {
    const session = joinSession(state, queue)
    return this.supportsGuestRemotes ? session : withoutJam(session)
  }

  private replayPause(pause: Pending, current: QueueEntry, positionMs: number, previous: Session | undefined, reply: SessionHelloAck): void {
    const held = reply.snapshot.state
    const entry = { id: current.id, trackId: current.trackId }
    const clock = { anchorAt: held.anchorAt, positionMs: held.positionMs }
    const onlyPause = this.pending.find(item => PLAYBACK_COMMANDS.has(item.command.type)) === pause
    if (onlyPause && held.activeDeviceId === null) {
      // Grace expired while this song kept playing here. The server already paused it.
      // Advance its unclaimed clock only if it froze exactly where we left it.
      const fulfilled = !held.playing && held.current?.id === entry.id && held.current.trackId === entry.trackId
      this.pending = this.pending.filter(item => item !== pause)
      this.settle(pause, fulfilled)
      if (this.supportsIfPlayback && previous?.activeDeviceId === this.device.id && previous.playing && previous.current?.id === entry.id
        && held.current?.id === entry.id && held.current.trackId === entry.trackId && held.current.state === 'ready'
        && !held.playing && held.anchorAt >= previous.anchorAt && held.anchorAt < pause.at
        && held.positionMs === positionAt(previous, held.anchorAt) && positionMs > held.positionMs) {
        this.enqueue({ type: 'seek', positionMs }, this.newCommandId()).pausedEntry = { ...entry, clock, unclaimed: true }
      }
      return
    }
    // Queue edits may delay the pause. Keep the clock it was meant for from hello.
    pause.pausedEntry = onlyPause && held.current?.state === 'ready' ? { ...entry, clock } : entry
    // A remote seek can arrive while the old socket is still listed. If this
    // hello resumed a frozen clock, compare the anchor before that freeze.
    const anchorAt = reply.restartedFromAnchorAt ?? held.anchorAt
    const changed = anchorAt !== previous?.anchorAt || (reply.restartedFromAnchorAt === undefined && held.positionMs !== previous?.positionMs)
    const newer = held.activeDeviceId === this.device.id && held.current?.id === entry.id && held.current.state === 'ready'
      && anchorAt >= pause.at && (!held.playing || held.stalled || changed)
    if (this.supportsIfPlayback && !newer) this.enqueue({ type: 'seek', positionMs }, this.newCommandId()).pausedEntry = entry
  }

  /** Makes a hello's answer (or a move's, which has the same shape) the server state held here. */
  private adopt(reply: SessionHelloAck): void {
    const { snapshot } = reply
    this.supportsGuestRemotes = !this.transport.singleDevice && reply.supportsGuestRemotes === true
    this.supportsIfPlayback = reply.supportsIfPlayback === true
    // A reconnect or a relaunch may reach an older server. Even ifActiveEntryId
    // alone can't protect a paused seek against a newer clock on the same entry.
    if (!this.supportsIfPlayback) this.discardCommands(item => !!item.pausedEntry && item.command.type === 'seek')
    this.server = { version: snapshot.version, session: this.serverSession(snapshot.state, snapshot.queue) }
    this.stopped = null
    this.heldQueue = null
    this.queueVersion = snapshot.queueVersion
    this.outOfSync = false
    this.syncing = false
    this.setDevices(reply.devices)
    this.detached = snapshot.scope.type === 'device'
    this.greeted = true
    this.remoteSignal = reply.signal ?? null
    // The server may have restarted, or this device moved session: it hears it again.
    this.sentSignal = null
    this.lastReport = null
  }

  /**
   * The server moved this device to another session: on this client's request, or on that
   * of another socket of the device. Acks arrive in order, so a command acked by now was
   * applied to the session left behind and is in the new one only as far as the server
   * carried it over; one not acked yet is applied to the new session.
   */
  private onMoved(reply: SessionHelloAck): void {
    this.localFile = null
    this.offlineExpiredTimer = null
    this.adopt(reply)
    this.discardCommands(pending => pending.ackVersion === null && !!pending.pausedEntry)
    this.pending = this.pending.filter(pending => pending.ackVersion === null)
    this.recompute()
    this.flush()
    this.notifyCommandSettled()
  }

  private requestMove(event: 'session:detach' | 'session:attach', request: { bringQueue?: boolean }, detached: boolean): Promise<SessionMoveResult> {
    if (this.move) return Promise.resolve({ ok: false, error: 'busy' })
    if (this.detached === detached) return Promise.resolve({ ok: true })
    if (this.connection !== 'online') return Promise.resolve({ ok: false, error: 'offline' })
    if (!this.canDetach()) return Promise.resolve({ ok: false, error: 'unsupported' })
    return new Promise(resolve => {
      const move: Move = { detached, before: new Set(this.pending), timedOut: false, resolve }
      this.move = move
      const epoch = this.epoch
      this.transport.request(event, request, REQUEST_TIMEOUT_MS, (_error: Error | null, reply?: SessionMoveAck) => {
        if (this.move !== move) return
        // Lost to a disconnect: the next hello says which session this device is in.
        if (!reply && (epoch !== this.epoch || this.connection !== 'online')) return
        if (!reply) {
          // The server may still have done it, and moved this socket. A hello says where it is.
          move.timedOut = true
          return this.connect()
        }
        this.move = null
        if (!reply.ok) return resolve({ ok: false, error: reply.error })
        this.onMoved(reply)
        resolve({ ok: true })
      })
    })
  }

  private settleMove(result: SessionMoveResult): void {
    const move = this.move
    this.move = null
    move?.resolve(result)
  }

  private canDetach(): boolean {
    return Boolean(this.player) && this.greeted && !this.transport.singleDevice
  }

  /** A device playback cannot be moved to: the session held here does not include it. */
  private outOfSession(deviceId: string): boolean {
    if (this.detached || this.transport.singleDevice) return deviceId !== this.device.id
    return this.devices.some(device => device.id === deviceId && device.detached !== undefined)
  }

  /**
   * Takes the session back after the server gave up on this device while it kept playing
   * offline, or ended tracks there: the server only accepts `trackEnded` from the active
   * device, so the transfer goes in just before the first one.
   */
  private reclaim(wasPlaying: boolean): boolean {
    if (!this.player) return false
    // An end whose acknowledgement was lost may already be in the snapshot.
    // Reclaim before the first end that still applies, after any earlier choice.
    let projected = this.server!.session
    let index = 0
    for (const pending of this.pending) {
      if (pending.command.type === 'trackEnded' && pending.command.entryId === projected.current?.id) break
      projected = this.replay(projected, pending)
      index += 1
    }
    const { current, activeDeviceId } = projected
    if (activeDeviceId !== null || !current) return false
    const ended = this.pending[index]
    // A different song left unclaimed by another device is not ours to start.
    if (!ended && (!wasPlaying || current.id !== this.local.current?.id || current.trackId !== this.local.current.trackId)) return false
    let play = true
    if (ended) {
      // A terminal stop keeps the same id. A lost acknowledgement must not restart
      // that song, but a repeat already playing offline still needs the output.
      const atEnd = current.durationMs > 0 && projected.positionMs >= current.durationMs
      const after = this.replay({ ...projected, activeDeviceId: this.device.id, playing: true }, ended)
      play = after.playing && (!atEnd || wasPlaying)
    }
    this.pending.splice(index, 0, {
      commandId: this.newCommandId(),
      command: { type: 'transfer', deviceId: this.device.id, play },
      engineEntry: { id: current.id, trackId: current.trackId },
      at: ended?.at ?? this.serverNow(),
      ackVersion: null,
      sentEpoch: null,
    })
    return true
  }

  /**
   * The server replays commands made offline as they arrive, so positions they anchored
   * there would lag behind the audio that kept playing here; the engine's position follows them.
   */
  private sendEnginePosition(): void {
    const status = this.player?.engine.getStatus()
    if (!status || status.state === 'idle') return
    const { activeDeviceId, playing, current } = this.rebase()
    if (activeDeviceId === this.device.id && playing && current && status.entryId === current.id && this.loadedTrack?.trackId === current.trackId) {
      this.seekFromEngine(current, status.positionMs)
    }
  }

  private seekFromEngine({ id, trackId }: Pick<QueueEntry, 'id' | 'trackId'>, positionMs: number): void {
    this.enqueue({ type: 'seek', positionMs }, this.newCommandId()).engineEntry = { id, trackId }
  }

  private engineGuard(pending: Pending): CommandEnvelope['ifPlayback'] {
    if (!pending.engineEntry) return undefined
    const { id: entryId, trackId } = pending.engineEntry
    return pending.command.type === 'transfer'
      ? { activeDeviceId: null, entryId, trackId }
      : { activeDeviceId: this.device.id, entryId, trackId, playing: true }
  }

  private disconnected(): void {
    if (this.preparation) this.stopEngine()
    this.attempt += 1
    this.setConnection('offline')
  }

  /**
   * Re-measures clock offset against the server (3 round trips, keeping the lowest RTT)
   * so long playback sessions do not accumulate local crystal drift.
   */
  resyncClock(): void {
    if (this.connection !== 'online') return
    this.syncClockBurst(this.attempt, 3, Infinity)
  }

  /** Takes `remaining` more samples, one after another. */
  private syncClock(attempt: number, remaining: number): void {
    if (remaining <= 0) return
    this.transport.request('time:sync', this.now(), REQUEST_TIMEOUT_MS, (_error, reply) => {
      if (attempt !== this.attempt || !reply) return
      this.addClockSample(reply.clientTime, reply.serverTime, this.now())
      this.syncClock(attempt, remaining - 1)
    })
  }

  private syncClockBurst(attempt: number, remaining: number, burstBestRtt: number): void {
    if (remaining <= 0) return
    this.transport.request('time:sync', this.now(), REQUEST_TIMEOUT_MS, (_error, reply) => {
      if (attempt !== this.attempt || !reply) return
      const receivedAt = this.now()
      const rtt = receivedAt - reply.clientTime
      let nextBest = burstBestRtt
      if (rtt >= 0 && rtt < nextBest) {
        nextBest = rtt
        this.bestRtt = rtt
        this.offset = reply.serverTime - (reply.clientTime + rtt / 2)
        this.clockMark = this.steadyNow ? { local: receivedAt, steady: this.steadyNow() } : null
        this.clockSettling = false
      }
      this.syncClockBurst(attempt, remaining - 1, nextBest)
    })
  }

  /** Keeps the offset from the round trip with the lowest RTT, the least skewed by asymmetry. */
  private addClockSample(sentAt: number, serverTime: number, receivedAt: number): void {
    const rtt = receivedAt - sentAt
    // A round trip the local clock was set during says nothing of the offset.
    if (rtt < 0 || rtt >= this.bestRtt) return
    this.bestRtt = rtt
    this.offset = serverTime - (sentAt + rtt / 2)
    // A step before this sample is in it already.
    this.clockMark = this.steadyNow ? { local: receivedAt, steady: this.steadyNow() } : null
    this.clockSettling = false
  }

  private onQueue(update: { version: number; queueVersion: number; queue: SessionQueue }): void {
    if (this.server && update.version <= this.server.version) return
    if (this.heldQueue && update.version < this.heldQueue.version) return
    this.heldQueue = { version: update.version, queue: update.queue }
    // The whole queue: whatever was missing, this is it.
    this.queueVersion = update.queueVersion
    this.outOfSync = false
  }

  /** Operations on the queue held, held like a whole queue until the state of the same version. */
  private onQueueOps(update: SessionQueueOps): void {
    if (!this.server || update.version <= this.server.version || this.outOfSync) return
    if (this.heldQueue && update.version < this.heldQueue.version) return
    // Small, so checked whole: a server's mistake asks for the queue rather than corrupting it.
    const base = this.heldQueue?.queue ?? splitSession(this.server.session).queue
    const queue = isValidSessionQueueOps(update) && update.baseQueueVersion === this.queueVersion && this.holdsScope(update.scope)
      ? applyQueueOps(base, update.ops, update.lengths)
      : null
    if (!queue) {
      this.outOfSync = true
      return this.requestSync()
    }
    this.heldQueue = { version: update.version, queue }
    this.queueVersion = update.queueVersion
  }

  /** `scope` is the session held here: a detached device's own counts versions of its own. */
  private holdsScope(scope: SessionScope): boolean {
    return this.detached ? scope.type === 'device' && scope.deviceId === this.device.id : scope.type === 'shared'
  }

  /** Asks for the whole session after operations did not apply, again every few seconds until it comes. */
  private requestSync(): void {
    if (this.syncing || this.connection !== 'online') return
    this.syncing = true
    const epoch = this.epoch
    this.transport.request('session:sync', {}, REQUEST_TIMEOUT_MS, (_error: Error | null, reply?: SessionSyncAck) => {
      // A hello since answered with the whole session.
      if (epoch !== this.epoch) return
      this.syncing = false
      if (!this.outOfSync) return
      if (reply?.ok && this.adoptSync(reply.snapshot)) return
      setTimer(() => {
        if (epoch === this.epoch && this.outOfSync) this.requestSync()
      }, RETRY_MS)
    })
  }

  /** Makes a `session:sync` answer the server state held here, when it is of this session and not older. */
  private adoptSync(snapshot: SessionSnapshot): boolean {
    if (!this.server || !this.holdsScope(snapshot.scope) || snapshot.version < this.server.version) return false
    const previous = this.server.session
    this.server = { version: snapshot.version, session: this.serverSession(snapshot.state, snapshot.queue) }
    this.stopped = null
    if (this.heldQueue && this.heldQueue.version <= snapshot.version) this.heldQueue = null
    this.queueVersion = snapshot.queueVersion
    this.outOfSync = false
    const discarded = this.prune(previous)
    this.recompute()
    if (discarded) this.notifyCommandSettled()
    return true
  }

  private onState(update: { version: number; state: SessionState }): void {
    if (!this.server || update.version <= this.server.version) return
    const previous = this.server.session
    let queue = splitSession(previous).queue
    if (this.heldQueue && this.heldQueue.version <= update.version) {
      queue = this.heldQueue.queue
      this.heldQueue = null
    }
    this.server = { version: update.version, session: this.serverSession(update.state, queue) }
    // A downloaded copy may already be playing when the server finishes preparing
    // the same recording and starts its clock. That update is not a remote seek.
    const ready = previous.current?.state === 'preparing' && update.state.current?.state === 'ready'
      && previous.current.id === update.state.current.id && previous.current.trackId === update.state.current.trackId
    const allowRetime = ready || this.pending.some(item => item.ackVersion === update.version && PLAYBACK_COMMANDS.has(item.command.type))
    const discarded = this.prune(previous)
    this.recompute({ allowRetime })
    if (discarded) this.notifyCommandSettled()
  }

  private enqueue(command: SessionCommand, commandId: string): Pending {
    if (PLAYBACK_COMMANDS.has(command.type)) {
      // A new playback choice supersedes a position still waiting for its entry.
      let remove = false
      for (let i = 0; i < this.pending.length; i += 1) {
        const item = this.pending[i]!
        if (item.pausedEntry && item.command.type === 'seek' && !(this.connection === 'online' && item.sentEpoch === this.epoch)) {
          remove = true
          break
        }
      }
      if (remove) {
        this.pending = this.pending.filter(item => !item.pausedEntry || item.command.type !== 'seek'
          || (this.connection === 'online' && item.sentEpoch === this.epoch))
      }
    }
    const pending = { commandId, command, at: this.serverNow(), ackVersion: null, sentEpoch: null }
    this.pending.push(pending)
    return pending
  }

  private flush(): void {
    if (this.connection !== 'online') return
    const pause = this.pending.findIndex(item => item.pausedEntry && item.command.type === 'pause')
    for (const [index, pending] of this.pending.entries()) {
      if (pending.sentEpoch === this.epoch) continue
      // Each playback command up to the pause needs the output and entry confirmed
      // by the previous command. A takeover can race even the first one after hello.
      const beforePause = index < pause && PLAYBACK_COMMANDS.has(pending.command.type)
      if (beforePause || pending.pausedEntry) {
        const correction = pending.command.type === 'seek' ? pending.pausedEntry : undefined
        if (index > 0) {
          if (!correction) return
          continue
        }
        const held = this.server!.session
        // An acknowledgement lost on disconnect retries the same transition.
        const entryId = pending.fromEntryId !== undefined ? pending.fromEntryId : held.current?.id ?? null
        if (beforePause) pending.fromEntryId = entryId
        // A preparing entry ignores seeks. Queue edits can still go through.
        if (correction && held.current?.state !== 'ready') continue
        const clock = { anchorAt: held.anchorAt, positionMs: held.positionMs }
        if (pending.pausedEntry && held.current?.state === 'ready') pending.pausedEntry = { ...pending.pausedEntry, clock }
        this.send(pending, this.engineGuard(pending) ?? {
          activeDeviceId: held.activeDeviceId === null ? null : this.device.id,
          entryId,
          ...(correction ? { trackId: correction.trackId, playing: false, ...clock } : {}),
        })
      } else this.send(pending, this.engineGuard(pending))
    }
  }

  private send(pending: Pending, ifPlayback = pending.ifPlayback): void {
    const epoch = this.epoch
    pending.sentEpoch = epoch
    const guard = ifPlayback ? {
      ...(this.supportsIfPlayback ? { ifPlayback } : {}),
      ...(ifPlayback.activeDeviceId === this.device.id && ifPlayback.entryId ? { ifActiveEntryId: ifPlayback.entryId } : {}),
    } : {}
    this.transport.request('session:command', { commandId: pending.commandId, command: pending.command, ...guard }, COMMAND_TIMEOUT_MS, (_error, ack) => {
      if (epoch !== this.epoch) return
      if (ack) return this.onAck(pending, ack)
      // Lost while still connected: give up on it. Lost to a disconnect: it is re-sent after the next hello.
      if (this.connection === 'online') this.drop(pending)
    })
  }

  private onAck(pending: Pending, ack: CommandAck): void {
    if (!this.pending.includes(pending)) return
    if (!ack.ok) return this.drop(pending)
    pending.ackVersion = ack.version
    const count = this.pending.length
    this.prune()
    if (this.pending.length !== count) this.recompute()
    this.settle(pending, true)
    this.notifyCommandSettled()
  }

  private drop(pending: Pending): void {
    const playback = PLAYBACK_COMMANDS.has(pending.command.type)
    this.discardCommands(item => item === pending || (playback && !!item.pausedEntry && item.command.type === 'seek'))
    this.recompute()
    this.notifyCommandSettled()
  }

  private onPendingSettled(pending: Pending, listener: (ok: boolean) => void): void {
    const previous = pending.settled
    pending.settled = previous
      ? ok => {
          try {
            previous(ok)
          } finally {
            listener(ok)
          }
        }
      : listener
  }

  private settle(pending: Pending, ok: boolean): void {
    const settled = pending.settled
    pending.settled = undefined
    settled?.(ok)
  }

  private discardCommands(discard: (pending: Pending) => boolean): boolean {
    let discarded = false
    this.pending = this.pending.filter(pending => {
      if (!discard(pending)) return true
      discarded = true
      this.settle(pending, false)
      return false
    })
    return discarded
  }

  /** Forgets commands the server state already includes. Returns whether any were discarded. */
  private prune(previous?: Session): boolean {
    if (!this.server) return false
    const { version, session: { current } } = this.server
    // An entry change before the acknowledgement belongs to another command. A
    // retry's acknowledgement names the latest version, even if it selected an older
    // entry. Don't apply the remaining offline skips or pause to the new selection.
    let discarded = false
    const first = this.pending[0]
    if (previous && previous.current?.id !== current?.id && first?.fromEntryId !== undefined
      && first.sentEpoch === this.epoch && first.ackVersion === null) {
      const pause = this.pending.findIndex(item => item.pausedEntry && item.command.type === 'pause')
      if (pause >= 0) {
        const beforePause = new Set(this.pending.slice(0, pause))
        discarded = this.discardCommands(item => !!item.pausedEntry || (beforePause.has(item) && PLAYBACK_COMMANDS.has(item.command.type)))
      }
    }
    let selected = false
    this.pending = this.pending.filter(pending => {
      if (pending.ackVersion !== null && pending.ackVersion <= version) {
        if (pending.command.type === 'playTracks') selected = !!current?.id.startsWith(`${pending.commandId}.`)
        else if (pending.fromEntryId !== undefined && pending.ackVersion === version && pending.fromEntryId !== current?.id) selected = true
        return false
      }
      // Each confirmed choice can land on a different row. The pause follows it,
      // but only the recording we heard inherits the position, even several skips later.
      const entry = pending.pausedEntry
      if (selected && current && entry) pending.pausedEntry = { id: current.id, trackId: entry.trackId }
      return true
    })
    return discarded
  }

  private matchesPausedEntry(session: Session, pending: Pending, selected = false): boolean {
    const { current } = session
    const entry = pending.pausedEntry!
    const output = entry.unclaimed ? null : this.device.id
    return session.activeDeviceId === output && !!current && current.state !== 'failed' && !current.blocked
      && (selected || current.id === entry.id) && (pending.command.type === 'pause' || current.trackId === entry.trackId)
  }

  private withoutExpiredOfflineTimer(session: Session): Session {
    const expired = this.offlineExpiredTimer
    if (!expired || this.connection === 'online') return session
    const timer = session.sleepTimer
    if (timer?.kind !== 'time' || timer.endsAt !== expired.endsAt || timer.durationMs !== expired.durationMs) return session
    return withoutSleepTimer(session)
  }

  private rebase(stoppedAt = this.stopped?.at): Session {
    let session = this.withLocalFile(this.server?.session ?? createInitialSession())
    if (stoppedAt !== undefined && this.player && session.activeDeviceId === this.device.id && session.playing) {
      session = { ...session, playing: false, positionMs: positionAt(session, stoppedAt), anchorAt: stoppedAt }
    }
    for (const pending of this.pending) session = this.withLocalFile(this.replay(session, pending))
    this.rebaseNeeded = false
    return this.withoutExpiredOfflineTimer(session)
  }

  private replay(session: Session, pending: Pending): Session {
    const guard = this.engineGuard(pending)
    if (guard && (session.activeDeviceId !== guard.activeDeviceId || session.current?.id !== guard.entryId
      || session.current?.trackId !== guard.trackId || (guard.playing && !session.playing))) return session
    if (pending.pausedEntry) {
      // Until its acknowledgement, a pending choice can also change the entry locally.
      const selected = session.current?.id !== this.server?.session.current?.id
      if (!this.matchesPausedEntry(session, pending, selected)) return session
      // Time between offline commands wasn't spent listening to a replacement.
      if (pending.command.type === 'pause' && pending.pausedEntry.trackId !== session.current?.trackId) {
        return { ...session, playing: false }
      }
      // A preparing entry can't be sought yet. Keep showing where this device paused.
      if (pending.command.type === 'seek' && !session.playing && session.current?.state === 'preparing') {
        return { ...session, positionMs: pending.command.positionMs }
      }
    }
    return reduceParsedSession(session, {
      command: pending.command,
      now: pending.at,
      commandId: pending.commandId,
      deviceId: this.playDeviceId(),
      activeDeviceAway: this.isAway(session.activeDeviceId),
    })
  }

  private recompute({ seek = false, appended, allowRetime = false }: { seek?: boolean; appended?: Pending; allowRetime?: boolean } = {}): void {
    const previous = this.local
    const first = this.pending[0]
    const held = this.server?.session
    let discarded = false
    // Only now has the server confirmed every command before this pause or seek.
    if (first?.pausedEntry && held) {
      appended = undefined
      const { clock } = first.pausedEntry
      if (!this.matchesPausedEntry(held, first) || (first.command.type === 'seek' && held.playing)) {
        discarded = this.discardCommands(item => !!item.pausedEntry)
      } else if (clock && (clock.anchorAt !== held.anchorAt || clock.positionMs !== held.positionMs)) {
        // A seek arrived while the pause or correction was in flight, possibly across a disconnect.
        discarded = this.discardCommands(item => !!item.pausedEntry && item.command.type === 'seek')
      }
    }
    const next = appended && !this.rebaseNeeded && !first?.pausedEntry
      ? this.replay(this.local, appended)
      : this.rebase()
    const wasPlayingHere = previous.playing && previous.activeDeviceId === this.device.id
    if (this.connection !== 'online' && !wasPlayingHere && next.playing
      && Boolean(this.player) && next.activeDeviceId === this.device.id
      && next.sleepTimer?.kind === 'time' && this.serverNow() >= next.sleepTimer.endsAt) {
      this.offlineExpiredTimer = { endsAt: next.sleepTimer.endsAt, durationMs: next.sleepTimer.durationMs }
    }
    this.local = this.withoutExpiredOfflineTimer(next)
    const file = this.localFile
    const current = this.local.current
    if (file && (!this.isActive() || current?.id !== file.entry.id || current.trackId !== file.entry.trackId
      || current.blocked || current.state === 'failed'
      || (this.connection === 'online' && held?.current?.id === current.id && held.current.state === 'ready'))) this.localFile = null
    // Keep the session clock at the speed an AirPlay or fixed-speed output actually plays.
    const resetRate = this.greeted && this.local.rate !== 1 && this.isActive()
      && (this.airPlay || !this.player?.engine.setRate)
    if (resetRate) {
      const ratePending = this.enqueue({ type: 'setRate', rate: 1 }, this.newCommandId())
      this.local = !this.rebaseNeeded && !this.pending[0]?.pausedEntry
        ? this.replay(this.local, ratePending)
        : this.rebase()
    }
    const becameReady = this.newlyReadyTrackIds(previous, this.local)
    if (becameReady.length > 0) {
      for (const id of becameReady) {
        this.forgotten += 1
        this.forgottenAt.delete(id)
        this.forgottenAt.set(id, this.forgotten)
        for (const key of [...this.descriptors.keys()]) if (key.startsWith(`${id}:`)) this.descriptors.delete(key)
      }
      this.player?.onEntryReady?.(becameReady)
    }
    this.publish()
    this.syncEngine(previous, seek, allowRetime)
    if (discarded) this.notifyCommandSettled()
    if (resetRate || (first && first.sentEpoch !== this.epoch)) this.flush()
  }

  // Store

  private newlyReadyTrackIds(before: Session, after: Session): string[] {
    if (
      before.current === after.current
      && before.manual === after.manual
      && before.queue === after.queue
      && before.autoplayQueue === after.autoplayQueue
    ) return []
    let preparing: Set<string> | null = null
    const collectPreparing = (list: readonly QueueEntry[]) => {
      for (let i = 0; i < list.length; i += 1) {
        const entry = list[i]!
        if (entry.state === 'preparing') (preparing ??= new Set()).add(entry.id)
      }
    }
    if (before.current?.state === 'preparing') (preparing = new Set()).add(before.current.id)
    collectPreparing(before.manual)
    collectPreparing(before.queue)
    collectPreparing(before.autoplayQueue)
    if (!preparing) return []

    let ready: Set<string> | null = null
    const collectReady = (list: readonly QueueEntry[]) => {
      for (let i = 0; i < list.length; i += 1) {
        const entry = list[i]!
        if (entry.state === 'ready' && preparing!.has(entry.id)) (ready ??= new Set()).add(entry.trackId)
      }
    }
    if (after.current?.state === 'ready' && preparing.has(after.current.id)) (ready = new Set()).add(after.current.trackId)
    collectReady(after.manual)
    collectReady(after.queue)
    collectReady(after.autoplayQueue)
    return ready ? [...ready] : []
  }

  private publish(): void {
    const { state, queue } = splitSession(this.local)
    const previous = this.snapshot
    const session = shallowEqual(previous.session, state) ? previous.session : state
    const queueHalf = shallowEqual(previous.queue, queue) ? previous.queue : queue
    const isActiveDevice = this.isActive()
    const canDetach = this.canDetach()
    const canSetSleepTimer = this.greeted
    const canJam = this.supportsGuestRemotes && !this.detached
    const canUndo = this.greeted
    const canSetRate = this.greeted && !this.airPlay
      && (!this.player || Boolean(this.player.engine.setRate) || !isActiveDevice)
    const outage = this.outage()
    const away = this.away(previous.away)
    const signal = this.signal(previous.signal)
    this.sendSignal(signal)
    if (
      session === previous.session && queueHalf === previous.queue && this.devices === previous.devices
      && this.connection === previous.connection && isActiveDevice === previous.isActiveDevice
      && this.detached === previous.detached && canDetach === previous.canDetach && canSetSleepTimer === previous.canSetSleepTimer && canUndo === previous.canUndo
      && canSetRate === previous.canSetRate && canJam === previous.canJam && outage === previous.outage && away === previous.away && signal === previous.signal
    ) return
    this.snapshot = {
      session, queue: queueHalf, devices: this.devices, connection: this.connection, isActiveDevice, detached: this.detached, canDetach,
      canSetSleepTimer, canSetRate, canUndo, canJam, outage, away, signal,
    }
    for (const listener of [...this.listeners]) listener()
  }

  /**
   * The signal path to show: this device's while it plays the current entry, else the
   * active device's report about it. `previous` is kept while it says the same.
   */
  private signal(previous: SignalPath | null): SignalPath | null {
    const current = this.local.current
    let signal: SignalPath | null = null
    if (this.isActive()) {
      const descriptor = current && this.inEngine.get(current.id)
      if (current && descriptor) {
        const albumContext = this.inAlbumContext(current, this.local)
        const normalization = {
          mode: this.normalization,
          targetLufs: this.normalizationTarget,
          ...appliedGain(this.normalization, descriptor.normalization, this.gainContext(albumContext)),
        }
        signal = { ...signalReport(current.id, descriptor, normalization, descriptor.url.startsWith('file:')), deviceId: this.device.id }
      }
    } else {
      const remote = this.remoteSignal
      if (remote && remote.entryId === current?.id && remote.deviceId === this.local.activeDeviceId) signal = remote
    }
    if (signal === previous || (signal && previous && sameSignalPath(signal, previous))) return previous
    return signal
  }

  /**
   * Tells the server what this device plays, when it is the active device and that changed.
   * Only once the server's own state has the entry current on this device: it drops a report
   * about any other, so one sent ahead of the `trackEnded` or `transfer` that gets it there
   * would be lost. That state's arrival publishes again.
   */
  private sendSignal(signal: SignalPath | null): void {
    if (this.server?.session.activeDeviceId !== this.device.id) this.sentSignal = null
    if (!signal || signal.deviceId !== this.device.id || this.connection !== 'online') return
    const held = this.server?.session
    if (held?.current?.id !== signal.entryId || held.activeDeviceId !== this.device.id) return
    if (this.sentSignal && sameSignalPath(signal, this.sentSignal)) return
    this.sentSignal = signal
    const { deviceId: _deviceId, ...report } = signal
    this.transport.signal(report)
  }

  private setDevices(devices: DeviceInfo[]): void {
    this.devices = devices
    if (this.pending.length > 0) this.rebaseNeeded = true
    for (const device of devices) {
      this.seen.delete(device.id)
      this.seen.set(device.id, device)
    }
    for (const id of this.seen.keys()) {
      if (this.seen.size <= REMEMBERED_DEVICES) break
      this.seen.delete(id)
    }
  }

  /** Whether `deviceId` is another device missing from the live list while this client is online. */
  private isAway(deviceId: string | null): boolean {
    return this.connection === 'online' && deviceId !== null && deviceId !== this.device.id
      && !this.devices.some(device => device.id === deviceId)
  }

  /**
   * The active device, when the session names one the live list leaves out. Only an online
   * client's list is current, so only it can tell. `previous` is kept while it says the same.
   */
  private away(previous: AwayDevice | null): AwayDevice | null {
    const id = this.local.activeDeviceId
    if (!this.isAway(id) || id === null) return null
    const device = this.seen.get(id) ?? null
    return previous?.id === id && previous.device === device ? previous : { id, device }
  }

  /**
   * The outage told by the server while the session is still paused on it. The server sends
   * `playback.unavailable` just before the state that pauses, so a listener sees the pause
   * and its reason together; until that state arrives the outage is kept, not shown. Once
   * the session plays again (here or elsewhere) or moves to another entry, it is forgotten.
   */
  private outage(): SessionOutage | null {
    const told = this.told
    if (!told) return null
    const { current, playing } = this.local
    const on = told.outage.trackId === null || current?.trackId === told.outage.trackId
    if (on && !playing && current?.state === 'failed') {
      told.shown = true
      return told.outage
    }
    if (!told.shown && on) return null
    this.told = null
    return null
  }

  private setConnection(connection: ConnectionStatus): void {
    if (this.connection !== connection && this.pending.length > 0) this.rebaseNeeded = true
    this.connection = connection
    this.publish()
  }

  private isActive(): boolean {
    return Boolean(this.player) && this.local.activeDeviceId === this.device.id
  }

  /** Only a device that can play may become active. */
  private playDeviceId(): string | undefined {
    return this.player ? this.device.id : undefined
  }

  private newCommandId(): string {
    this.serial += 1
    return `${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${this.serial.toString(36)}`
  }

  // Engine

  private syncEngine(previous: Session, forceSeek: boolean, allowRetime = false): void {
    if (!this.player) return
    if (this.stopped?.holdEngine) return
    const { engine } = this.player
    const session = this.local
    const current = session.current
    this.followFade(this.isActive() && session.playing && session.sleepTimer !== undefined)
    if (!this.isActive() || !current || current.state !== 'ready' || current.blocked) {
      if (this.preparation && !this.isActive() && current?.id === this.preparation.entry.id && current.state === 'ready' && !current.blocked) return
      return this.stopEngine()
    }
    this.preparation = null
    this.takeover = null

    const status = engine.getStatus()
    this.applyRate()
    const waiting = status.state === 'loading' || status.state === 'buffering'
    const running = status.state === 'playing' || waiting
    const trackChanged = this.loadedTrack !== null && this.loadedTrack.entryId === current.id && this.loadedTrack.trackId !== current.trackId
    const alreadyLoading = this.loadingTarget?.entryId === current.id && this.loadingTarget.trackId === current.trackId
    // Returning to a loaded song can leave a lookup alive until that next song is playing gaplessly.
    if (this.loadingTarget && !alreadyLoading) this.cancelPendingLoad()
    if (status.entryId !== current.id || trackChanged) {
      // Jumping past the preload must disarm it before the new song's lookup.
      // Keep it when the engine can promote it directly into the requested load.
      if (this.preloadTarget !== null && (this.preloadTarget !== current.id || this.preloadTrackId !== current.trackId)) {
        this.preloadToken += 1
        this.preloadTarget = null
        this.preloadTrackId = null
        engine.preload(null)
      }
      if (this.deferredRefusalEntryId === current.id && this.connection === 'online' && this.isOptimisticEntry(current.id)) return
      if (this.deferredRefusalEntryId === current.id) this.deferredRefusalEntryId = null
      // As for an engine error below: only play or a seek tries a refused entry again.
      const retry = this.refusedEntryId !== current.id || trackChanged || forceSeek || (session.playing && !previous.playing)
      const fromStart = previous.current?.id === current.id && previous.current.state === 'preparing'
        && current.state === 'ready' && session.positionMs === 0
      if (retry && !alreadyLoading) void this.load(current, { fromStart })
      // Until the new descriptor arrives, the old entry can still be audible.
      if (!session.playing && running) engine.pause()
      return
    }
    if (status.state === 'error') {
      // The engine cannot recover a failed entry. Pressing play again or seeking retries it
      // with a fresh descriptor; other updates (such as the stall the error report causes) do not.
      const retry = forceSeek || (session.playing && !previous.playing)
      if (retry && !alreadyLoading) void this.load(current)
      return
    }
    const moved = previous.current?.id !== current.id || previous.positionMs !== session.positionMs || previous.anchorAt !== session.anchorAt
    if (forceSeek || moved) {
      const now = this.serverNow()
      const expected = positionAt(session, now)
      // Re-anchoring the same running clock (such as `restartClock` after a brief disconnect)
      // is not a seek: keep a loading or buffering engine where it is and let its report correct it.
      const sameClock = !forceSeek
        && previous.current?.id === current.id
        && previous.activeDeviceId === this.device.id
        && previous.playing && session.playing
        && !previous.stalled && !session.stalled
        && Math.abs(expected - positionAt(previous, now)) <= this.driftThresholdMs
      // The server anchored the clock where this device's engine said it was. The engine was
      // there and has played on since, at its own speed: it is the clock, not off it. Seeking it
      // to the anchor would seek it to a moment that report was already late for (a busy
      // JavaScript thread hears the engine late), its buffering would be reported, come back
      // and be sought to in turn, and playback would jump back and forth for as long as it lasts.
      const echo = !forceSeek && previous.current?.id === current.id
        && previous.playing === session.playing && this.isEcho(session)
      // The same position, anchored later: the server heard this device's own seek or play (or
      // its return after the connection dropped) a while after the engine acted on it, and
      // anchors it on arrival. The engine is ahead of that anchor by the time it took, not off.
      // A matching acknowledgement, hello or readiness update qualifies. Another
      // device can restart the song from that same position immediately afterwards.
      const retimed = !forceSeek && allowRetime
        && previous.current?.id === current.id
        && previous.activeDeviceId === this.device.id
        && previous.playing && session.playing
        && session.positionMs === previous.positionMs && session.anchorAt > previous.anchorAt
      // While the clock settles, only a seek someone asked for moves the engine.
      if (forceSeek || (!this.clockSettling && !sameClock && !echo && !retimed && Math.abs(expected - status.positionMs) > this.driftThresholdMs)) engine.seek(expected)
    }
    // A paused player can still be loading or buffering a seek. Tell it to start
    // once on resume, without replaying the command for ordinary buffer underruns.
    if (session.playing && (!running || (waiting && !previous.playing))) engine.play()
    if (!session.playing && running) engine.pause()
    this.applyGain(current)
    this.preloadNext()
  }

  private applyRate(): void {
    const rate = this.airPlay ? 1 : this.local.rate
    if (!this.player?.engine.setRate || rate === this.engineRate) return
    this.engineRate = rate
    this.player.engine.setRate(rate)
  }

  private stopEngine(disposing = false): void {
    this.preparation = null
    this.lastReport = null
    if (!this.player) return
    // What was buffered for a takeover is dropped once another entry plays elsewhere.
    if (this.takeover !== null && (disposing || this.takeover !== this.local.current?.id)) {
      this.takeover = null
      this.player.engine.preload(null)
    }
    this.cancelPendingLoad()
    this.loadedTrack = null
    this.refusedEntryId = null
    this.deferredRefusalEntryId = null
    this.preloadToken += 1
    this.preloadTarget = null
    this.preloadTrackId = null
    this.refreshPreload = false
    this.engineState = 'idle'
    this.gain = null
    this.fade = null
    this.lastReport = null
    this.inEngine.clear()
    if (this.player.engine.getStatus().state !== 'idle') this.player.engine.stop()
  }

  /** Prepares the receiver silently without changing the confirmed output. */
  private async prepareHandoff(request: SessionHandoffPrepare): Promise<void> {
    if (!this.player || this.connection !== 'online' || this.isActive() || this.local.current?.id !== request.entry.id) return
    const { entry, deadlineAt } = request
    if (this.preparation) this.stopEngine()
    this.preparation = request
    try {
      const descriptor = await this.describe(entry)
      if (this.preparation !== request || this.serverNow() >= deadlineAt) return
      const { engine, baseUrl } = this.player
      this.hold(entry.id, descriptor)
      // A paused native decoder queues PCM with the gain given to load. Muting that
      // buffer would cut off the first samples even after the transfer is confirmed.
      this.gain = this.player.prepareHandoffPaused ? this.gainOf(entry, descriptor, this.local) : 0
      this.applyRate()
      const startMs = positionAt({ ...this.local, current: entry, ...request }, this.serverNow())
      const autoplay = request.playing && !this.player.prepareHandoffPaused
      engine.load({ entryId: entry.id, url: streamUrl(baseUrl, descriptor), startMs, autoplay, gain: this.gain, media: mediaOf(descriptor) })
      this.loadedTrack = { entryId: entry.id, trackId: entry.trackId }
    } catch {
      if (this.preparation === request) this.reportPreparation(request, 'error', 0)
    }
  }

  private reportPreparation(request: SessionHandoffPrepare, status: EngineReport['status'], positionMs: number): void {
    if (this.connection === 'online') {
      this.transport.report({ entryId: request.entry.id, handoffId: request.id, status, positionMs, at: this.serverNow() })
    }
  }

  private cancelPendingLoad(): void {
    this.loadToken += 1
    this.clearDescribeStallTimer()
    this.loadingTarget = null
  }

  private clearDescribeStallTimer(): void {
    if (this.describeStallTimer === null) return
    clearTimer(this.describeStallTimer)
    this.describeStallTimer = null
  }

  /**
   * Whether `entryId` was synthesized optimistically by a pending command whose resulting
   * server state has not arrived yet (kept in `pending` until `prune` sees `version >= ackVersion`).
   */
  private isOptimisticEntry(entryId: string): boolean {
    return this.pending.some(item => entryId.startsWith(`${item.commandId}.`))
  }

  private async load(entry: QueueEntry, options?: { fromStart?: boolean }): Promise<void> {
    const { engine, baseUrl } = this.player!
    const token = ++this.loadToken
    this.clearDescribeStallTimer()
    this.refusedEntryId = null
    this.deferredRefusalEntryId = null
    const asked = this.local
    const prior = this.unloaded?.entryId === entry.id
      && this.unloaded.anchorAt === asked.anchorAt && this.unloaded.anchorMs === asked.positionMs
      ? this.unloaded
      : null
    const startMs = options?.fromStart ? 0 : (prior ? prior.startMs : this.startPosition(asked))
    this.loadingTarget = { entryId: entry.id, trackId: entry.trackId, startMs, anchorMs: asked.positionMs, anchorAt: asked.anchorAt }
    this.describeStallTimer = setTimer(() => {
      this.describeStallTimer = null
      if (token === this.loadToken && this.loadingTarget?.entryId === entry.id) {
        this.reportLoadFailure(entry, 'buffering', startMs)
      }
    }, DESCRIBE_STALL_MS)
    let descriptor: PlaybackDescriptor
    try {
      descriptor = await this.describe(entry)
    } catch (error) {
      if (token === this.loadToken) this.clearDescribeStallTimer()
      if (token !== this.loadToken) return
      this.loadingTarget = null
      if (this.local.current?.id !== entry.id || this.local.current.trackId !== entry.trackId) return
      const refused = isRefusal(error)
      // Whatever the engine still holds is the entry before this one; it must not go on playing.
      if (engine.getStatus().entryId !== entry.id && engine.getStatus().state !== 'idle') engine.stop()
      // A local restore prepares a paused entry for the lock screen. If it is not available
      // offline, leave it in place and wait for Play. Skipping could start the next download.
      if (this.transport.singleDevice && !this.local.playing) {
        this.refusedEntryId = entry.id
        return
      }
      if (refused && this.connection === 'online' && this.isOptimisticEntry(entry.id)) {
        // Optimistic `playTracks` from stale availability cache can race the server's transition to
        // `preparing` (on-demand acquisition). Wait for the server's ack/state instead of aborting.
        this.deferredRefusalEntryId = entry.id
        this.reportLoadFailure(entry, 'buffering', startMs)
        return
      }
      const willRetry = !refused
      this.reportLoadFailure(entry, willRetry ? 'buffering' : 'error', startMs)
      if (willRetry && this.unloaded?.entryId !== entry.id) {
        this.unloaded = { entryId: entry.id, anchorAt: asked.anchorAt, anchorMs: asked.positionMs, startMs }
      }
      if (willRetry) {
        setTimer(() => {
          if (token === this.loadToken) this.syncEngine(this.local, false)
        }, RETRY_MS)
      } else {
        this.refusedEntryId = entry.id
      }
      this.playbackFailure(entry, () => this.player!.onLoadError?.(entry, error, willRetry))
      return
    }
    if (token === this.loadToken) this.clearDescribeStallTimer()
    if (token !== this.loadToken) return
    this.loadingTarget = null
    const session = this.local
    if (session.current?.id !== entry.id || session.current.trackId !== entry.trackId) return
    this.hold(entry.id, descriptor)
    this.gain = this.gainOf(entry, descriptor, session)
    // Time spent resolving playback or waiting to retry is not time played: start where the
    // load began unless the session was moved elsewhere meanwhile.
    const unloaded = this.unloaded
    this.unloaded = null
    const waited = unloaded?.entryId === entry.id && unloaded.anchorAt === session.anchorAt && unloaded.anchorMs === session.positionMs
    const keepStart = waited
      || (session.anchorAt === asked.anchorAt && session.positionMs === asked.positionMs)
      || (session.stalled && session.positionMs === startMs)
      || (asked.positionMs === 0 && session.positionMs === 0 && !session.stalled && startMs === 0)
    const loadStartMs = keepStart ? (waited ? unloaded.startMs : startMs) : this.startPosition(session)
    // What the engine fades by carries over from whatever played before; this entry starts at today's.
    this.applyFade()
    // load() can publish a status synchronously. A recording substituted under
    // the same entry id is already the one being loaded when that happens.
    this.loadedTrack = { entryId: entry.id, trackId: entry.trackId }
    try {
      engine.load({
        entryId: entry.id,
        url: streamUrl(baseUrl, descriptor),
        startMs: loadStartMs,
        autoplay: session.playing,
        gain: this.gain,
        media: mediaOf(descriptor),
      })
    } catch (error) {
      this.loadedTrack = null
      this.refusedEntryId = entry.id
      this.reportLoadFailure(entry, 'error', loadStartMs)
      this.playbackFailure(entry, () => this.player!.onLoadError?.(entry, error, false))
      return
    }
    this.preloadNext()
    // The signal path follows what the engine now holds.
    this.publish()
  }

  /**
   * Where a load starts: where the session clock is, except for an entry that has only just
   * started. Its clock has run the few milliseconds the load took to begin, but an exact
   * seek that short makes a streaming player drop its buffer (a preloaded one included)
   * and fetch again, which costs a second or two of silence. Starting at 0 is inaudibly
   * different, and the engine's first report puts the clock right.
   */
  private startPosition(session: Session): number {
    const expected = positionAt(session, this.serverNow())
    return session.positionMs === 0 && expected < this.driftThresholdMs ? 0 : expected
  }

  /** Preloads the entry `trackEnded` would start, so the engine can continue without a gap. */
  private preloadNext(): void {
    const { engine, baseUrl, canPreload } = this.player!
    const session = this.local
    const current = session.current
    if (!current) return
    // A song queued after a terminal stop belongs to the next play. A repeated
    // boundary callback must not be able to promote it from the stopped entry.
    const stopped = !session.playing && engine.getStatus().state === 'ended'
    const peeked = stopped ? null : peekNextEntry(session, this.endCommandId(current.id))
    const next = peeked && peeked.playing && peeked.entry.id !== current.id && peeked.entry.state === 'ready' && !peeked.entry.blocked
      ? peeked.entry
      : null
    const changed = (next?.id ?? null) !== this.preloadTarget || (next?.trackId ?? null) !== this.preloadTrackId
    if (!changed && !this.refreshPreload) return
    // A gapless engine can advance before the replacement resolves, even if it never
    // resolves. A preload promoted to current has already left the engine's next slot.
    const obsolete = changed && this.preloadTarget !== null && this.preloadTarget !== current.id
    // A restriction can arrive before the queue flag. Keep a usable buffer through
    // an ordinary refresh, but disarm a forbidden one even if the lookup fails.
    const restricted = next && canPreload?.(next.trackId) === false
    this.refreshPreload = false
    const token = ++this.preloadToken
    if (!next || obsolete || restricted) {
      // An engine already over the boundary can synchronously report the old
      // preload as playing. Keep its identity until that callback has run.
      engine.preload(null)
      if (token !== this.preloadToken || this.local.current?.id !== current.id) return
    }
    this.preloadTarget = next?.id ?? null
    this.preloadTrackId = next?.trackId ?? null
    // Retain the target so unblocking this track can retry it. A speculative
    // lookup could beat the block to the server and arm the old file again.
    if (!next || restricted) return
    const nextFromManual = peeked!.fromManual
    this.describe(next).then(
      descriptor => {
        if (token !== this.preloadToken || this.preloadTarget !== next.id || !this.isActive()) return
        this.hold(next.id, descriptor)
        engine.preload({
          entryId: next.id, url: streamUrl(baseUrl, descriptor), gain: this.gainOf(next, descriptor, session), media: mediaOf(descriptor),
          continuesAlbum: this.followsInAlbum(current, next, session, nextFromManual),
        })
      },
      error => {
        if (token !== this.preloadToken || this.preloadTarget !== next.id || !this.isActive()) return
        // The server may know a restriction the local catalog hasn't seen yet.
        if (!changed && error instanceof ApiError && error.status === 403) engine.preload(null)
        // A refusal is the server's answer for this entry; asking again on every session
        // change would get the same one. It stays the target, so only a new target or
        // `forgetPlayback` asks again, and the entry's own load reports the refusal.
        if (!isRefusal(error)) this.refreshPreload = true
      },
    )
  }

  /** Remembers what an entry handed to the engine was resolved to, and drops the entries the engine no longer has. */
  private hold(entryId: string, descriptor: PlaybackDescriptor): void {
    this.inEngine.set(entryId, descriptor)
    for (const id of [...this.inEngine.keys()]) {
      if (id !== entryId && id !== this.local.current?.id && id !== this.preloadTarget) this.inEngine.delete(id)
    }
  }

  private endCommandId(entryId: string): string {
    if (this.endCommand?.entryId !== entryId) this.endCommand = { entryId, commandId: this.newCommandId() }
    return this.endCommand.commandId
  }

  private describe(entry: QueueEntry): Promise<ResolvedPlayback> {
    const key = descriptorKey(entry)
    const cached = this.descriptors.get(key)
    if (cached && Date.parse(cached.expiresAt) - DESCRIPTOR_MARGIN_MS > this.serverNow()) return Promise.resolve(cached)
    const begun = this.forgotten
    const flightKey = `${this.allForgottenAt}:${this.forgottenAt.get(entry.trackId) ?? 0}:${key}`
    const existing = this.describing.get(flightKey)
    if (existing) return existing
    const run = this.player!.resolvePlayback(entry).then(
      descriptor => {
        if (this.describing.get(flightKey) === run) this.describing.delete(flightKey)
        // Where it plays from may have changed while it was asked: good for this load, not for the next.
        if (this.allForgottenAt > begun || (this.forgottenAt.get(entry.trackId) ?? 0) > begun) return descriptor
        this.descriptors.delete(key)
        this.descriptors.set(key, descriptor)
        if (this.descriptors.size > DESCRIPTOR_CACHE_SIZE) this.descriptors.delete(this.descriptors.keys().next().value!)
        return descriptor
      },
      error => {
        if (this.describing.get(flightKey) === run) this.describing.delete(flightKey)
        throw error
      },
    )
    this.describing.set(flightKey, run)
    return run
  }

  private gainOf(entry: QueueEntry, descriptor: PlaybackDescriptor | undefined, session: Session): number {
    const volume = this.systemVolume ? 1 : session.volumes[this.device.id] ?? 1
    const albumContext = this.inAlbumContext(entry, session)
    // An engine that fades everything itself gets the sleep timer's fade on its own (`applyGain`).
    const fade = entry.id === session.current?.id && !this.player?.engine.setFade ? this.fadeOf(session) : 1
    return volume * fade * appliedGain(this.normalization, descriptor?.normalization, this.gainContext(albumContext)).gain
  }

  /** What normalization depends on besides the song: the same for the gain applied and the one reported. */
  private gainContext(albumContext: boolean): GainContext {
    return { albumContext, canBoost: this.player?.canBoost ?? false, limiter: this.player?.limiter ?? false, targetLufs: this.normalizationTarget }
  }

  private inAlbumContext(entry: QueueEntry, session: Session): boolean {
    return !session.shuffle && session.context?.type === 'album' && session.context.id === entry.albumId
  }

  /**
   * `next` follows `current` on their album, in the album's order: both are played as part of
   * it (`inAlbumContext`) and neither was queued by hand (`fromManual`). Such a pair is never
   * crossfaded, so an album meant to play gapless does.
   */
  private followsInAlbum(current: QueueEntry, next: QueueEntry, session: Session, nextFromManual: boolean): boolean {
    return !session.fromManual && !nextFromManual && current.albumId !== null && current.albumId === next.albumId && this.inAlbumContext(current, session) && this.inAlbumContext(next, session)
  }

  /**
   * The sleep timer's fade for `session`'s current entry, measured from the engine's own
   * position while it plays that entry: it is what the listener hears end.
   */
  private fadeOf(session: Session): number {
    if (!session.sleepTimer) return 1
    const status = this.player?.engine.getStatus()
    const engineMs = status && status.entryId === session.current?.id && status.state !== 'loading' && status.state !== 'error' ? status.positionMs : undefined
    return sleepFade(session, this.serverNow(), engineMs)
  }

  /**
   * While a sleep timer is set and this device plays, brings the gain along the timer's fade
   * a few times a second; nothing changes until its last seconds. The server pauses the
   * session when the timer ends, and the gain comes back with the pause. A device playing
   * offline, which the server's pause cannot reach, pauses itself a little later.
   */
  private followFade(on: boolean): void {
    if (on === (this.fadeTimer !== null)) return
    if (!on) {
      clearRepeating(this.fadeTimer)
      this.fadeTimer = null
      return
    }
    this.fadeTimer = setRepeating(() => {
      const { current, sleepTimer, playing } = this.local
      if (!this.isActive() || !current || current.state !== 'ready') return
      this.applyGain(current)
      if (this.connection !== 'online' && playing && sleepTimer?.kind === 'time' && this.serverNow() >= sleepTimer.endsAt + SLEEP_OFFLINE_GRACE_MS) {
        this.offlineExpiredTimer = { endsAt: sleepTimer.endsAt, durationMs: sleepTimer.durationMs }
        this.dispatch({ type: 'pause' })
      }
    }, FADE_TICK_MS)
  }

  private applyGain(entry: QueueEntry): void {
    this.applyFade()
    const gain = this.gainOf(entry, this.inEngine.get(entry.id) ?? this.descriptors.get(descriptorKey(entry)), this.local)
    if (gain === this.gain) return
    this.gain = gain
    this.player!.engine.setGain(gain)
  }

  /** The sleep timer's fade, to an engine that applies it over everything it plays. */
  private applyFade(): void {
    const engine = this.player?.engine
    if (!engine?.setFade) return
    const fade = this.fadeOf(this.local)
    if (fade === this.fade) return
    this.fade = fade
    engine.setFade(fade)
  }

  private engineIsPlaying(): boolean {
    const status = this.player?.engine.getStatus()
    if (!status) return false
    if (status.state === 'playing' || status.state === 'buffering') return true
    // A song another device just switched to is still loading here (a stream takes a moment
    // to start), but it is the one this device is playing: when the connection drops in
    // that moment and the server gives up on the device, it takes the session back all the same.
    return status.state === 'loading' && this.local.playing && status.entryId === this.local.current?.id
  }

  /** Keep an automatic skip or pause tied to the failed output through the server round trip. */
  private playbackFailure(entry: QueueEntry, notify: () => void): void {
    if (!this.isActive() || this.local.current?.id !== entry.id) return
    this.failedEntryId = entry.id
    try {
      notify()
    } finally {
      this.failedEntryId = null
    }
  }

  private onEngineEvent(event: EngineEvent): void {
    switch (event.type) {
      case 'ended':
        if (this.isActive() && this.local.playing && event.entryId === this.local.current?.id) {
          const status = this.player!.engine.getStatus()
          if (status.entryId !== event.entryId) {
            // The engine moved gaplessly into a preloaded entry whose gain may be stale if
            // volume or normalization changed after preload; force applyGain to re-apply.
            this.gain = null
          }
          if (this.preloadTarget && this.preloadTrackId && status.entryId === this.preloadTarget) {
            this.loadedTrack = { entryId: this.preloadTarget, trackId: this.preloadTrackId }
          }
          this.enqueue({ type: 'trackEnded', entryId: event.entryId }, this.endCommandId(event.entryId))
          // The last entry keeps its id when restarted. Its next end is a new
          // command, while a retry of this one keeps the id stored in pending.
          this.endCommand = null
          this.followStart(event.entryId)
          this.recompute()
          this.flush()
        }
        return
      case 'error': {
        // A stale signed URL is the likeliest cause; resolve afresh on the next load.
        const entry = this.local.current
        if (entry?.id !== event.entryId) return
        this.descriptors.delete(descriptorKey(entry))
        this.playbackFailure(entry, () => this.player?.onEngineError?.(entry, event.message))
        return
      }
      case 'status': {
        const airPlay = event.status.airPlay ?? false
        if (airPlay !== this.airPlay) {
          this.airPlay = airPlay
          this.recompute()
        }
        const finishedLoading = this.engineState === 'loading' && event.status.state !== 'loading'
        this.engineState = event.status.state
        this.report(this.latest(event.status), false)
        // A command may have arrived while the engine was loading with the old play state.
        if (finishedLoading) this.syncEngine(this.local, false)
      }
    }
  }

  /**
   * A crossfade may start the next song past its leading silence (`crossfadePlan`): the
   * session starts it there too, or the end's own update would seek it back to the start.
   */
  private followStart(endedId: string): void {
    const status = this.player!.engine.getStatus()
    if (!status.entryId || status.entryId === endedId || status.entryId !== this.preloadTarget || !this.preloadTrackId || status.positionMs < SKIPPED_START_MS) return
    this.seekFromEngine({ id: status.entryId, trackId: this.preloadTrackId }, Math.round(status.positionMs))
  }

  /**
   * The engine's status now, while it holds the entry `status` is of. A status event can reach
   * JavaScript well after the engine sent it (a busy thread), with the position it had then:
   * reported with the time it is now, that would anchor the session behind the audio.
   */
  private latest(status: EngineStatus): EngineStatus {
    const now = this.player?.engine.getStatus()
    return now?.entryId === status.entryId ? now : status
  }

  /**
   * The session is anchored where this device reported its current entry to be: at the report's
   * time, or earlier when the server's clock had not reached it yet (the server never anchors in
   * its future).
   */
  private isEcho(session: Session): boolean {
    const entryId = session.current?.id
    return this.reported.some(report => report.entryId === entryId && report.positionMs === session.positionMs
      && report.stalled === session.stalled && session.anchorAt <= report.at)
  }

  private reportAt(session: Session): number {
    return Math.max(this.serverNow(), session.anchorAt)
  }

  /**
   * Nothing is loaded for `entry`, so the engine has nothing to report: say it here, which
   * stops the clock on the user's other devices instead of letting it run through a silent track.
   * A refused load is reported even while paused: it may be a paused track a handoff tried to prepare.
   */
  private reportLoadFailure(entry: QueueEntry, status: 'buffering' | 'error', positionMs?: number): void {
    const session = this.local
    if (!this.isActive() || this.connection !== 'online' || session.current?.id !== entry.id || (!session.playing && status !== 'error')) return
    const key = `${entry.id}:${status}`
    if (key === this.lastReport) return
    this.lastReport = key
    const at = this.reportAt(session)
    const reportedPositionMs = positionMs !== undefined ? positionMs : positionAt(session, at)
    this.transport.report({ entryId: entry.id, status, positionMs: reportedPositionMs, at })
  }

  private report(status: EngineStatus, periodic: boolean): void {
    const reported = REPORTED[status.state]
    const preparation = this.preparation
    if (preparation && status.entryId === preparation.entry.id) {
      // A handoff report acknowledges readiness for the requested mode. On iOS even a
      // muted play takes audio focus. The paused decoder is ready once it queues audio.
      const result = reported === 'paused' && preparation.playing
        ? (this.player?.prepareHandoffPaused ? 'playing' : 'error')
        : reported
      if (result && result !== 'buffering') this.reportPreparation(preparation, result, status.positionMs)
      return
    }
    if (!reported || !status.entryId || !this.isActive() || this.connection !== 'online' || status.entryId !== this.local.current?.id) return
    // Stamped with a server time that may be off by the step: the next report, once the clock is settled, says it.
    this.serverNow()
    if (this.clockSettling) return
    const key = `${status.entryId}:${reported}`
    if (!periodic && key === this.lastReport) return
    this.lastReport = key
    const at = this.reportAt(this.local)
    this.reported.push({ entryId: status.entryId, positionMs: status.positionMs, stalled: reported === 'buffering' || reported === 'error', at })
    if (this.reported.length > REPORTS_KEPT) this.reported.shift()
    this.transport.report({ entryId: status.entryId, status: reported, positionMs: status.positionMs, at })
  }
}

/**
 * The server answered and will not serve the track (gone, forbidden, not available):
 * asking again gives the same answer. Timeouts and rate limits pass.
 */
function isRefusal(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429
}

function mediaOf(descriptor: ResolvedPlayback): EngineMedia {
  const { transcoded, profile, mime, codec, sampleRate, durationMs } = descriptor
  return { transcoded, gapless: descriptor.gapless ?? null, cacheKey: descriptor.cacheKey ?? null, timing: descriptor.timing ?? null, profile, mime, codec, sampleRate, durationMs }
}

function descriptorKey(entry: QueueEntry): string {
  return `${entry.trackId}:${entry.albumId ?? ''}`
}

function shallowEqual<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[]
  return keys.length === Object.keys(b).length && keys.every(key => Object.is(a[key], b[key]))
}

function sameSignalPath(a: SignalPath, b: SignalPath): boolean {
  if (a === b) return true
  if (a.deviceId !== b.deviceId || a.entryId !== b.entryId || a.trackId !== b.trackId || a.fileId !== b.fileId) return false
  const ta = a.timing
  const tb = b.timing
  if (ta !== tb && (
    ta?.bpm !== tb?.bpm || ta?.beatOffsetMs !== tb?.beatOffsetMs
    || ta?.introEndMs !== tb?.introEndMs || ta?.outroStartMs !== tb?.outroStartMs
    || ta?.audibleStartMs !== tb?.audibleStartMs || ta?.audibleEndMs !== tb?.audibleEndMs
  )) return false
  const sa = a.source
  const sb = b.source
  if (sa !== sb && (
    sa.codec !== sb.codec
    || sa.lossless !== sb.lossless
    || sa.bitrate !== sb.bitrate
    || sa.sampleRate !== sb.sampleRate
    || sa.bitDepth !== sb.bitDepth
    || sa.channels !== sb.channels
    || sa.bytes !== sb.bytes
    || sa.versionId !== sb.versionId
  )) return false
  const da = a.delivery
  const db = b.delivery
  if (da !== db && (
    da.profile !== db.profile
    || da.transcoded !== db.transcoded
    || da.codec !== db.codec
    || da.lossless !== db.lossless
    || da.bitrate !== db.bitrate
    || da.sampleRate !== db.sampleRate
    || da.bitDepth !== db.bitDepth
    || da.channels !== db.channels
    || da.reason !== db.reason
    || da.local !== db.local
  )) return false
  const na = a.normalization
  const nb = b.normalization
  if (na !== nb && (
    na.mode !== nb.mode
    || na.applied !== nb.applied
    || !Object.is(na.gainDb, nb.gainDb)
    || !Object.is(na.targetLufs, nb.targetLufs)
    || !Object.is(na.limitDb, nb.limitDb)
  )) return false
  return true
}
