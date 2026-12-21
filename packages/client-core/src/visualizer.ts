import type { VisualizerDemand, VisualizerFrame } from '@squirmy/contracts'
import { VISUALIZER_FRAME_BYTES } from '@squirmy/contracts/runtime'
import type { SquirmySocket } from './socket.js'
import { clearTimer, setTimer } from './timers.js'

const levels = ['bass', 'mid', 'high', 'onset', 'leftRms', 'rightRms', 'width', 'centroid'] as const
export type VisualizerSample = { bands: ArrayLike<number> } & Partial<Record<typeof levels[number], number>>
export type VisualizerListener = (sample: VisualizerSample | null) => void
type Source = (send: (sample: VisualizerSample) => void, entryId: string) => () => void

function byte(value: number) {
  return Math.round(Math.max(0, Math.min(1, value)) * 255)
}

export function packFrame(sample: VisualizerSample, generation: number) {
  const bytes = new Uint8Array(VISUALIZER_FRAME_BYTES)
  // Keep narrow peaks visible on a denser local analyzer.
  const { bands } = sample
  for (let i = 0; i < 32; i++) {
    let peak = 0
    for (let j = Math.floor(i * bands.length / 32); j < (i + 1) * bands.length / 32; j++) {
      peak = Math.max(peak, bands[j]!)
    }
    bytes[i] = byte(peak)
  }
  levels.forEach((key, i) => { bytes[32 + i] = byte(sample[key] ?? 0) })
  new DataView(bytes.buffer).setFloat64(40, generation)
  return bytes
}

function unpack(bytes: Uint8Array): VisualizerSample {
  const sample: VisualizerSample = { bands: Float32Array.from(bytes.subarray(0, 32), n => n / 255) }
  levels.forEach((key, i) => { sample[key] = bytes[32 + i]! / 255 })
  return sample
}

/** Start the audio tap on demand. A reconnect must ask again, even on the same device. */
export function publishVisualizer(socket: SquirmySocket, start: Source): () => void {
  let stop: (() => void) | undefined
  const announce = () => { socket.emit('visualizer:source', true) }
  const release = () => {
    stop?.()
    stop = undefined
  }
  const demand = (request: VisualizerDemand) => {
    release()
    if (!request) return
    stop = start(sample => {
      if (socket.connected) socket.volatile.emit('visualizer:frame', packFrame(sample, request.generation))
    }, request.entryId)
  }
  socket.on('connect', announce)
  socket.on('disconnect', release)
  socket.on('visualizer:demand', demand)
  if (socket.connected) announce()
  return () => {
    socket.off('connect', announce)
    socket.off('disconnect', release)
    socket.off('visualizer:demand', demand)
    if (socket.connected) socket.emit('visualizer:source', false)
    release()
  }
}

const delayMs = 100
const staleMs = 500

/**
 * Play frames at the intervals they arrived at the server. Estimate clock offset
 * from the fastest delivery, so a packet delayed in transit spends less time
 * queued here. A suspended tab skips the backlog and a silent source expires.
 */
export function visualizerBuffer(listener: VisualizerListener) {
  const queue: { time: number; bytes: Uint8Array }[] = []
  let offset = Infinity
  let timer: unknown
  let showing = false
  function clear() {
    clearTimer(timer)
    queue.length = 0
    offset = Infinity
    if (showing) listener(null)
    showing = false
  }
  function drain() {
    clearTimer(timer)
    const target = Date.now() - offset - delayMs
    let latest
    while (queue[0] && queue[0].time <= target) latest = queue.shift()
    if (latest && target - latest.time < staleMs) {
      showing = true
      listener(unpack(latest.bytes))
    }
    timer = queue[0] ? setTimer(drain, queue[0].time - target) : setTimer(clear, staleMs)
  }
  function push(frame: VisualizerFrame) {
    if (frame.byteLength !== VISUALIZER_FRAME_BYTES) return
    const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame)
    const time = new DataView(bytes.buffer, bytes.byteOffset).getFloat64(40)
    if (!Number.isSafeInteger(time) || time <= 0) return clear()
    const difference = Date.now() - time
    if (difference > offset + staleMs) return
    offset = Math.min(offset, difference)
    if (queue.length >= 8) queue.shift()
    queue.push({ time, bytes })
    drain()
  }
  return { push, clear }
}

// Artwork, an expanded viewer and a pop-out may share one session socket.
const viewers = new WeakMap<SquirmySocket, { listeners: Set<VisualizerListener>; remove: () => void }>()
export function subscribeVisualizer(socket: SquirmySocket, listener: VisualizerListener): () => void {
  let viewer = viewers.get(socket)
  if (!viewer) {
    const listeners = new Set<VisualizerListener>()
    const buffer = visualizerBuffer(sample => listeners.forEach(receive => receive(sample)))
    const subscribe = () => { socket.emit('visualizer:subscribe', true) }
    socket.on('connect', subscribe)
    socket.on('disconnect', buffer.clear)
    socket.on('visualizer:frame', buffer.push)
    if (socket.connected) subscribe()
    const remove = () => {
      socket.off('connect', subscribe)
      socket.off('disconnect', buffer.clear)
      socket.off('visualizer:frame', buffer.push)
      if (socket.connected) socket.emit('visualizer:subscribe', false)
      buffer.clear()
      viewers.delete(socket)
    }
    viewer = { listeners, remove }
    viewers.set(socket, viewer)
  }
  const { listeners, remove } = viewer
  const receive: VisualizerListener = sample => listener(sample)
  listeners.add(receive)
  return () => {
    if (listeners.delete(receive) && !listeners.size) remove()
  }
}
