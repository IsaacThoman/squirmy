import type { AddressInfo } from 'node:net'
import { ApiError, FakeEngine, positionAt, SessionClient, type SessionPlayer } from '@squirmy/client-core'
import { createSocketTransport, publishVisualizer, subscribeVisualizer, subscribeVisualizerSync, type SquirmySocket, type VisualizerSample } from '@squirmy/client-core/socket'
import { HEARTBEAT_TIMEOUT_MS, type PlaybackDescriptor, type QueueEntry, type SessionCommand } from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { newId } from '../../lib/ids.js'
import { startRealtime } from '../../realtime/index.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createUser } from '../../test/factories.js'
import { createSession } from '../auth/service.js'
import { sessionsModule } from './index.js'
import { configureSessions, getSnapshot, type SessionTimers } from './service.js'

/**
 * End to end: real `SessionClient`s from client-core, each with a `FakeEngine`, talking
 * to the real server over socket.io. The server's session clock, the clients' clocks and
 * the engines' clocks are one fake clock that moves only when a test advances it.
 */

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

type Device = { id: string; client: SessionClient; engine: FakeEngine; socket: SquirmySocket }

describe('sessions end to end', () => {
  useTestDatabase()
  let app: FastifyInstance
  let url = ''
  let token = ''
  let userId = ''
  let time = 0
  const now = () => time
  const devices: Device[] = []
  let album: Awaited<ReturnType<typeof createAlbum>>

  beforeAll(async () => {
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    album = await createAlbum({ owned: true, tracks: [{ title: 'One', durationMs: 200_000 }, { title: 'Two', durationMs: 200_000 }, { title: 'Three', durationMs: 200_000 }] })
  })
  beforeEach(async () => {
    time = 1_800_000_000_000
    configureSessions({ now, deviceGraceMs: 20_000, timers: null })
    const user = await createUser()
    userId = user.id
    token = (await createSession(db, { userId, clientKind: 'test' })).token
  })
  afterEach(async () => {
    for (const device of devices.splice(0)) {
      device.client.dispose()
      device.socket.disconnect()
    }
    await sessionsModule.stop!()
    configureSessions({ timers: null })
  })
  afterAll(async () => {
    await app.close()
  })

  function descriptor(entry: QueueEntry): PlaybackDescriptor {
    return {
      trackId: entry.trackId,
      albumId: entry.albumId,
      fileId: newId(),
      url: `/api/v1/stream/${entry.trackId}`,
      expiresAt: new Date(time + 12 * 3600_000).toISOString(),
      profile: 'original',
      transcoded: false,
      mime: 'audio/flac',
      codec: 'flac',
      lossless: true,
      bitrate: null,
      sampleRate: null,
      bitDepth: null,
      durationMs: 200_000,
      bytes: null,
      normalization: null,
      source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: null, bitDepth: null, channels: null, bytes: null, versionId: null },
      transcodeReason: null,
      timing: null,
    }
  }

  async function device(id: string, player?: Pick<SessionPlayer, 'resolvePlayback' | 'onLoadError'>): Promise<Device> {
    const socket: SquirmySocket = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, autoConnect: false, auth: { token } })
    const engine = new FakeEngine(now)
    engine.durationMs = 200_000
    const client = new SessionClient({
      transport: createSocketTransport(socket),
      device: { id, name: id, kind: 'web' },
      player: { engine, resolvePlayback: async (entry) => descriptor(entry), baseUrl: url, normalization: 'off', ...player },
      now,
      reportIntervalMs: 3_600_000,
    })
    client.start()
    const created = { id, client, engine, socket }
    devices.push(created)
    await online(created)
    return created
  }

  async function online(target: Device): Promise<void> {
    target.socket.connect()
    await eventually(() => expect(target.client.getSnapshot().connection).toBe('online'))
  }

  async function offline(target: Device): Promise<void> {
    target.socket.disconnect()
    await eventually(() => expect(target.client.getSnapshot().connection).toBe('offline'))
  }

  const playAlbum = (): Extract<SessionCommand, { type: 'playTracks' }> => ({
    type: 'playTracks',
    tracks: album.tracks.map((track) => ({ trackId: track.recordingId, albumId: album.albumId, durationMs: 0 })),
    seed: 1,
    context: { type: 'album', id: album.albumId, title: album.title },
  })
  const current = (target: Device) => target.client.getSnapshot().session.current
  const engineState = (target: Device) => target.engine.getStatus()

  /** Waits until the server and every client in the shared session agree on its state and queue. */
  async function settled(): Promise<void> {
    await eventually(async () => {
      const { state, queue } = await getSnapshot(userId)
      for (const target of devices) {
        if (target.client.getSnapshot().connection !== 'online' || target.client.getSnapshot().detached) continue
        expect(target.client.getSnapshot().session).toEqual(state)
        expect(target.client.getSnapshot().queue).toEqual(queue)
      }
    })
  }

  it('routes only the playing device’s visualizer frames and follows demand across transfers and reconnects', async () => {
    const a = await device('visualizer-source')
    const b = await device('visualizer-other')
    const tv = await device('visualizer-screen')
    const taps = new Map<string, (sample: VisualizerSample) => void>()
    const sources = [a, b].map(({ socket, id }) => publishVisualizer(socket, send => {
      taps.set(id, send)
      return () => { taps.delete(id) }
    }))
    a.client.dispatch(playAlbum())
    await settled()
    expect(taps.size).toBe(0)
    const samples: VisualizerSample[] = []
    const unwatch = subscribeVisualizer(tv.socket, sample => { if (sample) samples.push(sample) })
    const extraView = subscribeVisualizer(tv.socket, () => {})
    const active = (id?: string) => eventually(() => expect([...taps.keys()]).toEqual(id ? [id] : []))
    await active(a.id)
    extraView()
    b.socket.emit('visualizer:frame', new Uint8Array(48).fill(255))
    a.socket.emit('visualizer:frame', new Uint8Array(4))
    // Flush the malformed packet before sending a disposable frame.
    await new Promise<void>(resolve => a.socket.emit('time:sync', now(), () => resolve()))
    taps.get(a.id)!({ bands: [0.5], onset: 1 })
    await eventually(() => expect(samples).toHaveLength(1))
    expect(samples[0]!.bands[0]).toBeCloseTo(0.5)
    expect(samples[0]!.onset).toBe(1)
    const old = taps.get(a.id)!
    a.client.dispatch({ type: 'next' })
    await settled()
    await eventually(() => {
      expect(taps.get(a.id)).toBeDefined()
      expect(taps.get(a.id)).not.toBe(old)
    })
    // Even a delayed frame from the right device belongs to the wrong song.
    const received: number[] = []
    tv.socket.on('visualizer:frame', packet => {
      const first = new Uint8Array(packet)[0]
      if (first) received.push(first)
    })
    old({ bands: [1] })
    await new Promise<void>(resolve => a.socket.emit('time:sync', now(), () => resolve()))
    taps.get(a.id)!({ bands: [0.25] })
    await eventually(() => expect(received).toEqual([64]))
    b.client.dispatch({ type: 'transfer', deviceId: b.id })
    await active(b.id)
    b.client.dispatch({ type: 'pause' })
    await active()
    b.client.dispatch({ type: 'play' })
    await active(b.id)
    await offline(tv)
    await active()
    await online(tv)
    await active(b.id)
    expect(await tv.client.detach()).toEqual({ ok: true })
    await active()
    expect(await tv.client.attach()).toEqual({ ok: true })
    await active(b.id)
    unwatch()
    await active()
    sources.forEach(stop => stop())
  })

  it('requests sync-only demand for timeline viewers and relays precision playhead beacons', async () => {
    const a = await device('timeline-source')
    const tv = await device('timeline-screen')
    let framesRunning = false
    let sendBeacon: ((sync: { entryId: string; positionMs: number; at: number; rate: number }) => void) | null = null
    const stopSource = publishVisualizer(a.socket, {
      sync: (send, entryId) => {
        sendBeacon = sync => send({ ...sync, entryId })
        return () => { sendBeacon = null }
      },
      frames: () => {
        framesRunning = true
        return () => { framesRunning = false }
      },
    })
    a.client.dispatch(playAlbum())
    await settled()

    const received: unknown[] = []
    const unwatch = subscribeVisualizerSync(tv.socket, sync => { if (sync) received.push(sync) })
    await eventually(() => expect(sendBeacon).not.toBeNull())
    expect(framesRunning).toBe(false)

    const currentEntry = a.client.getSnapshot().session.current!.id
    sendBeacon!({ entryId: currentEntry, positionMs: 4321, at: Date.now(), rate: 1 })
    await eventually(() => expect(received).toHaveLength(1))
    expect(received[0]).toMatchObject({ entryId: currentEntry, positionMs: 4321, rate: 1 })

    // A second late-joining timeline viewer receives the last cached sync beacon immediately.
    const late = await device('timeline-late')
    const lateReceived: unknown[] = []
    const unwatchLate = subscribeVisualizerSync(late.socket, sync => { if (sync) lateReceived.push(sync) })
    await eventually(() => expect(lateReceived).toHaveLength(1))
    expect(lateReceived[0]).toMatchObject({ entryId: currentEntry, positionMs: 4321, rate: 1 })

    unwatch()
    unwatchLate()
    await eventually(() => expect(sendBeacon).toBeNull())
    stopSource()
  })

  it('changes speed from a remote and keeps the position through transfer', async () => {
    const a = await device('device-rate-local')
    const b = await device('device-rate-remote')
    a.client.dispatch(playAlbum())
    await settled()
    await eventually(() => expect(engineState(a).state).toBe('playing'))

    time += 4000
    expect(b.client.getSnapshot().canSetRate).toBe(true)
    b.client.dispatch({ type: 'setRate', rate: 2 })
    await settled()
    expect((await getSnapshot(userId)).state).toMatchObject({ rate: 2, positionMs: 4000, anchorAt: time })
    time += 3000
    expect(engineState(a).positionMs).toBe(10_000)

    b.client.dispatch({ type: 'transfer', deviceId: b.id })
    await settled()
    await eventually(() => expect(engineState(b)).toMatchObject({ state: 'playing', positionMs: 10_000 }))
    time += 4000
    expect(engineState(b).positionMs).toBe(18_000)
  })

  it('reports a refused paused load and retries it when a new handoff selects the same receiver', async () => {
    const a = await device('handoff-local')
    let refused = true
    const b = await device('handoff-receiver', {
      resolvePlayback: async (entry) => {
        if (refused) throw new ApiError(404, 'not_found', 'Stream unavailable')
        return descriptor(entry)
      },
      onLoadError: (entry) => {
        // Browser and mobile players can try to skip a track whose stream was refused.
        if (entry.id === current(a)?.id) b.client.dispatch({ type: 'next' })
      },
    })
    a.client.dispatch(playAlbum())
    await settled()
    a.client.dispatch({ type: 'pause' })
    await settled()
    await eventually(() => expect(engineState(a).state).toBe('paused'))
    const entryId = current(a)!.id

    expect(await a.socket.emitWithAck('session:handoff', { deviceId: b.id, deadlineAt: now() + 14_000 })).toEqual({ ok: false, error: 'receiver_failed' })
    await settled()
    expect(a.client.getSnapshot()).toMatchObject({ isActiveDevice: true, session: { current: { id: entryId }, playing: false } })
    expect(engineState(b).state).toBe('idle')

    refused = false
    time += 1000
    expect(await a.socket.emitWithAck('session:handoff', { deviceId: b.id, deadlineAt: now() + 14_000 })).toMatchObject({ ok: true })
    await settled()
    expect(b.client.getSnapshot().isActiveDevice).toBe(true)
    expect(engineState(b)).toMatchObject({ state: 'paused', positionMs: 0 })
  })

  it.each(['reject', 'timeout', 'disconnect'] as const)('keeps the real session client’s engine and clock running during %s', async (failure) => {
    const source = await device('handoff-local')
    const receiver = await device('handoff-receiver')
    const controller = await device('handoff-controller')
    source.client.dispatch(playAlbum())
    await settled()
    await eventually(() => expect(engineState(source).state).toBe('playing'))
    receiver.engine.holdLoads = true
    const sourceCalls = source.engine.calls.length
    time += 2000

    const duration = failure === 'timeout' ? 800 : 12_000
    const pending = source.socket.emitWithAck('session:handoff', { deviceId: receiver.id, deadlineAt: now() + duration })
    await eventually(() => expect(engineState(receiver).state).toBe('loading'))
    expect(receiver.engine.calls).toContainEqual(['load', expect.objectContaining({ gain: 0 })])
    expect(engineState(source)).toMatchObject({ state: 'playing', positionMs: 2000 })
    const before = await getSnapshot(userId)
    expect(before.state).toMatchObject({ activeDeviceId: source.id, playing: true, stalled: false })

    // A controller reconnecting during preparation sees the source. Its volume command
    // still reaches the session and the clock advances while the receiver is silent.
    await offline(controller)
    await online(controller)
    expect(controller.client.getSnapshot().session.activeDeviceId).toBe(source.id)
    expect(await controller.socket.emitWithAck('session:command', {
      commandId: 'volume-during-preparation', command: { type: 'setVolume', deviceId: source.id, value: 0.5 },
    })).toMatchObject({ ok: true })
    time += 3000
    expect(positionAt((await getSnapshot(userId)).state, now())).toBe(5000)
    if (failure === 'reject') receiver.engine.fail('Test receiver refused playback')
    if (failure === 'disconnect') await offline(receiver)
    expect(await pending).toMatchObject({ ok: false, error: failure === 'reject' ? 'receiver_failed' : failure === 'timeout' ? 'receiver_timeout' : 'receiver_disconnected' })
    expect(engineState(source)).toMatchObject({ state: 'playing', positionMs: 5000 })
    expect(source.engine.calls.slice(sourceCalls).map(([method]) => method)).not.toContain('stop')
    expect(source.engine.calls.slice(sourceCalls).map(([method]) => method)).not.toContain('pause')
    expect((await getSnapshot(userId)).state).toMatchObject({ activeDeviceId: source.id, playing: true, stalled: false, volumes: { [source.id]: 0.5 } })
  })

  it('plays an album on one device while another follows and controls it', async () => {
    const a = await device('device-a-e2e1')
    const b = await device('device-b-e2e1')
    a.engine.holdLoads = true
    a.client.dispatch(playAlbum())
    await settled()
    const first = current(a)!
    expect(first).toMatchObject({ trackId: album.tracks[0]!.recordingId, durationMs: 200_000 })
    expect(b.client.getSnapshot()).toMatchObject({ isActiveDevice: false, session: { activeDeviceId: 'device-a-e2e1', playing: true } })
    // Device lists reach the user's sockets separately from session updates, so `settled` does not cover them.
    await eventually(() => expect(b.client.getSnapshot().devices.find((item) => item.isActive)?.id).toBe('device-a-e2e1'))
    // The follower gets the buffering and playing reports on its own socket. Advance the
    // shared clock only after it has seen both, even when the engine loads immediately.
    await eventually(() => expect(b.client.getSnapshot().session.stalled).toBe(true))
    a.engine.holdLoads = false
    a.engine.ready()
    await eventually(() => expect(b.client.getSnapshot().session.stalled).toBe(false))
    await eventually(() => expect(engineState(a)).toEqual({ entryId: first.id, state: 'playing', positionMs: 0 }))
    expect(engineState(b).state).toBe('idle')

    time += 30_000
    expect(a.client.getPositionMs()).toBe(30_000)
    expect(b.client.getPositionMs()).toBe(30_000)

    b.client.dispatch({ type: 'pause' })
    await settled()
    await eventually(() => expect(engineState(a)).toMatchObject({ state: 'paused', positionMs: 30_000 }))

    b.client.dispatch({ type: 'seek', positionMs: 90_000 })
    await settled()
    await eventually(() => expect(engineState(a)).toMatchObject({ state: 'paused', positionMs: 90_000 }))

    b.client.dispatch({ type: 'play' })
    await settled()
    await eventually(() => expect(engineState(a).state).toBe('playing'))
    time += 10_000
    expect(b.client.getPositionMs()).toBe(100_000)

    // A reaches the end on its own and moves to the preloaded entry without a new load.
    await eventually(() => expect(a.engine.preloaded).not.toBeNull())
    const second = a.engine.preloaded!.entryId
    const loads = a.engine.calls.filter(([method]) => method === 'load').length
    a.engine.finish()
    expect(engineState(a)).toMatchObject({ entryId: second, state: 'playing' })
    await settled()
    expect(current(b)!.id).toBe(second)
    expect(b.client.getPositionMs()).toBe(0)
    expect(a.engine.calls.filter(([method]) => method === 'load')).toHaveLength(loads)

    time += 15_000
    b.client.dispatch({ type: 'transfer', deviceId: 'device-b-e2e1' })
    await settled()
    await eventually(() => expect(engineState(a)).toEqual({ entryId: null, state: 'idle', positionMs: 0 }))
    await eventually(() => expect(engineState(b)).toEqual({ entryId: second, state: 'playing', positionMs: 15_000 }))
    expect(b.client.getSnapshot().isActiveDevice).toBe(true)
    await eventually(() => expect(a.client.getSnapshot().devices.find((item) => item.isActive)?.id).toBe('device-b-e2e1'))
  })

  it('starts selections on their sending device and leaves remote playback alone on an unsolicited Play', async () => {
    const speaker = await device('carplay-speaker')
    const phone = await device('carplay-phone')
    speaker.client.dispatch(playAlbum())
    await settled()
    const earlier = current(speaker)!

    const resume = await phone.socket.emitWithAck('session:command', {
      commandId: newId(), command: { type: 'play', playHere: true },
    })
    expect(resume.ok).toBe(true)
    expect((await getSnapshot(userId)).state).toMatchObject({ activeDeviceId: speaker.id, playing: true, current: earlier })
    expect(engineState(phone).state).toBe('idle')

    phone.client.dispatch({ ...playAlbum(), startIndex: 1, playHere: true })
    await settled()
    expect((await getSnapshot(userId)).state).toMatchObject({
      activeDeviceId: phone.id, playing: true, current: { trackId: album.tracks[1]!.recordingId },
    })
    await eventually(() => expect(engineState(phone).state).toBe('playing'))
    expect(engineState(speaker).state).toBe('idle')

    const third = phone.client.getSnapshot().queue.queue[0]!
    speaker.client.dispatch({ type: 'playQueueEntry', entryId: third.id, playHere: true })
    await settled()
    expect((await getSnapshot(userId)).state).toMatchObject({ activeDeviceId: speaker.id, playing: true, current: { id: third.id } })

    speaker.client.dispatch({ type: 'pause' })
    await settled()
    phone.client.dispatch({ type: 'play', playHere: true })
    await settled()
    expect((await getSnapshot(userId)).state).toMatchObject({ activeDeviceId: phone.id, playing: true, current: { id: third.id } })
  })

  it.each(['seek', 'pause'] as const)('preserves a remote %s after an already playing phone receives Play offline', async (action) => {
    const phone = await device('phone-offline-play')
    const web = await device('web-offline-play')
    phone.client.dispatch(playAlbum())
    await settled()
    await eventually(() => expect(engineState(phone).state).toBe('playing'))
    time += 4_000
    await offline(phone)
    await eventually(() => expect(web.client.getSnapshot().session.stalled).toBe(true))

    // A headset can send Play again while audio continues on the phone.
    time += 500
    phone.client.dispatch({ type: 'play' })
    web.client.dispatch(action === 'seek' ? { type: 'seek', positionMs: 23_000 } : { type: 'pause' })
    await eventually(async () => expect((await getSnapshot(userId)).state).toMatchObject(
      action === 'seek' ? { positionMs: 23_000 } : { playing: false },
    ))
    time += 1_500
    expect(engineState(phone)).toMatchObject({ state: 'playing', positionMs: 6_000 })
    await online(phone)
    await eventually(() => expect(phone.client.hasUnackedCommands()).toBe(false))
    await settled()

    const state = (await getSnapshot(userId)).state
    expect(state.playing).toBe(action === 'seek')
    expect(positionAt(state, time)).toBe(action === 'seek' ? 23_000 : 4_000)
    expect(engineState(phone)).toMatchObject({ state: action === 'seek' ? 'playing' : 'paused', positionMs: positionAt(state, time) })
  })

  it('lets a device advance while offline and applies its commands when it returns', async () => {
    const a = await device('device-a-e2e2')
    const b = await device('device-b-e2e2')
    a.client.dispatch(playAlbum())
    await settled()
    const first = current(a)!
    await eventually(() => expect(a.engine.preloaded).not.toBeNull())
    const second = a.engine.preloaded!.entryId

    await offline(a)
    time += 200_000
    a.engine.finish()
    expect(current(a)!.id).toBe(second)
    expect(engineState(a)).toMatchObject({ entryId: second, state: 'playing' })
    time += 5_000
    a.client.dispatch({ type: 'setRepeat', value: 'all' })
    expect(current(b)!.id).toBe(first.id)

    await online(a)
    await settled()
    expect(current(b)!.id).toBe(second)
    expect(b.client.getSnapshot().session).toMatchObject({ activeDeviceId: 'device-a-e2e2', playing: true, repeat: 'all' })
    expect(engineState(a)).toMatchObject({ entryId: second, state: 'playing' })
  })

  it('stops a returning device when another one took over while it was gone', async () => {
    const a = await device('device-a-e2e3')
    const b = await device('device-b-e2e3')
    const session = () => b.client.getSnapshot().session
    a.engine.holdLoads = true
    a.client.dispatch(playAlbum())
    // The loading report stalls the server clock. Wait for the playing report to restart it.
    await eventually(() => expect(session()).toMatchObject({ activeDeviceId: a.id, playing: true, stalled: true }))
    a.engine.holdLoads = false
    a.engine.ready()
    await eventually(() => expect(session()).toMatchObject({ activeDeviceId: a.id, playing: true, stalled: false }))
    time += 20_000

    await offline(a)
    await eventually(() => expect(session()).toMatchObject({ activeDeviceId: a.id, stalled: true, positionMs: 20_000 }))
    b.client.dispatch({ type: 'transfer', deviceId: 'device-b-e2e3', play: true })
    await settled()
    await eventually(() => expect(engineState(b)).toMatchObject({ state: 'playing', positionMs: 20_000 }))
    time += 5_000
    a.client.dispatch({ type: 'next' })
    a.client.dispatch({ type: 'setShuffle', value: false, seed: 1 })
    a.client.dispatch({ type: 'setRepeat', value: 'one' })
    expect(engineState(a).state).toBe('playing')

    await online(a)
    await settled()
    expect(engineState(a).state).toBe('idle')
    expect(a.client.getSnapshot().isActiveDevice).toBe(false)
    // The playback command was dropped; the setting went through.
    expect(b.client.getSnapshot().session).toMatchObject({ activeDeviceId: 'device-b-e2e3', playing: true, repeat: 'one', positionMs: 20_000 })
    expect(b.client.getPositionMs()).toBe(25_000)
    expect(engineState(b)).toMatchObject({ state: 'playing', positionMs: 25_000 })
  })

  it('drops a device from the list as soon as its socket closes, long before the heartbeat would', async () => {
    const a = await device('device-a-e2e6')
    const b = await device('device-b-e2e6')
    await eventually(() => expect(a.client.getSnapshot().devices.map((item) => item.id).sort()).toEqual(['device-a-e2e6', 'device-b-e2e6']))
    const closed = performance.now()
    b.socket.disconnect()
    await eventually(() => expect(a.client.getSnapshot().devices.map((item) => item.id)).toEqual(['device-a-e2e6']), 1000)
    // The real heartbeat would take at least its timeout to notice.
    expect(performance.now() - closed).toBeLessThan(HEARTBEAT_TIMEOUT_MS / 10)
  })

  it('pauses after the grace period, and the device reclaims the session when it returns still playing', async () => {
    configureSessions({ deviceGraceMs: 100 })
    const a = await device('device-a-e2e4')
    const b = await device('device-b-e2e4')
    a.client.dispatch(playAlbum())
    await settled()
    time += 30_000

    await offline(a)
    await eventually(() => expect(b.client.getSnapshot().session).toMatchObject({ activeDeviceId: null, playing: false, positionMs: 30_000 }))
    time += 12_000
    expect(engineState(a)).toMatchObject({ state: 'playing', positionMs: 42_000 })

    await online(a)
    await settled()
    expect(b.client.getSnapshot().session).toMatchObject({ activeDeviceId: 'device-a-e2e4', playing: true, positionMs: 42_000 })
    expect(engineState(a)).toMatchObject({ state: 'playing', positionMs: 42_000 })
  })

  it('hands playback and signal path to a new tab that plays within the closed tab’s grace period', async () => {
    const pending = new Map<number, { callback: () => void; ms: number }>()
    const cleared: number[] = []
    let handles = 0
    const timers: SessionTimers = {
      set: (callback, ms) => {
        const handle = ++handles
        pending.set(handle, { callback, ms })
        return handle
      },
      clear: (handle) => {
        cleared.push(handle as number)
        pending.delete(handle as number)
      },
    }
    configureSessions({ deviceGraceMs: 250, timers })
    const first = await device('tab-grace-1')
    first.client.dispatch(playAlbum())
    await settled()
    await eventually(() => expect(first.client.getSnapshot().signal?.deviceId).toBe('tab-grace-1'))

    // Close the first tab; its grace timer is still running.
    await offline(first)
    first.client.dispose()
    await eventually(() => expect(pending.size).toBe(1))
    const [graceHandle, graceTimer] = [...pending][0]!
    expect(graceTimer.ms).toBe(250)

    const second = await device('tab-grace-2')
    await eventually(() => expect(second.client.getSnapshot().away?.id).toBe('tab-grace-1'))
    // Queue edits during grace do not steal playback from the away device.
    second.client.dispatch({ type: 'setRepeat', value: 'all' })
    await settled()
    expect(second.client.getSnapshot().session.activeDeviceId).toBe('tab-grace-1')
    expect(pending.has(graceHandle)).toBe(true)

    // Starting playback on the new tab takes over immediately, loads audio, and reports its signal path.
    second.client.dispatch({ ...playAlbum(), startIndex: 1 })
    await settled()
    await eventually(() => expect(engineState(second).state).toBe('playing'))
    await eventually(() => expect(second.client.getSnapshot().signal).toMatchObject({
      deviceId: 'tab-grace-2',
      entryId: current(second)!.id,
      delivery: { codec: 'flac', lossless: true },
    }))

    // The first tab's grace timer was cancelled and never pauses the new tab.
    expect(cleared).toContain(graceHandle)
    expect(pending.size).toBe(0)
    expect(second.client.getSnapshot()).toMatchObject({
      isActiveDevice: true,
      away: null,
      session: { activeDeviceId: 'tab-grace-2', playing: true, stalled: false },
    })
  })

  it('detaches a playing device without a gap, plays on its own, and brings its queue back', async () => {
    const elsewhere = await createAlbum({ owned: true, tracks: [{ title: 'Elsewhere', durationMs: 200_000 }] })
    const a = await device('device-a-e2e5')
    const b = await device('device-b-e2e5')
    expect(a.client.getSnapshot()).toMatchObject({ detached: false, canDetach: true })
    a.client.dispatch(playAlbum())
    await settled()
    const first = current(a)!
    await eventually(() => expect(engineState(a)).toMatchObject({ entryId: first.id, state: 'playing' }))
    const loads = () => a.engine.calls.filter(([method]) => method === 'load').length
    const loaded = loads()
    time += 30_000

    expect(await a.client.detach()).toEqual({ ok: true })
    expect(a.client.getSnapshot()).toMatchObject({ detached: true, isActiveDevice: true, session: { current: { id: first.id }, playing: true } })
    expect(engineState(a)).toMatchObject({ entryId: first.id, state: 'playing', positionMs: 30_000 })
    expect(loads()).toBe(loaded)
    await settled()
    expect(b.client.getSnapshot().session).toMatchObject({ activeDeviceId: null, playing: false, positionMs: 30_000 })
    await eventually(() => expect(b.client.getSnapshot().devices.find((item) => item.id === 'device-a-e2e5')).toMatchObject({ canPlay: false, detached: { playing: true } }))

    // The two sessions go their own ways.
    b.client.dispatch({
      type: 'playTracks',
      tracks: elsewhere.tracks.map((track) => ({ trackId: track.recordingId, albumId: elsewhere.albumId, durationMs: 0 })),
      seed: 2,
    })
    await settled()
    await eventually(() => expect(engineState(b)).toMatchObject({ state: 'playing' }))
    a.client.dispatch({ type: 'next' })
    await eventually(() => expect(current(a)!.trackId).toBe(album.tracks[1]!.recordingId))
    expect(current(b)!.trackId).toBe(elsewhere.tracks[0]!.recordingId)
    expect(engineState(a)).toMatchObject({ state: 'playing' })
    expect(engineState(b)).toMatchObject({ state: 'playing' })

    // The server remembers: a reconnect lands back in the device's own session.
    await offline(a)
    await online(a)
    expect(a.client.getSnapshot()).toMatchObject({ detached: true, session: { current: { trackId: album.tracks[1]!.recordingId } } })
    expect(engineState(a)).toMatchObject({ state: 'playing' })

    time += 10_000
    expect(await a.client.attach({ bringQueue: true })).toEqual({ ok: true })
    expect(a.client.getSnapshot()).toMatchObject({ detached: false, isActiveDevice: true })
    await settled()
    expect(current(b)!.trackId).toBe(album.tracks[1]!.recordingId)
    expect(b.client.getSnapshot().session).toMatchObject({ activeDeviceId: 'device-a-e2e5', playing: true })
    await eventually(() => expect(engineState(b).state).toBe('idle'))
    expect(engineState(a)).toMatchObject({ state: 'playing' })
  })

  it('keeps listening progress after hearing only the first speed change before disconnecting', async () => {
    const phone = await device('phone-rate')
    const web = await device('web-rate')
    phone.client.dispatch(playAlbum())
    await settled()
    await eventually(() => expect(engineState(phone).state).toBe('playing'))
    time += 2_000
    web.client.dispatch({ type: 'setRate', rate: 1.25 })
    await settled()
    const listeners = [...phone.socket.listeners('session:state')]
    phone.socket.off('session:state')
    web.client.dispatch({ type: 'setRate', rate: 1.5 })
    await eventually(async () => expect((await getSnapshot(userId)).state.rate).toBe(1.5))
    await sessionsModule.stop!()
    await offline(phone)
    await eventually(async () => expect((await getSnapshot(userId)).state.stalled).toBe(true))

    time += 4_000
    expect(engineState(phone).positionMs).toBe(7_000)
    for (const listener of listeners) phone.socket.on('session:state', listener)
    await online(phone)
    expect((await getSnapshot(userId)).state).toMatchObject({ stalled: false, positionMs: 7_000, rate: 1.5 })
    expect(engineState(phone)).toMatchObject({ state: 'playing', positionMs: 7_000 })
  })

  it.each([
    { name: 'clean reconnect', seek: null, speed: null, duringGrace: false },
    { name: 'missed seek', seek: 23_000, speed: null, duringGrace: false },
    { name: 'missed restart at the original anchor', seek: 0, speed: null, duringGrace: false },
    { name: 'missed seek followed by speed change', seek: 23_000, speed: 1.25, duringGrace: false },
    { name: 'missed speed change', seek: null, speed: 1.25, duringGrace: false },
    { name: 'two speed changes while disconnected', seek: null, speed: 1.5, duringGrace: true },
  ])('resumes the correct position within disconnect grace — $name', async ({ seek, speed, duringGrace }) => {
    const phone = await device('phone-grace')
    const web = await device('web-grace')
    phone.client.dispatch(playAlbum())
    await settled()
    await eventually(() => expect(engineState(phone)).toMatchObject({ state: 'playing', positionMs: 0 }))

    // Simulate a downlink failure before the server notices the disconnect.
    time += 4_000
    const listeners = [...phone.socket.listeners('session:state')]
    phone.socket.off('session:state')
    if (seek !== null) {
      web.client.dispatch({ type: 'seek', positionMs: seek })
      await eventually(async () => expect((await getSnapshot(userId)).state).toMatchObject({ positionMs: seek, anchorAt: time }))
    }
    if (speed !== null && !duringGrace) {
      web.client.dispatch({ type: 'setRate', rate: speed })
      await eventually(async () => expect((await getSnapshot(userId)).state.rate).toBe(speed))
    }
    await offline(phone)
    await eventually(async () => expect((await getSnapshot(userId)).state.stalled).toBe(true))

    time += 1_000
    if (speed !== null && duringGrace) {
      for (const rate of [1.25, speed]) {
        web.client.dispatch({ type: 'setRate', rate })
        await eventually(async () => expect((await getSnapshot(userId)).state).toMatchObject({ rate, stalled: true }))
      }
    }
    time += 1_000
    expect(engineState(phone).positionMs).toBe(6_000)
    for (const listener of listeners) phone.socket.on('session:state', listener)
    await online(phone)
    await settled()

    const state = (await getSnapshot(userId)).state
    expect(state).toMatchObject({ activeDeviceId: phone.id, playing: true, stalled: false, rate: speed ?? 1 })
    expect(positionAt(state, time)).toBe(seek ?? 6_000)
    expect(engineState(phone)).toMatchObject({ state: 'playing', positionMs: seek ?? 6_000 })
  })

  it.each(['speed', 'seek'] as const)('reconciles a remote %s after a buffering player resumes offline', async edit => {
    const phone = await device('phone-underrun')
    const web = await device('web-underrun')
    phone.client.dispatch(playAlbum())
    await settled()
    await eventually(() => expect(engineState(phone).state).toBe('playing'))
    time += 15_000
    phone.engine.buffer()
    await eventually(() => expect(web.client.getSnapshot().session).toMatchObject({ stalled: true, positionMs: 15_000 }))
    await settled()
    await offline(phone)
    phone.engine.resume()
    time += 1_000
    if (edit === 'seek') {
      web.client.dispatch({ type: 'seek', positionMs: 15_000 })
      await eventually(async () => expect((await getSnapshot(userId)).state.anchorAt).toBe(time))
    }
    web.client.dispatch({ type: 'setRate', rate: 1.25 })
    await eventually(async () => expect((await getSnapshot(userId)).state.rate).toBe(1.25))
    time += 2_000
    expect(engineState(phone).positionMs).toBe(18_000)
    await online(phone)
    await eventually(async () => expect((await getSnapshot(userId)).state.stalled).toBe(false))
    await settled()

    const expected = edit === 'seek' ? 15_000 : 18_000
    expect(engineState(phone)).toMatchObject({ state: 'playing', positionMs: expected })
    expect(positionAt((await getSnapshot(userId)).state, time)).toBe(expected)
  })
})
