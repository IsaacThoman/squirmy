import type { VisualizerDemand, VisualizerFrame, VisualizerSync } from '@squirmy/contracts'
import { VISUALIZER_FRAME_BYTES } from '@squirmy/contracts/runtime'
import type { SquirmySocket } from './socket.js'
import { clearTimer, setTimer } from './timers.js'

const levels = ['bass', 'mid', 'high', 'onset', 'leftRms', 'rightRms', 'width', 'centroid'] as const
export type VisualizerSample = { bands: ArrayLike<number> } & Partial<Record<typeof levels[number], number>>
export type VisualizerListener = (sample: VisualizerSample | null) => void
export type VisualizerSyncListener = (sync: VisualizerSync | null) => void
type Source = (send: (sample: VisualizerSample) => void, entryId: string) => () => void
export type VisualizerPublisherOptions = {
  /** Legacy 25 Hz audio tap, only started when a viewer without timeline support is watching. */
  frames?: Source
  /** Lightweight playhead sync beacon, started whenever any remote visualizer is watching. */
  sync?: (send: (sync: VisualizerSync) => void, entryId: string) => () => void
}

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

/**
 * Start visualizer publishing on demand. A reconnect must ask again, even on the same device.
 * Accepts either a legacy frame source callback or `{ frames, sync }` so timeline viewers
 * receive precision playhead beacons without running a 25 Hz FFT loop on the active device.
 */
export function publishVisualizer(socket: SquirmySocket, source: Source | VisualizerPublisherOptions): () => void {
  const options: VisualizerPublisherOptions = typeof source === 'function' ? { frames: source } : source
  let stopFrames: (() => void) | undefined
  let stopSync: (() => void) | undefined
  const announce = () => { socket.emit('visualizer:source', true) }
  const release = () => {
    stopFrames?.()
    stopFrames = undefined
    stopSync?.()
    stopSync = undefined
  }
  const demand = (request: VisualizerDemand) => {
    release()
    if (!request) return
    if (options.sync) {
      stopSync = options.sync(sync => {
        if (socket.connected) socket.volatile.emit('visualizer:sync', sync)
      }, request.entryId)
    }
    // Only run the 25 Hz live FFT tap when legacy frame viewers demand it (or when no sync source exists).
    const needFrames = request.mode === 'frames' || (!request.mode && !options.sync)
    if (needFrames && options.frames) {
      stopFrames = options.frames(sample => {
        if (socket.connected) socket.volatile.emit('visualizer:frame', packFrame(sample, request.generation))
      }, request.entryId)
    }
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

type ViewerHub = {
  frameListeners: Set<VisualizerListener>
  syncListeners: Set<VisualizerSyncListener>
  lastSync: VisualizerSync | null
  timelineOnly: boolean
  updateSubscription: () => void
  remove: () => void
}

// Artwork, an expanded viewer and a pop-out may share one session socket.
const viewers = new WeakMap<SquirmySocket, ViewerHub>()

function ensureViewerHub(socket: SquirmySocket): ViewerHub {
  let hub = viewers.get(socket)
  if (hub) return hub
  const frameListeners = new Set<VisualizerListener>()
  const syncListeners = new Set<VisualizerSyncListener>()
  const buffer = visualizerBuffer(sample => frameListeners.forEach(receive => receive(sample)))
  let lastSync: VisualizerSync | null = null
  let timelineOnly = true
  let subscribed = false

  const emitSubscription = () => {
    if (!socket.connected) return
    const wantFrames = frameListeners.size > 0
    const wantSync = syncListeners.size > 0
    if (!wantFrames && !wantSync) {
      if (subscribed) {
        subscribed = false
        socket.emit('visualizer:subscribe', false)
      }
      return
    }
    const nextTimeline = !wantFrames
    if (subscribed && nextTimeline === timelineOnly) return
    subscribed = true
    timelineOnly = nextTimeline
    // Send boolean `true` when frames are needed for compatibility with older servers.
    socket.emit('visualizer:subscribe', timelineOnly ? { enabled: true, timeline: true } : true)
  }

  const onConnect = () => {
    subscribed = false
    emitSubscription()
  }
  const onDisconnect = () => {
    subscribed = false
    buffer.clear()
    if (lastSync !== null) {
      lastSync = null
      syncListeners.forEach(receive => receive(null))
    }
  }
  const onSync = (sync: VisualizerSync | null) => {
    lastSync = sync
    syncListeners.forEach(receive => receive(sync))
  }

  socket.on('connect', onConnect)
  socket.on('disconnect', onDisconnect)
  socket.on('visualizer:frame', buffer.push)
  socket.on('visualizer:sync', onSync)

  const remove = () => {
    socket.off('connect', onConnect)
    socket.off('disconnect', onDisconnect)
    socket.off('visualizer:frame', buffer.push)
    socket.off('visualizer:sync', onSync)
    if (socket.connected && subscribed) socket.emit('visualizer:subscribe', false)
    subscribed = false
    buffer.clear()
    viewers.delete(socket)
  }

  hub = {
    frameListeners,
    syncListeners,
    get lastSync() { return lastSync },
    get timelineOnly() { return timelineOnly },
    updateSubscription: emitSubscription,
    remove,
  }
  viewers.set(socket, hub)
  return hub
}

/** Legacy live-frame subscription (requests `mode: 'frames'` on the active device). */
export function subscribeVisualizer(socket: SquirmySocket, listener: VisualizerListener): () => void {
  const hub = ensureViewerHub(socket)
  const receive: VisualizerListener = sample => listener(sample)
  hub.frameListeners.add(receive)
  hub.updateSubscription()
  return () => {
    hub.frameListeners.delete(receive)
    if (!hub.frameListeners.size && !hub.syncListeners.size) hub.remove()
    else hub.updateSubscription()
  }
}

/**
 * Precision playhead sync subscription for timeline visualizers.
 * Tells the server this viewer reads pre-computed envelopes, so the active device only
 * sends lightweight playhead beacons instead of 25 Hz FFT frames.
 */
export function subscribeVisualizerSync(socket: SquirmySocket, listener: VisualizerSyncListener): () => void {
  const hub = ensureViewerHub(socket)
  const receive: VisualizerSyncListener = sync => listener(sync)
  hub.syncListeners.add(receive)
  hub.updateSubscription()
  if (hub.lastSync) receive(hub.lastSync)
  return () => {
    hub.syncListeners.delete(receive)
    if (!hub.frameListeners.size && !hub.syncListeners.size) hub.remove()
    else hub.updateSubscription()
  }
}

