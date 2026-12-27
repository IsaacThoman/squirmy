import { createInitialSession, joinSession, type Session, splitSession } from '@squirmy/client-core'
import { type AudioTier, type QueueEntry, SessionQueue, type SessionSnapshot, SessionState, type SignalPath } from '@squirmy/contracts'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { detachedSessions, playbackSessions } from '../../database/schema.js'
import { OpenPlay } from './plays.js'
import type { UndoStep } from './undo.js'

/**
 * In-memory sessions, loaded lazily and written back about a second after each change:
 * each user's shared session to `playback_sessions`, and the own session of each detached
 * device to `detached_sessions`. Each is loaded on first use (a user's shared session at
 * their first hello, a device's own at its) and stays loaded until shutdown or, for an own
 * session, until it is discarded.
 *
 * This assumes a single API process: the copy in memory is the truth, and the table is
 * only where it survives a restart. Running two API processes against one database would
 * give each its own diverging copy.
 */

/** Writes happen this long after the first unsaved change. */
const PERSIST_DELAY_MS = 1000
/** Command ids remembered per session for de-duplication. */
const COMMAND_MEMORY = 1000
/**
 * The most recent command ids written with the session. A client re-sends the commands it
 * has seen no state for after every reconnect, a restart included; stored with the state
 * they produced, they are recognized exactly when their effect survived.
 */
const STORED_COMMANDS = 100

export type FormatHint = { tier?: AudioTier; requireStereo?: boolean; unacquirable?: boolean }

export type SessionRecord = {
  /** `sessionKey(userId, deviceId)`. */
  key: string
  userId: string
  /** The detached device whose own session this is; null for the user's shared session. */
  deviceId: string | null
  session: Session
  version: number
  queueVersion: number
  /** Queue version last persisted to the dedicated `queue` column; null before first split write. */
  persistedQueueVersion: number | null
  /** Count of entries per recording id across all session lists, for O(1) lookup. */
  trackCounts: Map<string, number>
  /** Count of unblocked `preparing` entries across all session lists, for O(1) lookup. */
  preparingCount: number
  /** The `Session` object `trackCounts` and `preparingCount` were built from. */
  indexedSession: Session
  /** Recently applied command ids, oldest first. */
  commandIds: Set<string>
  /** The play being listened to, written to `plays` when it ends. */
  play: OpenPlay | null
  /**
   * Recordings `requestRecording` was called for while they were preparing, with the
   * origin of the latest request: `play` once the entry was current, else `prefetch`.
   */
  requested: Map<string, 'play' | 'prefetch'>
  /** Target acquisition format for preparing entries, keyed by `${trackId}:${albumId ?? ''}`. */
  formatHints: Map<string, FormatHint>
  /** Tiers already attempted and failed in this session, keyed by recording id, to prevent fallback loops. */
  attemptedTiers: Map<string, Set<AudioTier>>
  /**
   * Current entries skipped because their fetch failed since a current entry was last
   * ready (or the user started something new). Enough in a row pause the session.
   */
  failedInARow: number
  /**
   * Distinct tracks skipped as not available since the session last had something
   * delivered (a current entry ready, or any of its fetches done) or the user started
   * something new. Enough of them pause the session; they also tell a run that ran out of
   * queue from one song at its end.
   */
  skippedTracks: Set<string>
  /**
   * Tracks whose fetch failed in a provider outage while not current, with the current
   * entry at the time: they stay preparing and are not asked for again until the current
   * entry changes, so a failing provider is not asked over and over.
   */
  deferred: Map<string, string | null>
  /** Bumped whenever the queue is replaced, invalidating any in-flight autoplay fetch. */
  autoplayGeneration: number
  /** Generation of the autoplay suggestion request currently in flight, if any. */
  autoplayInFlight: number | null
  /**
   * Current entry for which the last autoplay fetch came back short, empty or failed, so a
   * small library does not loop trying to reach `AUTOPLAY_BATCH` on every command.
   */
  autoplayExhaustedFor: string | null
  /** Tracks recently removed from `autoplayQueue`, kept out of top-ups until a new queue starts. */
  autoplayDismissed: Set<string>
  /**
   * The entry the listener started by name (a song clicked in a list or the queue), while it
   * is still the one they asked for. If it cannot be fetched, playback stays on it rather than
   * starting a song they did not pick. Kept in memory only, like the counts above.
   */
  picked: string | null
  /** Queue edits `undo` can undo, the newest last (see "Undo" in the session contract). In memory only: a restart forgets them. */
  undo: UndoStep[]
  /**
   * What the active device last said it plays (`session:signal`). Kept in memory only and
   * passed on only while it is about the current entry on the active device.
   */
  signal: SignalPath | null
  /**
   * Current entry that moved from `preparing` to `ready` and has not yet been reported
   * playing by the active device (or sought). Until then, the active device cannot have
   * played through it while away, so going offline freezes it at 0 and returning does not
   * advance the clock past time spent disconnected.
   */
  unconfirmedReadyEntryId: string | null
  persistTimer: ReturnType<typeof setTimeout> | null
  /** The last write, so writes of one session never overtake each other. */
  writing: Promise<void>
  /** Own sessions: when the device was last connected (session clock). Written with the session. */
  lastSeenAt: number
  /** Discarded own session: forgotten, its row deleted, and never written again. */
  discarded: boolean
}

/** Identifies a session among the loaded ones: the user's shared session, or a device's own. */
export function sessionKey(userId: string, deviceId: string | null = null): string {
  return deviceId === null ? userId : `${userId}/${deviceId}`
}

type StoredSession = z.infer<typeof StoredSession>
// Guest authority never survives a restart. Read just enough of the legacy room to
// recognize a former follower without rejecting the rest of the saved queue.
const StoredSession = z.object({
  state: SessionState.extend({ jam: z.object({ role: z.string().optional() }).nullish() }),
  queue: SessionQueue, play: OpenPlay.nullish(), commandIds: z.array(z.string()).optional(),
})

const records = new Map<string, SessionRecord>()
const chains = new Map<string, Promise<unknown>>()

/**
 * Runs `task` after every earlier task of the same user has finished. Everything that
 * reads or changes a session goes through here, so commands apply in arrival order even
 * when one of them waits on the database.
 */
export function serial<T>(userId: string, task: () => Promise<T> | T): Promise<T> {
  const result = (chains.get(userId) ?? Promise.resolve()).then(task)
  const tail = result.then(() => undefined, () => undefined)
  chains.set(userId, tail)
  void tail.then(() => {
    if (chains.get(userId) === tail) chains.delete(userId)
  })
  return result
}

/** The loaded shared session of `userId`, if any. */
export function loadedRecord(userId: string): SessionRecord | undefined {
  return records.get(sessionKey(userId))
}

/** The loaded own session of a detached device, if any. */
export function loadedOwn(userId: string, deviceId: string): SessionRecord | undefined {
  return records.get(sessionKey(userId, deviceId))
}

/** The loaded session under `key`, if any. */
export function recordOf(key: string): SessionRecord | undefined {
  return records.get(key)
}

/** Every loaded session, shared and own. */
export function loadedRecords(): IterableIterator<SessionRecord> {
  return records.values()
}

/** The account was deleted. The database already removed its sessions by cascade. */
export function forgetUser(userId: string) {
  for (const record of records.values()) {
    if (record.userId !== userId) continue
    record.discarded = true
    if (record.persistTimer) clearTimeout(record.persistTimer)
    records.delete(record.key)
  }
}

/** The session, open play and command ids of a stored session; the play only while its entry is still current. */
function restored(stored: StoredSession): Pick<SessionRecord, 'session' | 'play' | 'commandIds'> {
  const { jam, ...state } = stored.state
  // A follower's saved queue mirrored another account. Never resume it on reconnect.
  if (jam?.role === 'member') {
    state.playing = false
    state.stalled = state.current?.state === 'preparing'
  }
  const session = joinSession(state, stored.queue)
  const play = stored.play && stored.play.entryId === session.current?.id ? stored.play : null
  return { session, play, commandIds: new Set(stored.commandIds ?? []) }
}

function addEntryToIndex(counts: Map<string, number>, entry: QueueEntry): number {
  counts.set(entry.trackId, (counts.get(entry.trackId) ?? 0) + 1)
  return entry.state === 'preparing' && !entry.blocked ? 1 : 0
}

function removeEntryFromIndex(counts: Map<string, number>, entry: QueueEntry): number {
  const next = (counts.get(entry.trackId) ?? 0) - 1
  if (next <= 0) counts.delete(entry.trackId)
  else counts.set(entry.trackId, next)
  return entry.state === 'preparing' && !entry.blocked ? -1 : 0
}

/** Rebuilds `trackCounts` and `preparingCount` from `record.session`. */
export function rebuildSessionIndex(record: SessionRecord): void {
  const counts = new Map<string, number>()
  let preparing = 0
  const { current, manual, queue, autoplayQueue, history, playedInCycle } = record.session
  if (current) preparing += addEntryToIndex(counts, current)
  for (const entry of manual) preparing += addEntryToIndex(counts, entry)
  for (const entry of queue) preparing += addEntryToIndex(counts, entry)
  for (const entry of autoplayQueue) preparing += addEntryToIndex(counts, entry)
  for (const entry of history) preparing += addEntryToIndex(counts, entry)
  for (const entry of playedInCycle) preparing += addEntryToIndex(counts, entry)
  record.trackCounts = counts
  record.preparingCount = preparing
  record.indexedSession = record.session
}

/** Keeps `trackCounts` and `preparingCount` in sync when `record.session` transitions from `previous` to `next`. */
export function updateSessionIndex(record: SessionRecord, previous: Session, next: Session): void {
  if (record.indexedSession !== previous) {
    rebuildSessionIndex(record)
    return
  }
  if (
    previous.current === next.current
    && previous.manual === next.manual
    && previous.queue === next.queue
    && previous.autoplayQueue === next.autoplayQueue
    && previous.history === next.history
    && previous.playedInCycle === next.playedInCycle
  ) {
    record.indexedSession = next
    return
  }
  const changedLists: [readonly QueueEntry[], readonly QueueEntry[]][] = []
  let deltaWork = 0
  if (previous.manual !== next.manual) {
    changedLists.push([previous.manual, next.manual])
    deltaWork += previous.manual.length + next.manual.length
  }
  if (previous.queue !== next.queue) {
    changedLists.push([previous.queue, next.queue])
    deltaWork += previous.queue.length + next.queue.length
  }
  if (previous.autoplayQueue !== next.autoplayQueue) {
    changedLists.push([previous.autoplayQueue, next.autoplayQueue])
    deltaWork += previous.autoplayQueue.length + next.autoplayQueue.length
  }
  if (previous.history !== next.history) {
    changedLists.push([previous.history, next.history])
    deltaWork += previous.history.length + next.history.length
  }
  if (previous.playedInCycle !== next.playedInCycle) {
    changedLists.push([previous.playedInCycle, next.playedInCycle])
    deltaWork += previous.playedInCycle.length + next.playedInCycle.length
  }
  const totalNext = (next.current ? 1 : 0) + next.manual.length + next.queue.length
    + next.autoplayQueue.length + next.history.length + next.playedInCycle.length
  if (deltaWork > totalNext) {
    rebuildSessionIndex(record)
    return
  }
  const counts = record.trackCounts
  let preparing = record.preparingCount
  if (previous.current !== next.current) {
    if (previous.current) preparing += removeEntryFromIndex(counts, previous.current)
    if (next.current) preparing += addEntryToIndex(counts, next.current)
  }
  for (const [oldList, newList] of changedLists) {
    for (const entry of oldList) preparing += removeEntryFromIndex(counts, entry)
    for (const entry of newList) preparing += addEntryToIndex(counts, entry)
  }
  record.preparingCount = preparing
  record.indexedSession = next
}

/** Parses a row in either the split (`queue` column) or legacy single-column (`state.queue`) format. */
function parseStoredRow(row: { state: unknown; queue: unknown }) {
  if (!row.state || typeof row.state !== 'object' || Array.isArray(row.state)) return null
  const raw = row.state as Record<string, unknown>
  const combined = row.queue !== null && row.queue !== undefined ? { ...raw, queue: row.queue } : raw
  return StoredSession.safeParse(combined)
}

function newRecord(userId: string, deviceId: string | null, fields: Pick<SessionRecord, 'session' | 'version' | 'queueVersion'> & Partial<SessionRecord>): SessionRecord {
  const record: SessionRecord = {
    key: sessionKey(userId, deviceId),
    userId,
    deviceId,
    persistedQueueVersion: null,
    trackCounts: new Map(),
    preparingCount: 0,
    indexedSession: fields.session,
    commandIds: new Set(),
    play: null,
    requested: new Map(),
    formatHints: new Map(),
    attemptedTiers: new Map(),
    failedInARow: 0,
    skippedTracks: new Set(),
    deferred: new Map(),
    autoplayGeneration: 0,
    autoplayInFlight: null,
    autoplayExhaustedFor: null,
    autoplayDismissed: new Set(),
    picked: null,
    undo: [],
    signal: null,
    unconfirmedReadyEntryId: null,
    persistTimer: null,
    writing: Promise.resolve(),
    lastSeenAt: 0,
    discarded: false,
    ...fields,
  }
  rebuildSessionIndex(record)
  return record
}

/**
 * The shared session of `userId`, from memory or else from the database. A stored session
 * that does not match the contract schemas is replaced by a fresh one. Call inside
 * `serial`. `onLoad` runs once for a session read from the database, before it is returned.
 */
export async function loadRecord(userId: string, onLoad: (record: SessionRecord) => Promise<void>): Promise<SessionRecord> {
  const loaded = records.get(sessionKey(userId))
  if (loaded) return loaded
  const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, userId))
  const stored = row ? parseStoredRow(row) : null
  const record = newRecord(userId, null, {
    ...(stored?.success ? restored(stored.data) : { session: createInitialSession() }),
    version: row?.version ?? 0,
    queueVersion: row?.queueVersion ?? 0,
    persistedQueueVersion: stored?.success && row?.queue !== null && row?.queue !== undefined ? row.queueVersion : null,
  })
  records.set(record.key, record)
  if (stored?.success) await onLoad(record)
  return record
}

/**
 * Loads the stored own session of a detached device into memory. Undefined when none is
 * stored; one that does not match the contract schemas is deleted and counts as none.
 * Call inside `serial`, and only when it is not loaded already.
 */
export async function readOwn(userId: string, deviceId: string): Promise<SessionRecord | undefined> {
  const where = and(eq(detachedSessions.userId, userId), eq(detachedSessions.deviceId, deviceId))
  const [row] = await db.select().from(detachedSessions).where(where)
  if (!row) return undefined
  const stored = parseStoredRow(row)
  if (!stored?.success) {
    await db.delete(detachedSessions).where(where)
    return undefined
  }
  const record = newRecord(userId, deviceId, {
    ...restored(stored.data),
    version: row.version,
    queueVersion: row.queueVersion,
    persistedQueueVersion: row.queue !== null && row.queue !== undefined ? row.queueVersion : null,
    lastSeenAt: row.lastSeenAt.getTime(),
  })
  records.set(record.key, record)
  return record
}

/** Writes a new own session for a detached device, then adds it to the loaded ones. When the write fails, nothing is added. */
export async function createOwn(
  userId: string,
  deviceId: string,
  fields: Pick<SessionRecord, 'session' | 'version' | 'queueVersion' | 'lastSeenAt'> & Partial<SessionRecord>,
): Promise<SessionRecord> {
  const record = newRecord(userId, deviceId, fields)
  await persist(record)
  records.set(record.key, record)
  return record
}

/** The stored own sessions of a user's devices, loaded or not, with when each device was last seen. */
export async function storedOwn(userId: string): Promise<{ deviceId: string; lastSeenAt: number }[]> {
  const rows = await db.select({ deviceId: detachedSessions.deviceId, lastSeenAt: detachedSessions.lastSeenAt })
    .from(detachedSessions).where(eq(detachedSessions.userId, userId))
  return rows.map(row => ({ deviceId: row.deviceId, lastSeenAt: records.get(sessionKey(userId, row.deviceId))?.lastSeenAt ?? row.lastSeenAt.getTime() }))
}

/**
 * Deletes an own session's row, after any write in flight, then forgets it. When the
 * delete fails this throws and the session stays loaded as it was. Its open play is the
 * caller's to close. Call inside `serial`.
 */
export async function discardOwn(record: SessionRecord): Promise<void> {
  const timer = record.persistTimer
  if (timer) clearTimeout(timer)
  record.persistTimer = null
  record.discarded = true
  const where = and(eq(detachedSessions.userId, record.userId), eq(detachedSessions.deviceId, record.deviceId!))
  const deleting = record.writing.catch(() => undefined).then(async () => {
    await db.delete(detachedSessions).where(where)
  })
  record.writing = deleting.catch(() => undefined)
  try {
    await deleting
  } catch (error) {
    record.discarded = false
    if (timer) persist(record).catch(() => undefined)
    throw error
  }
  if (records.get(record.key) === record) records.delete(record.key)
}

/** Deletes the row of an own session that is not loaded. */
export async function deleteStoredOwn(userId: string, deviceId: string): Promise<void> {
  await db.delete(detachedSessions).where(and(eq(detachedSessions.userId, userId), eq(detachedSessions.deviceId, deviceId)))
}

export function snapshotOf(record: SessionRecord): SessionSnapshot {
  const { state, queue } = splitSession(record.session)
  const scope = record.deviceId === null ? { type: 'shared' as const } : { type: 'device' as const, deviceId: record.deviceId }
  return { version: record.version, queueVersion: record.queueVersion, state, queue, scope }
}

/** Remembers an applied command id, forgetting the oldest beyond the limit. */
export function rememberCommand(record: SessionRecord, commandId: string): void {
  record.commandIds.add(commandId)
  if (record.commandIds.size > COMMAND_MEMORY) record.commandIds.delete(record.commandIds.values().next().value!)
}

/** Schedules a write of the session unless one is already scheduled. */
export function schedulePersist(record: SessionRecord, onError: (error: unknown) => void): void {
  if (record.persistTimer) return
  record.persistTimer = setTimeout(() => {
    record.persistTimer = null
    persist(record).catch(onError)
  }, PERSIST_DELAY_MS)
}

/** Writes the session now, after any write already in flight. A discarded one is not written. */
export function persist(record: SessionRecord): Promise<void> {
  if (record.discarded) return record.writing
  const { state: { jam: _jam, ...state }, queue } = splitSession(record.session)
  const commandIds = [...record.commandIds].slice(-STORED_COMMANDS)
  const stateValue = { state, play: record.play, commandIds }
  const { userId, deviceId, version, queueVersion } = record
  const updatedAt = new Date()
  const lastSeenAt = new Date(record.lastSeenAt)
  record.writing = record.writing.catch(() => undefined).then(async () => {
    if (record.discarded) return
    const stateOnly = record.persistedQueueVersion === queueVersion
    if (deviceId === null) {
      if (stateOnly) {
        const updated = await db.update(playbackSessions)
          .set({ state: stateValue, version, updatedAt })
          .where(eq(playbackSessions.userId, userId))
          .returning({ userId: playbackSessions.userId })
        if (updated.length > 0) return
      }
      const full = { state: stateValue, queue, version, queueVersion, updatedAt }
      await db.insert(playbackSessions).values({ userId, ...full })
        .onConflictDoUpdate({ target: playbackSessions.userId, set: full })
      record.persistedQueueVersion = queueVersion
    } else {
      if (stateOnly) {
        const updated = await db.update(detachedSessions)
          .set({ state: stateValue, version, lastSeenAt, updatedAt })
          .where(and(eq(detachedSessions.userId, userId), eq(detachedSessions.deviceId, deviceId)))
          .returning({ deviceId: detachedSessions.deviceId })
        if (updated.length > 0) return
      }
      const full = { state: stateValue, queue, version, queueVersion, lastSeenAt, updatedAt }
      await db.insert(detachedSessions).values({ userId, deviceId, ...full })
        .onConflictDoUpdate({ target: [detachedSessions.userId, detachedSessions.deviceId], set: full })
      record.persistedQueueVersion = queueVersion
    }
  })
  return record.writing
}

/**
 * Waits for queued tasks, runs `beforeUnload`, writes every session with unsaved changes
 * or an open play, and forgets them all.
 * The next use loads from the database again.
 */
export async function unloadAll(beforeUnload: (record: SessionRecord) => Promise<void>): Promise<void> {
  await Promise.all(chains.values())
  for (const record of records.values()) {
    const unsaved = Boolean(record.persistTimer) || record.play !== null
    if (record.persistTimer) clearTimeout(record.persistTimer)
    record.persistTimer = null
    await beforeUnload(record)
    // The open play's count moved on in `beforeUnload`, so it is stored as it is now.
    if (unsaved) await persist(record)
    // A failed scheduled write was already reported.
    await record.writing.catch(() => undefined)
  }
  records.clear()
}
