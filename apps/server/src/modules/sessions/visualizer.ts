import { PassThrough } from 'node:stream'
import { VISUALIZER_FRAME_BYTES, VisualizerSync } from '@squirmy/contracts'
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
  /** True when the viewer reads pre-computed envelopes and only needs `visualizer:sync`. */
  timeline: boolean
}
type DemandMode = 'sync' | 'frames'
type Channel = {
  peers: Map<string, Peer>
  /** Legacy raw 48-byte frame streams for Listen Together guests. */
  streams: Set<PassThrough>
  /** Precision playhead NDJSON sync streams for Listen Together guests. */
  syncStreams: Set<PassThrough>
  generation: number
  sender?: Peer
  entryId?: string
  mode?: DemandMode
  lastSync?: VisualizerSync
}

const channels = new Map<string, Channel>()
const reset = Buffer.alloc(VISUALIZER_FRAME_BYTES)

function channel(userId: string) {
  let current = channels.get(userId)
  if (!current) {
    current = { peers: new Map(), streams: new Set(), syncStreams: new Set(), generation: 0 }
    channels.set(userId, current)
  }
  return current
}

/** Slow readers can lose frames. Never queue visualization work behind playback commands. */
function forward(current: Channel, frame: Buffer) {
  for (const peer of current.peers.values()) {
    if (!peer.watching || !peer.shared || current.sender === peer) continue
    // Timeline-only viewers don't need legacy 48-byte FFT frames.
    if (peer.timeline && frame !== reset) continue
    // A state change was just sent. Keep its reset even on a busy socket.
    const socket = frame === reset ? peer.socket : peer.socket.volatile
    socket.emit('visualizer:frame', frame)
  }
  for (const stream of current.streams) {
    if (!stream.writableNeedDrain) stream.write(frame)
  }
}

function guestSyncLine(sync: VisualizerSync | null): string {
  if (!sync) return 'null\n'
  // Guests never receive internal file IDs.
  const { fileId: _fileId, crossfade: _crossfade, ...safe } = sync
  return `${JSON.stringify(safe)}\n`
}

function forwardSync(current: Channel, sync: VisualizerSync | null) {
  for (const peer of current.peers.values()) {
    if (!peer.watching || !peer.shared || current.sender === peer) continue
    const socket = sync === null ? peer.socket : peer.socket.volatile
    socket.emit('visualizer:sync', sync)
  }
  if (current.syncStreams.size > 0) {
    const line = guestSyncLine(sync)
    for (const stream of current.syncStreams) {
      if (!stream.writableNeedDrain) stream.write(line)
    }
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
  if (!current.peers.size && !current.streams.size && !current.syncStreams.size) channels.delete(userId)
  const session = playingSession(userId)
  let sender: Peer | undefined
  let needFrames = current.streams.size > 0
  let needSync = current.syncStreams.size > 0
  if (session?.activeDeviceId) {
    const active = connectedDevice(userId, session.activeDeviceId)
    for (const peer of current.peers.values()) {
      if (!peer.shared) continue
      if (peer.deviceId() !== session.activeDeviceId) {
        if (peer.watching) {
          needSync = true
          if (!peer.timeline) needFrames = true
        }
      } else if (peer.source && active?.canPlay && active.sockets.has(peer.socket.id)) {
        sender = peer
      }
    }
    if (!needSync && !needFrames) sender = undefined
  }
  const entryId = session?.current?.id
  const mode: DemandMode | undefined = sender && entryId ? (needFrames ? 'frames' : 'sync') : undefined
  if (current.sender === sender && current.entryId === entryId && current.mode === mode) return
  if (current.sender) {
    forward(current, reset)
    if (current.sender !== sender || current.entryId !== entryId) {
      current.lastSync = undefined
      forwardSync(current, null)
    }
  }
  if (current.sender !== sender) current.sender?.socket.emit('visualizer:demand', null)
  current.sender = sender
  current.entryId = entryId
  current.mode = mode
  if (sender && entryId && mode) {
    sender.socket.emit('visualizer:demand', { entryId, generation: ++current.generation, mode })
  }
}

function parseSubscription(raw: unknown): { enabled: boolean; timeline: boolean } | null {
  if (typeof raw === 'boolean') return { enabled: raw, timeline: false }
  if (raw && typeof raw === 'object' && 'enabled' in raw && typeof (raw as { enabled: unknown }).enabled === 'boolean') {
    const obj = raw as { enabled: boolean; timeline?: unknown }
    return { enabled: obj.enabled, timeline: obj.timeline === true }
  }
  return null
}

export function registerVisualizer(socket: RealtimeSocket, deviceId: Peer['deviceId']) {
  const { userId } = socket.data
  const current = channel(userId)
  const peer: Peer = { socket, deviceId, shared: false, source: false, watching: false, timeline: false }
  current.peers.set(socket.id, peer)
  const changes = tokenBucket({ capacity: 20, perSecond: 4 })
  const frames = tokenBucket({ capacity: 6, perSecond: 30 })
  const syncs = tokenBucket({ capacity: 20, perSecond: 10 })
  socket.on('visualizer:source', available => {
    if (typeof available !== 'boolean' || available === peer.source || (available && !changes.take())) return
    peer.source = available
    refreshVisualizer(userId)
  })
  socket.on('visualizer:subscribe', raw => {
    const parsed = parseSubscription(raw)
    if (!parsed) return
    const changed = parsed.enabled !== peer.watching || (parsed.enabled && parsed.timeline !== peer.timeline)
    if (!changed || (parsed.enabled && !changes.take())) return
    peer.watching = parsed.enabled
    peer.timeline = parsed.enabled && parsed.timeline
    refreshVisualizer(userId)
    if (peer.watching && peer.shared && current.sender !== peer && current.lastSync) {
      peer.socket.emit('visualizer:sync', current.lastSync)
    }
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
  socket.on('visualizer:sync', raw => {
    if (current.sender !== peer || !syncs.take()) return
    const parsed = VisualizerSync.safeParse(raw)
    if (!parsed.success) return
    const session = playingSession(userId)
    if (!session || session.current?.id !== current.entryId || parsed.data.entryId !== current.entryId || session.activeDeviceId !== deviceId()) return
    const sync: VisualizerSync = { ...parsed.data, at: Math.min(parsed.data.at, Date.now()) }
    current.lastSync = sync
    forwardSync(current, sync)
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

/** Lightweight NDJSON playhead sync stream for Listen Together timeline visualizers. */
export function guestVisualizerSync(guest: Guest) {
  if (guest.visualizers.size >= 4) throw new AppError(429, 'rate_limited', 'Too many open visualizers.')
  const { userId } = guest.record
  const current = channel(userId)
  const stream = new PassThrough({ highWaterMark: 4096 })
  const close = () => {
    if (!current.syncStreams.delete(stream)) return
    guest.visualizers.delete(close)
    stream.end()
    refreshVisualizer(userId)
  }
  stream.once('close', close)
  guest.visualizers.add(close)
  current.syncStreams.add(stream)
  stream.write(guestSyncLine(current.lastSync ?? null))
  refreshVisualizer(userId)
  return stream
}

