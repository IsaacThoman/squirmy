import type { AddressInfo } from 'node:net'
import { FakeEngine, SessionClient } from '@squirmy/client-core'
import { createSocketTransport, type SquirmySocket } from '@squirmy/client-core/socket'
import {
  JamJoined, JamLink, TrackSonic, VISUALIZER_FRAME_BYTES, VISUALIZER_FRAME_MAGIC,
  type JamVisualizerClientToServerEvents, type JamVisualizerServerToClientEvents,
  type PlaybackDescriptor, type QueueEntry, type SessionCommand,
} from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { io as connect, type Socket } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { sonicAnalyses } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { startRealtime } from '../../realtime/index.js'
import { body } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createUser } from '../../test/factories.js'
import { createSession } from '../auth/service.js'
import { sessionsModule } from './index.js'
import { configureSessions } from './service.js'

vi.mock('../radio/suggest.js', () => ({ suggestAutoplay: async () => [] }))

async function eventually(check: () => void | Promise<void>, timeoutMs = 5000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    try {
      await check()
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function makeFrame(seed: number, serverTimeMs = 1_800_000_000_000): Uint8Array {
  const bytes = new Uint8Array(VISUALIZER_FRAME_BYTES)
  bytes[0] = VISUALIZER_FRAME_MAGIC
  bytes[1] = 0x03
  new DataView(bytes.buffer).setFloat64(2, serverTimeMs, true)
  for (let i = 10; i < VISUALIZER_FRAME_BYTES; i++) bytes[i] = (seed + i) & 0xff
  return bytes
}

function toBytes(raw: ArrayBuffer | Uint8Array): Uint8Array {
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw)
}

type JamVisualizerSocket = Socket<JamVisualizerServerToClientEvents, JamVisualizerClientToServerEvents>
type Listener = { userId: string; token: string }
type Device = { id: string; client: SessionClient; engine: FakeEngine; socket: SquirmySocket }

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * Re-emits a volatile telemetry frame across ticks until received so tests stay deterministic
 * when Engine.IO temporarily drops a volatile packet mid-flush.
 */
async function sendUntilReceived(
  sender: SessionClient,
  frame: Uint8Array,
  received: Uint8Array[],
): Promise<void> {
  await eventually(() => {
    if (!received.some((item) => sameBytes(item, frame))) sender.sendVisualizerFrame(frame)
    expect(received.some((item) => sameBytes(item, frame))).toBe(true)
  })
}

describe('live visualizer telemetry relay', () => {
  useTestDatabase()
  let app: FastifyInstance
  let url = ''
  let time = 0
  const now = () => time
  const devices: Device[] = []
  const guestSockets: JamVisualizerSocket[] = []
  let album: Awaited<ReturnType<typeof createAlbum>>
  let host: Listener

  beforeAll(async () => {
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    album = await createAlbum({ owned: true, tracks: [{ title: 'Alpha', durationMs: 180_000 }] })
  })
  beforeEach(async () => {
    time = 1_800_000_000_000
    configureSessions({ now, deviceGraceMs: 20_000, timers: null })
    const user = await createUser()
    host = { userId: user.id, token: (await createSession(db, { userId: user.id, clientKind: 'test' })).token }
  })
  afterEach(async () => {
    for (const sock of guestSockets.splice(0)) sock.disconnect()
    for (const device of devices.splice(0)) {
      device.client.dispose()
      device.socket.disconnect()
    }
    await sessionsModule.stop!()
  })
  afterAll(async () => {
    await app.close()
  })

  function descriptor(entry: QueueEntry): PlaybackDescriptor {
    return {
      trackId: entry.trackId, albumId: entry.albumId, fileId: newId(), url: `/api/v1/stream/${entry.trackId}`,
      expiresAt: new Date(time + 12 * 3600_000).toISOString(), profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac',
      lossless: true, bitrate: null, sampleRate: null, bitDepth: null, durationMs: 180_000, bytes: null, normalization: null,
      source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: null, bitDepth: null, channels: null, bytes: null, versionId: null },
      transcodeReason: null,
      timing: null,
    }
  }

  async function connectDevice(owner: Listener, id: string, canPlay = true): Promise<Device> {
    const socket: SquirmySocket = connect(url, {
      path: '/socket.io', transports: ['websocket'], reconnection: false, autoConnect: false, auth: { token: owner.token },
    })
    const engine = new FakeEngine(now)
    engine.durationMs = 180_000
    const client = new SessionClient({
      transport: createSocketTransport(socket),
      device: { id, name: id, kind: 'web' },
      ...(canPlay ? { player: { engine, resolvePlayback: async (entry) => descriptor(entry), baseUrl: url, normalization: 'off' as const } } : {}),
      now,
      reportIntervalMs: 3_600_000,
    })
    client.start()
    const created = { id, client, engine, socket }
    devices.push(created)
    socket.connect()
    await eventually(() => expect(client.getSnapshot().connection).toBe('online'))
    return created
  }

  function connectJamVisualizer(auth?: Record<string, unknown>, extraHeaders?: Record<string, string>): JamVisualizerSocket {
    const socket: JamVisualizerSocket = connect(`${url}/jam-visualizer`, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      autoConnect: false,
      ...(auth ? { auth } : {}),
      ...(extraHeaders ? { extraHeaders } : {}),
    })
    guestSockets.push(socket)
    socket.connect()
    return socket
  }

  const playAlbum = (): Extract<SessionCommand, { type: 'playTracks' }> => ({
    type: 'playTracks',
    tracks: album.tracks.map((track) => ({ trackId: track.recordingId, albumId: album.albumId, durationMs: 0 })),
    seed: 1,
    context: { type: 'album', id: album.albumId, title: album.title },
  })

  async function startJam(speaker: Device): Promise<{ guestToken: string; participantId: string; inviteToken: string }> {
    const started = await speaker.client.jam({ action: 'start' })
    expect(started.ok).toBe(true)
    const link = body(await app.inject({ url: '/api/v1/me/jam/link', headers: { authorization: `Bearer ${host.token}` } }), JamLink)
    const inviteToken = new URL(link.url).pathname.split('/').at(-1)!
    const joined = body(await app.inject({ method: 'POST', url: '/api/v1/jam/join', payload: { token: inviteToken, name: 'Alex' } }), JamJoined)
    return { guestToken: joined.guestToken, participantId: joined.participantId, inviteToken }
  }

  it('tracks 0->1->2->1->0 demand transitions without duplicate notifications', async () => {
    const player = await connectDevice(host, 'player-1')
    const remoteA = await connectDevice(host, 'remote-a', false)
    const remoteB = await connectDevice(host, 'remote-b', false)

    player.client.dispatch(playAlbum())
    await eventually(() => expect(player.client.getSnapshot().isActiveDevice).toBe(true))

    const rawDemandEvents: boolean[] = []
    player.socket.on('visualizer:demand', ({ active }) => rawDemandEvents.push(active))

    const demandHistory: boolean[] = []
    player.client.onVisualizerDemand((active) => demandHistory.push(active))
    expect(demandHistory).toEqual([false])

    // 0 -> 1
    const unwatchA = remoteA.client.watchVisualizer(() => {})
    await eventually(() => expect(player.client.hasVisualizerDemand()).toBe(true))
    expect(rawDemandEvents).toEqual([true])
    expect(demandHistory).toEqual([false, true])

    // 1 -> 2 (no duplicate demand event)
    const unwatchB = remoteB.client.watchVisualizer(() => {})
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(rawDemandEvents).toEqual([true])

    // 2 -> 1 (still demanded)
    unwatchA()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(player.client.hasVisualizerDemand()).toBe(true)
    expect(rawDemandEvents).toEqual([true])

    // 1 -> 0
    unwatchB()
    await eventually(() => expect(player.client.hasVisualizerDemand()).toBe(false))
    expect(rawDemandEvents).toEqual([true, false])
    expect(demandHistory).toEqual([false, true, false])
  })

  it('relays 48-byte binary frames only from the active device to subscribed sockets and drops malformed payloads', async () => {
    const active = await connectDevice(host, 'active-device')
    const subscribed = await connectDevice(host, 'subscribed-dev', false)
    const unsubscribed = await connectDevice(host, 'unsubscribed-dev', false)

    active.client.dispatch(playAlbum())
    await eventually(() => expect(active.client.getSnapshot().isActiveDevice).toBe(true))

    const activeEcho: Uint8Array[] = []
    const received: Uint8Array[] = []
    const unsubReceived: Uint8Array[] = []

    active.socket.on('visualizer:frame', (frame) => activeEcho.push(toBytes(frame)))
    unsubscribed.socket.on('visualizer:frame', (frame) => unsubReceived.push(toBytes(frame)))
    subscribed.client.watchVisualizer((frame) => received.push(toBytes(frame)))
    await eventually(() => expect(active.client.hasVisualizerDemand()).toBe(true))

    // Valid frame from active device reaches subscribed remote, never unsubscribed or sender
    const valid = makeFrame(7, time + 100)
    await sendUntilReceived(active.client, valid, received)
    expect(received.every((item) => sameBytes(item, valid))).toBe(true)
    expect(unsubReceived).toHaveLength(0)
    expect(activeEcho).toHaveLength(0)

    // Non-active sender is ignored
    const fromInactive = makeFrame(99, time + 200)
    unsubscribed.socket.emit('visualizer:frame', fromInactive)

    // Wrong byte length is ignored
    active.socket.emit('visualizer:frame', new Uint8Array([VISUALIZER_FRAME_MAGIC, 1, 2, 3]))

    // Wrong magic byte is ignored
    const badMagic = makeFrame(11, time + 300)
    badMagic[0] = 0x00
    active.socket.emit('visualizer:frame', badMagic)

    // Non-binary payload is ignored
    active.socket.emit('visualizer:frame', 'not-binary' as unknown as Uint8Array)

    // Send a second valid frame afterwards to prove the stream stayed healthy and none of the invalid ones arrived
    const secondValid = makeFrame(42, time + 400)
    await sendUntilReceived(active.client, secondValid, received)
    expect(received.every((item) => sameBytes(item, valid) || sameBytes(item, secondValid))).toBe(true)
    expect(unsubReceived).toHaveLength(0)
    expect(activeEcho).toHaveLength(0)
  })

  it('updates visualizer demand across active-device transfers, detach/attach, and reconnects', async () => {
    const devA = await connectDevice(host, 'device-alpha')
    const devB = await connectDevice(host, 'device-bravo')
    const remote = await connectDevice(host, 'remote-watcher', false)

    devA.client.dispatch(playAlbum())
    await eventually(() => expect(devA.client.getSnapshot().isActiveDevice).toBe(true))

    const frames: Uint8Array[] = []
    remote.client.watchVisualizer((frame) => frames.push(toBytes(frame)))
    await eventually(() => expect(devA.client.hasVisualizerDemand()).toBe(true))
    expect(devB.client.hasVisualizerDemand()).toBe(false)

    // Transfer active device from A to B
    remote.client.dispatch({ type: 'transfer', deviceId: 'device-bravo', play: true })
    await eventually(() => {
      expect(devA.client.hasVisualizerDemand()).toBe(false)
      expect(devB.client.hasVisualizerDemand()).toBe(true)
      expect(devB.client.getSnapshot().isActiveDevice).toBe(true)
    })

    // Frames from B now relay; frames from A are rejected
    devA.socket.emit('visualizer:frame', makeFrame(1, time + 10))
    const fromB = makeFrame(2, time + 20)
    await sendUntilReceived(devB.client, fromB, frames)
    expect(frames.every((item) => sameBytes(item, fromB))).toBe(true)

    // Detaching B leaves the shared session with no active output and clears demand on B
    const detached = await devB.client.detach()
    expect(detached).toEqual({ ok: true })
    await eventually(() => expect(devB.client.hasVisualizerDemand()).toBe(false))

    // Attaching B with bringQueue restores B as the shared active output and re-enables demand
    const attached = await devB.client.attach({ bringQueue: true })
    expect(attached).toEqual({ ok: true })
    await eventually(() => expect(devB.client.hasVisualizerDemand()).toBe(true))

    // Active device B reconnects within grace period and gets visualizerDemand: true in helloAck
    devB.socket.disconnect()
    await eventually(() => expect(devB.client.hasVisualizerDemand()).toBe(false))
    devB.socket.connect()
    await eventually(() => {
      expect(devB.client.getSnapshot().connection).toBe('online')
      expect(devB.client.hasVisualizerDemand()).toBe(true)
    })

    // Remote disconnecting drops demand back to false
    remote.socket.disconnect()
    await eventually(() => expect(devB.client.hasVisualizerDemand()).toBe(false))
  })

  it('authenticates /jam-visualizer strictly via guest jamToken, serves time:sync, relays frames, and disconnects removed guests', async () => {
    const speaker = await connectDevice(host, 'jam-speaker')
    speaker.client.dispatch(playAlbum())
    await eventually(() => expect(speaker.client.getSnapshot().isActiveDevice).toBe(true))

    const { guestToken, participantId } = await startJam(speaker)

    // Reject missing auth, account bearer token, cookie auth, and bogus jamToken
    const rejectCases: [Record<string, unknown> | undefined, Record<string, string> | undefined][] = [
      [undefined, undefined],
      [{ token: host.token }, undefined],
      [{ jamToken: host.token }, undefined],
      [undefined, { cookie: `squirmy_session=${host.token}` }],
      [{ jamToken: 'invalid.token.sig' }, undefined],
    ]
    for (const [auth, extraHeaders] of rejectCases) {
      const bad = connectJamVisualizer(auth, extraHeaders)
      const err = await new Promise<Error>((resolve) => bad.once('connect_error', resolve))
      expect(err.message).toBe('unauthorized')
      bad.disconnect()
    }

    // Valid guest connects
    const guestSock = connectJamVisualizer({ jamToken: guestToken })
    await new Promise<void>((resolve, reject) => {
      guestSock.once('connect', () => resolve())
      guestSock.once('connect_error', reject)
    })

    // time:sync works on /jam-visualizer
    const syncReply = await new Promise<{ clientTime: number; serverTime: number }>((resolve) => {
      guestSock.emit('time:sync', 12345, resolve)
    })
    expect(syncReply.clientTime).toBe(12345)
    expect(typeof syncReply.serverTime).toBe('number')
    expect(syncReply.serverTime).toBeGreaterThan(0)

    // Subscribing drives demand on the host's active speaker and relays frames
    const received: Uint8Array[] = []
    guestSock.on('visualizer:frame', (frame) => received.push(toBytes(frame)))
    guestSock.emit('visualizer:subscribe')
    await eventually(() => expect(speaker.client.hasVisualizerDemand()).toBe(true))

    const frame = makeFrame(55, time + 50)
    await sendUntilReceived(speaker.client, frame, received)
    expect(received.every((item) => sameBytes(item, frame))).toBe(true)

    // Removing the guest immediately disconnects its /jam-visualizer socket and clears demand
    const disconnected = new Promise<void>((resolve) => guestSock.once('disconnect', () => resolve()))
    const removed = await speaker.client.jam({ action: 'remove', userId: participantId })
    expect(removed.ok).toBe(true)
    await disconnected
    await eventually(() => expect(speaker.client.hasVisualizerDemand()).toBe(false))

    // Removed guest cannot reconnect
    const retry = connectJamVisualizer({ jamToken: guestToken })
    const retryErr = await new Promise<Error>((resolve) => retry.once('connect_error', resolve))
    expect(retryErr.message).toBe('unauthorized')
  })

  it('disconnects all /jam-visualizer guests when the host ends the jam', async () => {
    const speaker = await connectDevice(host, 'jam-end-speaker')
    speaker.client.dispatch(playAlbum())
    await eventually(() => expect(speaker.client.getSnapshot().isActiveDevice).toBe(true))

    const { guestToken } = await startJam(speaker)
    const guestSock = connectJamVisualizer({ jamToken: guestToken })
    await new Promise<void>((resolve, reject) => {
      guestSock.once('connect', () => resolve())
      guestSock.once('connect_error', reject)
    })
    guestSock.emit('visualizer:subscribe')
    await eventually(() => expect(speaker.client.hasVisualizerDemand()).toBe(true))

    const disconnected = new Promise<void>((resolve) => guestSock.once('disconnect', () => resolve()))
    const ended = await speaker.client.jam({ action: 'end' })
    expect(ended.ok).toBe(true)
    await disconnected
    await eventually(() => expect(speaker.client.hasVisualizerDemand()).toBe(false))
  })

  it('exposes GET /api/v1/jam/tracks/:id/sonic for authenticated Listen Together guests', async () => {
    const speaker = await connectDevice(host, 'jam-sonic-speaker')
    const { guestToken } = await startJam(speaker)

    const track = album.tracks[0]!
    await db.insert(sonicAnalyses).values({
      fileId: track.fileId!,
      audioHash: 'test-hash-visualizer',
      version: 1,
      bpm: 124.5,
      bpmConfidence: 0.92,
      beatOffsetMs: 180,
      key: 9,
      mode: 'minor',
      keyStrength: 0.88,
      energy: 0.78,
      danceability: 0.81,
      introEndMs: 8_000,
      outroStartMs: 165_000,
      audibleStartMs: 0,
      audibleEndMs: 180_000,
    }).onConflictDoNothing()

    const res = await app.inject({
      url: `/api/v1/jam/tracks/${track.recordingId}/sonic`,
      headers: { 'x-jam-token': guestToken },
    })
    const sonic = body(res, TrackSonic)
    expect(sonic.analyzed).toBe(true)
    expect(sonic.bpm).toBe(124.5)
    expect(sonic.key).toBe('A minor')
    expect(sonic.camelot).toBe('8A')
    expect(sonic.energy).toBeCloseTo(0.78, 2)
    expect(sonic.danceability).toBeCloseTo(0.81, 2)
    expect(sonic.files).toHaveLength(1)
    expect(sonic.files[0]?.beatOffsetMs).toBe(180)

    const unknown = await app.inject({
      url: `/api/v1/jam/tracks/${newId()}/sonic`,
      headers: { 'x-jam-token': guestToken },
    })
    expect(unknown.statusCode).toBe(404)

    const unauth = await app.inject({
      url: `/api/v1/jam/tracks/${track.recordingId}/sonic`,
    })
    expect(unauth.statusCode).toBe(401)
  })
})
