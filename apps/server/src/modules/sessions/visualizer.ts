import { PassThrough } from 'node:stream'
import { VISUALIZER_FRAME_BYTES } from '@squirmy/contracts'
import { AppError } from '../../lib/errors.js'
import { tokenBucket } from '../../lib/token-bucket.js'
import type { RealtimeSocket } from '../../realtime/types.js'
import type { Guest } from './jams.js'
import { connectedDevice } from './presence.js'
import { loadedRecord } from './store.js'

type Peer = {
  socket: RealtimeSocket
  deviceId: () => string | null
  shared: boolean
  source: boolean
  watching: boolean
}
type Channel = {
  peers: Map<string, Peer>
  streams: Set<PassThrough>
  generation: number
  sender?: Peer
  entryId?: string
}

const channels = new Map<string, Channel>()
const reset = Buffer.alloc(VISUALIZER_FRAME_BYTES)

function channel(userId: string) {
  let current = channels.get(userId)
  if (!current) {
    current = { peers: new Map(), streams: new Set(), generation: 0 }
    channels.set(userId, current)
  }
  return current
}

/** Slow readers can lose frames. Never queue visualization work behind playback commands. */
function forward(current: Channel, frame: Buffer) {
  for (const peer of current.peers.values()) {
    if (!peer.watching || !peer.shared || current.sender === peer) continue
    // A state change was just sent. Keep its reset even on a busy socket.
    const socket = frame === reset ? peer.socket : peer.socket.volatile
    socket.emit('visualizer:frame', frame)
  }
  for (const stream of current.streams) {
    if (!stream.writableNeedDrain) stream.write(frame)
  }
}

/** Detaching removes a device from the shared stream, including its other tabs. */
export function visualizerMembership(socket: RealtimeSocket, shared: boolean) {
  const peer = channels.get(socket.data.userId)?.peers.get(socket.id)
  if (peer) peer.shared = shared
  refreshVisualizer(socket.data.userId)
}

function playingSession(userId: string) {
  const session = loadedRecord(userId)?.session
  return session?.playing && !session.stalled && session.current?.state === 'ready' && !session.current.blocked
    ? session
    : undefined
}

export function refreshVisualizer(userId: string) {
  const current = channels.get(userId)
  if (!current) return
  if (!current.peers.size && !current.streams.size) channels.delete(userId)
  const session = playingSession(userId)
  let sender: Peer | undefined
  if (session?.activeDeviceId) {
    const active = connectedDevice(userId, session.activeDeviceId)
    let watching = current.streams.size > 0
    for (const peer of current.peers.values()) {
      if (!peer.shared) continue
      if (peer.deviceId() !== session.activeDeviceId) watching ||= peer.watching
      else if (peer.source && active?.canPlay && active.sockets.has(peer.socket.id)) sender = peer
    }
    if (!watching) sender = undefined
  }
  const entryId = session?.current?.id
  if (current.sender === sender && current.entryId === entryId) return
  if (current.sender) forward(current, reset)
  if (current.sender !== sender) current.sender?.socket.emit('visualizer:demand', null)
  current.sender = sender
  current.entryId = entryId
  if (sender && entryId) sender.socket.emit('visualizer:demand', { entryId, generation: ++current.generation })
}

export function registerVisualizer(socket: RealtimeSocket, deviceId: Peer['deviceId']) {
  const { userId } = socket.data
  const current = channel(userId)
  const peer: Peer = { socket, deviceId, shared: false, source: false, watching: false }
  current.peers.set(socket.id, peer)
  const changes = tokenBucket({ capacity: 20, perSecond: 4 })
  const frames = tokenBucket({ capacity: 6, perSecond: 30 })
  socket.on('visualizer:source', available => {
    if (typeof available !== 'boolean' || available === peer.source || (available && !changes.take())) return
    peer.source = available
    refreshVisualizer(userId)
  })
  socket.on('visualizer:subscribe', enabled => {
    if (typeof enabled !== 'boolean' || enabled === peer.watching || (enabled && !changes.take())) return
    peer.watching = enabled
    refreshVisualizer(userId)
  })
  socket.on('visualizer:frame', raw => {
    // Socket.IO decodes a binary attachment as a Buffer on Node. Reject JSON
    // imitations and stamp the packet ourselves, even for a trusted sender.
    if (current.sender !== peer || !frames.take() || !Buffer.isBuffer(raw) || raw.length !== VISUALIZER_FRAME_BYTES) return
    if (raw.readDoubleBE(40) !== current.generation) return
    // A queue command can wait on a write between commit and broadcast.
    const session = playingSession(userId)
    if (!session || session.current?.id !== current.entryId || session.activeDeviceId !== deviceId()) return
    raw.writeDoubleBE(Date.now(), 40)
    forward(current, raw)
  })
  socket.once('disconnect', () => {
    current.peers.delete(socket.id)
    refreshVisualizer(userId)
  })
}

/** Guests have no account socket. Keep their read-only stream behind the same
 * guest credential as polling and revoke open streams synchronously on removal. */
export function guestVisualizer(guest: Guest) {
  if (guest.visualizers.size >= 4) throw new AppError(429, 'rate_limited', 'Too many open visualizers.')
  const { userId } = guest.record
  const current = channel(userId)
  const stream = new PassThrough({ highWaterMark: VISUALIZER_FRAME_BYTES * 2 })
  const close = () => {
    if (!current.streams.delete(stream)) return
    guest.visualizers.delete(close)
    stream.end()
    refreshVisualizer(userId)
  }
  stream.once('close', close)
  guest.visualizers.add(close)
  current.streams.add(stream)
  stream.write(reset)
  refreshVisualizer(userId)
  return stream
}
