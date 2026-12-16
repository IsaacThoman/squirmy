import {
  type AnySessionCommand, bringSession, diffQueue, followJam, followsJam, forkSession, JAM_END_SLACK_MS, leaveJam, leftBehind, memberCommandRoute, memberJam,
  withoutJam, positionAt, queueChanged, queuedCount, queueLengths, reduceSession, type Session, splitSession, upcomingEntries,
} from '@squirmy/client-core'
import {
  COMMAND_TRACK_LIMIT, CommandEnvelope, DEVICE_GRACE_MS, EngineReport, JAM_DRIFT_MS, QUEUE_LIMIT, SessionAttach, SessionDetach, SessionHandoff, SessionHandoffCancel, SignalReport,
  type AudioTier, type PlaybackControl, type CommandAck, type EntryFailure, type DeviceInfo, JAM_MEMBER_LIMIT, type JamAck, type JamInfo, JamRequest, type JamPreview, type JamPerson, type QueueEntry,
  type QueueSeed, type SessionCommand, type SessionHello, type SessionHelloAck, type SessionMoveAck, type SessionQueue, type SessionSnapshot,
  type SessionSyncAck, type SignalPath,
} from '@squirmy/contracts'
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { devices, playbackSessions, users } from '../../database/schema.js'
import { randomToken } from '../../lib/crypto.js'
import { conflict, forbidden, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { publish, type RealtimeServer } from '../../realtime/index.js'
import { requestRecording } from '../acquisition/coverage.js'
import { blockedRecordingsFor } from '../catalog/blocked.js'
import { resolveOne } from '../catalog/redirects.js'
import { emitPlaybackWebhook } from '../integrations/playback.js'
import { rememberDevice } from '../auth/service.js'
import { suggestAutoplay } from '../radio/suggest.js'
import { AUTOPLAY_BATCH, autoplayRequest } from './autoplay.js'
import { recordCollectionPlay } from './collection-plays.js'
import { entriesNeedingFormat, entryUpdates, isRequester, lookupTracks, trustSeeds } from './entries.js'
import { countUntil, followPlay, insertPlay, isCompleted, isSkipped, notifyPlayStart, type OpenPlay, savePlay } from './plays.js'
import { applyUndo, fresh, pushUndo, undoStepFor } from './undo.js'
import { connectedDevice, connectedDeviceIds, deviceSockets, joinDevice, leaveDevice, listDevices, seeDevice, socketDevices } from './presence.js'
import {
  createOwn, deleteStoredOwn, discardOwn, type FormatHint, loadedOwn, loadedRecord, loadedRecords, loadRecord, persist, readOwn, recordOf, rememberCommand,
  schedulePersist, serial, type SessionRecord, sessionKey, snapshotOf, storedOwn, unloadAll,
} from './store.js'

/** A reported position this far from the computed one re-anchors the session. */
const DRIFT_THRESHOLD_MS = 1000
/**
 * On-demand entries are requested while they are current or among this many next. Fetches
 * take seconds, so a few ahead keep skips and track changes from waiting on one.
 */
const PREPARE_AHEAD = 5
/**
 * Current entries whose fetch fails for an unknown reason in a row, with none ready in
 * between, before the session pauses instead of skipping on: a server that fails every
 * fetch would otherwise run down the queue one failure at a time. A track the provider
 * does not have is not counted (it is skipped), and a known outage pauses at once.
 */
const FAILURES_BEFORE_PAUSE = 3
/**
 * Distinct songs skipped in a row as not available, with nothing delivered for the session
 * in between, before it pauses instead of skipping on. A few missing songs are normal (a
 * provider lacks some editions); a run this long more likely means a provider wrongly
 * answering that it has nothing, and skipping on would run down the queue.
 */
const UNAVAILABLE_BEFORE_PAUSE = 5
/** Own sessions a user may keep; detaching beyond this drops the one gone longest, unless all are connected. */
const MAX_DETACHED = 8
/** An own session is discarded once its device has not been seen for this long. */
const DETACHED_KEEP_MS = 7 * 24 * 60 * 60_000
/** Longest a sleep timer's wait is scheduled in one go; a longer one is scheduled again when this runs out. */
const MAX_TIMER_MS = 2 ** 31 - 1
const HANDOFF_TIMEOUT_MS = 12_000

/** Schedules and cancels the grace, sleep and handoff timers. */
export type SessionTimers = { set: (callback: () => void, ms: number) => unknown; clear: (handle: unknown) => void }

const realTimers: SessionTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}
const settings: { deviceGraceMs: number; now: () => number; timers: SessionTimers } = { deviceGraceMs: DEVICE_GRACE_MS, now: () => Date.now(), timers: realTimers }
const graceTimers = new Map<string, unknown>()
/**
 * Active devices that went away while playing, by the grace timer's key: when, and where
 * the music was then. The session's clock stops meanwhile (see `startGrace`).
 */
const awayClocks = new Map<string, { at: number; positionMs: number; entryId: string; anchorAt: number }>()
/** The scheduled end of each session's `time` sleep timer, by session key (see `armSleepTimer`). */
const sleepTimers = new Map<string, { endsAt: number; handle: unknown }>()
type Handoff = {
  id: string
  requesterSocket: string
  receiverSocket: string
  target: string
  /** The entry the receiver is preparing: the current one, followed across song changes (see `commit`). */
  entryId: string
  deadlineAt: number
  /** The requester's own deadline, which a song change can extend `deadlineAt` up to. */
  requestedDeadlineAt: number
  timer: unknown
  ack: (reply: CommandAck) => void
}
const handoffs = new Map<string, Handoff>()
/** The current entry whose tracks were last looked up again, by session key (see `refreshUpcoming`). */
const refreshedFor = new Map<string, string>()
/** Work started outside the per-user queues, which shutdown waits for. */
const background = new Set<Promise<void>>()
let stopping = false
/** The host of each jam whose session is loaded, by jam id (see `noteJam`). */
const jamHosts = new Map<string, string>()
let io: RealtimeServer | null = null

/**
 * Overrides timing for tests. `deviceGraceMs`: how long an active device may be gone
 * before `deviceLost`. `now`: the session clock (server epoch milliseconds), which
 * anchors positions, answers `serverTime` in hellos and times plays. `timers`: what
 * schedules the grace period, sleep and handoff timers, so a test can fire them instead of waiting;
 * `null` restores the real ones.
 */
export function configureSessions(options: Partial<Omit<typeof settings, 'timers'>> & { timers?: SessionTimers | null }): void {
  const { timers, ...rest } = options
  Object.assign(settings, rest)
  if (timers !== undefined) settings.timers = timers ?? realTimers
}

/** Sets the socket.io server that session updates are broadcast through. */
export function setRealtimeServer(server: RealtimeServer): void {
  io = server
}

function report(error: unknown): void {
  if (getConfig().LOG_LEVEL !== 'silent') console.error('[sessions]', error)
}

/** Every authenticated socket of the user: device lists and invalidations go here. */
const userRoom = (userId: string) => `user:${userId}`
const SESSION_ROOM = 'session:'
/** The sockets in a session, which its updates go to: a detached device's own, or all the other ones of the user. */
const sessionRoom = (record: SessionRecord) => `${SESSION_ROOM}${record.key}`

function load(userId: string): Promise<SessionRecord> {
  return loadRecord(userId, recheck)
}

/** Whether the session's active (or target) playback device can decode Dolby Atmos natively. */
function sessionAtmosCapable(record: SessionRecord, targetDeviceId?: string): boolean {
  const deviceId = targetDeviceId ?? record.deviceId ?? record.session.activeDeviceId
  if (!deviceId) return true
  return connectedDevice(record.userId, deviceId)?.atmosCapable !== false
}

function cloneAttemptedTiers(source: ReadonlyMap<string, ReadonlySet<AudioTier>>): Map<string, Set<AudioTier>> {
  return new Map([...source].map(([recordingId, tiers]) => [recordingId, new Set(tiers)]))
}

/**
 * Brings a session read from the database up to date: entries that were preparing may
 * be ready or unavailable by now, and its active device may not come back.
 */
async function recheck(record: SessionRecord): Promise<void> {
  // A member's session takes everything from the host's, which does this work itself.
  if (following(record)) return refollow(record)
  await refreshEntries(record, entriesOf(record.session))
  await syncRecordBlocked(record)
  const preparingEntries = entriesOf(record.session).filter(entry => entry.state === 'preparing' && !entry.blocked)
  const preparing = [...new Set(preparingEntries.map(entry => entry.trackId))]
  const tracks = await lookupTracks(preparing)
  const fetchable = preparing.length ? await isRequester(record.userId) : false
  const { needing: needingFormat, hints } = await entriesNeedingFormat(
    record.userId,
    preparingEntries.map(entry => ({ trackId: entry.trackId, albumId: entry.albumId })),
    tracks,
    fetchable,
    { atmosCapable: sessionAtmosCapable(record), attemptedTiers: record.attemptedTiers },
  )
  mergeFormatHints(record, preparingEntries, hints)
  for (const trackId of preparing) {
    const availability = tracks.get(trackId)?.availability ?? 'none'
    const matching = preparingEntries.filter(entry => entry.trackId === trackId)
    const stillNeedsFormat = matching.some(entry => needingFormat.has(`${entry.trackId}:${entry.albumId ?? ''}`))
    const unacquirable = availability === 'on_demand' && matching.every(entry => hints.get(`${entry.trackId}:${entry.albumId ?? ''}`)?.unacquirable)
    if (availability === 'server' && !stillNeedsFormat) markReady(record, trackId)
    // `none` now: a provider missed it, or none is left that could fetch it.
    else if (availability === 'none' || unacquirable) applyFailure(record, trackId, { failure: 'unavailable' })
  }
  const active = record.session.activeDeviceId
  if (active && !connectedDevice(record.userId, active)) startGrace(record, active)
  // A timer that ran out while the server was down stops playback straight away.
  armSleepTimer(record)
  afterChange(record)
}

/** The session a connected device is in: its own while detached, else the shared one. */
async function sessionOf(userId: string, deviceId: string): Promise<SessionRecord> {
  return loadedOwn(userId, deviceId) ?? await load(userId)
}

/** What `DeviceInfo.detached` says of an own session. */
function ownSummary(session: Session): NonNullable<DeviceInfo['detached']> {
  return { playing: session.playing && session.current !== null, trackId: session.current?.trackId ?? null, albumId: session.current?.albumId ?? null }
}

/** The user's connected devices as every client sees them. The shared session is loaded from the first hello on. */
function deviceList(userId: string, currentDeviceId: string | null): DeviceInfo[] {
  return listDevices(userId, loadedRecord(userId)?.session.activeDeviceId ?? null, currentDeviceId, (deviceId) => {
    const own = loadedOwn(userId, deviceId)
    return own ? ownSummary(own.session) : undefined
  })
}

/**
 * Sends the device list to the user's sockets, but `exceptSocketId`. Each socket gets it
 * as its own device sees it (`isCurrent`), so the list goes out per socket; a socket that
 * has not said hello yet gets it with no current device.
 */
export function emitDevices(userId: string, exceptSocketId?: string): void {
  const sockets = io?.of('/').adapter.rooms.get(userRoom(userId))
  if (!io || !sockets) return
  const devices = socketDevices(userId)
  const lists = new Map<string | null, DeviceInfo[]>()
  for (const socketId of sockets) {
    if (socketId === exceptSocketId) continue
    const deviceId = devices.get(socketId) ?? null
    let list = lists.get(deviceId)
    if (!list) lists.set(deviceId, list = deviceList(userId, deviceId))
    io.to(socketId).emit('devices', list)
  }
}

/**
 * Notes that `deviceId` said something now. Its other devices get the list again once
 * the last-seen time they have is a minute or more behind.
 */
export function noteSeen(userId: string, deviceId: string | null): void {
  if (deviceId && seeDevice(userId, deviceId, settings.now())) emitDevices(userId)
}

/** A hello's answer for `deviceId`, a device in `record`'s session. */
function helloAck(record: SessionRecord, deviceId: string): SessionHelloAck {
  const signal = currentSignal(record)
  return {
    serverTime: settings.now(), snapshot: snapshotOf(record), devices: deviceList(record.userId, deviceId),
    supportsIfPlayback: true,
    ...(signal ? { signal } : {}),
  }
}

/** The session's signal path while it still describes the current entry on the active device. */
function currentSignal(record: SessionRecord): SignalPath | null {
  const { signal, session } = record
  return signal && signal.entryId === session.current?.id && signal.deviceId === session.activeDeviceId ? signal : null
}

/**
 * Puts sockets in the room of `record`'s session and takes them out of any other. Rooms
 * are local to this process, which the store assumes is the only one.
 */
function joinSessionRoom(socketIds: readonly string[], record: SessionRecord): void {
  for (const socketId of socketIds) {
    const socket = io?.of('/').sockets.get(socketId)
    if (!socket) continue
    const target = sessionRoom(record)
    for (const joined of socket.rooms) {
      if (joined.startsWith(SESSION_ROOM) && joined !== target) void socket.leave(joined)
    }
    void socket.join(target)
  }
}

function entriesOf(session: Session): QueueEntry[] {
  return [...(session.current ? [session.current] : []), ...session.manual, ...session.queue, ...session.autoplayQueue, ...session.history, ...session.playedInCycle]
}

/**
 * What a committed change touched. `base`: the queue half before it, while the queue
 * changed, with its `queueVersion`, for sending the change as operations.
 */
type Change = {
  queue: boolean
  devices: boolean
  base: { queue: SessionQueue; queueVersion: number } | null
  /** A handoff the change ended, and the error its requester gets. */
  interrupted?: { handoff: Handoff; error: string }
  /** A handoff whose receiver is to prepare the new current entry instead (see `commit`). */
  retargeted?: Handoff
}

/**
 * Makes `next` the session: bumps versions, follows the open play up to `now` (when the
 * change took effect) and schedules a write. Null when nothing changed. `devices`: the
 * change shows in the device list (the shared session's active device, or what a
 * detached device plays).
 */
function commit(record: SessionRecord, next: Session, now = settings.now()): Change | null {
  const previous = record.session
  next = withHost(record, next)
  if (next === previous) return null
  // Sleep, catalog changes and the jam's host can change what the receiver was asked to play.
  const moving = handoffs.get(record.key)
  let interrupted: Change['interrupted']
  let retargeted: Handoff | undefined
  if (moving) {
    const outcome = handoffAfter(moving, previous, next, now)
    if (outcome === 'retarget') retargeted = moving
    else if (outcome) {
      interrupted = { handoff: moving, error: outcome }
      clearHandoff(record, moving)
    }
  }
  const queue = queueChanged(previous, next)
  const base = queue ? { queue: splitSession(previous).queue, queueVersion: record.queueVersion } : null
  record.version += 1
  if (queue) record.queueVersion += 1
  record.session = next
  if (previous.activeDeviceId && previous.activeDeviceId !== next.activeDeviceId) {
    const key = `${record.key}#${previous.activeDeviceId}`
    if (graceTimers.has(key)) settings.timers.clear(graceTimers.get(key))
    graceTimers.delete(key)
    awayClocks.delete(key)
  }
  emitPlaybackWebhook(record.userId, previous, next, now)
  if (next.current?.state === 'ready') {
    record.failedInARow = 0
    record.skippedTracks.clear()
  }
  if (next.current && previous.current?.id === next.current.id && previous.current.state === 'preparing' && next.current.state === 'ready') {
    record.unconfirmedReadyEntryId = next.current.id
  } else if (record.unconfirmedReadyEntryId !== null && (next.current?.id !== record.unconfirmedReadyEntryId || next.current?.state !== 'ready')) {
    record.unconfirmedReadyEntryId = null
  }
  const { open, closed } = followPlay(record.play, previous, next, now)
  if (open && open !== record.play) notifyPlayStart(record.userId, open)
  record.play = open
  if (closed) keepSaving(record.userId, closed)
  if (record.deviceId !== null && connectedDevice(record.userId, record.deviceId)) record.lastSeenAt = now
  schedulePersist(record, report)
  if (previous.sleepTimer !== next.sleepTimer) armSleepTimer(record)
  if (record.deviceId === null && (previous.jam?.role === 'host' || next.jam?.role === 'host')) noteJam(record.userId, previous, next)
  const devices = record.deviceId === null
    ? previous.activeDeviceId !== next.activeDeviceId
    : JSON.stringify(ownSummary(previous)) !== JSON.stringify(ownSummary(next))
  return { queue, devices, base, interrupted, retargeted }
}

/**
 * What a change does to a handoff in preparation: nothing (null), `retarget` when the
 * current entry moved on (the song ended, or someone skipped) to another one that is ready,
 * else the error that ends it. A retarget asks the receiver for the new entry with a fresh
 * window, up to the requester's deadline, so a handoff started near the end of a song still
 * completes; the source plays on meanwhile. Updates `moving` for the retarget.
 */
function handoffAfter(moving: Handoff, previous: Session, next: Session, now: number): 'retarget' | string | null {
  if (next.activeDeviceId !== previous.activeDeviceId || next.playing !== previous.playing || next.rate !== previous.rate
    || next.jam?.id !== previous.jam?.id || next.jam?.role !== previous.jam?.role) return 'output_changed'
  const { current } = next
  if (!current) return 'output_changed'
  if (current.id === moving.entryId) return current.state === 'ready' && !current.blocked ? null : 'output_changed'
  // The next song is still being fetched: the receiver could not load it in time.
  if (current.state !== 'ready' || current.blocked) return 'track_not_ready'
  const deadlineAt = Math.min(now + HANDOFF_TIMEOUT_MS, moving.requestedDeadlineAt)
  if (deadlineAt <= now) return 'receiver_timeout'
  moving.entryId = current.id
  moving.deadlineAt = Math.max(moving.deadlineAt, deadlineAt)
  return 'retarget'
}

/**
 * Schedules the end of the session's `time` sleep timer, or cancels it when the session has
 * none. The server holds the session's clock, so it enforces the timer: the session pauses
 * on time whichever device set it, and whether or not that one is still there.
 */
function armSleepTimer(record: SessionRecord): void {
  const timer = record.session.sleepTimer
  const endsAt = timer?.kind === 'time' ? timer.endsAt : null
  const armed = sleepTimers.get(record.key)
  if (armed?.endsAt === endsAt) return
  if (armed) settings.timers.clear(armed.handle)
  sleepTimers.delete(record.key)
  if (endsAt === null) return
  const wait = Math.min(MAX_TIMER_MS, Math.max(0, endsAt - settings.now()))
  sleepTimers.set(record.key, {
    endsAt,
    handle: settings.timers.set(() => {
      if (sleepTimers.get(record.key)?.endsAt !== endsAt) return
      sleepTimers.delete(record.key)
      serial(record.userId, () => {
        // Looked up again: the session may have been unloaded and loaded since.
        const latest = recordOf(record.key)
        const current = latest?.session.sleepTimer
        if (!latest || current?.kind !== 'time' || current.endsAt !== endsAt) return
        // Woken early (a long timer scheduled in parts, or a clock that moved): wait for the rest.
        if (settings.now() < endsAt) return armSleepTimer(latest)
        applyServer(latest, { type: 'endSleepTimer' })
      }).catch(report)
    }, wait),
  })
}

/** Cancels a session's sleep timer when the session leaves memory. */
function disarmSleepTimer(key: string): void {
  const armed = sleepTimers.get(key)
  if (armed) settings.timers.clear(armed.handle)
  sleepTimers.delete(key)
}

/** Writes a closed play in the background; shutdown waits for it. */
function trackBackground(task: Promise<unknown>): void {
  const pending = task.then(() => undefined).catch(report).finally(() => background.delete(pending))
  background.add(pending)
}

/**
 * Resolves once the work started in the background so far, and whatever it starts in turn,
 * has ended: plays being written, and requests for fetches that were already going out.
 */
export async function backgroundSettled(): Promise<void> {
  while (background.size) await Promise.all(background)
}

function keepSaving(userId: string, play: OpenPlay): void {
  trackBackground(savePlay(userId, play))
}

function closePlay(record: SessionRecord): void {
  const { play } = record
  if (!play) return
  record.play = null
  countUntil(play, record.session, settings.now())
  keepSaving(record.userId, play)
}

/**
 * Sends a committed change to the sockets in the session: the queue half first, when it
 * changed, as operations on the queue before, unless they would be about as large as the
 * queue (`diffQueue`'s limits): then as the whole queue, a checkpoint.
 */
function broadcast(record: SessionRecord, change: Change): void {
  broadcastState(record, change)
  if (change.interrupted) {
    endPreparation(change.interrupted.handoff)
    change.interrupted.handoff.ack({ ok: false, error: change.interrupted.error })
  }
  // After the state, so the receiver already has the entry as current when asked for it.
  if (change.retargeted && handoffs.get(record.key) === change.retargeted) askToPrepare(record, change.retargeted)
}

/** Asks the receiver of `moving` to load the current entry silently at the source's moving position. */
function askToPrepare(record: SessionRecord, moving: Handoff): void {
  const { current, positionMs, anchorAt, rate, playing, stalled } = record.session
  if (!current) return
  io?.to(moving.receiverSocket).emit('session:handoffPrepare', {
    id: moving.id, entry: current, positionMs, anchorAt, rate, playing, stalled, deadlineAt: moving.deadlineAt,
  })
}

function broadcastState(record: SessionRecord, change: Change): void {
  if (!io) return
  const room = sessionRoom(record)
  const { state, queue } = splitSession(record.session)
  if (change.queue) {
    const ops = change.base ? diffQueue(change.base.queue, queue) : null
    if (ops) {
      io.to(room).emit('session:queueOps', {
        version: record.version, queueVersion: record.queueVersion, baseQueueVersion: change.base!.queueVersion, scope: snapshotOf(record).scope,
        lengths: queueLengths(queue), ops,
      })
    } else {
      io.to(room).emit('session:queue', { version: record.version, queueVersion: record.queueVersion, queue })
    }
  }
  io.to(room).emit('session:state', { version: record.version, state })
  if (change.devices) emitDevices(record.userId)
}

/** Applies a server-issued command under a fresh command id and broadcasts the result. */
function applyServer(record: SessionRecord, command: AnySessionCommand, now = settings.now()): void {
  const change = commit(record, reduceSession(record.session, { command, now, commandId: newId() }), now)
  if (!change) return
  broadcast(record, change)
  afterChange(record)
}

/**
 * Marks `trackId` ready in `record`. When the current entry moves from `preparing` to
 * `ready` while its active device is disconnected, the clock stays stalled at 0 (and does
 * not advance when that device returns) rather than ticking while no device can start it.
 */
function markReady(record: SessionRecord, trackId: string, now = settings.now()): void {
  record.attemptedTiers.delete(trackId)
  const previous = record.session
  let next = reduceSession(previous, { command: { type: 'setEntryState', trackId, state: 'ready' }, now, commandId: newId() })
  const becameReady = next.current !== null && previous.current?.id === next.current.id
    && previous.current.state === 'preparing' && next.current.state === 'ready'
  const active = next.activeDeviceId
  const freeze = becameReady && !following(record) && next.playing && active !== null && !connectedDevice(record.userId, active)
  if (freeze) {
    next = reduceSession(next, { command: { type: 'syncPosition', entryId: next.current!.id, positionMs: 0, stalled: true }, now, commandId: newId() })
  }
  const change = commit(record, next, now)
  if (!change) return
  if (freeze && active && record.session.current && record.session.stalled) {
    awayClocks.set(`${record.key}#${active}`, { at: now, positionMs: 0, entryId: record.session.current.id, anchorAt: previous.anchorAt })
  }
  broadcast(record, change)
  afterChange(record)
}

/** Work that follows a change without holding it up: preparing on-demand entries, refilling autoplay, catching up with the catalog. */
function afterChange(record: SessionRecord): void {
  if (following(record)) return
  requestUpcoming(record)
  refillAutoplay(record)
  refreshUpcoming(record)
}

/**
 * Brings `entries` of the session up to date with the catalog: tracks and albums merged
 * into others since they were queued take the surviving ids, and the tracks their lengths.
 * Requests made under a merged id carry over to the new one, since acquisition answers for
 * the row it linked the file to. Run in the user's serial queue.
 */
async function refreshEntries(record: SessionRecord, entries: readonly QueueEntry[]): Promise<void> {
  if (!entries.length) return
  const { tracks, albums } = await entryUpdates(entries)
  if (!tracks.length && !albums.length) return
  const trackMap = new Map(tracks.map(({ trackId, id }) => [trackId, id]))
  const albumMap = new Map(albums.map(({ albumId, id }) => [albumId, id]))
  if (trackMap.size || albumMap.size) {
    const movedHints = new Map<string, FormatHint>()
    for (const [key, hint] of [...record.formatHints]) {
      const [trackId = '', albumId = ''] = key.split(':')
      const nextTrackId = trackMap.get(trackId) ?? trackId
      const nextAlbumId = albumId ? (albumMap.get(albumId) ?? albumId) : ''
      const nextKey = `${nextTrackId}:${nextAlbumId}`
      if (nextKey !== key) {
        record.formatHints.delete(key)
        if (!record.formatHints.has(nextKey)) movedHints.set(nextKey, hint)
      }
    }
    for (const [key, hint] of movedHints) record.formatHints.set(key, hint)
  }
  for (const { trackId, id } of tracks) {
    if (id === trackId) continue
    const attempted = record.attemptedTiers.get(trackId)
    if (attempted) {
      record.attemptedTiers.delete(trackId)
      const existing = record.attemptedTiers.get(id) ?? new Set<AudioTier>()
      for (const tier of attempted) existing.add(tier)
      record.attemptedTiers.set(id, existing)
    }
    const origin = record.requested.get(trackId)
    if (!origin) continue
    record.requested.delete(trackId)
    if (record.requested.get(id) !== 'play') record.requested.set(id, origin)
  }
  applyServer(record, { type: 'updateTracks', tracks, albums })
}

/**
 * Looks the current entry and the next few up again each time the current entry changes,
 * so what is playing shows the track and length the catalog has now even when its row was
 * merged after it was queued.
 */
function refreshUpcoming(record: SessionRecord): void {
  const { current, autoplay, autoplayQueue } = record.session
  if (!current || refreshedFor.get(record.key) === current.id) return
  refreshedFor.set(record.key, current.id)
  const entries = [current, ...[...upcomingEntries(record.session), ...(autoplay ? autoplayQueue : [])].slice(0, PREPARE_AHEAD)]
  serial(record.userId, async () => {
    if (recordOf(record.key) === record) await refreshEntries(record, entries)
  }).catch(report)
}

type Wanted = { entry: QueueEntry; origin: 'play' | 'prefetch' }

/**
 * The entries to have fetched: the current one as `play` and the next `PREPARE_AHEAD` as
 * `prefetch`. None while the session is stopped on an entry that failed (after a run of
 * failures, or at the end of the queue): more fetches then would most likely fail too.
 */
function toPrepare(session: Session): Wanted[] {
  const { current, autoplay, autoplayQueue, playing } = session
  if (current?.state === 'failed' && !playing) return []
  const upcoming = [...upcomingEntries(session), ...(autoplay ? autoplayQueue : [])].slice(0, PREPARE_AHEAD)
  return [
    ...(current ? [{ entry: current, origin: 'play' as const }] : []),
    ...upcoming.map(entry => ({ entry, origin: 'prefetch' as const })),
  ].filter(({ entry }) => entry.state === 'preparing' && !entry.blocked)
}

function mergeFormatHints(
  record: SessionRecord,
  entries: readonly { trackId: string; albumId?: string | null }[],
  hints: ReadonlyMap<string, FormatHint>,
): void {
  for (const { trackId, albumId } of entries) {
    const key = `${trackId}:${albumId ?? ''}`
    const hint = hints.get(key)
    if (hint) record.formatHints.set(key, hint)
    else record.formatHints.delete(key)
  }
}

/**
 * Asks acquisition for the entries `toPrepare` names, current first, so a provider with
 * few slots starts what the user is waiting for before what comes later. The requests go
 * out one after another, so jobs are created in queue order, and one the session no
 * longer wants by its turn (skipped past, or the session stopped) is not sent. An entry
 * asked for as a prefetch is asked for again as `play` once it is current; the second
 * request joins the job already in flight.
 */
function requestUpcoming(record: SessionRecord): void {
  if (stopping) return
  const { userId } = record
  const asks: (() => Promise<void>)[] = []
  const currentId = record.session.current?.id ?? null
  for (const [trackId, since] of record.deferred) if (since !== currentId) record.deferred.delete(trackId)
  const window = toPrepare(record.session)
  for (const { entry, origin } of window) {
    const asked = record.requested.get(entry.trackId)
    if (asked === 'play' || asked === origin || record.deferred.has(entry.trackId)) continue
    const entryId = entry.id
    const recordingId = entry.trackId
    record.requested.set(recordingId, origin)
    const upcoming = origin === 'prefetch' ? window.flatMap((item) =>
      item.origin === 'prefetch' && item.entry.id !== entry.id ? [{ recordingId: item.entry.trackId, albumId: item.entry.albumId }] : [],
    ) : []
    const hint = record.formatHints.get(`${recordingId}:${entry.albumId ?? ''}`)
    if (hint?.unacquirable) {
      asks.push(async () => {
        const live = !stopping && recordOf(record.key) === record
          ? toPrepare(record.session).find((item) => item.entry.id === entryId || item.entry.trackId === recordingId)
          : undefined
        if (!live) {
          if (record.requested.get(recordingId) === origin) record.requested.delete(recordingId)
          return
        }
        const targetId = live.entry.trackId
        await serial(userId, () => {
          const latest = recordOf(record.key)
          if (!latest) return
          const removed = latest.requested.delete(targetId) || latest.requested.delete(recordingId)
          if (removed) applyFailure(latest, targetId, { failure: 'unavailable' })
        }).catch(report)
      })
      continue
    }
    asks.push(async () => {
      const live = !stopping && recordOf(record.key) === record
        ? toPrepare(record.session).find((item) => item.entry.id === entryId || item.entry.trackId === recordingId)
        : undefined
      if (!live) {
        if (record.requested.get(recordingId) === origin) record.requested.delete(recordingId)
        return
      }
      const targetId = live.entry.trackId
      const targetAlbumId = live.entry.albumId
      const liveHint = record.formatHints.get(`${targetId}:${targetAlbumId ?? ''}`) ?? hint
      const request = {
        userId,
        recordingId: targetId,
        albumId: targetAlbumId,
        origin,
        ...(upcoming.length ? { upcoming } : {}),
        ...(liveHint?.tier ? { tier: liveHint.tier } : {}),
        ...(liveHint?.requireStereo ? { requireStereo: true } : {}),
      }
      await requestRecording(request).catch((error: unknown) => {
        report(error)
        // A request that threw was never made, so no outcome will come: fall back or fail
        // rather than leave the entries preparing. A job that did start still marks them ready.
        return serial(userId, async () => {
          const latest = recordOf(record.key)
          if (!latest) return
          const removed = latest.requested.delete(targetId) || latest.requested.delete(recordingId)
          if (!removed) return
          if (liveHint?.tier) await handleTierFailure(latest, targetId, liveHint.tier, { failure: 'error' })
          else applyFailure(latest, targetId, { failure: 'error' })
        })
      }).catch(report)
    })
  }
  if (asks.length) trackBackground(asks.reduce((chain, ask) => chain.then(ask), Promise.resolve()))
}

/** Why a fetch failed, as acquisition tells it: see `EntryFailure`. `reason` goes with an outage. */
export type FetchFailure = { failure: EntryFailure; reason?: string }

/**
 * Applies a failed fetch of `trackId`. The session's sockets are told why first
 * (`playback.failed`), so clients word the notice for a skipped song. Entries further down
 * are only marked failed: the session skips them quietly when it reaches them. What
 * happens to a preparing current entry depends on why:
 *
 * - Any reason but `outage`, for the song the listener just picked (`SessionRecord.picked`):
 *   the session pauses on it, failed, without a stop notice, rather than start a song they
 *   did not pick. Clients tell it as a song that could not play.
 * - `unavailable` (the provider does not have it): skipped, and playback goes on with the
 *   next playable entry. When nothing after it is playable any more, the session stops on
 *   it, and when that ends a run of such songs it says so once (`playback.unavailable`,
 *   `exhausted`). Once `UNAVAILABLE_BEFORE_PAUSE` distinct songs have been skipped so with
 *   nothing delivered in between, it pauses on it instead, saying so once (`unavailable`).
 * - `outage` (the provider is failing or unreachable, so the next would fail too): the
 *   session pauses on it with the rest of the queue kept, and says why once. Entries
 *   further down that fail in an outage are not marked: they stay preparing, and are asked
 *   for again once the current entry changes (`deferred`).
 * - `error` (anything else): skipped, unless it is the `FAILURES_BEFORE_PAUSE`th in a row
 *   with nothing ready in between: then it pauses as for an outage, without a reason, so
 *   a broken server does not run down the queue one failure at a time.
 *
 * The stop notice goes to that session only, and before the state that stops, so a
 * client shows the stop with its reason rather than a generic notice first (see `outage`
 * in client-core's session client). Nothing more is fetched until the user plays again
 * (see `toPrepare`), and `play` moves on from the failed entry.
 */
function applyFailure(record: SessionRecord, trackId: string, { failure, reason }: FetchFailure): void {
  const { session } = record
  if (following(record)) return
  if (!entriesOf(session).some(entry => entry.trackId === trackId && entry.state !== 'failed')) return
  const room = io?.to(sessionRoom(record))
  room?.emit('event', { type: 'playback.failed', trackId, failure })
  const { current } = session
  const now = settings.now()
  const fail = (from: Session) => reduceSession(from, { command: { type: 'setEntryState', trackId, state: 'failed' }, now, commandId: newId() })
  if (!current || current.trackId !== trackId || current.state !== 'preparing') {
    if (failure === 'outage') {
      // The provider failed, not the track: an entry further down stays preparing, and is
      // asked for again once the current entry changes (it plays on, or the user plays
      // again after a pause), not straight away while fetching is down.
      record.deferred.set(trackId, current?.id ?? null)
      return
    }
    finish(record, fail(session), now)
    return
  }
  // The song the listener just picked: playback stays on it, paused, rather than start one
  // they did not ask for. Clients tell it as a song that could not play; Next moves on.
  if (failure !== 'outage' && record.picked === current.id) {
    stay(record, current, now)
    return
  }
  if (failure === 'error') record.failedInARow += 1
  const pause = failure === 'outage' || (failure === 'error' && record.failedInARow >= FAILURES_BEFORE_PAUSE)
  if (!pause) {
    const next = fail(session)
    if (failure === 'unavailable') {
      const rest = [...upcomingEntries(session), ...(session.autoplay ? session.autoplayQueue : [])]
      // The reducer moves past this entry and the failed ones right after it in one step:
      // each is a song skipped as not available.
      const to = rest.findIndex(entry => entry.id === next.current?.id)
      for (const entry of [current, ...(to < 0 ? rest : rest.slice(0, to))]) {
        if (entry.trackId === trackId || entry.state === 'failed') record.skippedTracks.add(entry.trackId)
      }
      const stops = next.current?.id === current.id && !next.playing
      // With none playable after it, the reducer stops on this one. That ends a run of
      // songs that were not to be had (those after it failed already, or were skipped one
      // by one up to it); one song alone at the end of the queue is just skipped.
      if (stops && (rest.length > 0 || record.skippedTracks.size > 1)) {
        record.skippedTracks.clear()
        room?.emit('event', { type: 'playback.unavailable', trackId, kind: 'exhausted', reason: null })
      } else if (!stops && record.skippedTracks.size >= UNAVAILABLE_BEFORE_PAUSE) {
        // So many in a row with nothing delivered more likely means a provider that wrongly
        // says it has nothing than that none of these songs exist.
        hold(record, current, 'unavailable', null, now)
        return
      }
    }
    finish(record, next, now)
    return
  }
  hold(record, current, failure === 'outage' ? 'outage' : 'failures', reason ?? null, now)
}

/**
 * Pauses the session on its current entry, which failed, keeping the rest of the queue,
 * and tells its sockets why (`playback.unavailable`) before the state that pauses.
 */
function hold(record: SessionRecord, current: QueueEntry, kind: 'outage' | 'failures' | 'unavailable', reason: string | null, now: number): void {
  io?.to(sessionRoom(record)).emit('event', { type: 'playback.unavailable', trackId: current.trackId, kind, reason })
  finish(record, heldOn(record, current, now), now)
}

/** Pauses on the current entry, which failed, without a stop notice: see `SessionRecord.picked`. */
function stay(record: SessionRecord, current: QueueEntry, now: number): void {
  finish(record, heldOn(record, current, now), now)
}

/** The session paused on its current entry, marked failed, with the rest of the queue kept. */
function heldOn(record: SessionRecord, current: QueueEntry, now: number): Session {
  record.failedInARow = 0
  record.skippedTracks.clear()
  record.picked = null
  const paused = reduceSession(record.session, { command: { type: 'pause' }, now, commandId: newId() })
  // The reducer moves past a current entry that fails. Marked here first, the entry stays
  // current, and `setEntryState` only marks its other entries.
  const held: Session = { ...paused, current: { ...current, state: 'failed' }, positionMs: 0, anchorAt: now, stalled: false }
  const command = { type: 'setEntryState' as const, trackId: current.trackId, state: 'failed' as const }
  return reduceSession(held, { command, now, commandId: newId() })
}

/** Commits a server-made change and broadcasts it. */
function finish(record: SessionRecord, next: Session, now: number): void {
  const change = commit(record, next, now)
  if (!change) return
  broadcast(record, change)
  afterChange(record)
}

/**
 * Asks the radio module for suggestions whenever something plays with autoplay on and there
 * are none, from the start of a queue rather than its end, so a device can show what will
 * play after it (`autoplayRequest`). Asked at most once per current entry, so an empty answer
 * is not repeated. Refilling only an empty autoplay queue keeps the ids of entries a device
 * may have preloaded.
 */
function refillAutoplay(record: SessionRecord): void {
  if (stopping) return
  const { userId, session } = record
  const { current } = session
  const request = autoplayRequest(session)
  if (!request || !current || record.autoplayAskedFor === current.id) return
  record.autoplayAskedFor = current.id
  const { seeds, exclude } = request
  trackBackground(suggestAutoplay({ userId, seeds, exclude, limit: AUTOPLAY_BATCH })
    .then(tracks => serial(userId, () => {
      const latest = recordOf(record.key)
      // Only the latest ask's answer is used: one for a queue played over since would follow the new one.
      if (stopping || !tracks.length || latest !== record || latest.autoplayAskedFor !== current.id || latest.session.current?.id !== current.id
        || !latest.session.autoplay || latest.session.autoplayQueue.some(entry => entry.state !== 'failed' && !entry.blocked)) return
      applyServer(latest, { type: 'setAutoplayQueue', tracks })
    })))
}

/**
 * Gives an active device of `record`'s session that went away at `lostAt` the grace
 * period to come back. When it does not, the session pauses where it was then (or at the
 * last change since): its audio most likely stopped with it, and a device that played on
 * offline reclaims the session with its own position when it returns.
 */
function startGrace(record: SessionRecord, deviceId: string, lostAt = settings.now()): void {
  const { userId } = record
  const key = `${record.key}#${deviceId}`
  if (graceTimers.has(key)) return
  stopClock(record, key, lostAt)
  graceTimers.set(key, settings.timers.set(() => {
    graceTimers.delete(key)
    awayClocks.delete(key)
    serial(userId, () => {
      // Looked up again: the session may have been unloaded and loaded since.
      const latest = recordOf(record.key)
      if (!latest || connectedDevice(userId, deviceId)) return
      applyServer(latest, { type: 'deviceLost', deviceId }, Math.min(settings.now(), Math.max(lostAt, latest.session.anchorAt)))
    }).catch(report)
  }, settings.deviceGraceMs))
}

/**
 * Stops the session's clock while its active device is away: nothing says the music goes on,
 * and other devices showing it run on for the grace period and then jump back would be wrong
 * either way. Marked stalled, as for a device that is buffering, so every client, older ones
 * included, holds the position. `restartClock` undoes it when the device returns.
 */
function stopClock(record: SessionRecord, key: string, at: number): void {
  const { session } = record
  // A member's device going away does not stop the jam's clock.
  if (following(record)) return
  const { current } = session
  if (!current || current.state !== 'ready' || !session.playing || session.stalled) return
  const unconfirmed = record.unconfirmedReadyEntryId === current.id
  const positionMs = unconfirmed ? 0 : positionAt(session, at)
  if (unconfirmed && record.play?.entryId === current.id) record.play = null
  awayClocks.set(key, { at, positionMs, entryId: current.id, anchorAt: session.anchorAt })
  applyServer(record, { type: 'syncPosition', entryId: current.id, positionMs, stalled: true }, at)
}

/**
 * The device the clock was stopped for is back within the grace period. When its hello
 * says its player played on through the song (only the connection dropped), the clock
 * goes on from the player's position; otherwise (an app relaunched, a player that stopped)
 * from where it stopped, so nothing of the song is skipped. The device's next report
 * corrects what is left. Return the anchor before the freeze so the device can
 * distinguish a newer seek from this restart. Do nothing if the session changed.
 */
function restartClock(record: SessionRecord, deviceId: string, heard: SessionHello['playing']): number | undefined {
  const key = `${record.key}#${deviceId}`
  const away = awayClocks.get(key)
  if (!away) return
  awayClocks.delete(key)
  const { session } = record
  const unchanged = session.activeDeviceId === deviceId && session.playing && session.stalled
    && session.current?.id === away.entryId && session.anchorAt === away.at
  if (!unchanged) return
  const now = settings.now()
  const positionMs = heard?.entryId === away.entryId ? heard.positionMs + Math.max(0, now - Math.min(heard.at, now)) * session.rate : away.positionMs
  applyServer(record, { type: 'syncPosition', entryId: away.entryId, positionMs, stalled: false }, now)
  return away.anchorAt
}

/** Cancels the grace period of a device in the shared session and in its own. */
function cancelGrace(userId: string, deviceId: string): void {
  for (const key of [`${sessionKey(userId)}#${deviceId}`, `${sessionKey(userId, deviceId)}#${deviceId}`]) {
    if (graceTimers.has(key)) settings.timers.clear(graceTimers.get(key))
    graceTimers.delete(key)
  }
}

/**
 * Discards an own session for good: its row goes, then its play closes. When the row
 * cannot be deleted this throws and the session stays as it was.
 */
async function discard(record: SessionRecord): Promise<void> {
  await discardOwn(record)
  const moving = handoffs.get(record.key)
  if (moving) {
    failHandoff(record, moving, 'output_changed')
  }
  disarmSleepTimer(record.key)
  cancelGrace(record.userId, record.deviceId!)
  closePlay(record)
}

/** Discards a stored own session, whether loaded or not. */
async function discardStored(userId: string, deviceId: string): Promise<void> {
  const loaded = loadedOwn(userId, deviceId)
  if (loaded) await discard(loaded)
  else await deleteStoredOwn(userId, deviceId)
}

/**
 * Where a device whose first socket says hello goes: its stored own session, unless the
 * session is past the keep time, which discards it. `ended` is set when the client
 * believed it was detached (`believed`) and is not.
 */
async function placeReturning(userId: string, deviceId: string, believed: boolean): Promise<{ own?: SessionRecord; ended?: 'expired' | 'missing' }> {
  await pruneExpired(userId, deviceId)
  const loaded = loadedOwn(userId, deviceId)
  const own = loaded ?? await readOwn(userId, deviceId)
  if (!own) return believed ? { ended: 'missing' } : {}
  if (settings.now() - own.lastSeenAt > DETACHED_KEEP_MS) {
    await discard(own)
    return believed ? { ended: 'expired' } : {}
  }
  if (!loaded) await recheck(own)
  return { own }
}

// Socket protocol

/**
 * `session:hello`: records the device as connected (and in `devices`), puts the socket in
 * the session the device is in (see "Detaching" in the session contract), then calls
 * `reply` with that session's snapshot and the device list, in order with the session's
 * other updates.
 */
export function greet(userId: string, socketId: string, hello: SessionHello, reply: (ack: SessionHelloAck) => void): Promise<void> {
  const { device, canPlay } = hello
  const returning = !connectedDevice(userId, device.id)
  joinDevice(userId, socketId, device, canPlay, settings.now(), hello.prepareHandoff, hello.atmosCapable)
  cancelGrace(userId, device.id)
  return serial(userId, async () => {
    await rememberDevice(db, userId, device)
    const shared = await load(userId)
    // The socket may have closed while this waited; then it joins nothing.
    if (!connectedDevice(userId, device.id)) return
    const { own, ended } = returning ? await placeReturning(userId, device.id, hello.detached) : { own: loadedOwn(userId, device.id) }
    const record = own ?? shared
    if (own) restartClock(shared, device.id, hello.playing)
    const restartedFromAnchorAt = restartClock(record, device.id, hello.playing)
    const moving = handoffs.get(record.key)
    if (moving?.receiverSocket === socketId && (!canPlay || !hello.prepareHandoff)) failHandoff(record, moving, 'receiver_failed')
    if (own) {
      own.lastSeenAt = settings.now()
      schedulePersist(own, report)
    }
    joinSessionRoom([socketId], record)
    reply({
      ...helloAck(record, device.id),
      ...(restartedFromAnchorAt !== undefined ? { restartedFromAnchorAt } : {}),
      ...(ended ? { detachedEnded: ended } : {}),
    })
  }).catch(report)
}

/**
 * A socket of the device closed. When it was the device's last one, the other sockets
 * get the new device list, and an active device gets the grace period to come back. A
 * detached device's own session stays loaded (it keeps its command ids) and notes when
 * the device was last seen.
 */
export function leave(userId: string, socketId: string, deviceId: string): void {
  const lastSocket = leaveDevice(userId, socketId, deviceId)
  const pending = handoffs.get(loadedOwn(userId, deviceId)?.key ?? sessionKey(userId))
  if (!lastSocket && pending?.receiverSocket !== socketId && pending?.requesterSocket !== socketId) return
  serial(userId, () => {
    const own = loadedOwn(userId, deviceId)
    // Even when another socket of the device took over meanwhile: it was seen until now.
    if (own) {
      own.lastSeenAt = settings.now()
      schedulePersist(own, report)
    }
    for (const record of [loadedRecord(userId), own]) {
      if (!record) continue
      if (pending && handoffs.get(record.key) === pending) {
        if (pending.receiverSocket === socketId) failHandoff(record, pending, 'receiver_disconnected')
        else if (pending.requesterSocket === socketId) failHandoff(record, pending, 'cancelled')
      }
    }
    // Controllers can name the unavailable output before its clock is held for grace.
    emitDevices(userId)
    if (!connectedDevice(userId, deviceId)) {
      for (const record of [loadedRecord(userId), own]) {
        if (record?.session.activeDeviceId === deviceId) startGrace(record, deviceId)
      }
    }
  }).catch(report)
}

/**
 * `session:detach` from `deviceId` over `socketId`: gives the device a session of its
 * own, copied from the shared one (see "Detaching" in the session contract). Acks the
 * requesting socket, sends `session:moved` to the device's other sockets, then the shared
 * session's change and the new device list.
 */
export function detach(userId: string, deviceId: string | null, socketId: string, raw: unknown, ack: (reply: SessionMoveAck) => void): Promise<void> {
  if (!SessionDetach.safeParse(raw ?? {}).success) {
    ack({ ok: false, error: 'invalid_request' })
    return Promise.resolve()
  }
  return serial(userId, async () => {
    const device = deviceId ? connectedDevice(userId, deviceId) : undefined
    if (!device) return ack({ ok: false, error: 'hello_required' })
    const existing = loadedOwn(userId, device.id)
    if (existing) return ack({ ok: true, ...helloAck(existing, device.id) })
    if (!device.canPlay) return ack({ ok: false, error: 'cannot_play' })
    if (handoffs.has(sessionKey(userId))) return ack({ ok: false, error: 'handoff_busy' })
    const others = connectedDeviceIds(userId).filter(id => id !== device.id && loadedOwn(userId, id))
    if (others.length >= MAX_DETACHED) return ack({ ok: false, error: 'too_many_detached' })
    await makeRoom(userId, device.id)

    const shared = await load(userId)
    const now = settings.now()
    const wasActive = shared.session.activeDeviceId === device.id
    // Written before anything changes: if the write fails, the device stays where it was.
    const own = await createOwn(userId, device.id, {
      // A device's own session is its alone: a jam stays with the shared one.
      session: withoutJam(forkSession(shared.session, device.id, now)),
      version: shared.version,
      queueVersion: shared.queueVersion,
      // A command applied before the copy is in it; one re-sent after must not apply twice.
      commandIds: new Set(shared.commandIds),
      requested: new Map(shared.requested),
      formatHints: new Map(shared.formatHints),
      attemptedTiers: cloneAttemptedTiers(shared.attemptedTiers),
      failedInARow: shared.failedInARow,
      skippedTracks: new Set(shared.skippedTracks),
      deferred: new Map(shared.deferred),
      autoplayAskedFor: shared.autoplayAskedFor,
      unconfirmedReadyEntryId: shared.unconfirmedReadyEntryId,
      lastSeenAt: now,
    })
    // The play goes on, now in the device's own session.
    if (wasActive && shared.play) {
      countUntil(shared.play, shared.session, now)
      own.play = shared.play
      shared.play = null
    }
    // The sleep timer goes with the device that plays on; what it leaves behind is paused.
    const change = wasActive ? commit(shared, leftBehind(shared.session, device.id, { now, commandId: newId() })) : null
    // Written at once, so a restart never finds the shared session still playing on a detached device.
    if (change) void persist(shared).catch(report)
    // A timer that came along with the device ends in its own session now.
    armSleepTimer(own)
    moveDevice(own, device.id, socketId)
    ack({ ok: true, ...helloAck(own, device.id) })
    if (change) broadcast(shared, { ...change, devices: false })
    emitDevices(userId)
    afterChange(own)
  }).catch(error => {
    report(error)
    ack({ ok: false, error: 'internal_error' })
  })
}

/**
 * Before a device detaches: discards own sessions past the keep time, then, while the user
 * has `MAX_DETACHED` or more besides this device's, the one whose device was seen longest
 * ago among those not connected.
 */
async function makeRoom(userId: string, deviceId: string): Promise<void> {
  const kept = await pruneExpired(userId, deviceId)
  const gone = kept.filter(row => !connectedDevice(userId, row.deviceId)).sort((a, b) => a.lastSeenAt - b.lastSeenAt)
  for (let count = kept.length; count >= MAX_DETACHED && gone.length; count -= 1) await discardStored(userId, gone.shift()!.deviceId)
}

/**
 * Discards the user's own sessions whose devices are not connected and were last seen
 * over the keep time ago, other than `deviceId`'s (which its hello decides on). Runs at
 * every detach and every returning hello. Returns the stored sessions left, `deviceId`'s aside.
 */
async function pruneExpired(userId: string, deviceId: string): Promise<{ deviceId: string; lastSeenAt: number }[]> {
  const now = settings.now()
  const kept: { deviceId: string; lastSeenAt: number }[] = []
  for (const row of await storedOwn(userId)) {
    if (row.deviceId === deviceId) continue
    if (!connectedDevice(userId, row.deviceId) && now - row.lastSeenAt > DETACHED_KEEP_MS) await discardStored(userId, row.deviceId)
    else kept.push(row)
  }
  return kept
}

/**
 * `session:attach` from `deviceId` over `socketId`: puts the device back in the shared
 * session and discards its own, bringing the own session's queue along when asked. Acks
 * and notifies like `detach`.
 */
export function attach(userId: string, deviceId: string | null, socketId: string, raw: unknown, ack: (reply: SessionMoveAck) => void): Promise<void> {
  const request = SessionAttach.safeParse(raw ?? {})
  if (!request.success) {
    ack({ ok: false, error: 'invalid_request' })
    return Promise.resolve()
  }
  return serial(userId, async () => {
    const device = deviceId ? connectedDevice(userId, deviceId) : undefined
    if (!device) return ack({ ok: false, error: 'hello_required' })
    const shared = await load(userId)
    const own = loadedOwn(userId, device.id)
    if (!own) return ack({ ok: true, ...helloAck(shared, device.id) })
    const bring = request.data.bringQueue === true
    if (handoffs.has(own.key) || (bring && handoffs.has(shared.key))) return ack({ ok: false, error: 'handoff_busy' })
    if (bring && !own.session.current && !queuedCount(own.session)) return ack({ ok: false, error: 'nothing_to_bring' })

    // The row goes first: if it cannot, nothing has changed.
    await discardOwn(own)
    disarmSleepTimer(own.key)
    cancelGrace(userId, device.id)
    let change: Change | null = null
    if (bring) {
      const now = settings.now()
      // Whatever the shared session played stops; the device's play goes on there.
      closePlay(shared)
      if (own.play) countUntil(own.play, own.session, now)
      shared.play = own.play
      own.play = null
      for (const commandId of own.commandIds) rememberCommand(shared, commandId)
      for (const [trackId, origin] of own.requested) {
        if (shared.requested.get(trackId) !== 'play') shared.requested.set(trackId, origin)
      }
      shared.failedInARow = own.failedInARow
      shared.skippedTracks = new Set(own.skippedTracks)
      shared.deferred = new Map(own.deferred)
      shared.attemptedTiers = cloneAttemptedTiers(own.attemptedTiers)
      shared.autoplayAskedFor = own.autoplayAskedFor
      // The shared queue is replaced: its edits are no longer there to undo.
      shared.undo = []
      const brought = bringSession(shared.session, own.session, { now, commandId: newId(), deviceId: device.canPlay ? device.id : undefined })
      // The jam belongs to the shared session: a host brings a queue into it, a member's follows it still.
      change = commit(shared, shared.session.jam ? { ...brought, jam: shared.session.jam } : brought)
      if (change) void persist(shared).catch(report)
    } else {
      closePlay(own)
    }
    moveDevice(shared, device.id, socketId)
    ack({ ok: true, ...helloAck(shared, device.id) })
    if (change) broadcast(shared, { ...change, devices: false })
    emitDevices(userId)
    if (change) afterChange(shared)
  }).catch(error => {
    report(error)
    ack({ ok: false, error: 'internal_error' })
  })
}

/** Puts every socket of the device in `record`'s session, and tells those other than `socketId` with `session:moved`. */
function moveDevice(record: SessionRecord, deviceId: string, socketId: string): void {
  const sockets = deviceSockets(record.userId, deviceId)
  joinSessionRoom(sockets, record)
  const others = sockets.filter(id => id !== socketId)
  if (io && others.length) io.to(others).emit('session:moved', helloAck(record, deviceId))
}

/**
 * `session:sync` from `deviceId`: the session it is in, whole, for a socket whose queue
 * operations did not apply (see "Queue diffs" in the session contract). Answered in order
 * with the session's updates, so operations after it build on the queue it carries.
 */
export function sync(userId: string, deviceId: string | null, ack: (reply: SessionSyncAck) => void): Promise<void> {
  return serial(userId, async () => {
    const device = deviceId ? connectedDevice(userId, deviceId) : undefined
    if (!device) return ack({ ok: false, error: 'hello_required' })
    ack({ ok: true, snapshot: snapshotOf(await sessionOf(userId, device.id)) })
  }).catch(error => {
    report(error)
    ack({ ok: false, error: 'internal_error' })
  })
}

/**
 * `session:command` from `deviceId` (null before its hello). Acks first, then broadcasts
 * the change to every socket of the user. A duplicate command id is acked with the
 * current version and not applied again; a command that changes nothing is acked the
 * same way and not broadcast.
 */
export function runCommand(userId: string, deviceId: string | null, raw: unknown, ack: (reply: CommandAck) => void): Promise<void> {
  const envelope = CommandEnvelope.safeParse(raw)
  if (!envelope.success) {
    ack({ ok: false, error: 'invalid_command' })
    return Promise.resolve()
  }
  const { commandId, ifActiveEntryId, ifPlayback } = envelope.data
  return serial(userId, async () => {
    const device = deviceId ? connectedDevice(userId, deviceId) : undefined
    if (!device) return ack({ ok: false, error: 'hello_required' })
    const record = await sessionOf(userId, device.id)
    if (record.commandIds.has(commandId)) return ack({ ok: true, version: record.version })
    const { session } = record
    if (ifActiveEntryId !== undefined && (session.activeDeviceId !== device.id || session.current?.id !== ifActiveEntryId)) {
      return ack({ ok: false, error: 'output_changed' })
    }
    // Another controller can seek, resume or take over after the sender saw the
    // pause. Check inside the same serialized turn, after acknowledging retries.
    if (ifPlayback && (ifPlayback.activeDeviceId !== session.activeDeviceId
      || ifPlayback.entryId !== (session.current?.id ?? null)
      || (ifPlayback.trackId !== undefined && ifPlayback.trackId !== session.current?.trackId)
      || (ifPlayback.playing !== undefined && ifPlayback.playing !== session.playing)
      || (ifPlayback.anchorAt !== undefined && ifPlayback.anchorAt !== session.anchorAt)
      || (ifPlayback.positionMs !== undefined && ifPlayback.positionMs !== session.positionMs))) {
      return ack({ ok: false, error: 'output_changed' })
    }
    const requested = envelope.data.command
    if ('playHere' in requested && requested.playHere && !device.canPlay) return ack({ ok: false, error: 'cannot_play' })
    if (following(record)) {
      const route = memberCommandRoute(requested)
      if (route === 'jam') return toJam(record, device.id, commandId, requested, ack)
      if (route !== 'own') return ack({ ok: false, error: route })
    }
    const command = await checkCommand(record, device.id, requested)
    if (typeof command === 'string') return ack({ ok: false, error: command })
    const now = settings.now()
    const active = record.session.activeDeviceId
    const activeDeviceAway = active !== null && active !== device.id && !connectedDevice(userId, active)
    const next = command.type === 'undo'
      ? undo(record, command.commandId, now, commandId)
      : reduceSession(record.session, { command, now, commandId, deviceId: device.canPlay ? device.id : undefined, activeDeviceAway })
    if (typeof next === 'string') return ack({ ok: false, error: next })
    rememberCommand(record, commandId)
    // A car's unsolicited Play must leave a remote device and its pending work alone.
    if (command.type === 'play' && command.playHere && next === record.session && record.session.activeDeviceId !== device.id) {
      return ack({ ok: true, version: record.version })
    }
    const step = next === record.session ? null : undoStepFor(command, commandId, record.session, next, now)
    if (step) record.undo = pushUndo(record.undo, step)
    if (command.type === 'seek') record.unconfirmedReadyEntryId = null
    // Something new to play starts a new count of failures, and nothing before it is undone.
    if (command.type === 'playTracks') {
      record.failedInARow = 0
      record.skippedTracks.clear()
      record.attemptedTiers.clear()
    }
    // The queue the edits kept for undo were made to is gone.
    if (command.type === 'playTracks' || (command.type === 'continueFrom' && next !== record.session)) record.undo = []
    // A song started by name (its row, or an entry of the queue) is the one the listener wants. A
    // whole list started (a header's Play, Shuffle, a radio, or a client that does not say) moves
    // on past a first song that cannot be had.
    const byName = command.type === 'playQueueEntry' || (command.type === 'playTracks' && command.startedFrom === 'song' && !command.shuffle)
    if (byName && next.current?.id !== record.session.current?.id) {
      record.picked = next.current?.id ?? null
    } else if (command.type === 'playTracks') {
      record.picked = null
    }
    // Playing again asks again for what an outage left waiting, or a preparing track whose
    // acquisition outcome may have been missed.
    if (command.type === 'play' || command.type === 'playTracks') record.deferred.clear()
    const moving = handoffs.get(record.key)
    if (moving && command.type === 'seek' && next !== record.session) failHandoff(record, moving, 'output_changed')
    if (next.current?.state === 'preparing') {
      const explicitStart = command.type === 'play' || command.type === 'playTracks' || command.type === 'playQueueEntry'
      if (explicitStart || next.current.id !== record.session.current?.id) {
        record.requested.delete(next.current.trackId)
      }
      if (explicitStart) record.attemptedTiers.delete(next.current.trackId)
    }
    const change = commit(record, next)
    // The issuing client holds its optimistic order until a fresh read can see this play.
    const tellPlayed = change && (command.type === 'playTracks' || command.type === 'continueFrom')
      ? await recordCollectionPlay(userId, command.context, now).catch(report)
      : undefined
    ack({ ok: true, version: record.version })
    if (!change) {
      if (command.type === 'play' && record.session.current?.state === 'preparing') requestUpcoming(record)
      return
    }
    broadcast(record, change)
    afterChange(record)
    if (tellPlayed) trackBackground(tellPlayed())
  }).catch(error => {
    report(error)
    ack({ ok: false, error: 'internal_error' })
  })
}

/** Prepares the receiver while the session stays with its current output. */
export function handoff(userId: string, requester: string | null, requesterSocket: string, raw: unknown, ack: (reply: CommandAck) => void): Promise<void> {
  const parsed = SessionHandoff.safeParse(raw)
  if (!parsed.success) {
    ack({ ok: false, error: 'invalid_request' })
    return Promise.resolve()
  }
  return serial(userId, async () => {
    if (stopping) return ack({ ok: false, error: 'server_stopped' })
    if (!requester || !connectedDevice(userId, requester)) return ack({ ok: false, error: 'hello_required' })
    const record = await sessionOf(userId, requester)
    if (stopping) return ack({ ok: false, error: 'server_stopped' })
    if (!connectedDevice(userId, requester)) return ack({ ok: false, error: 'hello_required' })
    if (handoffs.has(record.key)) return ack({ ok: false, error: 'handoff_busy' })
    if (following(record)) mirror(userId, record.session.jam!.id)
    const target = parsed.data.deviceId
    if (!canTransferTo(record, target)) return ack({ ok: false, error: 'device_unavailable' })
    const current = record.session.current
    if (record.session.activeDeviceId === target) return ack({ ok: false, error: 'already_selected' })
    if (current && (current.state !== 'ready' || current.blocked)) return ack({ ok: false, error: 'track_not_ready' })
    const now = settings.now()
    const deadlineAt = Math.min(now + HANDOFF_TIMEOUT_MS, parsed.data.deadlineAt)
    if (deadlineAt <= now) return ack({ ok: false, error: 'timeout' })
    if (!current) {
      applyServer(record, { type: 'transfer', deviceId: target }, now)
      return ack({ ok: true, version: record.version })
    }

    const receiverSocket = connectedDevice(userId, target)?.handoffSockets.values().next().value
    if (!receiverSocket) return ack({ ok: false, error: 'receiver_unsupported' })
    const id = parsed.data.id ?? newId()
    const moving: Handoff = {
      id, requesterSocket, receiverSocket, target, entryId: current.id, deadlineAt, requestedDeadlineAt: parsed.data.deadlineAt, timer: null, ack,
    }
    handoffs.set(record.key, moving)
    armHandoffTimer(record, moving)
    askToPrepare(record, moving)
  }).catch(error => {
    report(error)
    ack({ ok: false, error: 'internal_error' })
  })
}

function armHandoffTimer(record: SessionRecord, moving: Handoff): void {
  moving.timer = settings.timers.set(() => {
    void serial(record.userId, () => {
      if (handoffs.get(record.key) !== moving) return
      if (settings.now() < moving.deadlineAt) return armHandoffTimer(record, moving)
      failHandoff(record, moving, 'receiver_timeout')
    }).catch(report)
  }, Math.max(0, moving.deadlineAt - settings.now()))
}

export function cancelHandoff(userId: string, deviceId: string | null, socketId: string, raw: unknown): Promise<void> {
  const parsed = SessionHandoffCancel.safeParse(raw)
  if (!parsed.success || !deviceId) return Promise.resolve()
  return serial(userId, () => {
    const record = loadedOwn(userId, deviceId) ?? loadedRecord(userId)
    if (!record) return
    const moving = handoffs.get(record.key)
    if (moving?.id === parsed.data.id && moving.requesterSocket === socketId) failHandoff(record, moving, 'cancelled')
  }).catch(report)
}

function clearHandoff(record: SessionRecord, moving: Handoff): void {
  handoffs.delete(record.key)
  settings.timers.clear(moving.timer)
}

function endPreparation(moving: Handoff): void {
  io?.to(moving.receiverSocket).emit('session:handoffEnd', { id: moving.id })
}

function failHandoff(record: SessionRecord, moving: Handoff, error: string): void {
  clearHandoff(record, moving)
  endPreparation(moving)
  moving.ack({ ok: false, error })
}

function canTransferTo(record: SessionRecord, deviceId: string): boolean {
  const inSession = record.deviceId === null ? !loadedOwn(record.userId, deviceId) : deviceId === record.deviceId
  return inSession && connectedDevice(record.userId, deviceId)?.canPlay === true
}

/**
 * The session with the edit sent as `target` undone, taking it off the stack, or an error
 * code (see "Undo" in the session contract).
 */
function undo(record: SessionRecord, target: string, now: number, commandId: string): Session | string {
  record.undo = fresh(record.undo, now)
  const step = record.undo.find(item => item.commandId === target)
  if (!step) return 'nothing_to_undo'
  const next = applyUndo(record.session, step, now, commandId)
  // One that no longer applies is gone either way; a full queue may have room later.
  if (next !== 'queue_full') record.undo = record.undo.filter(item => item !== step)
  return next
}

/** Enforces who may send what, and replaces client-sent tracks with trusted entries. Returns an error code on refusal. */
async function checkCommand(record: SessionRecord, deviceId: string, command: SessionCommand): Promise<SessionCommand | string> {
  const { userId, session } = record
  switch (command.type) {
    case 'trackEnded':
      return session.activeDeviceId === deviceId ? command : 'not_active_device'
    case 'transfer':
      return canTransferTo(record, command.deviceId) ? command : 'device_unavailable'
    case 'setVolume':
      return await isKnownDevice(userId, command.deviceId) ? command : 'unknown_device'
    case 'playTracks': {
      const sender = connectedDevice(userId, deviceId)
      const active = session.activeDeviceId
      const target = (command.playHere && sender?.canPlay) || ((!active || !connectedDevice(userId, active)) && sender?.canPlay) ? deviceId : active ?? undefined
      const trusted = await trustSeeds(userId, command.tracks, { keepBlocked: true, atmosCapable: sessionAtmosCapable(record, target) })
      const { indexes } = trusted
      const seeds = addedBy(session, trusted.seeds, userId)
      if (!seeds.some(seed => !seed.blocked)) return 'nothing_playable'
      mergeFormatHints(record, seeds, trusted.formatHints)
      if (command.startIndex === undefined) return { ...command, tracks: seeds }
      if (command.startedFrom === 'song') {
        const pickedAt = indexes.indexOf(command.startIndex)
        if (pickedAt < 0 || seeds[pickedAt]?.blocked) return 'nothing_playable'
      }
      // A start track that was dropped or blocked gives way to the next playable one, else the first.
      const startIndex = Math.max(0, indexes.findIndex((index, at) => index >= command.startIndex! && !seeds[at]?.blocked))
      return { ...command, tracks: seeds, startIndex }
    }
    case 'continueFrom': {
      // The row's track must survive as the current one: the list around it may lose some.
      const { seeds, indexes, formatHints } = await trustSeeds(userId, command.tracks, { keepBlocked: true, atmosCapable: sessionAtmosCapable(record) })
      const index = indexes.indexOf(command.index)
      if (index < 0) return 'nothing_playable'
      mergeFormatHints(record, seeds, formatHints)
      return { ...command, tracks: addedBy(session, seeds, userId), index }
    }
    case 'enqueue': {
      const trusted = await trustSeeds(userId, command.tracks, { keepBlocked: command.tracks.length > 1, atmosCapable: sessionAtmosCapable(record) })
      const seeds = addedBy(session, trusted.seeds, userId)
      if (!seeds.some(seed => !seed.blocked)) return 'nothing_playable'
      // Checked here as well as in the reducer, which would only ignore it, so the client can say why.
      if (queuedCount(session) + seeds.length > QUEUE_LIMIT) return 'queue_full'
      mergeFormatHints(record, seeds, trusted.formatHints)
      return { ...command, tracks: seeds }
    }
    case 'moveInQueue': {
      if (!command.toList) return command
      const fromAutoplay = session.autoplayQueue.some(entry => entry.id === command.entryId)
      if (fromAutoplay && command.toList !== 'autoplayQueue' && queuedCount(session) >= QUEUE_LIMIT) return 'queue_full'
      if (!fromAutoplay && command.toList === 'autoplayQueue'
        && (session.manual.some(entry => entry.id === command.entryId) || session.queue.some(entry => entry.id === command.entryId))
        && session.autoplayQueue.length >= QUEUE_LIMIT) return 'queue_full'
      return command
    }
    default:
      return command
  }
}

/** Marks seeds as added by `userId` while the session is in a jam, for "who added this". */
function addedBy(session: Session, seeds: QueueSeed[], userId: string): QueueSeed[] {
  return session.jam ? seeds.map(seed => ({ ...seed, addedBy: userId })) : seeds
}

async function isKnownDevice(userId: string, deviceId: string): Promise<boolean> {
  if (connectedDevice(userId, deviceId)) return true
  const [row] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, userId), eq(devices.id, deviceId)))
  return Boolean(row)
}

/**
 * `session:report` from `deviceId`. Only the active device's reports about the current
 * entry count. One that disagrees with the computed position by more than a second, or
 * changes whether playback is stalled, re-anchors the session at the report's time;
 * the rest change nothing.
 */
export function applyReport(userId: string, deviceId: string | null, socketId: string, raw: unknown): Promise<void> {
  const parsed = EngineReport.safeParse(raw)
  if (!parsed.success || !deviceId) return Promise.resolve()
  const engine = parsed.data
  return serial(userId, () => {
    const record = loadedOwn(userId, deviceId) ?? loadedRecord(userId)
    if (!record) return
    if (engine.handoffId !== undefined) {
      const moving = handoffs.get(record.key)
      if (moving?.id === engine.handoffId && moving.receiverSocket === socketId && moving.target === deviceId) reportHandoff(record, moving, engine)
      return
    }
    if (record.session.activeDeviceId !== deviceId) return
    const session = record.session
    // A member's device follows the jam's clock rather than setting it.
    if (following(record) || session.current?.id !== engine.entryId || session.current.state !== 'ready') return
    const now = settings.now()
    const at = Math.min(engine.at, now)
    // A report from before the last change, or one that has not caught up with play/pause yet.
    if (at < session.anchorAt || (engine.status !== 'paused') !== session.playing) return
    if (engine.status === 'playing' && record.unconfirmedReadyEntryId === engine.entryId) {
      record.unconfirmedReadyEntryId = null
    }
    const stalled = engine.status === 'buffering' || engine.status === 'error'
    // A jam's members follow this clock, so it keeps closer to the host's audio.
    const threshold = session.jam ? JAM_DRIFT_MS : DRIFT_THRESHOLD_MS
    if (stalled !== session.stalled || Math.abs(engine.positionMs - positionAt(session, at)) > threshold) {
      applyServer(record, { type: 'syncPosition', entryId: engine.entryId, positionMs: engine.positionMs, stalled }, at)
    }
  }).catch(report)
}

function reportHandoff(record: SessionRecord, moving: Handoff, engine: EngineReport): void {
  const now = settings.now()
  if (stopping) return failHandoff(record, moving, 'server_stopped')
  if (!connectedDevice(record.userId, moving.target)) return failHandoff(record, moving, 'receiver_disconnected')
  if (!canTransferTo(record, moving.target)) return failHandoff(record, moving, 'receiver_failed')
  if (now >= moving.deadlineAt) return failHandoff(record, moving, 'receiver_timeout')
  if (engine.entryId !== moving.entryId) return

  // The host can have moved on even if the member's queued mirror hasn't run yet.
  if (following(record)) {
    mirror(record.userId, record.session.jam!.id)
    // Gone, or following the host to another song, which this report is not about.
    if (handoffs.get(record.key) !== moving || engine.entryId !== moving.entryId) return
  }
  if (engine.status === 'error') return failHandoff(record, moving, 'receiver_failed')
  if (engine.status !== (record.session.playing ? 'playing' : 'paused')) return
  clearHandoff(record, moving)
  applyServer(record, { type: 'transfer', deviceId: moving.target }, now)
  endPreparation(moving)
  moving.ack({ ok: true, version: record.version })
}

/**
 * `session:signal` from `deviceId`: what it plays (see "Signal path" in the session
 * contract). Only the active device's report about the current entry is kept and passed on
 * to the sockets in the session, the sender's included.
 */
export function applySignal(userId: string, deviceId: string | null, raw: unknown): Promise<void> {
  const parsed = SignalReport.safeParse(raw)
  if (!parsed.success || !deviceId) return Promise.resolve()
  return serial(userId, () => {
    const record = loadedOwn(userId, deviceId) ?? loadedRecord(userId)
    const session = record?.session
    if (!record || !session || session.activeDeviceId !== deviceId || session.current?.id !== parsed.data.entryId) return
    const signal: SignalPath = { ...parsed.data, deviceId }
    record.signal = signal
    io?.to(sessionRoom(record)).emit('session:signal', signal)
  }).catch(report)
}

// Listen together (see "Listen together" in the session contract)

/** A member's shared session, following a jam someone else hosts. */
function following(record: SessionRecord): boolean {
  return record.deviceId === null && followsJam(record.session)
}

/**
 * `next` for a member's session: what the jam holds comes from the host's session, so
 * whatever changed the member's (their own command, a device lost, a mirror of the host's)
 * ends up in step with it. Unchanged for every other session, and while the host's session
 * is not loaded (`refollow` catches up when it is).
 */
function withHost(record: SessionRecord, next: Session): Session {
  if (record.deviceId !== null || next.jam?.role !== 'member') return next
  const host = loadedRecord(next.jam.hostUserId)
  if (host?.session.jam?.id !== next.jam.id) return next
  return followJam(next, host.session)
}

/**
 * A host's session changed: keeps the index of jams and brings every member's session in
 * step, those no longer listed included, who leave. Each member's runs in their own queue,
 * after this; a host's queue never waits on a member's, so two users never wait on each other.
 */
function noteJam(hostId: string, previous: Session, next: Session): void {
  const before = previous.jam?.role === 'host' ? previous.jam : undefined
  const after = next.jam?.role === 'host' ? next.jam : undefined
  if (before && before.id !== after?.id) jamHosts.delete(before.id)
  if (after) jamHosts.set(after.id, hostId)
  const members = new Map<string, string>()
  for (const jam of [before, after]) {
    for (const member of jam?.members ?? []) if (member.userId !== hostId) members.set(member.userId, jam!.id)
  }
  for (const [userId, jamId] of members) void serial(userId, () => mirror(userId, jamId)).catch(report)
}

/** Brings a member's loaded session in step with the jam, or out of it when the jam ended or no longer lists them. */
function mirror(userId: string, jamId: string): void {
  const record = loadedRecord(userId)
  const jam = record?.session.jam
  if (!record || jam?.role !== 'member' || jam.id !== jamId) return
  const host = loadedRecord(jam.hostUserId)
  if (!host) return
  const hostJam = host.session.jam
  if (hostJam?.role !== 'host' || hostJam.id !== jamId) return dropMember(record, 'ended')
  if (!hostJam.members.some(member => member.userId === userId)) return dropMember(record, 'removed')
  const change = commit(record, record.session)
  if (change) broadcast(record, change)
}

/** Takes a member's session out of the jam, paused where it was, and tells its sockets why first. */
function dropMember(record: SessionRecord, reason: 'ended' | 'removed'): void {
  const jamId = record.session.jam!.id
  io?.to(sessionRoom(record)).emit('event', { type: 'jam.left', jamId, reason })
  finish(record, leaveJam(record.session, settings.now()), settings.now())
}

/**
 * A member's session read from the database: loads the host's (in the host's queue, not
 * awaited) and then catches up with it, or leaves a jam that ended meanwhile.
 */
function refollow(record: SessionRecord): void {
  const jam = record.session.jam!
  void serial(jam.hostUserId, () => load(jam.hostUserId))
    .then(() => serial(record.userId, () => {
      if (recordOf(record.key) === record) mirror(record.userId, jam.id)
    }))
    .catch(report)
  const active = record.session.activeDeviceId
  if (active && !connectedDevice(record.userId, active)) startGrace(record, active)
}

/**
 * Leaves the jam a member's session follows: paused where it was, and the host's session
 * forgets them (in the host's queue, after this).
 */
function leaveFollowed(record: SessionRecord): void {
  const jam = record.session.jam!
  finish(record, leaveJam(record.session, settings.now()), settings.now())
  void serial(jam.hostUserId, () => removeMember(jam.hostUserId, jam.id, record.userId)).catch(report)
}

function removeMember(hostId: string, jamId: string, userId: string): void {
  const host = loadedRecord(hostId)
  const jam = host?.session.jam
  if (!host || jam?.role !== 'host' || jam.id !== jamId) return
  const members = jam.members.filter(member => member.userId !== userId)
  if (members.length !== jam.members.length) finish(host, { ...host.session, jam: { ...jam, members } }, settings.now())
}

/**
 * A member's command for the jam (`memberCommandRoute`): runs on the host's session under the
 * jam's rules, in the host's queue, then the member's session takes the result and the
 * command is acked with its version. Not awaited in the member's queue (see `noteJam`).
 */
function toJam(record: SessionRecord, deviceId: string, commandId: string, command: SessionCommand, ack: (reply: CommandAck) => void): void {
  const { userId } = record
  const jam = record.session.jam!
  if (command.type === 'trackEnded' && record.session.activeDeviceId !== deviceId) return ack({ ok: false, error: 'not_active_device' })
  void serial(jam.hostUserId, async (): Promise<string | null> => {
    const host = loadedRecord(jam.hostUserId)
    const hostJam = host?.session.jam
    if (!host || hostJam?.id !== jam.id || !hostJam.members.some(member => member.userId === userId)) return 'not_in_jam'
    if (host.commandIds.has(commandId)) return null
    const checked = await jamCommand(host, userId, command)
    if (typeof checked === 'string') return checked
    if (!checked) return null
    const now = settings.now()
    const next = reduceSession(host.session, { command: checked, now, commandId })
    rememberCommand(host, commandId)
    finish(host, next, now)
    return null
  }).then(error => serial(userId, () => {
    if (error) return ack({ ok: false, error })
    const latest = loadedRecord(userId)
    if (!latest) return ack({ ok: false, error: 'internal_error' })
    rememberCommand(latest, commandId)
    const change = commit(latest, latest.session)
    ack({ ok: true, version: latest.version })
    if (change) broadcast(latest, change)
  })).catch((error: unknown) => {
    report(error)
    ack({ ok: false, error: 'internal_error' })
  })
}

/**
 * The jam's rules for a member's command, on the host's session: the command to apply, null
 * for one that changes nothing, or the error it is refused with.
 */
async function jamCommand(host: SessionRecord, memberId: string, command: SessionCommand): Promise<SessionCommand | string | null> {
  const { session } = host
  const jam = session.jam!
  switch (command.type) {
    case 'enqueue': {
      if (jam.queuePolicy !== 'everyone') return 'jam_host_only'
      // What the member may play, and of that what the host's session may hold: it fetches what is missing on the host's behalf.
      const mine = (await trustSeeds(memberId, command.tracks)).seeds
      const hostTrusted = mine.length ? await trustSeeds(host.userId, mine, { atmosCapable: sessionAtmosCapable(host) }) : null
      const seeds = hostTrusted ? addedBy(session, hostTrusted.seeds, memberId) : []
      if (!seeds.length) return 'nothing_playable'
      if (queuedCount(session) + seeds.length > QUEUE_LIMIT) return 'queue_full'
      mergeFormatHints(host, seeds, hostTrusted!.formatHints)
      return { ...command, tracks: seeds }
    }
    case 'removeFromQueue': {
      const manual = session.manual.find(item => item.id === command.entryId)
      if (manual) return jam.queuePolicy === 'everyone' && manual.addedBy === memberId ? command : 'jam_host_only'
      const other = [...session.queue, ...session.autoplayQueue, ...session.history, ...session.playedInCycle].some(item => item.id === command.entryId)
      return other ? 'jam_host_only' : null
    }
    case 'trackEnded': {
      // Every listener plays to the same clock, so the first to finish moves everyone on; one
      // that ends well before the jam does (a shorter file, a device that ran ahead) does not.
      const { current } = session
      if (!current || current.id !== command.entryId) return null
      const left = current.durationMs - positionAt(session, settings.now())
      return current.durationMs > 0 && left <= JAM_END_SLACK_MS * session.rate ? command : null
    }
    default:
      return 'jam_host_only'
  }
}

/** The host of a jam, by its id: from memory while their session is loaded, else from the stored sessions. */
async function hostOfJam(jamId: string): Promise<string | null> {
  const known = jamHosts.get(jamId)
  if (known) return known
  const jam = sql`${playbackSessions.state} -> 'state' -> 'jam'`
  const [row] = await db.select({ userId: playbackSessions.userId }).from(playbackSessions)
    .where(sql`${jam} ->> 'id' = ${jamId} and ${jam} ->> 'role' = 'host'`).limit(1)
  return row?.userId ?? null
}

/** A user's name as a jam shows it. */
async function nameOf(userId: string): Promise<string> {
  const [row] = await db.select({ username: users.username, displayName: users.displayName }).from(users).where(eq(users.id, userId))
  return row?.displayName || row?.username || 'Someone'
}

/**
 * `session:jam` from `deviceId`: starts, joins, leaves, ends or changes the user's jam (see
 * `JamRequest`). Acks, then the sessions' own updates follow as `session:state`.
 */
export function runJam(userId: string, deviceId: string | null, raw: unknown, ack: (reply: JamAck) => void): Promise<void> {
  const parsed = JamRequest.safeParse(raw)
  if (!parsed.success) {
    ack({ ok: false, error: 'invalid_request' })
    return Promise.resolve()
  }
  const request = parsed.data
  return serial(userId, async () => {
    const device = deviceId ? connectedDevice(userId, deviceId) : undefined
    if (!device) return ack({ ok: false, error: 'hello_required' })
    const shared = await load(userId)
    const jam = shared.session.jam
    const now = settings.now()
    switch (request.action) {
      case 'start': {
        if (jam?.role === 'host') return ack({ ok: true, jam })
        if (loadedOwn(userId, device.id)) return ack({ ok: false, error: 'jam_detached' })
        const started: JamInfo = {
          id: randomToken(16),
          hostUserId: userId,
          members: [{ userId, name: await nameOf(userId), joinedAt: now }],
          queuePolicy: request.queuePolicy ?? 'everyone',
          startedAt: now,
          role: 'host',
        }
        if (jam) leaveFollowed(shared)
        finish(shared, { ...shared.session, jam: started }, now)
        return ack({ ok: true, jam: started })
      }
      case 'join':
        return join(shared, device.id, request.jamId, ack)
      case 'leave':
        if (jam?.role !== 'member') return ack({ ok: false, error: 'not_in_jam' })
        leaveFollowed(shared)
        return ack({ ok: true, jam: null })
    }
    if (!jam) return ack({ ok: false, error: 'not_in_jam' })
    if (jam.role !== 'host') return ack({ ok: false, error: 'jam_host_only' })
    switch (request.action) {
      case 'end':
        finish(shared, leaveJam(shared.session, now), now)
        return ack({ ok: true, jam: null })
      case 'settings': {
        if (request.queuePolicy === jam.queuePolicy) return ack({ ok: true, jam })
        const changed = { ...jam, queuePolicy: request.queuePolicy }
        finish(shared, { ...shared.session, jam: changed }, now)
        return ack({ ok: true, jam: changed })
      }
      case 'remove': {
        if (request.userId === userId) return ack({ ok: false, error: 'invalid_request' })
        removeMember(userId, jam.id, request.userId)
        return ack({ ok: true, jam: shared.session.jam ?? null })
      }
      case 'invite': {
        const listed = new Set(jam.members.map(member => member.userId))
        const wanted = request.userIds.filter(id => !listed.has(id))
        const invited = wanted.length
          ? await db.select({ id: users.id }).from(users).where(and(inArray(users.id, wanted), isNull(users.disabledAt), ne(users.role, 'pending')))
          : []
        if (invited.length) {
          const hostName = jam.members.find(member => member.userId === userId)?.name ?? await nameOf(userId)
          await publish(invited.map(({ id }) => ({ user: id })), { type: 'jam.invite', jamId: jam.id, hostName })
        }
        return ack({ ok: true, jam })
      }
    }
  }).catch((error: unknown) => {
    report(error)
    ack({ ok: false, error: 'internal_error' })
  })
}

/**
 * Joins `jamId` from `deviceId`: the host's session lists the user (in the host's queue),
 * then the user's shared session follows it, with the joining device active when it can play.
 * A member of another jam leaves that one first.
 */
async function join(record: SessionRecord, deviceId: string, jamId: string, ack: (reply: JamAck) => void): Promise<void> {
  const { userId } = record
  const jam = record.session.jam
  if (jam?.id === jamId) return ack({ ok: true, jam })
  if (jam?.role === 'host') return ack({ ok: false, error: 'jam_hosting' })
  if (loadedOwn(userId, deviceId)) return ack({ ok: false, error: 'jam_detached' })
  const hostId = await hostOfJam(jamId)
  if (!hostId || hostId === userId) return ack({ ok: false, error: 'jam_not_found' })
  const name = await nameOf(userId)
  if (jam) leaveFollowed(record)
  void serial(hostId, async (): Promise<string | null> => {
    const host = await load(hostId)
    const hostJam = host.session.jam
    if (hostJam?.role !== 'host' || hostJam.id !== jamId) return 'jam_not_found'
    if (hostJam.members.some(member => member.userId === userId)) return null
    if (hostJam.members.length >= JAM_MEMBER_LIMIT) return 'jam_full'
    const now = settings.now()
    finish(host, { ...host.session, jam: { ...hostJam, members: [...hostJam.members, { userId, name, joinedAt: now }] } }, now)
    return null
  }).then(error => serial(userId, async () => {
    if (error) return ack({ ok: false, error })
    const latest = await load(userId)
    const hostJam = loadedRecord(hostId)?.session.jam
    // Meanwhile the user started a jam of their own, or the host ended theirs.
    if (latest.session.jam?.role === 'host' || hostJam?.role !== 'host' || hostJam.id !== jamId) {
      void serial(hostId, () => removeMember(hostId, jamId, userId)).catch(report)
      return ack({ ok: false, error: latest.session.jam?.role === 'host' ? 'jam_hosting' : 'jam_not_found' })
    }
    const joined = memberJam(hostJam)
    if (latest.session.jam?.id !== jamId) {
      const device = connectedDevice(userId, deviceId)
      const activeDeviceId = device?.canPlay && !loadedOwn(userId, deviceId) ? deviceId : latest.session.activeDeviceId
      // The member's queue becomes the jam's: the edits kept for undo were to the one it replaces.
      latest.undo = []
      finish(latest, { ...latest.session, jam: joined, activeDeviceId }, settings.now())
    }
    ack({ ok: true, jam: latest.session.jam ?? joined })
  })).catch((error: unknown) => {
    report(error)
    ack({ ok: false, error: 'internal_error' })
  })
}

/** What an invite link shows (`GET /jams/:id`). */
export async function getJamPreview(jamId: string): Promise<JamPreview> {
  const hostId = await hostOfJam(jamId)
  const jam = hostId ? await serial(hostId, async () => (await load(hostId)).session.jam) : undefined
  if (!jam || jam.role !== 'host' || jam.id !== jamId) throw notFound('This listening session has ended', 'jam_not_found')
  const host = loadedRecord(jam.hostUserId)
  return {
    id: jam.id,
    hostName: jam.members.find(member => member.userId === jam.hostUserId)?.name ?? 'Someone',
    members: jam.members.map(({ userId, name }) => ({ userId, name })),
    trackId: host?.session.current?.trackId ?? null,
  }
}

/** The server's other active users, whom a host may invite (`GET /jams/people`). */
export async function jamPeople(userId: string): Promise<JamPerson[]> {
  const rows = await db.select({ id: users.id, username: users.username, displayName: users.displayName }).from(users)
    .where(and(ne(users.id, userId), isNull(users.disabledAt), ne(users.role, 'pending'))).orderBy(asc(users.usernameKey))
  return rows.map(row => ({ userId: row.id, name: row.displayName || row.username }))
}

// Service functions for other modules

/** Sessions with a connected player, for the integrations bridge. */
export function playingDevices() {
  return [...loadedRecords()].flatMap(({ userId, session, deviceId }) => {
    const active = session.activeDeviceId
    return active && (deviceId === null || active === deviceId) && connectedDevice(userId, active)
      ? [{ userId, deviceId: active, session }]
      : []
  })
}

export function controlPlayback(userId: string, command: PlaybackControl, deviceId?: string): Promise<SessionSnapshot> {
  return serial(userId, async () => {
    const record = (deviceId ? loadedOwn(userId, deviceId) : undefined) ?? await load(userId)
    const active = record.session.activeDeviceId
    if (!active || (deviceId && active !== deviceId) || !connectedDevice(userId, active)?.canPlay) {
      throw conflict('There is no active playback device', 'device_unavailable')
    }
    // A jam member's transport is the host's, as over the socket; their own volume stays theirs.
    if (command.type !== 'volume' && following(record)) throw forbidden('Only the host controls playback in a jam', 'jam_host_only')
    applyServer(record, command.type === 'volume' ? { type: 'setVolume', deviceId: active, value: command.value } : command)
    return snapshotOf(record)
  })
}

/** The user's shared session as `GET /me/session` and Subsonic's `getPlayQueue` see it. */
export function getSnapshot(userId: string): Promise<SessionSnapshot> {
  return serial(userId, async () => snapshotOf(await load(userId)))
}

/** The user's connected devices, as `currentDeviceId` (if known) sees them. */
export function getDevices(userId: string, currentDeviceId: string | null = null): Promise<DeviceInfo[]> {
  return serial(userId, async () => {
    await load(userId)
    return deviceList(userId, currentDeviceId)
  })
}

/**
 * Replaces the shared session's queue with `trackIds`, paused at `currentId` (default the first) and
 * `positionMs`, for Subsonic's `savePlayQueue`. Tracks that cannot be played are dropped;
 * with none left the queue is cleared. At most `COMMAND_TRACK_LIMIT` ids from the current
 * one on are considered. The active device stays as it is.
 */
export function replaceQueue(userId: string, request: { trackIds: readonly string[]; currentId?: string | null; positionMs?: number }): Promise<SessionSnapshot> {
  return serial(userId, async () => {
    const record = await load(userId)
    // The queue is the jam's, which only its host changes.
    if (following(record)) return snapshotOf(record)
    // A client may save more ids than one playTracks carries or one query can bind. Tracks
    // before the current one are not queued, so the window starts there.
    const from = Math.max(0, request.currentId ? request.trackIds.indexOf(request.currentId) : 0)
    const trackIds = request.trackIds.slice(from, from + COMMAND_TRACK_LIMIT)
    const requested = trackIds.map(trackId => ({ trackId, durationMs: 0 }))
    const trusted = requested.length ? await trustSeeds(userId, requested, { atmosCapable: sessionAtmosCapable(record) }) : { seeds: [], indexes: [], formatHints: new Map<string, FormatHint>() }
    const { seeds, indexes } = trusted
    mergeFormatHints(record, seeds, trusted.formatHints)
    const start = Math.max(0, indexes.findIndex(index => trackIds[index] === request.currentId))
    const commands: AnySessionCommand[] = seeds.length
      ? [
          { type: 'playTracks', tracks: seeds, startIndex: start, shuffle: false, seed: 0 },
          { type: 'pause' },
          { type: 'seek', positionMs: request.positionMs ?? 0 },
        ]
      : []
    const now = settings.now()
    const commandId = newId()
    // A Subsonic client saves one flat list (`getPlayQueue` flattens `manual` and `queue`), which
    // becomes the context: nothing stays queued by hand besides it.
    const { session } = record
    const cleared = queuedCount(session) || session.playOrder.length ? { ...session, manual: [], queue: [], playOrder: [] } : session
    const next = commands.reduce((reduced, command) => reduceSession(reduced, { command, now, commandId }), cleared)
    record.failedInARow = 0
    record.skippedTracks.clear()
    record.undo = []
    const change = commit(record, next)
    if (change) {
      broadcast(record, change)
      afterChange(record)
    }
    return snapshotOf(record)
  })
}

/**
 * Records a play another client reported (a Subsonic scrobble) with `client: 'subsonic'`:
 * by default the whole track, completed. `albumId` must be a catalog album id. Returns
 * false when the recording does not exist.
 */
export async function recordExternalPlay(
  userId: string,
  recordingId: string,
  options: { playedAt?: Date; albumId?: string | null; msPlayed?: number; durationMs?: number; id?: string } = {},
): Promise<boolean> {
  const track = (await lookupTracks([recordingId])).get(recordingId)
  if (!track) return false
  const msPlayed = Math.round(options.msPlayed ?? track.durationMs)
  // Legacy scrobbles are explicit submissions; only timelines measure skips.
  const skipped = options.msPlayed !== undefined && isSkipped(options.msPlayed)
  await insertPlay({
    id: options.id,
    userId,
    recordingId: track.id,
    albumId: options.albumId ?? null,
    deviceId: null,
    client: 'subsonic',
    startedAt: options.playedAt ?? new Date(),
    msPlayed,
    completed: !skipped && isCompleted(msPlayed, options.durationMs ?? track.durationMs),
    skipped,
  })
  return true
}

/**
 * Marks every entry of the recording ready in the loaded sessions that hold it, and
 * broadcasts. Call when an on-demand recording's file has been linked. Sessions that are
 * not loaded check their preparing entries when they load.
 */
export function markRecordingReady(recordingId: string): Promise<void> {
  return setRecordingState(recordingId, null)
}

/**
 * Marks every entry of the recording failed in the loaded sessions, for the reason given
 * (an unknown `error` when none is). A preparing current entry is skipped or the session
 * pauses on it, as `applyFailure` says; a ready one keeps playing, and only its later plays
 * fail. Entries further down are marked quietly.
 */
export function markRecordingFailed(recordingId: string, failure: FetchFailure = { failure: 'error' }): Promise<void> {
  return setRecordingState(recordingId, failure)
}

/**
 * Handles a failed fetch for a specific `AudioTier` on `recordingId`: records the failed
 * tier so it is not retried in a loop, then walks the remaining tiers in the user's
 * `audioFormats` priority order (falling back to the next acquirable tier or marking an
 * owned copy ready) before failing the entry. Provider outages pause/defer immediately.
 */
export async function markRecordingTierFailed(recordingId: string, tier: AudioTier, failure: FetchFailure = { failure: 'unavailable' }): Promise<void> {
  const targetId = (await resolveOne('recordings', recordingId)) ?? recordingId
  const ids = targetId === recordingId ? [recordingId] : [recordingId, targetId]
  await Promise.all([...loadedRecords()].filter(record => !following(record))
    .filter(record => ids.some(id => record.requested.has(id) || holds(record, id)) || hasPreparing(record) || awaitsOther(record, targetId))
    .map(({ userId, key }) => serial(userId, async () => {
      const asked = recordOf(key)
      if (asked && !holds(asked, targetId)) {
        await refreshEntries(asked, entriesOf(asked.session).filter(entry => entry.state === 'preparing' || asked.requested.has(entry.trackId)))
      }
      const record = recordOf(key)
      if (!record) return
      const matchedId = holds(record, targetId) ? targetId : holds(record, recordingId) ? recordingId : null
      if (!matchedId) {
        for (const id of ids) record.requested.delete(id)
        return
      }
      const preparing = entriesOf(record.session).filter(entry => entry.trackId === matchedId && entry.state === 'preparing' && !entry.blocked)
      const waitingOnTier = preparing.some(entry => {
        const hint = record.formatHints.get(`${entry.trackId}:${entry.albumId ?? ''}`)
        return !hint?.tier || hint.tier === tier
      })
      if (!waitingOnTier) return
      for (const id of ids) record.requested.delete(id)
      await handleTierFailure(record, matchedId, tier, failure)
    })))
}

async function handleTierFailure(record: SessionRecord, recordingId: string, tier: AudioTier, failure: FetchFailure): Promise<void> {
  if (following(record)) return
  const attempted = record.attemptedTiers.get(recordingId) ?? new Set<AudioTier>()
  attempted.add(tier)
  record.attemptedTiers.set(recordingId, attempted)
  if (failure.failure === 'outage') {
    applyFailure(record, recordingId, failure)
    return
  }
  const matching = entriesOf(record.session).filter(entry => entry.trackId === recordingId && entry.state === 'preparing' && !entry.blocked)
  if (matching.length === 0) return
  const tracks = await lookupTracks([recordingId])
  const track = tracks.get(recordingId)
  if (!track || track.availability === 'none') {
    applyFailure(record, recordingId, failure)
    return
  }
  const fetchable = await isRequester(record.userId)
  const { needing, hints } = await entriesNeedingFormat(
    record.userId,
    matching.map(entry => ({ trackId: entry.trackId, albumId: entry.albumId })),
    tracks,
    fetchable,
    { atmosCapable: sessionAtmosCapable(record), attemptedTiers: record.attemptedTiers },
  )
  mergeFormatHints(record, matching, hints)
  const needsAnotherAttempt = matching.some(entry => {
    const key = `${entry.trackId}:${entry.albumId ?? ''}`
    if (needing.has(key)) return true
    return track.availability === 'on_demand' && !hints.get(key)?.unacquirable
  })
  if (needsAnotherAttempt) {
    requestUpcoming(record)
    return
  }
  if (track.availability === 'server') {
    record.skippedTracks.clear()
    markReady(record, recordingId)
    return
  }
  applyFailure(record, recordingId, failure)
}

async function setRecordingState(recordingId: string, failure: FetchFailure | null): Promise<void> {
  // The request is answered for sessions that no longer hold the recording too, so one
  // that queues it again asks again instead of waiting on an answer that already came.
  // A recording may have merged either after the job was created (so `recordingId` is the
  // old stub id while the session already refreshed to `targetId`) or while the session
  // still holds the stub id: resolve `recordingId` and refresh preparing entries so both
  // directions match.
  const targetId = (await resolveOne('recordings', recordingId)) ?? recordingId
  const ids = targetId === recordingId ? [recordingId] : [recordingId, targetId]
  await Promise.all([...loadedRecords()].filter(record => !following(record))
    .filter(record => ids.some(id => record.requested.has(id) || holds(record, id)) || hasPreparing(record) || awaitsOther(record, targetId))
    .map(({ userId, key }) => serial(userId, async () => {
      const asked = recordOf(key)
      if (asked && !holds(asked, targetId)) {
        await refreshEntries(asked, entriesOf(asked.session).filter(entry => entry.state === 'preparing' || asked.requested.has(entry.trackId)))
      }
      const record = recordOf(key)
      if (!record) return
      for (const id of ids) record.requested.delete(id)
      const matchedId = holds(record, targetId) ? targetId : holds(record, recordingId) ? recordingId : null
      if (!matchedId) return
      if (failure) return applyFailure(record, matchedId, failure)
      // Something was delivered: a run of songs not to be had is over.
      record.skippedTracks.clear()
      markReady(record, matchedId)
    })))
}

/**
 * Puts the failed entries of a recording back to preparing in the loaded sessions: its
 * failure turned out to be part of a provider outage (acquisition/health.ts), so it is
 * playable after all. It is asked for again once the current entry changes or the user
 * plays again, not while fetching is still down. A current entry it held stays paused.
 */
export async function markRecordingRestored(recordingId: string): Promise<void> {
  const targetId = (await resolveOne('recordings', recordingId)) ?? recordingId
  const ids = targetId === recordingId ? [recordingId] : [recordingId, targetId]
  await Promise.all([...loadedRecords()].filter(record => !following(record) && ids.some(id => holds(record, id)))
    .map(({ userId, key }) => serial(userId, () => {
      const record = recordOf(key)
      if (!record) return
      const matchedId = holds(record, targetId) ? targetId : holds(record, recordingId) ? recordingId : null
      if (!matchedId) return
      const entries = entriesOf(record.session).filter(entry => entry.trackId === matchedId)
      if (!entries.some(entry => entry.state === 'failed') || entries.some(entry => entry.state === 'ready')) return
      for (const id of ids) record.requested.delete(id)
      record.deferred.set(matchedId, record.session.current?.id ?? null)
      applyServer(record, { type: 'setEntryState', trackId: matchedId, state: 'preparing' })
    })))
}

/** Updates `blocked` on every entry of `record` to match `userId`'s current blocked songs and artists. */
async function syncRecordBlocked(record: SessionRecord): Promise<void> {
  if (following(record)) return
  const entries = entriesOf(record.session)
  if (!entries.length) return
  const blocked = await blockedRecordingsFor(record.userId, entries.map(entry => entry.trackId))
  const toBlock = [...new Set(entries.filter(entry => !entry.blocked && blocked.has(entry.trackId)).map(entry => entry.trackId))]
  const toUnblock = [...new Set(entries.filter(entry => entry.blocked && !blocked.has(entry.trackId)).map(entry => entry.trackId))]
  if (toBlock.length) applyServer(record, { type: 'setBlockedTracks', trackIds: toBlock, blocked: true })
  if (toUnblock.length) applyServer(record, { type: 'setBlockedTracks', trackIds: toUnblock, blocked: false })
}

/**
 * Re-evaluates blocked songs and artists on every loaded session of `userId`: newly blocked
 * tracks are marked blocked (and skipped if current); unblocked ones light back up in place.
 */
export async function syncBlocks(userId: string): Promise<void> {
  const keys = [...loadedRecords()].filter(record => record.userId === userId && !following(record)).map(record => record.key)
  if (!keys.length) return
  await serial(userId, async () => {
    for (const key of keys) {
      const record = recordOf(key)
      if (record) await syncRecordBlocked(record)
    }
  })
}

/**
 * Re-evaluates entries of `entityId` on every loaded session of `userId` after their
 * album or track version pick changes: tracks missing the newly selected format move
 * to `preparing` so they fetch in it, while preparing tracks already satisfied become ready.
 * Includes the current track so switching format while playing fetches and reloads it in
 * the chosen format.
 */
export async function syncVersionPick(userId: string, type: 'album' | 'track', entityId: string): Promise<void> {
  const keys = [...loadedRecords()].filter(record => record.userId === userId && !following(record)).map(record => record.key)
  if (!keys.length) return
  const fetchable = await isRequester(userId)
  await serial(userId, async () => {
    for (const key of keys) {
      const record = recordOf(key)
      if (!record || following(record)) continue
      const { current, manual, queue, autoplayQueue } = record.session
      const matching = [...(current ? [current] : []), ...manual, ...queue, ...autoplayQueue]
        .filter(entry => !entry.blocked
          && (type === 'album' ? entry.albumId === entityId : entry.trackId === entityId))
      if (!matching.length) continue
      const tracks = await lookupTracks([...new Set(matching.map(entry => entry.trackId))])
      for (const entry of matching) record.attemptedTiers.delete(entry.trackId)
      const { needing, hints } = await entriesNeedingFormat(
        userId,
        matching.map(entry => ({ trackId: entry.trackId, albumId: entry.albumId })),
        tracks,
        fetchable,
        { atmosCapable: sessionAtmosCapable(record) },
      )
      mergeFormatHints(record, matching, hints)
      const seen = new Set<string>()
      let reask = false
      for (const entry of matching) {
        if (seen.has(entry.trackId)) continue
        seen.add(entry.trackId)
        const track = tracks.get(entry.trackId)
        if (!track) continue
        const wantsPreparing = track.availability === 'on_demand' || needing.has(`${entry.trackId}:${entry.albumId ?? ''}`)
        if (wantsPreparing && entry.state === 'ready') {
          record.requested.delete(entry.trackId)
          applyServer(record, { type: 'setEntryState', trackId: entry.trackId, state: 'preparing' })
        } else if (wantsPreparing && entry.state === 'preparing') {
          record.requested.delete(entry.trackId)
          reask = true
        } else if (!wantsPreparing && entry.state === 'preparing' && track.availability === 'server') {
          record.requested.delete(entry.trackId)
          markReady(record, entry.trackId)
        }
      }
      if (reask) requestUpcoming(record)
    }
  })
}

/**
 * Re-evaluates upcoming and preparing entries on loaded sessions of `userId` after their
 * global `audioFormats` or `dolbyAtmos` setting changes (without interrupting a currently
 * playing `ready` song mid-stream).
 */
export async function syncAudioFormats(userId: string): Promise<void> {
  const keys = [...loadedRecords()].filter(record => record.userId === userId && !following(record)).map(record => record.key)
  if (!keys.length) return
  const fetchable = await isRequester(userId)
  await serial(userId, async () => {
    for (const key of keys) {
      const record = recordOf(key)
      if (!record || following(record)) continue
      record.attemptedTiers.clear()
      const { current, manual, queue, autoplayQueue } = record.session
      const entries = [...(current?.state === 'preparing' ? [current] : []), ...manual, ...queue, ...autoplayQueue]
        .filter(entry => !entry.blocked && entry.state !== 'failed')
      if (!entries.length) continue
      const tracks = await lookupTracks([...new Set(entries.map(entry => entry.trackId))])
      const { needing, hints } = await entriesNeedingFormat(
        userId,
        entries.map(entry => ({ trackId: entry.trackId, albumId: entry.albumId })),
        tracks,
        fetchable,
        { atmosCapable: sessionAtmosCapable(record) },
      )
      mergeFormatHints(record, entries, hints)
      const seen = new Set<string>()
      let reask = false
      for (const entry of entries) {
        if (seen.has(entry.trackId)) continue
        seen.add(entry.trackId)
        const track = tracks.get(entry.trackId)
        if (!track) continue
        const key = `${entry.trackId}:${entry.albumId ?? ''}`
        const unacquirable = track.availability === 'on_demand' && Boolean(hints.get(key)?.unacquirable)
        const wantsPreparing = (track.availability === 'on_demand' && !unacquirable) || needing.has(key)
        if (wantsPreparing && entry.state === 'ready') {
          record.requested.delete(entry.trackId)
          applyServer(record, { type: 'setEntryState', trackId: entry.trackId, state: 'preparing' })
        } else if (wantsPreparing && entry.state === 'preparing') {
          record.requested.delete(entry.trackId)
          reask = true
        } else if (!wantsPreparing && entry.state === 'preparing' && track.availability === 'server') {
          record.requested.delete(entry.trackId)
          markReady(record, entry.trackId)
        }
      }
      if (reask) requestUpcoming(record)
    }
  })
}

function holds(record: SessionRecord, recordingId: string): boolean {
  return entriesOf(record.session).some(entry => entry.trackId === recordingId)
}

function hasPreparing(record: SessionRecord): boolean {
  return entriesOf(record.session).some(entry => entry.state === 'preparing' && !entry.blocked)
}

/** The session waits on the answer for another recording, which may be the one answered under a merged id. */
function awaitsOther(record: SessionRecord, recordingId: string): boolean {
  return [...record.requested.keys()].some(id => id !== recordingId && holds(record, id))
}

/**
 * Writes every session and the plays still open, forgets them, and cancels device timers.
 * An open play stays open in the stored session: after a restart it goes on as the same
 * row, so a listen across the restart is one play.
 */
export async function stopSessions(): Promise<void> {
  stopping = true
  try {
    await finishSessions()
  } finally {
    stopping = false
  }
}

async function finishSessions(): Promise<void> {
  await Promise.all([...loadedRecords()].filter(record => handoffs.has(record.key)).map(record => serial(record.userId, () => {
    const moving = handoffs.get(record.key)
    if (moving) failHandoff(record, moving, 'server_stopped')
  })))
  for (const timer of graceTimers.values()) settings.timers.clear(timer)
  graceTimers.clear()
  for (const { handle } of sleepTimers.values()) settings.timers.clear(handle)
  sleepTimers.clear()
  awayClocks.clear()
  jamHosts.clear()
  refreshedFor.clear()
  for (const record of loadedRecords()) {
    if (record.deviceId === null || !connectedDevice(record.userId, record.deviceId)) continue
    record.lastSeenAt = settings.now()
    schedulePersist(record, report)
  }
  await unloadAll(async record => {
    const { play } = record
    if (!play) return
    countUntil(play, record.session, settings.now())
    await savePlay(record.userId, play, { closed: false }).catch(report)
  })
  await backgroundSettled()
}
