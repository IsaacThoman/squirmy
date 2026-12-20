import type { JamVisualizerClientToServerEvents, JamVisualizerServerToClientEvents } from '@squirmy/contracts'
import { io, type Socket } from 'socket.io-client'
import type { VisualizerTelemetrySource } from '@/player/visualizer-telemetry'

type JamVisualizerSocket = Socket<JamVisualizerServerToClientEvents, JamVisualizerClientToServerEvents>

export type JamVisualizerClient = VisualizerTelemetrySource & {
  dispose: () => void
}

/**
 * Isolated Socket.IO client for Listen Together guests on the `/jam-visualizer` namespace.
 * Authenticates strictly with `{ jamToken }` and `withCredentials: false` so account cookies
 * are never sent. Only instantiated while a guest has the visualizer open.
 */
export function createJamVisualizerClient(
  jamToken: string,
  fallbackServerNow: () => number,
): JamVisualizerClient {
  const listeners = new Set<(frame: ArrayBuffer | Uint8Array) => void>()
  let clockOffset: number | null = null
  let bestRtt = Infinity
  let disposed = false

  const socket: JamVisualizerSocket = io(`${window.location.origin}/jam-visualizer`, {
    path: '/socket.io',
    withCredentials: false,
    auth: { jamToken },
    autoConnect: true,
  })

  const syncClock = (remaining: number) => {
    if (disposed || remaining <= 0 || !socket.connected) return
    const sentAt = Date.now()
    socket.emit('time:sync', sentAt, reply => {
      if (disposed || !reply) return
      const receivedAt = Date.now()
      const rtt = receivedAt - sentAt
      if (rtt >= 0 && rtt < bestRtt) {
        bestRtt = rtt
        clockOffset = reply.serverTime - (sentAt + rtt / 2)
      }
      syncClock(remaining - 1)
    })
  }

  const onConnect = () => {
    if (disposed) return
    bestRtt = Infinity
    syncClock(3)
    if (listeners.size > 0) socket.emit('visualizer:subscribe')
  }

  const onFrame = (frame: ArrayBuffer | Uint8Array) => {
    for (const listener of listeners) listener(frame)
  }

  socket.on('connect', onConnect)
  socket.on('visualizer:frame', onFrame)

  return {
    watchVisualizer(listener) {
      const wasEmpty = listeners.size === 0
      listeners.add(listener)
      if (wasEmpty && socket.connected) socket.emit('visualizer:subscribe')
      return () => {
        if (!listeners.delete(listener)) return
        if (listeners.size === 0 && socket.connected) socket.emit('visualizer:unsubscribe')
      }
    },
    serverNow() {
      return clockOffset !== null ? Date.now() + clockOffset : fallbackServerNow()
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (socket.connected) socket.emit('visualizer:unsubscribe')
      listeners.clear()
      socket.off('connect', onConnect)
      socket.off('visualizer:frame', onFrame)
      socket.disconnect()
    },
  }
}

/**
 * Lazy ref-counted `VisualizerTelemetrySource` backed by `/jam-visualizer`.
 * Connects strictly when the first watcher subscribes and disconnects when the last unsubscribes.
 */
export function createLazyJamVisualizerTelemetry(
  jamToken: string,
  fallbackServerNow: () => number,
): VisualizerTelemetrySource {
  let activeClient: JamVisualizerClient | null = null
  let watchers = 0
  return {
    watchVisualizer(listener) {
      if (!activeClient) activeClient = createJamVisualizerClient(jamToken, fallbackServerNow)
      watchers += 1
      const unsubscribe = activeClient.watchVisualizer(listener)
      return () => {
        unsubscribe()
        watchers -= 1
        if (watchers <= 0 && activeClient) {
          activeClient.dispose()
          activeClient = null
        }
      }
    },
    serverNow() {
      return activeClient?.serverNow() ?? fallbackServerNow()
    },
  }
}
