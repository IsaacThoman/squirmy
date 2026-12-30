import type {
  QueueEntry,
  QueueMoveList,
  QueueSeed,
  ServerSessionCommand,
  SessionCommand,
  SessionQueue,
  SessionState,
} from '@squirmy/contracts'
import { QUEUE_LIMIT } from '@squirmy/contracts/runtime'

/** Most entries kept in `history`. */
export const HISTORY_LIMIT = 50
/** Most entries kept in `playedInCycle`; matches the largest `playTracks`. */
export const CYCLE_LIMIT = 5000
/** Most entries of `playedInCycle` shown above the song playing in a queue view. */
export const PREVIOUS_DISPLAY_LIMIT = 30
/** `previous` restarts the current entry when at least this far in. */
export const PREVIOUS_RESTART_MS = 3000
/**
 * Ids of entries that left the session may linger in `playOrder` (see the contract); once
 * it holds this many more than the session has entries, it is pruned.
 */
const PLAY_ORDER_SLACK = 200

/** The whole session as the reducer sees it: both halves of the wire format, flattened. */
export type Session = SessionState & SessionQueue

/** Speed changes rotate playbackRevision without invalidating positions heard on this playhead. */
export function playheadRevisionOf(state: SessionState): string | null {
  return state.playheadRevision === undefined ? state.playbackRevision ?? null : state.playheadRevision
}

/** Anything the reducer accepts: a client command or a server-only command. */
export type AnySessionCommand = SessionCommand | ServerSessionCommand

export type SessionInput = {
  command: AnySessionCommand
  /** Server epoch milliseconds at which the command takes effect. */
  now: number
  /**
   * Id of the command (the envelope's `commandId`, or a fresh id for server commands).
   * Entries the command creates get ids `<commandId>.<n>`, so the same command on the
   * same state always yields the same result.
   */
  commandId: string
  /**
   * The device that sent the command. When the command starts playback while no device
   * is active, this device becomes active. Pass it only for devices that can play.
   * `trackEnded` from a device other than the active one is ignored.
   */
  deviceId?: string
  /**
   * True when the session's current active device is away (disconnected, within its grace
   * period). Commands from `deviceId` that start playback then take over instead of leaving
   * playback on a device that is not there.
   */
  activeDeviceAway?: boolean
}

/** Result of `peekNextEntry`: the entry `trackEnded` would advance to without mutating or copying the queue. */
export type PeekedNextEntry = {
  entry: QueueEntry
  fromManual: boolean
  playing: boolean
}

/** Commands that take over playback for `deviceId` when the active device is away. */
const PLAYBACK_START_COMMANDS = new Set<AnySessionCommand['type']>(['play', 'playTracks', 'playQueueEntry', 'next', 'previous'])

/** An empty, paused session with no active device. */
export function createInitialSession(): Session {
  return {
    current: null,
    playing: false,
    positionMs: 0,
    anchorAt: 0,
    rate: 1,
    stalled: false,
    activeDeviceId: null,
    shuffle: false,
    repeat: 'off',
    autoplay: true,
    context: null,
    fromManual: false,
    volumes: {},
    manual: [],
    queue: [],
    history: [],
    autoplayQueue: [],
    playOrder: [],
    playedInCycle: [],
  }
}

/** Splits a session into its wire halves. */
export function splitSession(session: Session): { state: SessionState; queue: SessionQueue } {
  const { manual, queue, history, autoplayQueue, playOrder, playedInCycle, ...state } = session
  return { state, queue: { manual, queue, history, autoplayQueue, playOrder, playedInCycle } }
}

/** Joins the wire halves back into a session. */
export function joinSession(state: SessionState, queue: SessionQueue): Session {
  return { ...state, ...queue, rate: state.rate ?? 1 }
}

/**
 * True when the queue half differs, i.e. the server must bump `queueVersion` and emit
 * `session:queue`. The reducer keeps unchanged lists by identity, so this is cheap.
 */
export function queueChanged(previous: Session, next: Session): boolean {
  return previous.manual !== next.manual
    || previous.queue !== next.queue
    || previous.history !== next.history
    || previous.autoplayQueue !== next.autoplayQueue
    || previous.playOrder !== next.playOrder
    || previous.playedInCycle !== next.playedInCycle
}

/**
 * Position of the current entry at server time `now`, in milliseconds. Advances only
 * while `playing && !stalled`, and is capped at the entry's duration when it is known.
 */
export function positionAt(session: Pick<SessionState, 'current' | 'playing' | 'stalled' | 'positionMs' | 'anchorAt'> & Partial<Pick<SessionState, 'rate'>>, now: number): number {
  if (!session.current) return 0
  const elapsed = session.playing && !session.stalled ? Math.max(0, now - session.anchorAt) : 0
  return capPosition(session.current, session.positionMs + elapsed * (session.rate ?? 1))
}

/** A random seed for `setShuffle` and `playTracks`. */
export function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31)
}

/**
 * Predicts the entry `trackEnded` on `session.current` would advance to, in O(1) amortized
 * time without slicing `queue` or copying `playedInCycle`. Returns null when there is no
 * current entry or playback would stop instead of advancing.
 */
export function peekNextEntry(session: Session, endCommandId: string): PeekedNextEntry | null {
  const current = session.current
  if (!current) return null
  const sleepKind = session.sleepTimer?.kind
  if (sleepKind === 'track') return null

  if (session.repeat === 'one' && isPlayable(current)) {
    if (sleepKind === 'queue' && !firstPlayable(session.manual) && !firstPlayable(session.queue)) return null
    return {
      entry: { ...clearSkipped(current), id: `${endCommandId}.0` },
      fromManual: session.fromManual,
      playing: session.playing,
    }
  }

  const firstManual = firstPlayable(session.manual)
  if (firstManual) return { entry: firstManual, fromManual: true, playing: true }

  const firstQueue = firstPlayable(session.queue)
  if (firstQueue) return { entry: firstQueue, fromManual: false, playing: true }

  if (sleepKind === 'queue') return null

  if (session.repeat === 'all') {
    const firstCycle = firstPlayable(session.playedInCycle) ?? (isPlayable(current) && !session.fromManual ? current : null)
    if (firstCycle) {
      return {
        entry: { ...clearSkipped(firstCycle), id: `${endCommandId}.0` },
        fromManual: false,
        playing: true,
      }
    }
  }

  if (session.autoplay) {
    const firstAutoplay = firstPlayable(session.autoplayQueue)
    if (firstAutoplay) return { entry: firstAutoplay, fromManual: false, playing: true }
  }

  return null
}

/**
 * `reduceSession` for a command that was already validated. A client replays its unsent
 * commands on every update; validating a 5,000-track `playTracks` each time is what made
 * that slow.
 */
export function reduceParsedSession(session: Session, input: SessionInput): Session {
  if (!Number.isFinite(input.now)) return session
  let serial = 0
  const context: Context = {
    now: input.now,
    deviceId: input.deviceId,
    activeDeviceAway: input.activeDeviceAway ?? false,
    nextId: () => `${input.commandId}.${(serial++).toString(36)}`,
  }
  const command = input.command
  const playHere = 'playHere' in command && command.playHere
  if (playHere && (!input.deviceId || (command.type === 'play' && session.playing
    && session.activeDeviceId !== null && session.activeDeviceId !== input.deviceId))) return session
  let next = apply(session, command, context)
  if (next === session) return session
  if (next.playOrder.length > next.queue.length + next.playedInCycle.length + 1 + PLAY_ORDER_SLACK) next = prunePlayOrder(next)
  const takeOver = next.activeDeviceId === null
    || playHere
    || (context.activeDeviceAway && PLAYBACK_START_COMMANDS.has(command.type))
  if (next.playing && input.deviceId && next.activeDeviceId !== input.deviceId && takeOver) {
    return { ...next, activeDeviceId: input.deviceId, stalled: isPreparing(next.current) }
  }
  return next
}

type Context = { now: number; deviceId: string | undefined; activeDeviceAway: boolean; nextId: () => string }

function apply(s: Session, command: AnySessionCommand, context: Context): Session {
  const { now } = context
  switch (command.type) {
    case 'play': {
      if (!s.current || !isPlayable(s.current)) return advance(s, context, 'manual')
      if (s.playing) {
        if (!context.activeDeviceAway || !context.deviceId || s.activeDeviceId === context.deviceId) return s
        return reanchor(s, now)
      }
      const atEnd = s.current.durationMs > 0 && s.positionMs >= s.current.durationMs
      return { ...s, playing: true, positionMs: atEnd ? 0 : s.positionMs, anchorAt: now }
    }
    case 'pause':
      return s.playing ? { ...reanchor(s, now), playing: false } : s
    case 'next':
      return advance(s, context, 'manual')
    case 'previous':
      return previous(s, now, command.restart ?? true)
    case 'seek':
      if (!s.current || s.current.state === 'preparing') return s
      return { ...s, positionMs: capPosition(s.current, command.positionMs), anchorAt: now }
    case 'setRate':
      return command.rate === s.rate ? s : { ...(s.playing ? reanchor(s, now) : s), rate: command.rate }
    case 'setShuffle':
      if (command.value === s.shuffle) return s
      return command.value ? shuffleOn(s, command.seed) : shuffleOff(s, context)
    case 'setRepeat':
      return command.value === s.repeat ? s : { ...s, repeat: command.value }
    case 'setAutoplay':
      return command.value === s.autoplay ? s : { ...s, autoplay: command.value }
    case 'playTracks': {
      const entries = command.tracks.map(seed => toEntry(seed, context.nextId()))
      const shuffle = command.shuffle ?? s.shuffle
      const order = shuffle ? shuffleEntries(entries, command.seed) : entries
      const requested = command.startIndex === undefined ? order.find(isPlayable) : entries[Math.min(command.startIndex, entries.length - 1)]
      const requestedAt = requested ? order.indexOf(requested) : -1
      const start = requested && isPlayable(requested)
        ? requested
        : (requestedAt >= 0 ? order.slice(requestedAt).find(isPlayable) : undefined) ?? order.find(isPlayable)
      if (!start) return s
      const at = order.indexOf(start)
      const upcoming = shuffle ? [...order.slice(at + 1), ...order.slice(0, at)] : order.slice(at + 1)
      // What the user queued by hand stays: it plays after the started track, before the rest.
      return {
        ...startEntry(s, start, now, true, false),
        queue: upcoming,
        shuffle,
        playOrder: shuffle ? entries.map(entry => entry.id) : [],
        // Started from the middle of a collection, the tracks before the start lie behind
        // it as if skipped: previous steps back to them and repeat all comes round to them.
        playedInCycle: shuffle ? [] : order.slice(0, at).map(markSkipped),
        // Suggestions follow what plays: those made for the old queue would come back
        // after the new one, often repeating its tracks. The server suggests afresh.
        autoplayQueue: s.autoplayQueue.length ? [] : s.autoplayQueue,
        context: command.context ?? null,
      }
    }
    case 'continueFrom':
      return continueFrom(s, command, context)
    case 'enqueue': {
      // Refused whole rather than cut short, so the client and the server agree on it.
      if (queuedCount(s) + command.tracks.length > QUEUE_LIMIT) return s
      const entries = command.tracks.map(seed => toEntry(seed, context.nextId()))
      return { ...s, manual: command.placement === 'next' ? [...entries, ...s.manual] : [...s.manual, ...entries] }
    }
    case 'playQueueEntry':
      return jump(s, command.entryId, now)
    case 'removeFromQueue': {
      const manual = remove(s.manual, item => item.id === command.entryId)
      const queue = remove(s.queue, item => item.id === command.entryId)
      const autoplayQueue = remove(s.autoplayQueue, item => item.id === command.entryId)
      const history = remove(s.history, item => item.id === command.entryId)
      const playedInCycle = remove(s.playedInCycle, item => item.id === command.entryId)
      if (manual === s.manual && queue === s.queue && autoplayQueue === s.autoplayQueue && history === s.history && playedInCycle === s.playedInCycle) return s
      const playOrder = queue === s.queue && playedInCycle === s.playedInCycle ? s.playOrder : remove(s.playOrder, id => id === command.entryId)
      return { ...s, manual, queue, autoplayQueue, history, playedInCycle, playOrder }
    }
    case 'moveInQueue':
      return moveInQueue(s, command.entryId, command.toIndex, command.toList)
    case 'clearQueue':
      return s.manual.length ? { ...s, manual: [] } : s
    case 'clearHistory':
      return s.history.length ? { ...s, history: [] } : s
    case 'undo':
      // Only the server keeps what an edit replaced; its answer brings the change.
      return s
    case 'transfer': {
      const playing = (command.play ?? s.playing) && s.current !== null && isPlayable(s.current)
      if (command.deviceId === s.activeDeviceId && playing === s.playing) return s
      return { ...reanchor(s, now), activeDeviceId: command.deviceId, playing, stalled: isPreparing(s.current) }
    }
    case 'setVolume':
      if (s.volumes[command.deviceId] === command.value) return s
      return { ...s, volumes: { ...s.volumes, [command.deviceId]: command.value } }
    case 'setSleepTimer': {
      const { timer } = command
      if (!timer) return withoutSleepTimer(s)
      if (timer.kind === 'time') {
        const latest = now + timer.durationMs
        const endsAt = timer.endsAt === undefined ? latest : Math.min(timer.endsAt, latest)
        // If the deadline passed in transit, stop once without arming another timer.
        // A disconnected controller's expired request cannot stop another output.
        if (endsAt <= now) {
          if (s.activeDeviceId === null && !s.playing) return withoutSleepTimer(s)
          return context.deviceId === s.activeDeviceId ? finishSleepTimer(s, now) : s
        }
        if (s.sleepTimer?.kind === 'time' && s.sleepTimer.endsAt === endsAt && s.sleepTimer.durationMs === timer.durationMs) return s
        return { ...s, sleepTimer: { kind: 'time', endsAt, durationMs: timer.durationMs } }
      }
      return s.sleepTimer?.kind === timer.kind ? s : { ...s, sleepTimer: { kind: timer.kind } }
    }
    case 'endSleepTimer': {
      const timer = s.sleepTimer
      if (timer?.kind !== 'time' || now < timer.endsAt) return s
      return finishSleepTimer(s, now)
    }
    case 'trackEnded': {
      if (!s.current || command.entryId !== s.current.id) return s
      if (context.deviceId && s.activeDeviceId && context.deviceId !== s.activeDeviceId) return s
      const ended = advance(s, context, 'ended')
      // The sleep timer stops here: on what would play next, paused, as a song that was
      // stopped there would be. Repeat one gives way to it too.
      return sleepsAtEnd(s) ? { ...withoutSleepTimer(ended), playing: false } : ended
    }
    case 'setEntryState':
      return setEntryState(s, command.trackId, command.state, context)
    case 'setBlockedTracks':
      return setBlockedTracks(s, command.trackIds, command.blocked, context)
    case 'updateTracks':
      return updateTracks(s, command)
    case 'setAutoplayQueue': {
      if (!command.tracks.length && !s.autoplayQueue.length) return s
      return { ...s, autoplayQueue: command.tracks.slice(0, QUEUE_LIMIT).map(seed => ({ ...toEntry(seed, context.nextId()), autoplay: true as const })) }
    }
    case 'appendAutoplayQueue': {
      const space = QUEUE_LIMIT - s.autoplayQueue.length
      if (!command.tracks.length || space <= 0) return s
      const added = command.tracks.slice(0, space).map(seed => ({ ...toEntry(seed, context.nextId()), autoplay: true as const }))
      return { ...s, autoplayQueue: [...s.autoplayQueue, ...added] }
    }
    case 'deviceLost':
      if (s.activeDeviceId !== command.deviceId) return s
      return { ...reanchor(s, now), playing: false, activeDeviceId: null, stalled: isPreparing(s.current) }
    case 'syncPosition':
      if (!s.current || s.current.id !== command.entryId || s.current.state === 'preparing') return s
      return { ...s, positionMs: capPosition(s.current, command.positionMs), anchorAt: now, stalled: command.stalled }
  }
}

function finishSleepTimer(s: Session, now: number): Session {
  return withoutSleepTimer(s.playing ? { ...reanchor(s, now), playing: false } : s)
}

/** The session without its sleep timer; the same object when it has none. */
export function withoutSleepTimer(s: Session): Session {
  if (s.sleepTimer === undefined) return s
  const rest = { ...s }
  delete rest.sleepTimer
  return rest
}

/** The sleep timer stops playback when the current entry ends: a `track` one, or a `queue` one on the queue's last entry. */
function sleepsAtEnd(s: Session): boolean {
  const kind = s.sleepTimer?.kind
  return kind === 'track' || (kind === 'queue' && !s.manual.some(isPlayable) && !s.queue.some(isPlayable))
}

/** How many entries count toward `QUEUE_LIMIT`: those of `manual` and `queue`. */
export function queuedCount(s: Pick<SessionQueue, 'manual' | 'queue'>): number {
  return s.manual.length + s.queue.length
}

/** What plays after the current entry before any repeat or suggestion: `manual`, then `queue`. */
export function upcomingEntries(s: Pick<SessionQueue, 'manual' | 'queue'>): QueueEntry[] {
  return s.manual.length ? [...s.manual, ...s.queue] : s.queue
}

/**
 * What a queue view shows above the song playing: `history` without entries already shown in
 * `previous`, then the tail of `playedInCycle` (capped at `limit`, oldest first), so the rows
 * right above Now Playing match what `previous` steps back to without duplicating songs heard
 * in order.
 */
export function queueBehind<T extends { id: string }>(
  history: readonly T[],
  playedInCycle: readonly T[],
  limit = PREVIOUS_DISPLAY_LIMIT,
): { history: T[]; previous: T[] } {
  const previous = limit > 0 ? playedInCycle.slice(-limit) : []
  if (!previous.length) return { history: [...history], previous }
  const shown = new Set(previous.map(entry => entry.id))
  return {
    history: history.filter(entry => !shown.has(entry.id)),
    previous,
  }
}

/**
 * Makes `tracks` the context around the current entry without touching playback: the song
 * that plays now, seen in another list, goes on from there ("Continue from here").
 */
function continueFrom(s: Session, command: Extract<SessionCommand, { type: 'continueFrom' }>, context: Context): Session {
  const current = s.current
  if (!current || command.tracks[command.index]?.trackId !== current.trackId) return s
  const entries = command.tracks.map((seed, index) => (index === command.index ? current : toEntry(seed, context.nextId())))
  const before = entries.slice(0, command.index)
  const after = entries.slice(command.index + 1)
  const base: Session = {
    ...s,
    fromManual: false,
    context: command.context,
    autoplayQueue: s.autoplayQueue.length ? [] : s.autoplayQueue,
  }
  // Shuffled, the rest of the list is queued in a new order, as playTracks with shuffle would.
  if (s.shuffle) {
    return {
      ...base,
      queue: shuffleEntries([...after, ...before], command.seed),
      playedInCycle: [],
      playOrder: entries.map(entry => entry.id),
    }
  }
  return { ...base, queue: after, playedInCycle: before.slice(-CYCLE_LIMIT).map(markSkipped), playOrder: [] }
}

/**
 * Why playback moves on: `manual` (next, or play with nothing current), `ended` (the
 * current entry finished; honors repeat one) or `failed` (the current entry cannot be
 * fetched; keeps the play/pause state).
 */
type AdvanceReason = 'manual' | 'ended' | 'failed'

function advance(s: Session, context: Context, reason: AdvanceReason): Session {
  const { now, nextId } = context
  const playing = reason === 'failed' ? s.playing : true

  if (reason === 'ended' && s.repeat === 'one' && s.current && isPlayable(s.current)) {
    // Under a fresh id, from the same list as before.
    const clean = clearSkipped(s.current)
    const again = { ...clean, id: nextId() }
    const rank = s.playOrder.indexOf(s.current.id)
    const playOrder = rank < 0 ? s.playOrder : s.playOrder.slice()
    if (rank >= 0) playOrder[rank] = again.id
    return {
      ...s,
      current: again,
      playOrder,
      positionMs: 0,
      anchorAt: now,
      stalled: isPreparing(again),
      history: [...s.history, clean].slice(-HISTORY_LIMIT),
    }
  }

  // What the user queued by hand comes first. Failed entries at the front of a list are
  // dropped on the way past.
  const manualAt = s.manual.findIndex(isPlayable)
  if (manualAt >= 0) return { ...startEntry(s, s.manual[manualAt]!, now, playing, true), manual: s.manual.slice(manualAt + 1) }
  const manual = s.manual.length ? [] : s.manual

  // Ids stay in playOrder as the entries go behind the current one: shuffle-off needs to
  // know where the current entry is in the collection.
  const queued = s.queue.findIndex(isPlayable)
  if (queued >= 0) return { ...startEntry(s, s.queue[queued]!, now, playing, false), manual, queue: s.queue.slice(queued + 1) }
  const queue = s.queue.length ? [] : s.queue

  if (s.repeat === 'all') {
    // The context comes round again; what was queued by hand is not part of it.
    const played = s.current && isPlayable(s.current) && !s.fromManual ? [...s.playedInCycle, s.current] : s.playedInCycle
    const again = played.filter(isPlayable)
    const cycle = again.map(entry => ({ ...clearSkipped(entry), id: nextId() }))
    const [first, ...rest] = cycle
    if (first) {
      const rank = ranks(s.playOrder)
      const order = again.map((entry, index) => ({ id: cycle[index]!.id, rank: rank.get(entry.id) ?? rank.size }))
      return {
        ...startEntry(s, first, now, playing, false),
        manual,
        queue: rest,
        playOrder: s.shuffle ? order.sort((a, b) => a.rank - b.rank).map(item => item.id) : [],
        playedInCycle: [],
      }
    }
  }

  if (s.autoplay) {
    const suggested = s.autoplayQueue.findIndex(isPlayable)
    if (suggested >= 0) {
      return {
        ...startEntry(s, s.autoplayQueue[suggested]!, now, playing, false),
        manual,
        queue,
        playOrder: s.playOrder.length ? [] : s.playOrder,
        autoplayQueue: s.autoplayQueue.slice(suggested + 1),
      }
    }
  }

  if (!s.current) return s
  // Stopping in place keeps the context. Shuffle off still needs the last song's rank.
  if (isPreparing(s.current)) return { ...s, manual, queue, playing: false }
  const positionMs = reason === 'failed' ? 0 : s.current.durationMs || positionAt(s, now)
  return { ...s, manual, queue, playing: false, positionMs, anchorAt: now, stalled: false }
}

/**
 * Steps back through what lies behind the current entry in this cycle. `history` reaches
 * further, into whatever played before the collection started, which is not where back
 * should go; it is only the record of what was heard.
 */
function previous(s: Session, now: number, restart: boolean): Session {
  const index = s.playedInCycle.findLastIndex(isPlayable)
  if (index < 0 && (!s.current || !restart)) return s
  if (s.current && restart && (index < 0 || positionAt(s, now) >= PREVIOUS_RESTART_MS)) {
    return s.current.state === 'preparing' ? s : { ...s, positionMs: 0, anchorAt: now }
  }
  const entry = clearSkipped(s.playedInCycle[index]!)
  const back = s.current && isPlayable(s.current) ? clearSkipped(s.current) : null
  // The current entry goes back to the list it came from.
  const toManual = s.fromManual ? back : null
  const toQueue = s.fromManual ? null : back
  return {
    ...s,
    current: entry,
    fromManual: false,
    positionMs: 0,
    anchorAt: now,
    stalled: isPreparing(entry),
    manual: toManual ? [toManual, ...s.manual] : s.manual,
    queue: toQueue ? [toQueue, ...s.queue] : s.queue,
    playOrder: s.shuffle && toQueue && !s.playOrder.includes(toQueue.id) ? [toQueue.id, ...s.playOrder] : s.playOrder,
    playedInCycle: s.playedInCycle.slice(0, index),
    // Entry ids are unique outside playedInCycle: one heard before is current again.
    history: remove(s.history, item => item.id === entry.id),
  }
}

/**
 * Plays an entry of `manual`, `queue`, `autoplayQueue` or `playedInCycle` now. One of `manual`
 * just leaves it. Past one of `queue` or `autoplayQueue`, the context's entries before it go
 * behind the current one, unplayed, so previous and repeat all still reach them, and
 * suggestions skipped past are dropped. For one of `playedInCycle`, the cycle rewinds to it as
 * stepping `previous` back to it does: the entries after it and the current entry return to the
 * front of `queue` (or `manual` when `fromManual`), and leave `history`. What was queued by
 * hand stays queued either way.
 */
function jump(s: Session, entryId: string, now: number): Session {
  const inManual = s.manual.findIndex(item => item.id === entryId)
  if (inManual >= 0) {
    const entry = s.manual[inManual]!
    if (!isPlayable(entry)) return s
    return { ...startEntry(s, entry, now, true, true), manual: s.manual.filter(item => item !== entry) }
  }
  const inPrevious = s.playedInCycle.findIndex(item => item.id === entryId)
  if (inPrevious >= 0) {
    const raw = s.playedInCycle[inPrevious]!
    if (!isPlayable(raw)) return s
    const entry = clearSkipped(raw)
    const back = s.current && isPlayable(s.current) ? clearSkipped(s.current) : null
    const toManual = s.fromManual ? back : null
    const toQueue = [
      ...s.playedInCycle.slice(inPrevious + 1).filter(isPlayable).map(clearSkipped),
      ...(s.fromManual || !back ? [] : [back]),
    ]
    const returned = new Set([entry.id, ...toQueue.map(item => item.id)])
    const existingOrder = s.shuffle ? new Set(s.playOrder) : null
    const missingFromOrder = existingOrder
      ? toQueue.map(item => item.id).filter(id => !existingOrder.has(id))
      : []
    return {
      ...s,
      current: entry,
      fromManual: false,
      playing: true,
      positionMs: 0,
      anchorAt: now,
      stalled: isPreparing(entry),
      manual: toManual ? [toManual, ...s.manual] : s.manual,
      queue: toQueue.length ? [...toQueue, ...s.queue] : s.queue,
      playOrder: missingFromOrder.length ? [...missingFromOrder, ...s.playOrder] : s.playOrder,
      playedInCycle: s.playedInCycle.slice(0, inPrevious),
      history: remove(s.history, item => returned.has(item.id)),
    }
  }
  const inQueue = s.queue.findIndex(item => item.id === entryId)
  const inAutoplay = inQueue < 0 ? s.autoplayQueue.findIndex(item => item.id === entryId) : -1
  const entry = inQueue >= 0 ? s.queue[inQueue] : s.autoplayQueue[inAutoplay]
  if (!entry || !isPlayable(entry)) return s
  const skipped = inQueue >= 0 ? s.queue.slice(0, inQueue) : s.queue
  const passed = skipped.filter(isPlayable).map(markSkipped)
  const started = startEntry(s, entry, now, true, false)
  return {
    ...started,
    queue: inQueue >= 0 ? s.queue.slice(inQueue + 1) : s.queue.length ? [] : s.queue,
    playedInCycle: passed.length ? [...started.playedInCycle, ...passed].slice(-CYCLE_LIMIT) : started.playedInCycle,
    autoplayQueue: inAutoplay >= 0 ? s.autoplayQueue.slice(inAutoplay + 1) : s.autoplayQueue,
  }
}

/**
 * Shuffles what is still to come of the context: `queue`, and the entries behind the
 * current one that were skipped rather than heard (started after, or jumped past). `manual`
 * keeps its order. `playOrder` takes the context order: what lies behind, the current
 * entry, then the queue.
 */
function shuffleOn(s: Session, seed: number): Session {
  const unheard = s.playedInCycle.filter(entry => isPlayable(entry) && entry.skipped === true)
  const pulled = new Set(unheard.map(entry => entry.id))
  const order = [...s.playedInCycle, ...(s.current && !s.fromManual ? [s.current] : []), ...s.queue].map(entry => entry.id)
  return {
    ...s,
    shuffle: true,
    playOrder: [...new Set(order)],
    queue: shuffleEntries([...unheard.map(clearSkipped), ...s.queue], seed),
    playedInCycle: pulled.size ? remove(s.playedInCycle, entry => pulled.has(entry.id)) : s.playedInCycle,
  }
}

/**
 * Puts the context back in order around the current entry, as streaming apps do: what
 * comes before it lies behind it, unplayed, and what comes after is queued, including
 * entries heard while shuffled. `manual` is not touched. When the current entry is not one
 * of the context's, only the queue is put back in order.
 */
function shuffleOff(s: Session, context: Context): Session {
  const order = s.playOrder
  const rank = ranks(order)
  const at = s.current && !s.fromManual ? rank.get(s.current.id) : undefined
  const slots: (QueueEntry | QueueEntry[] | undefined)[] = new Array(order.length)
  const place = (r: number, entry: QueueEntry) => {
    const existing = slots[r]
    if (existing === undefined) slots[r] = entry
    else if (Array.isArray(existing)) existing.push(entry)
    else slots[r] = [existing, entry]
  }
  if (at === undefined) {
    const tail: QueueEntry[] = []
    for (let i = 0; i < s.queue.length; i += 1) {
      const entry = s.queue[i]!
      const r = rank.get(entry.id)
      if (r !== undefined) place(r, entry)
      else tail.push(entry)
    }
    const queue: QueueEntry[] = []
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]
      if (slot === undefined) continue
      if (Array.isArray(slot)) for (let j = 0; j < slot.length; j += 1) queue.push(slot[j]!)
      else queue.push(slot)
    }
    for (let i = 0; i < tail.length; i += 1) queue.push(tail[i]!)
    return { ...s, shuffle: false, playOrder: [], queue }
  }

  const before: QueueEntry[] = []
  let fromBehind: Set<string> | null = null
  for (let i = 0; i < s.playedInCycle.length; i += 1) {
    const entry = s.playedInCycle[i]!
    const r = isPlayable(entry) ? rank.get(entry.id) : undefined
    if (r !== undefined) {
      place(r, entry)
      ;(fromBehind ??= new Set()).add(entry.id)
    } else {
      before.push(entry)
    }
  }
  const unrankedQueue: QueueEntry[] = []
  for (let i = 0; i < s.queue.length; i += 1) {
    const entry = s.queue[i]!
    const r = rank.get(entry.id)
    if (r !== undefined) place(r, entry)
    else unrankedQueue.push(entry)
  }

  const after: QueueEntry[] = []
  // Entries moving behind from `queue` were never heard; entries already in `playedInCycle`
  // keep their own heard/skipped distinction.
  const pushBefore = (entry: QueueEntry) => {
    before.push(fromBehind?.has(entry.id) ? entry : markSkipped(entry))
  }
  // An entry coming back from behind may be in history, so it is queued under a fresh id.
  const pushAfter = (entry: QueueEntry) => {
    const clean = clearSkipped(entry)
    after.push(fromBehind?.has(entry.id) ? { ...clean, id: context.nextId() } : clean)
  }
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]
    if (slot === undefined) continue
    if (i < at) {
      if (Array.isArray(slot)) for (let j = 0; j < slot.length; j += 1) pushBefore(slot[j]!)
      else pushBefore(slot)
    } else if (Array.isArray(slot)) {
      for (let j = 0; j < slot.length; j += 1) pushAfter(slot[j]!)
    } else {
      pushAfter(slot)
    }
  }
  if (rank.size < at) {
    for (let i = 0; i < unrankedQueue.length; i += 1) pushBefore(unrankedQueue[i]!)
  } else {
    for (let i = 0; i < unrankedQueue.length; i += 1) pushAfter(unrankedQueue[i]!)
  }
  return {
    ...s,
    shuffle: false,
    playOrder: [],
    queue: after,
    playedInCycle: before.length > CYCLE_LIMIT ? before.slice(-CYCLE_LIMIT) : before,
  }
}

function ranks(order: readonly string[]): Map<string, number> {
  const map = new Map<string, number>()
  for (let i = 0; i < order.length; i += 1) map.set(order[i]!, i)
  return map
}

/** `playOrder` without the ids of entries no longer behind, current or queued. */
function prunePlayOrder(s: Session): Session {
  const live = new Set([...s.playedInCycle, ...s.queue, ...(s.current ? [s.current] : [])].map(entry => entry.id))
  return { ...s, playOrder: s.playOrder.filter(id => live.has(id)) }
}

/** Follows catalog changes of tracks and albums into every entry. */
function updateTracks(s: Session, command: Extract<ServerSessionCommand, { type: 'updateTracks' }>): Session {
  const tracks = new Map(command.tracks.map(item => [item.trackId, item]))
  const albums = new Map((command.albums ?? []).map(item => [item.albumId, item.id]))
  const update = (entry: QueueEntry): QueueEntry => {
    const track = tracks.get(entry.trackId)
    const trackId = track?.id ?? entry.trackId
    const durationMs = track?.durationMs ?? entry.durationMs
    const albumId = entry.albumId === null ? null : albums.get(entry.albumId) ?? entry.albumId
    if (trackId === entry.trackId && durationMs === entry.durationMs && albumId === entry.albumId) return entry
    return { ...entry, trackId, durationMs, albumId }
  }
  const current = s.current && update(s.current)
  const next: Session = {
    ...s,
    current,
    manual: mapEntries(s.manual, update),
    queue: mapEntries(s.queue, update),
    history: mapEntries(s.history, update),
    autoplayQueue: mapEntries(s.autoplayQueue, update),
    playedInCycle: mapEntries(s.playedInCycle, update),
  }
  if (current === s.current) return queueChanged(s, next) ? next : s
  // A shorter length than the position the session holds is the end.
  return { ...next, positionMs: current ? capPosition(current, s.positionMs) : s.positionMs }
}

function setEntryState(s: Session, trackId: string, state: QueueEntry['state'], context: Context): Session {
  const update = (entry: QueueEntry) => entry.trackId === trackId && entry.state !== state ? { ...entry, state } : entry
  // A current entry that is ready has its file and may be playing it: a late failure is
  // for its future plays, never a reason to cut it off.
  const current = s.current && (state === 'failed' && s.current.state === 'ready' ? s.current : update(s.current))
  const next: Session = {
    ...s,
    current,
    manual: mapEntries(s.manual, update),
    queue: mapEntries(s.queue, update),
    history: mapEntries(s.history, update),
    autoplayQueue: mapEntries(s.autoplayQueue, update),
    playedInCycle: mapEntries(s.playedInCycle, update),
  }
  if (current === s.current && !queueChanged(s, next)) return s
  if (!current || current === s.current) return next
  if (state === 'failed') return advance(next, context, 'failed')
  if (state === 'preparing' || s.current?.state === 'preparing') {
    return { ...next, positionMs: 0, anchorAt: context.now, stalled: state === 'preparing' }
  }
  return next
}

function setBlockedTracks(s: Session, trackIds: readonly string[], blocked: boolean, context: Context): Session {
  if (!trackIds.length) return s
  const ids = new Set(trackIds)
  const update = (entry: QueueEntry): QueueEntry => {
    if (!ids.has(entry.trackId) || Boolean(entry.blocked) === blocked) return entry
    if (blocked) return { ...entry, blocked: true }
    const { blocked: _blocked, ...rest } = entry
    return rest
  }
  const current = s.current && update(s.current)
  const next: Session = {
    ...s,
    current,
    manual: mapEntries(s.manual, update),
    queue: mapEntries(s.queue, update),
    history: mapEntries(s.history, update),
    autoplayQueue: mapEntries(s.autoplayQueue, update),
    playedInCycle: mapEntries(s.playedInCycle, update),
  }
  if (current === s.current && !queueChanged(s, next)) return s
  if (blocked && current && current !== s.current) return advance(next, context, 'failed')
  return next
}

/**
 * Makes `entry` current, from `manual` or not. The entry it replaces goes to `history`, and
 * behind it in `playedInCycle` unless it was queued by hand.
 */
function startEntry(s: Session, entry: QueueEntry, now: number, playing: boolean, fromManual: boolean): Session {
  const cleanEntry = clearSkipped(entry)
  const finished = s.current && isPlayable(s.current) ? clearSkipped(s.current) : null
  return {
    ...s,
    current: cleanEntry,
    fromManual,
    playing,
    positionMs: 0,
    anchorAt: now,
    stalled: isPreparing(cleanEntry),
    history: finished ? [...s.history, finished].slice(-HISTORY_LIMIT) : s.history,
    playedInCycle: finished && !s.fromManual ? [...s.playedInCycle, finished].slice(-CYCLE_LIMIT) : s.playedInCycle,
  }
}

function markSkipped(entry: QueueEntry): QueueEntry {
  return entry.skipped ? entry : { ...entry, skipped: true }
}

function clearSkipped(entry: QueueEntry): QueueEntry {
  if (!entry.skipped) return entry
  const { skipped: _skipped, ...rest } = entry
  return rest
}

function reanchor(s: Session, now: number): Session {
  return { ...s, positionMs: positionAt(s, now), anchorAt: now }
}

function capPosition(entry: QueueEntry, positionMs: number): number {
  return entry.durationMs > 0 ? Math.min(entry.durationMs, positionMs) : positionMs
}

function toEntry(seed: QueueSeed, id: string): QueueEntry {
  const entry: QueueEntry = { id, trackId: seed.trackId, albumId: seed.albumId ?? null, durationMs: seed.durationMs, state: seed.state ?? 'ready' }
  return {
    ...entry,
    ...(seed.addedBy !== undefined ? { addedBy: seed.addedBy } : {}),
    ...(seed.blocked ? { blocked: true } : {}),
  }
}

function isPlayable(entry: QueueEntry): boolean {
  return entry.state !== 'failed' && !entry.blocked
}

function firstPlayable(list: readonly QueueEntry[]): QueueEntry | null {
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i]!
    if (isPlayable(entry)) return entry
  }
  return null
}

function isPreparing(entry: QueueEntry | null): boolean {
  return entry?.state === 'preparing'
}

/** Like `filter` with the predicate negated, but returns `list` itself when nothing matches. */
function remove<T>(list: T[], match: (item: T) => boolean): T[] {
  const kept = list.filter(item => !match(item))
  return kept.length === list.length ? list : kept
}

/** Like `map`, but returns `list` itself when no item changed. */
function mapEntries(list: QueueEntry[], update: (entry: QueueEntry) => QueueEntry): QueueEntry[] {
  let changed = false
  const mapped = list.map(entry => {
    const next = update(entry)
    if (next !== entry) changed = true
    return next
  })
  return changed ? mapped : list
}

const MOVABLE_LISTS = ['manual', 'queue', 'autoplayQueue'] as const satisfies readonly QueueMoveList[]

function moveInQueue(s: Session, entryId: string, toIndex: number, target?: QueueMoveList): Session {
  let fromList: QueueMoveList | undefined
  let fromIndex = -1
  for (const list of MOVABLE_LISTS) {
    const index = s[list].findIndex(entry => entry.id === entryId)
    if (index >= 0) {
      fromList = list
      fromIndex = index
      break
    }
  }
  if (!fromList) return s
  const toList = target ?? fromList
  if (toList === fromList) {
    const moved = moveEntry(s[fromList], entryId, toIndex)
    if (moved === s[fromList]) return s
    if (!s.shuffle || fromList !== 'queue') return { ...s, [fromList]: moved }
    // The queue's new order is the one shuffle-off restores, all of it after the current entry.
    const queued = new Set(moved.map(entry => entry.id))
    return { ...s, queue: moved, playOrder: [...s.playOrder.filter(id => !queued.has(id)), ...moved.map(entry => entry.id)] }
  }
  // Moving out of autoplayQueue grows manual + queue; moving into autoplayQueue stays within its cap.
  if (fromList === 'autoplayQueue' && queuedCount(s) >= QUEUE_LIMIT) return s
  if (toList === 'autoplayQueue' && s.autoplayQueue.length >= QUEUE_LIMIT) return s
  const entry = s[fromList][fromIndex]!
  const source = [...s[fromList].slice(0, fromIndex), ...s[fromList].slice(fromIndex + 1)]
  const destIndex = Math.min(toIndex, s[toList].length)
  const dest = [...s[toList].slice(0, destIndex), entry, ...s[toList].slice(destIndex)]
  let playOrder = s.playOrder
  if (s.shuffle) {
    if (fromList === 'queue') {
      playOrder = remove(s.playOrder, id => id === entry.id)
    } else if (toList === 'queue') {
      const queued = new Set(dest.map(item => item.id))
      playOrder = [...s.playOrder.filter(id => !queued.has(id)), ...dest.map(item => item.id)]
    }
  }
  return { ...s, [fromList]: source, [toList]: dest, playOrder }
}

function moveEntry(entries: QueueEntry[], id: string, toIndex: number): QueueEntry[] {
  const from = entries.findIndex(entry => entry.id === id)
  if (from < 0) return entries
  const destination = Math.min(toIndex, entries.length - 1)
  if (from === destination) return entries
  const result = [...entries]
  const [entry] = result.splice(from, 1)
  result.splice(destination, 0, entry!)
  return result
}

/** Seeded Fisher-Yates with an LCG. Never returns the input order for two or more entries. */
function shuffleEntries<T>(entries: readonly T[], seed: number): T[] {
  const result = [...entries]
  let state = seed >>> 0
  for (let end = result.length - 1; end > 0; end -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const index = Math.floor(state / 4294967296 * (end + 1))
    const entry = result[end]!
    result[end] = result[index]!
    result[index] = entry
  }
  if (result.length > 1 && result.every((value, index) => value === entries[index])) {
    return [...result.slice(1), result[0]!]
  }
  return result
}
