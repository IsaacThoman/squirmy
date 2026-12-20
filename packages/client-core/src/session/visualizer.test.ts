import type {
  DeviceInfo,
  EngineReport,
  PlaybackDescriptor,
  QueueEntry,
  ServerToClientEvents,
  SessionHelloAck,
  SignalReport,
} from '@squirmy/contracts'
import { VISUALIZER_FRAME_BYTES, VISUALIZER_FRAME_MAGIC } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import { FakeEngine } from '../engine.js'
import { SessionClient } from './client.js'
import { createInitialSession, splitSession } from './core.js'
import type { AckCallback, AckEvent, AckPayload, AckReply, SessionTransport } from './transport.js'

function makeFrame(seed: number): Uint8Array {
  const bytes = new Uint8Array(VISUALIZER_FRAME_BYTES)
  bytes[0] = VISUALIZER_FRAME_MAGIC
  bytes[1] = 1
  new DataView(bytes.buffer).setFloat64(2, 1_800_000_000_000 + seed, true)
  bytes[10] = seed & 0xff
  return bytes
}

class VisualizerTestTransport implements SessionTransport {
  connected = false
  helloVisualizerDemand = false
  activeDeviceId: string | null = null
  readonly subscribeCalls: boolean[] = []
  readonly sentFrames: Uint8Array[] = []
  private readonly connectionListeners = new Set<(connected: boolean) => void>()
  private readonly eventListeners = new Map<keyof ServerToClientEvents, Set<(...args: unknown[]) => void>>()

  isConnected(): boolean {
    return this.connected
  }

  onConnectionChange(listener: (connected: boolean) => void): () => void {
    this.connectionListeners.add(listener)
    return () => this.connectionListeners.delete(listener)
  }

  request<E extends AckEvent>(event: E, payload: AckPayload<E>, _timeoutMs: number, callback: AckCallback<E>): void {
    if (event === 'session:hello') {
      const session = { ...createInitialSession(), activeDeviceId: this.activeDeviceId }
      const { state, queue } = splitSession(session)
      const devices: DeviceInfo[] = this.activeDeviceId
        ? [{ id: this.activeDeviceId, name: this.activeDeviceId, kind: 'web', canPlay: true, isActive: true, isCurrent: true, lastSeenAt: 1_800_000_000_000 }]
        : []
      const reply: SessionHelloAck = {
        serverTime: 1_800_000_000_000,
        snapshot: { version: 1, queueVersion: 1, state, queue, scope: { type: 'shared' } },
        devices,
        supportsGuestRemotes: true,
        supportsIfPlayback: true,
        visualizerDemand: this.helloVisualizerDemand,
      }
      callback(null, reply as AckReply<E>)
      return
    }
    if (event === 'time:sync') {
      callback(null, { clientTime: payload as number, serverTime: 1_800_000_000_000 } as AckReply<E>)
      return
    }
    callback(null, { ok: true, version: 1 } as AckReply<E>)
  }

  report(_report: EngineReport): void {}
  signal(_report: SignalReport): void {}

  subscribeVisualizer(active: boolean): void {
    this.subscribeCalls.push(active)
  }

  visualizerFrame(frame: Uint8Array): void {
    this.sentFrames.push(frame)
  }

  on<E extends keyof ServerToClientEvents>(event: E, listener: ServerToClientEvents[E]): () => void {
    let set = this.eventListeners.get(event)
    if (!set) {
      set = new Set()
      this.eventListeners.set(event, set)
    }
    set.add(listener as (...args: unknown[]) => void)
    return () => set!.delete(listener as (...args: unknown[]) => void)
  }

  setConnected(next: boolean): void {
    if (this.connected === next) return
    this.connected = next
    for (const listener of [...this.connectionListeners]) listener(next)
  }

  push<E extends keyof ServerToClientEvents>(event: E, ...args: Parameters<ServerToClientEvents[E]>): void {
    for (const listener of [...(this.eventListeners.get(event) ?? [])]) {
      listener(...args)
    }
  }
}

function fakeDescriptor(entry: QueueEntry): PlaybackDescriptor {
  return {
    trackId: entry.trackId, albumId: entry.albumId, fileId: 'file-1', url: '/api/v1/stream/file-1',
    expiresAt: new Date(1_800_000_000_000 + 3600_000).toISOString(), profile: 'original', transcoded: false,
    mime: 'audio/flac', codec: 'flac', lossless: true, bitrate: null, sampleRate: 48_000, bitDepth: 16,
    durationMs: 180_000, bytes: null, normalization: null,
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 48_000, bitDepth: 16, channels: 2, bytes: null, versionId: null },
    transcodeReason: null, timing: null,
  }
}

describe('SessionClient visualizer telemetry', () => {
  it('refcounts watchVisualizer subscriptions and re-subscribes automatically on reconnect', () => {
    const transport = new VisualizerTestTransport()
    const client = new SessionClient({
      transport,
      device: { id: 'remote-1', name: 'Remote', kind: 'web' },
      now: () => 1_800_000_000_000,
    })
    client.start()

    const receivedA: Uint8Array[] = []
    const receivedB: Uint8Array[] = []

    // Watching while offline defers subscribeVisualizer until hello completes
    const unwatchA = client.watchVisualizer((frame) => receivedA.push(frame as Uint8Array))
    expect(transport.subscribeCalls).toEqual([])

    transport.setConnected(true)
    expect(transport.subscribeCalls).toEqual([true])

    // Second watcher does not emit a duplicate subscribe
    const unwatchB = client.watchVisualizer((frame) => receivedB.push(frame as Uint8Array))
    expect(transport.subscribeCalls).toEqual([true])

    // Incoming frames fan out to all watchers
    const f1 = makeFrame(1)
    transport.push('visualizer:frame', f1)
    expect(receivedA).toEqual([f1])
    expect(receivedB).toEqual([f1])

    // Reconnect re-subscribes while watchers are still attached
    transport.setConnected(false)
    transport.setConnected(true)
    expect(transport.subscribeCalls).toEqual([true, true])

    // Unwatching first does not unsubscribe; unwatching last emits false once
    unwatchA()
    expect(transport.subscribeCalls).toEqual([true, true])
    unwatchB()
    expect(transport.subscribeCalls).toEqual([true, true, false])
    // Double-unwatch is a no-op
    unwatchB()
    expect(transport.subscribeCalls).toEqual([true, true, false])

    client.dispose()
  })

  it('notifies onVisualizerDemand immediately and on transitions, and clears demand on disconnect', () => {
    const transport = new VisualizerTestTransport()
    transport.activeDeviceId = 'speaker-1'
    transport.helloVisualizerDemand = true
    const engine = new FakeEngine(() => 1_800_000_000_000)
    const client = new SessionClient({
      transport,
      device: { id: 'speaker-1', name: 'Speaker', kind: 'speaker' },
      player: { engine, resolvePlayback: async (entry) => fakeDescriptor(entry), baseUrl: 'http://localhost', normalization: 'off' },
      now: () => 1_800_000_000_000,
    })
    client.start()

    const transitions: boolean[] = []
    const stopListening = client.onVisualizerDemand((active) => transitions.push(active))
    expect(transitions).toEqual([false])
    expect(client.hasVisualizerDemand()).toBe(false)

    // Hello adopts visualizerDemand: true
    transport.setConnected(true)
    expect(client.hasVisualizerDemand()).toBe(true)
    expect(transitions).toEqual([false, true])

    // Duplicate demand push is ignored
    transport.push('visualizer:demand', { active: true })
    expect(transitions).toEqual([false, true])

    // Turning demand off notifies once
    transport.push('visualizer:demand', { active: false })
    expect(client.hasVisualizerDemand()).toBe(false)
    expect(transitions).toEqual([false, true, false])

    // Turning demand back on, then disconnecting clears demand
    transport.push('visualizer:demand', { active: true })
    expect(transitions).toEqual([false, true, false, true])
    transport.setConnected(false)
    expect(client.hasVisualizerDemand()).toBe(false)
    expect(transitions).toEqual([false, true, false, true, false])

    // Unsubscribing stops further notifications
    stopListening()
    transport.setConnected(true)
    expect(client.hasVisualizerDemand()).toBe(true)
    expect(transitions).toEqual([false, true, false, true, false])

    client.dispose()
  })

  it('gates sendVisualizerFrame on online + demand + active device and cleans up on dispose', () => {
    const transport = new VisualizerTestTransport()
    const engine = new FakeEngine(() => 1_800_000_000_000)
    const client = new SessionClient({
      transport,
      device: { id: 'speaker-1', name: 'Speaker', kind: 'speaker' },
      player: { engine, resolvePlayback: async (entry) => fakeDescriptor(entry), baseUrl: 'http://localhost', normalization: 'off' },
      now: () => 1_800_000_000_000,
    })
    client.start()

    const f1 = makeFrame(10)
    // Offline -> dropped
    client.sendVisualizerFrame(f1)
    expect(transport.sentFrames).toHaveLength(0)

    // Online but not active & no demand -> dropped
    transport.setConnected(true)
    client.sendVisualizerFrame(f1)
    expect(transport.sentFrames).toHaveLength(0)

    // Demand on, still not active -> dropped
    transport.push('visualizer:demand', { active: true })
    client.sendVisualizerFrame(f1)
    expect(transport.sentFrames).toHaveLength(0)

    // Reconnect as active device with demand -> sent!
    transport.activeDeviceId = 'speaker-1'
    transport.helloVisualizerDemand = true
    transport.setConnected(false)
    transport.setConnected(true)
    client.sendVisualizerFrame(f1)
    expect(transport.sentFrames).toEqual([f1])

    // Demand off while active -> dropped
    transport.push('visualizer:demand', { active: false })
    client.sendVisualizerFrame(makeFrame(11))
    expect(transport.sentFrames).toEqual([f1])

    // Dispose unsubscribes active watcher and clears demand
    client.watchVisualizer(() => {})
    expect(transport.subscribeCalls).toEqual([true])
    client.dispose()
    expect(transport.subscribeCalls).toEqual([true, false])
    expect(client.hasVisualizerDemand()).toBe(false)
  })
})
