import { promisify } from 'node:util'
import { brotliCompress, brotliCompressSync, constants as zlibConstants, gzip, gzipSync } from 'node:zlib'
import { PREVIOUS_DISPLAY_LIMIT, streamFormat } from '@squirmy/client-core'
import type { JamAck, JamInfo, JamJoined, JamJoinRequest, JamMember, JamSessionQuery, JamSnapshot, PlaybackContext, QueueEntry, SignalPath } from '@squirmy/contracts'
import { Id, JamListContext, JamRequest } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { users } from '../../database/schema.js'
import { hashToken, randomToken, sign, verify } from '../../lib/crypto.js'
import { AppError, conflict, forbidden, notFound, unauthorized } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { tokenBucket } from '../../lib/token-bucket.js'
import { mixSummaries } from '../radio/mixes.js'
import { playlistVisibleTo } from '../userdata/playlist-access.js'
import { connectedDevice } from './presence.js'
import { forgetUser, loadedOwn, loadedRecord, serial, type SessionRecord } from './store.js'

// Same lifetime as the in-memory session service. A restart closes every remote,
// and a session forgotten at the end of a party does not leave a working link.
const IDLE_MS = 12 * 60 * 60_000
const POLL_MS = 15_000
const SIGNING_PURPOSE = 'jam-guest'
const COMPRESS_THRESHOLD = 1024
const SYNC_COMPRESS_THRESHOLD = 32_768
const BROTLI_OPTIONS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }
const compressBrotliAsync = promisify(brotliCompress)
const compressGzipAsync = promisify(gzip)

type CompressedEncoding = 'br' | 'gzip'

function preferredEncoding(header: string | string[] | undefined): CompressedEncoding | null {
  if (!header) return null
  const raw = Array.isArray(header) ? header.join(',') : header
  let brQ = -1
  let gzipQ = -1
  let starQ = -1
  for (const part of raw.split(',')) {
    const trimmed = part.trim().toLowerCase()
    if (!trimmed) continue
    const semi = trimmed.indexOf(';')
    const coding = (semi === -1 ? trimmed : trimmed.slice(0, semi)).trim()
    let q = 1
    if (semi !== -1) {
      const match = /(?:^|;)\s*q\s*=\s*([0-9]+(?:\.[0-9]+)?)/.exec(trimmed.slice(semi + 1))
      if (match) {
        q = Number(match[1])
        if (!Number.isFinite(q) || q < 0 || q > 1) continue
      }
    }
    if (coding === 'br') brQ = Math.max(brQ, q)
    else if (coding === 'gzip' || coding === 'x-gzip') gzipQ = Math.max(gzipQ, q)
    else if (coding === '*') starQ = Math.max(starQ, q)
  }
  const effBr = brQ >= 0 ? brQ : 0
  const effGzip = gzipQ >= 0 ? gzipQ : (starQ > 0 ? starQ : 0)
  if (effBr <= 0 && effGzip <= 0) return null
  return effBr >= effGzip ? 'br' : 'gzip'
}

type BroadcastCache = {
  version: number
  queueVersion: number
  libraryVersion: number | undefined
  membersVersion: number
  serverTime: number
  allowLibraryEdits: boolean | undefined
  deviceName: string | null
  deviceKind: JamSnapshot['deviceKind']
  outputId: string | null
  volume: number
  signal: SignalPath | null
  context: PlaybackContext | null
  json: string
  rawBytes: number
  br?: Buffer
  gzip?: Buffer
  brPending?: Promise<Buffer>
  gzipPending?: Promise<Buffer>
}

const ended = () => new AppError(410, 'jam_ended', 'This listening session has ended.')
const removed = () => forbidden('You’re no longer in this listening session.', 'jam_removed')
const invalid = () => unauthorized('This remote has expired.', 'jam_expired')
const missing = () => notFound('This link is no longer active.', 'jam_not_found')
const limited = () => new AppError(429, 'rate_limited', 'Please wait a moment and try again.')

type Clock = {
  now: () => number
  timers: { set: (callback: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
}
type Update = (
  record: SessionRecord,
  jam: JamInfo | null,
  output?: string,
  options?: { preservePlayback?: boolean },
) => void
type Room = {
  record: SessionRecord
  /** Opaque key for participant credentials. Independent of the rotating invitation. */
  key: string
  publicHostId: string
  lastOutput: string | null
  link: string
  guests: Map<string, Guest>
  nextNumber: number
  /** Advances on guest-visible changes that do not commit a session version (signal, paused presence, context refresh). */
  metaVersion: number
  libraryVersion: number
  membersVersion: number
  lastPresence: string | null
  lastSignalKey: string | null
  sharedContextSource: PlaybackContext | null
  sharedContext: PlaybackContext | null
  /** Ids of the entries guests may see behind the current one. See `share`. */
  shared: Set<string>
  sharedQueueVersion: number
  sharedCurrentId: string | null
  cachedMembers?: { version: number; value: JamMember[] }
  cachedQueue?: { queueVersion: number; currentId: string | null; membersVersion: number; value: NonNullable<JamSnapshot['queue']> }
  cachedBroadcast?: BroadcastCache
  waiters: Set<(at?: number) => void>
  expiresAt: number
  timer: unknown
}
export type Guest = {
  id: string
  room: Room
  record: SessionRecord
  invitedWith: string
  defaultName: string
  check: () => void
  commands: ReturnType<typeof tokenBucket>
  reads: ReturnType<typeof tokenBucket>
  polls: ReturnType<typeof tokenBucket>
  waiting: number
  /** The latest of their commands that the session includes. */
  applied: string | null
  visualizers: Set<() => void>
}

/** Scope output identity to this room without revealing the device's persistent id. */
export function guestOutputId(room: Room, deviceId: string): string {
  return sign('jam-output', `${room.key}.${deviceId}`)
}

/**
 * Songs heard before the listening session stay private. An entry is shared once guests have
 * seen it as the current song or coming up, or if a guest queued it, and then stays shared as
 * it goes behind the current one. A list the host starts partway through is not enough: Recently
 * Played puts what they listened to earlier behind the song they picked.
 */
function share(room: Room) {
  const { current, manual, queue, autoplayQueue, history, playedInCycle } = room.record.session
  const shared = new Set<string>()
  if (current) shared.add(current.id)
  for (const entry of manual) shared.add(entry.id)
  for (const entry of queue) shared.add(entry.id)
  for (const entry of autoplayQueue) shared.add(entry.id)
  for (const { id, addedBy } of history) if (room.shared.has(id) || (addedBy && room.guests.has(addedBy))) shared.add(id)
  for (const { id, addedBy } of playedInCycle) if (room.shared.has(id) || (addedBy && room.guests.has(addedBy))) shared.add(id)
  room.shared = shared
}

/** Updates `room.shared` only when the queue or current entry actually changed. */
function ensureShared(room: Room) {
  const { queueVersion, session } = room.record
  const currentId = session.current?.id ?? null
  if (room.sharedQueueVersion === queueVersion && room.sharedCurrentId === currentId) return
  share(room)
  room.sharedQueueVersion = queueVersion
  room.sharedCurrentId = currentId
}

/** What guests see behind the current song. `previous` steps back through `playedInCycle` from its end. */
function behind(room: Room) {
  ensureShared(room)
  const { shared, record: { session: { history, playedInCycle } } } = room
  const first = playedInCycle.findLastIndex(entry => !shared.has(entry.id)) + 1
  return {
    history: history.filter(entry => shared.has(entry.id)),
    playedInCycle: playedInCycle.slice(Math.max(first, playedInCycle.length - PREVIOUS_DISPLAY_LIMIT)),
  }
}

function sanitizeEntry(room: Room, one: QueueEntry): QueueEntry {
  if (one.blocked === undefined && (!one.addedBy || room.guests.has(one.addedBy))) return one
  const { addedBy, blocked, ...rest } = one
  // Match the catalog's generic unavailable state without disclosing personal blocks.
  if (blocked) rest.state = 'failed'
  if (addedBy === room.record.userId) return { ...rest, addedBy: room.publicHostId }
  return addedBy && room.guests.has(addedBy) ? { ...rest, addedBy } : rest
}

function sanitizedMembers(room: Room): JamMember[] {
  const cached = room.cachedMembers
  if (cached && cached.version === room.membersVersion) return cached.value
  const { userId, session } = room.record
  const value = session.jam!.members.map(member => member.userId === userId ? { ...member, userId: room.publicHostId } : member)
  room.cachedMembers = { version: room.membersVersion, value }
  return value
}

function sanitizedQueue(room: Room): NonNullable<JamSnapshot['queue']> {
  ensureShared(room)
  const { session, queueVersion } = room.record
  const currentId = session.current?.id ?? null
  const cached = room.cachedQueue
  if (cached && cached.queueVersion === queueVersion && cached.currentId === currentId && cached.membersVersion === room.membersVersion) {
    return cached.value
  }
  const entry = (one: QueueEntry) => sanitizeEntry(room, one)
  const { history, playedInCycle } = behind(room)
  const value: NonNullable<JamSnapshot['queue']> = {
    manual: session.manual.map(entry),
    queue: session.queue.map(entry),
    autoplayQueue: session.autoplayQueue.map(entry),
    history: history.map(entry),
    playedInCycle: playedInCycle.map(entry),
  }
  room.cachedQueue = { queueVersion, currentId, membersVersion: room.membersVersion, value }
  return value
}

function sameContext(a: PlaybackContext | null, b: PlaybackContext | null): boolean {
  return a === b || (a !== null && b !== null && a.type === b.type && a.id === b.id && a.title === b.title)
}

function roomVersion(room: Room): number {
  return room.record.version + room.metaVersion
}

function outputSignature(record: SessionRecord): string | null {
  const active = record.session.activeDeviceId
  const device = active ? connectedDevice(record.userId, active) : null
  return device?.canPlay ? `${device.id}\0${device.name}\0${device.kind}` : null
}

function visibleSignal(record: SessionRecord): {
  timing: JamSnapshot['timing']
  streamFormat: JamSnapshot['streamFormat']
  key: string | null
} {
  const { session: { activeDeviceId, current }, signal } = record
  const report = signal && signal.deviceId === activeDeviceId && signal.entryId === current?.id && !current.blocked ? signal : null
  const timing = report?.timing
  const format = report && report.trackId === current?.trackId ? streamFormat(report) ?? undefined : undefined
  return {
    timing,
    streamFormat: format,
    key: timing || format ? JSON.stringify({ timing, format }) : null,
  }
}

/** Resolve playlist and mix contexts against the host's shared library so private titles or unsaved mixes never leak. */
async function resolveSharedContext(hostId: string, context: PlaybackContext | null): Promise<PlaybackContext | null> {
  if (!context) return null
  if (context.type === 'playlist') {
    if (!context.id || !Id.safeParse(context.id).success) return null
    const [row] = await db.execute<{ id: string; name: string }>(sql`
      select p.id, p.name from playlists p
      where p.id = ${context.id} and ${playlistVisibleTo(hostId)}`)
    return row ? { type: 'playlist', id: row.id, title: row.name } : null
  }
  if (context.type === 'mix') {
    if (!context.id || !Id.safeParse(context.id).success) return null
    const [visible] = await db.execute<{ found: boolean }>(sql`
      select (
        exists (select 1 from likes where user_id = ${hostId} and entity_type = 'mix' and entity_id = ${context.id})
        or exists (select 1 from custom_mixes where user_id = ${hostId} and id = ${context.id})
      ) as found`)
    if (!visible?.found) return null
    const [summary] = await mixSummaries(hostId, [context.id])
    return summary ? { type: 'mix', id: summary.id, title: summary.name } : null
  }
  return null
}

function visibleContext(room: Room): PlaybackContext | null {
  const { context, jam } = room.record.session
  if (!context) return null
  if (context.type === 'album' || context.type === 'artist') return context
  if (context.type === 'other') return JamListContext.safeParse(context).data ?? null
  if (jam?.allowLibraryEdits === undefined) return null
  if (context.type === 'liked') return { type: 'liked', id: null, title: 'Liked Songs' }
  if (context.type === 'playlist' || context.type === 'mix') {
    return sameContext(room.sharedContextSource, context) ? room.sharedContext : null
  }
  return null
}

/** Return only what a remote can display. In particular nothing played before the session,
 * personal context, other devices, link token, or host account id, including in queue attribution. */
function snapshot({ room, applied }: Guest, serverTime: number, heldQueue?: number): JamSnapshot {
  const { session, queueVersion, userId } = room.record
  const { current, playing, positionMs, anchorAt, rate, stalled, shuffle, repeat, autoplay, fromManual, sleepTimer, activeDeviceId } = session
  const members = sanitizedMembers(room)
  const device = activeDeviceId ? connectedDevice(userId, activeDeviceId) : null
  const { timing, streamFormat: format } = visibleSignal(room.record)
  return {
    version: roomVersion(room), queueVersion, serverTime, members, hostName: members[0]!.name,
    allowLibraryEdits: session.jam!.allowLibraryEdits === true, libraryVersion: room.libraryVersion,
    supportsLibraryFilters: true, supportsSimilarSongs: true,
    deviceName: device?.canPlay ? device.name : null,
    deviceKind: device?.canPlay ? device.kind : null,
    outputId: device?.canPlay ? guestOutputId(room, device.id) : null,
    timing,
    streamFormat: format,
    volume: activeDeviceId ? session.volumes[activeDeviceId] ?? 1 : 1,
    appliedCommandId: applied,
    state: {
      current: current && sanitizeEntry(room, current), playing, positionMs, anchorAt, rate, stalled, shuffle, repeat, autoplay, fromManual, sleepTimer,
      context: visibleContext(room),
    },
    ...(heldQueue === queueVersion ? {} : { queue: sanitizedQueue(room) }),
  }
}

async function compressBroadcast(cache: BroadcastCache, encoding: CompressedEncoding): Promise<Buffer> {
  const existing = encoding === 'br' ? cache.br : cache.gzip
  if (existing) return existing
  const pendingKey = encoding === 'br' ? 'brPending' : 'gzipPending'
  const inflight = cache[pendingKey]
  if (inflight) return inflight
  const run = (async () => {
    const buf = cache.rawBytes < SYNC_COMPRESS_THRESHOLD
      ? (encoding === 'br' ? brotliCompressSync(cache.json, BROTLI_OPTIONS) : gzipSync(cache.json))
      : (encoding === 'br' ? await compressBrotliAsync(cache.json, BROTLI_OPTIONS) : await compressGzipAsync(cache.json))
    cache[encoding] = buf
    return buf
  })().finally(() => {
    delete cache[pendingKey]
  })
  cache[pendingKey] = run
  return run
}

/** Shares one JSON serialization and compression pass across woken guests carrying a full queue. */
async function encodeSnapshot(
  { room }: Guest,
  snap: JamSnapshot,
  acceptEncoding: string | string[] | undefined,
): Promise<{ encoding: CompressedEncoding | null; body: string | Buffer } | null> {
  if (!snap.queue || snap.appliedCommandId !== null) return null
  const signal = room.record.signal
  const existing = room.cachedBroadcast
  let cache: BroadcastCache
  if (
    existing
    && existing.version === snap.version
    && existing.queueVersion === snap.queueVersion
    && existing.libraryVersion === snap.libraryVersion
    && existing.membersVersion === room.membersVersion
    && existing.serverTime === snap.serverTime
    && existing.allowLibraryEdits === snap.allowLibraryEdits
    && existing.deviceName === snap.deviceName
    && existing.deviceKind === snap.deviceKind
    && existing.outputId === snap.outputId
    && existing.volume === snap.volume
    && existing.signal === signal
    && sameContext(existing.context, snap.state.context)
  ) {
    cache = existing
  } else {
    const json = JSON.stringify(snap)
    cache = {
      version: snap.version,
      queueVersion: snap.queueVersion,
      libraryVersion: snap.libraryVersion,
      membersVersion: room.membersVersion,
      serverTime: snap.serverTime,
      allowLibraryEdits: snap.allowLibraryEdits,
      deviceName: snap.deviceName,
      deviceKind: snap.deviceKind,
      outputId: snap.outputId,
      volume: snap.volume,
      signal,
      context: snap.state.context,
      json,
      rawBytes: Buffer.byteLength(json),
    }
    room.cachedBroadcast = cache
  }
  if (cache.rawBytes >= COMPRESS_THRESHOLD) {
    const encoding = preferredEncoding(acceptEncoding)
    if (encoding) {
      return { encoding, body: await compressBroadcast(cache, encoding) }
    }
  }
  return { encoding: null, body: cache.json }
}

/** The public credential is useless on the account API, and can be revoked individually.
 * A valid signature lets us distinguish removal from an ended room without tombstones. */
function credential(room: Room, id: string): string {
  const payload = `${room.key}.${id}`
  return `${payload}.${sign(SIGNING_PURPOSE, payload)}`
}

function wake(room: Room, at?: number) {
  for (const resume of room.waiters) resume(at)
}

export function jams({ clock, update }: { clock: Clock; update: Update }) {
  const byHost = new Map<string, Room>()
  const byKey = new Map<string, Room>()
  const byLink = new Map<string, Room>()

  function close(room: Room) {
    for (const guest of room.guests.values()) for (const revoke of guest.visualizers) revoke()
    byHost.delete(room.record.userId)
    byKey.delete(room.key)
    byLink.delete(hashToken(room.link))
    room.cachedMembers = undefined
    room.cachedQueue = undefined
    room.cachedBroadcast = undefined
    clock.timers.clear(room.timer)
    wake(room)
  }

  function end(room: Room) {
    close(room)
    update(room.record, null)
  }

  function arm(room: Room) {
    room.timer = clock.timers.set(() => {
      void serial(room.record.userId, () => {
        if (!byKey.has(room.key)) return
        if (room.expiresAt > clock.now()) arm(room)
        else end(room)
      })
    }, room.expiresAt - clock.now())
  }

  function changed(record: SessionRecord) {
    const room = byHost.get(record.userId)
    if (room?.record !== record) return
    if (record.session.activeDeviceId) room.lastOutput = record.session.activeDeviceId
    room.lastPresence = outputSignature(record)
    room.lastSignalKey = visibleSignal(record).key
    const { context } = record.session
    if (!context || (context.type !== 'playlist' && context.type !== 'mix')) {
      room.sharedContextSource = null
      room.sharedContext = null
    }
    ensureShared(room)
    const now = clock.now()
    room.expiresAt = now + IDLE_MS
    wake(room, now)
  }

  /** Advance the jam snapshot version when guest-visible streamFormat or timing changes. */
  function signalChanged(record: SessionRecord) {
    const room = byHost.get(record.userId)
    if (room?.record !== record) return
    const nextKey = visibleSignal(record).key
    if (nextKey === room.lastSignalKey) return
    room.lastSignalKey = nextKey
    room.metaVersion += 1
    const now = clock.now()
    room.expiresAt = now + IDLE_MS
    wake(room, now)
  }

  /** Resolve a pending playlist or mix context before committing so the first snapshot sees it. */
  async function prepareContext(record: SessionRecord, context: PlaybackContext | null): Promise<void> {
    const room = byHost.get(record.userId)
    if (room?.record !== record) return
    if (!context || (context.type !== 'playlist' && context.type !== 'mix')) {
      room.sharedContextSource = null
      room.sharedContext = null
      return
    }
    if (sameContext(room.sharedContextSource, context)) return
    const resolved = await resolveSharedContext(record.userId, context)
    if (byHost.get(record.userId) !== room) return
    room.sharedContextSource = context
    room.sharedContext = resolved
  }

  function refreshContext(room: Room) {
    const { context } = room.record.session
    if (!context || (context.type !== 'playlist' && context.type !== 'mix')) return
    void serial(room.record.userId, async () => {
      if (!byKey.has(room.key)) return
      const current = room.record.session.context
      if (!current || (current.type !== 'playlist' && current.type !== 'mix')) return
      const next = await resolveSharedContext(room.record.userId, current)
      if (!byKey.has(room.key) || !sameContext(room.record.session.context, current)) return
      const changedContext = !sameContext(room.sharedContext, next)
      room.sharedContextSource = current
      room.sharedContext = next
      if (changedContext) {
        room.metaVersion += 1
        wake(room, clock.now())
      }
    }).catch(() => {})
  }

  /** Library changes can arrive from any device, even with playback paused. */
  function libraryChanged(userId?: string) {
    const now = clock.now()
    const refresh = (room: Room) => {
      room.libraryVersion++
      wake(room, now)
      refreshContext(room)
    }
    if (userId === undefined) byHost.forEach(refresh)
    else {
      const room = byHost.get(userId)
      if (room) refresh(room)
    }
  }

  /** Reattach only the output the host last chose, and leave it paused after grace. */
  function presence(record: SessionRecord, deviceId: string, options?: { preservePlayback?: boolean }) {
    const room = byHost.get(record.userId)
    if (!room || room.record !== record) return
    const { activeDeviceId, jam } = record.session
    if (activeDeviceId === deviceId) {
      const nextPresence = outputSignature(record)
      if (nextPresence !== room.lastPresence) {
        room.lastPresence = nextPresence
        room.metaVersion += 1
        wake(room, clock.now())
      }
    } else if (jam && !activeDeviceId && room.lastOutput === deviceId && connectedDevice(record.userId, deviceId)?.canPlay) {
      update(record, jam, deviceId, options?.preservePlayback ? { preservePlayback: true } : undefined)
    }
  }

  /** Current guest-facing snapshot version for `record` (monotonic with `JamSnapshot.version`). */
  function versionFor(record: SessionRecord): number {
    const room = byHost.get(record.userId)
    return room?.record === record ? roomVersion(room) : record.version
  }

  function rotate(room: Room, members: JamMember[]) {
    byLink.delete(hashToken(room.link))
    room.link = randomToken(24)
    byLink.set(hashToken(room.link), room)
    update(room.record, { ...room.record.session.jam!, id: newId(), members })
  }

  function remove(room: Room, id: string, resetLink: boolean) {
    const guest = room.guests.get(id)
    if (!guest) return
    for (const revoke of guest.visualizers) revoke()
    room.guests.delete(id)
    room.membersVersion++
    const info = room.record.session.jam!
    const members = info.members.filter(member => member.userId !== id)
    // An anonymous guest could otherwise simply reopen the same link in another tab.
    if (resetLink) rotate(room, members)
    else update(room.record, { ...info, members })
  }

  async function manage(userId: string, deviceId: string | null, raw: unknown): Promise<JamAck> {
    const parsed = JamRequest.safeParse(raw)
    if (!parsed.success) return { ok: false, error: 'invalid_request' }
    const request = parsed.data
    return serial<JamAck>(userId, async () => {
      const record = loadedRecord(userId)
      const device = deviceId && connectedDevice(userId, deviceId)
      if (!device || !record) return { ok: false, error: 'hello_required' }
      const room = byHost.get(userId)
      if (request.action === 'start') {
        if (loadedOwn(userId, device.id)) return { ok: false, error: 'jam_detached' }
        if (!room) {
          const initialContext = record.session.context
          const [[user], sharedContext] = await Promise.all([
            db.select({ name: users.displayName, username: users.username, disabled: users.disabledAt, role: users.role }).from(users).where(eq(users.id, userId)),
            initialContext && (initialContext.type === 'playlist' || initialContext.type === 'mix')
              ? resolveSharedContext(userId, initialContext)
              : Promise.resolve(null),
          ])
          if (!user || user.disabled || user.role === 'pending' || !connectedDevice(userId, device.id)) return { ok: false, error: 'hello_required' }
          const now = clock.now()
          const created: Room = {
            record, key: randomToken(18), publicHostId: newId(), link: randomToken(24), lastOutput: null,
            guests: new Map(), nextNumber: 1, metaVersion: 0, libraryVersion: 0, membersVersion: 0,
            lastPresence: outputSignature(record), lastSignalKey: visibleSignal(record).key,
            sharedContextSource: sharedContext ? initialContext : null, sharedContext,
            shared: new Set(), sharedQueueVersion: -1, sharedCurrentId: null,
            waiters: new Set(), expiresAt: now + IDLE_MS, timer: null,
          }
          byHost.set(userId, created)
          byKey.set(created.key, created)
          byLink.set(hashToken(created.link), created)
          arm(created)
          const host = { userId, name: user.name || user.username, joinedAt: now }
          update(record, { id: newId(), hostUserId: userId, members: [host], startedAt: now, allowLibraryEdits: false }, device.canPlay ? device.id : undefined)
        }
      } else if (!room) return { ok: false, error: 'not_in_jam' }
      else if (request.action === 'end') end(room)
      else if (request.action === 'rotate') rotate(room, record.session.jam!.members)
      else if (request.action === 'remove') remove(room, request.userId, true)
      else if (request.action === 'setLibraryEdits' && record.session.jam!.allowLibraryEdits !== request.allowed) {
        room.libraryVersion++
        update(record, { ...record.session.jam!, allowLibraryEdits: request.allowed })
      }
      return { ok: true, jam: record.session.jam ?? null }
    })
  }

  function tokenForHost(userId: string): string {
    const room = byHost.get(userId)
    if (!room) throw missing()
    return room.link
  }

  function guestFor(token: unknown): Guest {
    if (typeof token !== 'string' || token.length > 128) throw invalid()
    const [key, id, signature, extra] = token.split('.')
    if (!key || !id || !signature || extra !== undefined || !verify(SIGNING_PURPOSE, `${key}.${id}`, signature)) throw invalid()
    const room = byKey.get(key)
    if (!room) throw ended()
    const guest = room.guests.get(id)
    if (!guest) throw removed()
    guest.check()
    return guest
  }

  function join(request: JamJoinRequest): Promise<JamJoined> {
    const prior = request.guestToken ? guestFor(request.guestToken) : null
    const invitedWith = hashToken(request.token)
    const room = prior?.room ?? byLink.get(invitedWith)
    if (!room) throw missing()
    const { record } = room
    return serial(record.userId, () => {
      prior?.check()
      // Rotation and removal may have run while waiting for the host's serial queue.
      if (room.expiresAt <= clock.now() || (byLink.get(invitedWith) !== room && invitedWith !== prior?.invitedWith)) throw missing()
      if (prior) return { guestToken: request.guestToken!, participantId: prior.id, snapshot: snapshot(prior, clock.now()) }
      // The list is sent on every host state change. Bound its memory and wire cost.
      if (room.guests.size >= 256) throw conflict('This listening session is full.', 'jam_full')
      const id = newId()
      const defaultName = `Guest ${room.nextNumber++}`
      const check = () => {
        if (!byKey.has(room.key) || room.expiresAt <= clock.now()) throw ended()
        if (!room.guests.has(id)) throw removed()
      }
      const guest: Guest = {
        id, room, record, invitedWith, defaultName, check, waiting: 0, applied: null, visualizers: new Set(),
        commands: tokenBucket({ capacity: 40, perSecond: 20 }),
        reads: tokenBucket({ capacity: 40, perSecond: 8 }),
        polls: tokenBucket({ capacity: 60, perSecond: 30 }),
      }
      room.guests.set(id, guest)
      room.membersVersion++
      const info = record.session.jam!
      const member = { userId: id, name: request.name || defaultName, joinedAt: clock.now() }
      update(record, { ...info, members: [...info.members, member] })
      return { guestToken: credential(room, id), participantId: id, snapshot: snapshot(guest, clock.now()) }
    })
  }

  function rename(guest: Guest, name: string) {
    return serial(guest.record.userId, () => {
      guest.check()
      guest.room.membersVersion++
      const info = guest.record.session.jam!
      const members = info.members.map(member => member.userId === guest.id ? { ...member, name: name || guest.defaultName } : member)
      update(guest.record, { ...info, members })
    })
  }

  function leave(guest: Guest) {
    return serial(guest.record.userId, () => {
      guest.check()
      remove(guest.room, guest.id, false)
    })
  }

  /** Wait outside the command queue. Reading the version and installing the waiter
   * are synchronous, so a commit between two polls is never missed. */
  async function poll(guest: Guest, query: JamSessionQuery, signal: AbortSignal): Promise<JamSnapshot> {
    const { room } = guest
    guest.check()
    const libraryCurrent = query.libraryVersion === undefined || query.libraryVersion === room.libraryVersion
    let wokeAt: number | undefined
    if (query.version === roomVersion(room) && libraryCurrent && !signal.aborted) {
      // Allow the same guest in a few tabs and an overlapping reconnect.
      if (guest.waiting >= 4) throw limited()
      wokeAt = await new Promise<number | undefined>(resolve => {
        const resume = (at?: number) => {
          if (!room.waiters.delete(resume)) return
          guest.waiting--
          clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          resolve(at)
        }
        const onAbort = () => resume()
        const timer = setTimeout(() => resume(), POLL_MS)
        guest.waiting++
        room.waiters.add(resume)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    }
    guest.check()
    return snapshot(guest, wokeAt ?? clock.now(), query.queueVersion)
  }

  function endForUser(userId: string, deleted = false) {
    return serial(userId, () => {
      const room = byHost.get(userId)
      if (deleted) {
        if (room) close(room)
        forgetUser(userId)
      } else if (room) end(room)
    })
  }

  function stop() {
    for (const room of byKey.values()) close(room)
  }

  /** Whether guests see this entry, coming up or, for playing it again, behind the current song. */
  function sees({ room }: Guest, entryId: string, played: boolean): boolean {
    const { manual, queue, autoplayQueue } = room.record.session
    const lists = [manual, queue, autoplayQueue, ...played ? [behind(room).playedInCycle] : []]
    return lists.some(list => list.some(entry => entry.id === entryId))
  }

  /** Whether Previous has a song that guests may hear again. */
  function stepsBack({ room }: Guest): boolean {
    return behind(room).playedInCycle.some(entry => entry.state !== 'failed' && !entry.blocked)
  }

  return {
    manage, changed, signalChanged, prepareContext, versionFor, sees, stepsBack, libraryChanged, presence, stop,
    tokenForHost, guestFor, join, poll, encodeSnapshot, leave, rename, endForUser,
  }
}
