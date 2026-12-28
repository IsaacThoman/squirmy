import { randomBytes } from 'node:crypto'
import { fastifyCookie } from '@fastify/cookie'
import { changedEntityKey, HEARTBEAT_INTERVAL_MS, HEARTBEAT_TIMEOUT_MS, queryKeys, type EntityChange, type ServerEvent } from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { Server } from 'socket.io'
import { allowedCorsOrigins, devOrigins, getConfig } from '../config.js'
import { getSql } from '../database/client.js'
import { SESSION_COOKIE } from '../lib/auth.js'
import { dropCachedReads } from '../lib/read-cache.js'
import { authenticateToken, clearAuthCache, invalidateAuthSession, invalidateAuthUser } from '../modules/auth/service.js'
import { entriesForChanges, entriesForKeys, recordSync, type SyncEntry } from '../modules/sync/log.js'
import { relatedReads, type RelatedReads } from './related.js'
import type { Realtime, RealtimeServer, RealtimeSocket, RealtimeTarget } from './types.js'

export type { Realtime, RealtimeServer } from './types.js'

type QueryKey = readonly unknown[]

/** One target, or several whose sockets each get a message once, even in more than one of them. */
type Targets = RealtimeTarget | readonly RealtimeTarget[]

type Message =
  | { kind: 'event'; target: Targets; event: ServerEvent; origin?: string }
  | { kind: 'invalidate'; target: Targets; keys: QueryKey[]; related?: RelatedReads; seq?: string; origin?: string }
  | { kind: 'changes'; target: Targets; changes: EntityChange[]; seq?: string; origin?: string }
  | { kind: 'disconnect'; userId: string; only?: string; except?: string; origin?: string }

const channel = 'squirmy_events'
// Postgres rejects NOTIFY payloads of 8000 bytes or more.
const maxPayloadBytes = 7900
/** Identifies this process so `deliver` skips repeating local cache drops on its own NOTIFY echo. */
const originId = randomBytes(8).toString('base64url')

async function notify(message: Message) {
  const payload = JSON.stringify({ ...message, origin: originId })
  if (Buffer.byteLength(payload) > maxPayloadBytes) throw new Error(`Realtime message too large (${message.kind})`)
  await getSql()`select pg_notify(${channel}, ${payload})`
}

/**
 * Sends `event` to the targets' sockets, once per socket however many targets it is in (an
 * admin is in their own room and in `admins`). Works from any process.
 */
export async function publish(target: Targets, event: ServerEvent) {
  await notify({ kind: 'event', target, event })
}

/** Tells the target's clients to refetch these query keys. Works from any process. */
export async function invalidate(target: Targets, keys: readonly QueryKey[]) {
  const send = await prepareInvalidation(target, keys)
  await send()
}

/**
 * Makes fresh reads see the write now. The caller can send the socket invalidation after its
 * own ordered messages, such as a session acknowledgment followed by queue and state.
 */
export async function prepareInvalidation(target: Targets, keys: readonly QueryKey[]): Promise<() => Promise<void>> {
  const reads = await related(keys)
  dropFor(target, keys, reads)
  const seq = await syncSeq(target, entriesForKeys(keys))
  return () => sendInvalidation(target, keys, seq, reads)
}

async function syncSeq(target: Targets, entries: SyncEntry[]): Promise<string | undefined> {
  try {
    return await recordSync(target, entries) ?? undefined
  } catch (error) {
    if (getConfig().LOG_LEVEL !== 'silent') console.warn('[realtime] Could not record a library sync change', error)
    return undefined
  }
}

/** `relatedReads`, or null when it fails: the cache then drops only what the keys name, and expires the rest. */
async function related(keys: readonly QueryKey[]): Promise<RelatedReads | null> {
  return relatedReads(keys).catch((error: unknown) => {
    if (getConfig().LOG_LEVEL !== 'silent') console.warn('[realtime] Could not find the reads an invalidation stales', error)
    return { ids: [], roots: ['artist', 'album'] }
  })
}

/** Drops in-process auth cache entries when a user's profile or settings change. */
function dropAuthFor(target: Targets, keys: readonly QueryKey[]) {
  if (!keys.some((key) => key[0] === 'me' || key[0] === 'settings')) return
  const targets: readonly RealtimeTarget[] = Array.isArray(target) ? target : [target as RealtimeTarget]
  if (targets.some((one) => one === 'all' || one === 'admins')) {
    clearAuthCache()
    return
  }
  for (const one of targets) {
    if (typeof one === 'object') invalidateAuthUser(one.user)
  }
}

/** The cached reads a message drops: its keys, and for the server alone, `related`. */
function dropFor(target: Targets, keys: readonly QueryKey[], related?: RelatedReads | null) {
  dropAuthFor(target, keys)
  dropCachedReads(target, related ? [...keys, ...related.roots.map((root) => [root])] : keys, related?.ids)
  wakeWatchers(keys)
}

type Watcher = { key: QueryKey; wake: () => void }
const watchers = new Set<Watcher>()

/** Whether invalidating `key` refreshes `watched`: keys are prefix matched, as clients match them. */
const covers = (key: QueryKey, watched: QueryKey) => key.length <= watched.length && key.every((part, index) => part === watched[index])

function wakeWatchers(keys: readonly QueryKey[]) {
  for (const watcher of watchers) {
    if (!keys.some((key) => covers(key, watcher.key))) continue
    watchers.delete(watcher)
    watcher.wake()
  }
}

/**
 * Resolves at the next invalidation or change that refreshes `key`, sent from this process
 * or received from another (a request holding on a detail run answers when the run writes
 * more). `cancel` stops watching; the promise then never resolves.
 */
export function whenInvalidated(key: QueryKey): { promise: Promise<void>; cancel: () => void } {
  let watcher: Watcher | undefined
  const promise = new Promise<void>((resolve) => {
    watcher = { key, wake: resolve }
    watchers.add(watcher)
  })
  return { promise, cancel: () => void watchers.delete(watcher!) }
}

async function sendInvalidation(target: Targets, keys: readonly QueryKey[], seq: string | undefined, related: RelatedReads | null) {
  // Keys that do not fit in one notification are split across several; the first carries `related`.
  if (related) await notify({ kind: 'invalidate', target, keys: [], related })
  const base = Buffer.byteLength(JSON.stringify({ kind: 'invalidate', target, keys: [], seq, origin: originId }))
  let batch: QueryKey[] = []
  let size = base
  for (const key of keys) {
    const keySize = Buffer.byteLength(JSON.stringify(key)) + 1
    if (batch.length > 0 && size + keySize > maxPayloadBytes) {
      await notify({ kind: 'invalidate', target, keys: batch, seq })
      batch = []
      size = base
    }
    batch.push(key)
    size += keySize
  }
  if (batch.length > 0) await notify({ kind: 'invalidate', target, keys: batch, seq })
}

/**
 * The cached-read keys a change makes stale. Availability and per-viewer patches emit
 * entity-scoped keys so `read-cache` drops only cached bodies mentioning those ids instead
 * of evicting unrelated pages across the whole server.
 */
export function changeKeys(changes: readonly EntityChange[]): QueryKey[] {
  const keys = new Map<string, QueryKey>()
  const add = (key: QueryKey) => keys.set(JSON.stringify(key), key)
  for (const change of changes) {
    if (change.kind === 'availability') {
      for (const track of change.tracks) add(queryKeys.track(track.id))
      for (const album of change.albums) add(queryKeys.album(album.id))
    } else if (change.kind === 'patch') {
      add(changedEntityKey(change.entity, change.id))
      if (change.entity === 'mix') add(['mixes'])
    } else {
      for (const id of change.ids) add(changedEntityKey(change.entity, id))
      if (change.entity === 'playlist') add(['playlists'])
      if (change.entity === 'mix') {
        add(['library'])
        add(['mixes'])
      }
    }
  }
  return [...keys.values()]
}

/** A change cut into parts that each fit in a notification with room to spare. */
function splitChange(change: EntityChange): EntityChange[] {
  const per = 40
  if (change.kind === 'availability') {
    const parts: EntityChange[] = []
    for (let start = 0; start < Math.max(change.tracks.length, change.albums.length); start += per) {
      parts.push({ kind: 'availability', tracks: change.tracks.slice(start, start + per), albums: change.albums.slice(start, start + per) })
    }
    return parts
  }
  if (change.kind === 'updated' || change.kind === 'deleted') {
    const parts: EntityChange[] = []
    for (let start = 0; start < change.ids.length; start += per * 2) parts.push({ ...change, ids: change.ids.slice(start, start + per * 2) })
    return parts
  }
  return [change]
}

/**
 * Tells the target's clients what changed about entities, so they patch or refetch only
 * what shows them (see `EntityChange`). Drops the API's cached reads the same way
 * `invalidate` does. Works from any process.
 */
export async function publishChanges(target: Targets, changes: readonly EntityChange[]) {
  const parts = changes.flatMap(splitChange).filter((change) => change.kind !== 'availability' || change.tracks.length + change.albums.length > 0)
    .filter((change) => (change.kind !== 'updated' && change.kind !== 'deleted') || change.ids.length > 0)
  if (parts.length === 0) return
  const keys = changeKeys(parts)
  const extra = await related(keys)
  dropFor(target, keys, extra)
  if (extra) await notify({ kind: 'invalidate', target, keys: [], related: extra })
  const logged = await syncSeq(target, entriesForChanges(parts))
  // Availability is set from the message itself, wherever a client keeps the entity: telling
  // every client it is behind would have each of them ask the server for nothing new. The
  // log keeps it for clients that reconnect.
  const seq = parts.some((change) => change.kind !== 'availability') ? logged : undefined
  const base = Buffer.byteLength(JSON.stringify({ kind: 'changes', target, changes: [], seq, origin: originId }))
  let batch: EntityChange[] = []
  let size = base
  for (const change of parts) {
    const changeSize = Buffer.byteLength(JSON.stringify(change)) + 1
    if (batch.length > 0 && size + changeSize > maxPayloadBytes) {
      await notify({ kind: 'changes', target, changes: batch, seq })
      batch = []
      size = base
    }
    batch.push(change)
    size += changeSize
  }
  if (batch.length > 0) await notify({ kind: 'changes', target, changes: batch, seq })
}

/**
 * Closes a user's sockets so they reconnect with fresh credentials: all of them, only those
 * of one auth session, or all except one. Works from any process.
 */
export async function disconnectSockets(userId: string, filter: { only?: string; except?: string } = {}) {
  if (filter.only) invalidateAuthSession(filter.only)
  else invalidateAuthUser(userId, { except: filter.except })
  await notify({ kind: 'disconnect', userId, ...filter })
}

/**
 * Whether a handshake that authenticates with the session cookie comes from the app's own
 * pages. WebSocket handshakes get no CORS check, and SameSite=Lax still sends the cookie
 * from sibling subdomains, so a page there could otherwise act as the visitor. Requests
 * without an Origin are not from a cross-origin page: browsers send it on every WebSocket
 * handshake and every cross-origin request.
 */
export function allowedCookieOrigin(origin: string | undefined, host: string | undefined, config: { PUBLIC_URL?: string; devCors: boolean }): boolean {
  if (origin === undefined) return true
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (host !== undefined && parsed.host === host.toLowerCase()) return true
  if (config.PUBLIC_URL && parsed.origin === new URL(config.PUBLIC_URL).origin) return true
  return config.devCors && devOrigins.includes(parsed.origin)
}

/** setTimeout's ceiling (about 24.8 days); later expiries are checked again then. */
const maxTimerMs = 2 ** 31 - 1

function room(target: RealtimeTarget) {
  return target === 'admins' || target === 'all' ? target : `user:${target.user}`
}

/** The sockets of the targets. socket.io emits once per socket across the rooms of one `to`. */
function audience(io: RealtimeServer, target: Targets) {
  const targets: readonly RealtimeTarget[] = Array.isArray(target) ? target : [target as RealtimeTarget]
  return targets.includes('all') ? io : io.to(targets.map(room))
}

function deliver(io: RealtimeServer, message: Message) {
  // Skip repeating local cache drops when Postgres echoes back this process's own NOTIFY.
  if (message.origin !== originId) {
    // Before the clients hear of it, so their refetch cannot be answered from the cache.
    if (message.kind === 'invalidate') dropFor(message.target, message.keys, message.related)
    // `publishChanges` sent its related reads as an invalidation of its own.
    if (message.kind === 'changes') dropFor(message.target, changeKeys(message.changes))
    if (message.kind === 'disconnect') {
      if (message.only) invalidateAuthSession(message.only)
      else invalidateAuthUser(message.userId, { except: message.except })
    }
  }
  if (message.kind === 'disconnect') {
    for (const socket of io.of('/').sockets.values()) {
      const { userId, authSessionId } = socket.data
      if (userId !== message.userId) continue
      if (message.only && authSessionId !== message.only) continue
      if (message.except && authSessionId === message.except) continue
      socket.disconnect(true)
    }
    return
  }
  const sockets = audience(io, message.target)
  if (message.kind === 'event') sockets.emit('event', message.event)
  else if (message.kind === 'changes') sockets.emit('changes', { changes: message.changes, ...(message.seq === undefined ? {} : { seq: message.seq }) })
  else if (message.keys.length > 0) sockets.emit('invalidate', { keys: message.keys, ...(message.seq === undefined ? {} : { seq: message.seq }) })
}

/** socket.io's heartbeat, which presence rides on; tests shorten it. */
export type Heartbeat = { intervalMs: number; timeoutMs: number }

/**
 * Attaches socket.io to the app's HTTP server and starts forwarding NOTIFY messages to
 * rooms. Call before the app listens; closing the app closes both.
 */
export async function startRealtime(app: FastifyInstance, heartbeat: Heartbeat = { intervalMs: HEARTBEAT_INTERVAL_MS, timeoutMs: HEARTBEAT_TIMEOUT_MS }): Promise<Realtime> {
  const config = getConfig()
  const handlers: ((socket: RealtimeSocket) => void | Promise<void>)[] = []
  const invalidations: Parameters<Realtime['onInvalidate']>[0][] = []
  const changesHandlers: Parameters<Realtime['onChanges']>[0][] = []
  const io: RealtimeServer = new Server(app.server, {
    path: '/socket.io',
    serveClient: false,
    // `session:queue` carries the whole queue (about 150 bytes an entry) on every queue
    // change; compressed it is a tenth of that. Small messages are not worth deflating.
    perMessageDeflate: { threshold: 1024 },
    cors: { origin: allowedCorsOrigins(config), credentials: true },
    // Socket.io's default, stated: the largest session command (5000 queue seeds) is
    // about 750 KB of JSON.
    maxHttpBufferSize: 1_000_000,
    // The device list holds a device only while one of its sockets is open (see "Presence"
    // in the session contract), so a socket that stops answering has to close soon, not
    // after socket.io's default 45 seconds: two missed pings close it. A ping is a few
    // bytes, and the client answers it from its message handler, which browsers do not
    // throttle in hidden tabs the way they throttle timers.
    pingInterval: heartbeat.intervalMs,
    pingTimeout: heartbeat.timeoutMs,
  })

  io.use(async (socket, next) => {
    const fromAuth = (socket.handshake.auth as { token?: unknown }).token
    const cookie = socket.handshake.headers.cookie
    const viaCookie = typeof fromAuth !== 'string'
    const token = viaCookie ? cookie ? fastifyCookie.parse(cookie)[SESSION_COOKIE] : undefined : fromAuth
    if (viaCookie && token && !allowedCookieOrigin(socket.handshake.headers.origin, socket.handshake.headers.host, config)) {
      return next(new Error('unauthorized'))
    }
    try {
      const session = token ? await authenticateToken(token) : null
      if (!session) return next(new Error('unauthorized'))
      socket.data = { userId: session.user.id, role: session.user.role, authSessionId: session.sessionId, expiresAt: session.expiresAt.getTime() }
      next()
    } catch (error) {
      app.log.error({ err: error }, 'Socket authentication failed')
      next(new Error('unauthorized'))
    }
  })

  io.on('connection', (socket) => {
    // A socket authenticated once would otherwise outlive its session's natural expiry;
    // the client reconnects and authenticates again, which renews a session still in use.
    let expiry: NodeJS.Timeout | undefined
    const expireAt = () => {
      const remaining = socket.data.expiresAt - Date.now()
      if (remaining <= 0) return void socket.disconnect(true)
      expiry = setTimeout(expireAt, Math.min(remaining, maxTimerMs))
      expiry.unref()
    }
    expireAt()
    socket.once('disconnect', () => clearTimeout(expiry))
    void socket.join(`user:${socket.data.userId}`)
    if (socket.data.role === 'admin') void socket.join('admins')
    socket.on('time:sync', (clientTime, ack) => {
      if (typeof ack === 'function') ack({ clientTime, serverTime: Date.now() })
    })
    // A waiting account hears what is said to it (its approval, the admin's message) and
    // nothing more: no session, no devices, no listening together. Approval closes its
    // sockets, and they come back with all of that.
    if (socket.data.role === 'pending') return
    // Handlers run synchronously up to their first await, so listeners they add before it
    // see the first events the client sends.
    const failed = (error: unknown) => app.log.error({ err: error }, 'Socket connection handler failed')
    for (const handler of handlers) {
      try {
        void Promise.resolve(handler(socket)).catch(failed)
      } catch (error) {
        failed(error)
      }
    }
  })

  const listener = await getSql().listen(channel, (payload) => {
    try {
      const message = JSON.parse(payload) as Message
      deliver(io, message)
      if (message.kind === 'invalidate' && message.keys.length) {
        const targets = Array.isArray(message.target) ? message.target : [message.target]
        for (const handler of invalidations) handler(targets, message.keys)
      } else if (message.kind === 'changes' && message.changes.length) {
        const targets = Array.isArray(message.target) ? message.target : [message.target]
        for (const handler of changesHandlers) handler(targets, message.changes)
      }
    } catch (error) {
      app.log.error({ err: error }, 'Could not deliver a realtime message')
    }
  })

  app.addHook('preClose', async () => {
    await listener.unlisten()
    // Also closes the HTTP server, which Fastify tolerates when it closes it next.
    await io.close()
  })

  return {
    io,
    onConnection: (handler) => void handlers.push(handler),
    onInvalidate: (handler) => void invalidations.push(handler),
    onChanges: (handler) => void changesHandlers.push(handler),
  }
}
