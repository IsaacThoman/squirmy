import type { JamVisualizerClientToServerEvents, JamVisualizerServerToClientEvents } from '@squirmy/contracts'
import type { Namespace } from 'socket.io'
import type { RealtimeServer } from '../../realtime/index.js'
import { deviceSockets } from './presence.js'
import { recordOf, type SessionRecord } from './store.js'

export type JamVisualizerSocketData = {
  roomKey: string
  guestId: string
  sessionKey: string
}

export type JamVisualizerNamespace = Namespace<
  JamVisualizerClientToServerEvents,
  JamVisualizerServerToClientEvents,
  Record<string, never>,
  JamVisualizerSocketData
>

const VISUALIZER_ROOM = 'visualizer:'
const visualizerRoom = (sessionKey: string) => `${VISUALIZER_ROOM}${sessionKey}`

let io: RealtimeServer | null = null
let jamIo: JamVisualizerNamespace | null = null

/** Subscribed signed-in sockets by session key (`record.key`). */
const userSubscribers = new Map<string, Set<string>>()
/** Subscribed Listen Together guest sockets by host session key (`record.key`). */
const guestSubscribers = new Map<string, Set<string>>()
/** Reverse index so disconnect, unsubscribe, and detach/attach always know the subscribed session key. */
const userSocketSession = new Map<string, string>()
const guestSocketSession = new Map<string, string>()
/** Tracks which active device currently believes demand is on for each session key. */
const demandState = new Map<string, { deviceId: string; active: boolean }>()

/** Binds the default and `/jam-visualizer` Socket.IO servers for live telemetry relay. */
export function setVisualizerServers(server: RealtimeServer, jamNamespace: JamVisualizerNamespace): void {
  io = server
  jamIo = jamNamespace
  resetVisualizerState()
}

/** True when at least one signed-in remote or Listen Together guest is subscribed to this session. */
export function hasVisualizerSubscribers(sessionKey: string): boolean {
  return (userSubscribers.get(sessionKey)?.size ?? 0) + (guestSubscribers.get(sessionKey)?.size ?? 0) > 0
}

/** The session key `socketId` is currently subscribed to, if any. */
export function subscribedSession(socketId: string, isGuest: boolean): string | undefined {
  return (isGuest ? guestSocketSession : userSocketSession).get(socketId)
}

function addSubscriber(map: Map<string, Set<string>>, sessionKey: string, socketId: string): void {
  let set = map.get(sessionKey)
  if (!set) {
    set = new Set()
    map.set(sessionKey, set)
  }
  set.add(socketId)
}

function removeSubscriber(map: Map<string, Set<string>>, sessionKey: string, socketId: string): void {
  const set = map.get(sessionKey)
  if (!set) return
  set.delete(socketId)
  if (set.size === 0) map.delete(sessionKey)
}

/** Subscribes `socketId` to live visualizer frames for `sessionKey`. */
export function subscribeSocket(sessionKey: string, socketId: string, isGuest: boolean): void {
  const bySession = isGuest ? guestSubscribers : userSubscribers
  const bySocket = isGuest ? guestSocketSession : userSocketSession
  const existing = bySocket.get(socketId)
  if (existing && existing !== sessionKey) {
    unsubscribeSocket(existing, socketId, isGuest)
  }
  addSubscriber(bySession, sessionKey, socketId)
  bySocket.set(socketId, sessionKey)
  const socket = isGuest ? jamIo?.sockets.get(socketId) : io?.of('/').sockets.get(socketId)
  if (socket) void socket.join(visualizerRoom(sessionKey))
}

/** Unsubscribes `socketId` from live visualizer frames for `sessionKey`. */
export function unsubscribeSocket(sessionKey: string, socketId: string, isGuest: boolean): void {
  const bySession = isGuest ? guestSubscribers : userSubscribers
  const bySocket = isGuest ? guestSocketSession : userSocketSession
  const recorded = bySocket.get(socketId)
  const socket = isGuest ? jamIo?.sockets.get(socketId) : io?.of('/').sockets.get(socketId)
  const keys = recorded && recorded !== sessionKey ? [sessionKey, recorded] : [sessionKey]
  for (const key of keys) {
    removeSubscriber(bySession, key, socketId)
    if (socket) void socket.leave(visualizerRoom(key))
  }
  bySocket.delete(socketId)
}

/**
 * Moves a signed-in socket's visualizer subscription when its device detaches or attaches
 * between sessions, keeping both sessions' active devices in sync with demand.
 */
export function moveSocketSession(socketId: string, oldKey: string | null, newKey: string): void {
  const currentKey = userSocketSession.get(socketId)
  if (!currentKey) return
  const fromKeys = new Set<string>([currentKey])
  if (oldKey) fromKeys.add(oldKey)
  if (fromKeys.size === 1 && currentKey === newKey) return

  const socket = io?.of('/').sockets.get(socketId)
  for (const key of fromKeys) {
    if (key === newKey) continue
    removeSubscriber(userSubscribers, key, socketId)
    if (socket) void socket.leave(visualizerRoom(key))
  }
  addSubscriber(userSubscribers, newKey, socketId)
  userSocketSession.set(socketId, newKey)
  if (socket) void socket.join(visualizerRoom(newKey))

  for (const key of fromKeys) {
    if (key === newKey) continue
    const oldRecord = recordOf(key)
    if (oldRecord) syncVisualizerDemand(oldRecord)
  }
  const newRecord = recordOf(newKey)
  if (newRecord) syncVisualizerDemand(newRecord)
}

function emitDemand(userId: string, deviceId: string, active: boolean): void {
  if (!io) return
  const sockets = deviceSockets(userId, deviceId)
  if (sockets.length > 0) io.to(sockets).emit('visualizer:demand', { active })
}

/**
 * Emits `visualizer:demand` to the session's active device whenever demand or
 * `activeDeviceId` transitions. Pass `previousActiveDeviceId` when active output changed.
 */
export function syncVisualizerDemand(record: SessionRecord, previousActiveDeviceId?: string | null): void {
  const key = record.key
  const active = hasVisualizerSubscribers(key)
  const currentActive = record.session.activeDeviceId
  const prev = demandState.get(key)
  const prevDeviceId = previousActiveDeviceId !== undefined ? previousActiveDeviceId : (prev?.deviceId ?? null)

  if (prevDeviceId && prevDeviceId !== currentActive && (prev?.active || active)) {
    emitDemand(record.userId, prevDeviceId, false)
  }

  if (!currentActive) {
    demandState.delete(key)
    return
  }

  if (active) {
    if (prev?.deviceId !== currentActive || !prev.active) {
      demandState.set(key, { deviceId: currentActive, active: true })
      emitDemand(record.userId, currentActive, true)
    }
    return
  }

  if (prev?.deviceId === currentActive && prev.active) {
    demandState.delete(key)
    emitDemand(record.userId, currentActive, false)
  } else {
    demandState.delete(key)
  }
}

/** Drops demand tracking for a discarded detached session. */
export function clearVisualizerSession(sessionKey: string): void {
  demandState.delete(sessionKey)
}

/**
 * Relays a validated 48-byte binary telemetry frame from the active device to subscribed
 * signed-in remotes (excluding the sender) and subscribed Listen Together guests.
 */
export function relayVisualizerFrame(senderSocketId: string, record: SessionRecord, frame: Uint8Array): void {
  const room = visualizerRoom(record.key)
  const users = userSubscribers.get(record.key)
  if (io && users && (users.size > 1 || (users.size === 1 && !users.has(senderSocketId)))) {
    io.volatile.to(room).except(senderSocketId).emit('visualizer:frame', frame)
  }
  const guests = guestSubscribers.get(record.key)
  if (jamIo && guests && guests.size > 0) {
    jamIo.volatile.to(room).emit('visualizer:frame', frame)
  }
}

/** Immediately disconnects any `/jam-visualizer` sockets belonging to a removed guest. */
export function disconnectJamVisualizerGuest(roomKey: string, guestId: string): void {
  if (!jamIo) return
  const affected = new Set<string>()
  for (const socket of [...jamIo.sockets.values()]) {
    if (socket.data.roomKey !== roomKey || socket.data.guestId !== guestId) continue
    affected.add(socket.data.sessionKey)
    unsubscribeSocket(socket.data.sessionKey, socket.id, true)
    socket.disconnect(true)
  }
  for (const key of affected) {
    const record = recordOf(key)
    if (record) syncVisualizerDemand(record)
  }
}

/** Immediately disconnects all `/jam-visualizer` sockets for a closed Listen Together room. */
export function disconnectJamVisualizerRoom(roomKey: string): void {
  if (!jamIo) return
  const affected = new Set<string>()
  for (const socket of [...jamIo.sockets.values()]) {
    if (socket.data.roomKey !== roomKey) continue
    affected.add(socket.data.sessionKey)
    unsubscribeSocket(socket.data.sessionKey, socket.id, true)
    socket.disconnect(true)
  }
  for (const key of affected) {
    const record = recordOf(key)
    if (record) syncVisualizerDemand(record)
  }
}

/** Clears all in-memory visualizer subscription and demand state (for shutdown and tests). */
export function resetVisualizerState(): void {
  userSubscribers.clear()
  guestSubscribers.clear()
  userSocketSession.clear()
  guestSocketSession.clear()
  demandState.clear()
}
