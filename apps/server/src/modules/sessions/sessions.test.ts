import type { AddressInfo } from 'node:net'
import { applyQueueOps, positionAt } from '@squirmy/client-core'
import {
  COMMAND_TRACK_LIMIT, LIKED_SONGS_ID, QUEUE_LIMIT,
  type ClientToServerEvents, type CommandAck, type EngineReport, type PlaybackContext, type QueueSeed, type ServerToClientEvents, type SessionCommand, type SessionHello, type SessionHelloAck,
  type ServerEvent, type SessionHandoffPrepare, type SessionQueue, type SessionState, type SignalReport,
} from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { io as connect, type Socket } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albums, collectionPlays, detachedSessions, devices, mediaFiles, playbackSessions, plays, recordings, users } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { matchKey } from '../../lib/text.js'
import { startRealtime } from '../../realtime/index.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createLibraryRoot, createUser } from '../../test/factories.js'
import { requestRecording } from '../acquisition/coverage.js'
import { createSession } from '../auth/service.js'
import { mergeRecording } from '../matching/merge.js'
import { suggestAutoplay } from '../radio/suggest.js'
import { changes as syncChanges } from '../sync/changes.js'
import { currentSeq } from '../sync/log.js'
import { syncLibrary } from '../sync/rows.js'
import * as queueEntries from './entries.js'
import { onPlayStart, sessionsModule } from './index.js'
import { configureSessions, getSnapshot, guestCommand, remotes, markRecordingFailed, markRecordingReady, markRecordingRestored, markRecordingTierFailed, recordExternalPlay, replaceQueue } from './service.js'

const onDemand = vi.hoisted(() => new Set<string>())
vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => onDemand.has(id)))),
  requestRecording: vi.fn(async () => {}),
}))
vi.mock('../radio/suggest.js', () => ({ suggestAutoplay: vi.fn(async () => []) }))

type Client = Socket<ServerToClientEvents, ClientToServerEvents>

/** Polls in real time until `check` passes. Unlike `expect.poll`, it never advances a fake clock. */
async function eventually<T>(read: () => T | Promise<T>, check: (value: T) => void, timeoutMs = 5000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    try {
      // `read` may throw too: a socket's first event of a kind can land a read after the one waited on.
      check(await read())
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** Session timers that fire only when told to. */
function manualTimers() {
  const pending = new Map<number, { callback: () => void; ms: number }>()
  let serial = 0
  configureSessions({
    timers: {
      set: (callback, ms) => {
        pending.set(++serial, { callback, ms })
        return serial
      },
      clear: (handle) => void pending.delete(handle as number),
    },
  })
  return {
    pending: () => pending.size,
    /** How long each pending timer was set for, oldest first. */
    delays: () => [...pending.values()].map(({ ms }) => ms),
    fireAll: () => {
      for (const [handle, { callback }] of [...pending]) {
        pending.delete(handle)
        callback()
      }
    },
  }
}

/** A session clock that moves only when told to. */
function stoppedClock() {
  let time = Date.now()
  configureSessions({ now: () => time })
  return { now: () => time, advance: (ms: number) => void (time += ms) }
}

type Logged = [event: string, payload: unknown]

/**
 * A raw socket.io client that logs every session event and every ack, in arrival order. Queue
 * operations are applied to the queue it holds, as a client does, and logged as the
 * `session:queue` they amount to.
 */
class Peer {
  readonly log: Logged[] = []
  private serial = 0
  private queue: SessionQueue | null = null

  constructor(readonly socket: Client, readonly deviceId: string) {
    for (const event of ['session:state', 'session:queue', 'session:signal', 'session:handoffPrepare', 'session:handoffEnd', 'devices', 'invalidate', 'event'] as const) {
      socket.on(event, (payload: unknown) => {
        if (event === 'session:queue') this.queue = (payload as { queue: SessionQueue }).queue
        this.log.push([event, payload])
      })
    }
    socket.on('session:queueOps', ({ version, queueVersion, ops, lengths }) => {
      const queue = this.queue && applyQueueOps(this.queue, ops, lengths)
      if (!queue) throw new Error(`queue operations for version ${version} did not apply`)
      this.queue = queue
      this.log.push(['session:queue', { version, queueVersion, queue }])
    })
  }

  async hello(canPlay = true, prepareHandoff = true, playing?: SessionHello['playing']): Promise<SessionHelloAck> {
    const ack: SessionHelloAck = await this.socket.emitWithAck('session:hello', { device: { id: this.deviceId, name: `Device ${this.deviceId}`, kind: 'web' }, canPlay, detached: false, prepareHandoff, playing })
    this.queue = ack.snapshot.queue
    return ack
  }

  /** Sends a command; the ack is logged from the socket.io callback, in order with events. */
  send(command: SessionCommand, commandId = `${this.deviceId}-${++this.serial}`): Promise<CommandAck> {
    return new Promise((resolve) => {
      this.socket.emit('session:command', { commandId, command }, (ack) => {
        this.log.push(['ack', ack])
        resolve(ack)
      })
    })
  }

  handoff(deviceId: string, deadlineAt: number, id?: string): Promise<CommandAck> {
    return new Promise((resolve) => {
      this.socket.emit('session:handoff', { deviceId, deadlineAt, id }, (ack) => {
        this.log.push(['handoffAck', ack])
        resolve(ack)
      })
    })
  }

  events(name: string): unknown[] {
    return this.log.filter(([event]) => event === name).map(([, payload]) => payload)
  }

  /** Waits for the `session:state` of `version` and returns it. */
  async state(version: number): Promise<SessionState> {
    await eventually(() => this.states().map((update) => update.version), (versions) => expect(versions).toContain(version))
    return this.states().find((update) => update.version === version)!.state
  }

  states(): { version: number; state: SessionState }[] {
    return this.events('session:state') as { version: number; state: SessionState }[]
  }

  queues(): { version: number; queueVersion: number; queue: SessionQueue }[] {
    return this.events('session:queue') as { version: number; queueVersion: number; queue: SessionQueue }[]
  }

  /** The last device list received; undefined before the first. */
  lastDevices(): { id: string; isActive: boolean }[] | undefined {
    return this.events('devices').at(-1) as { id: string; isActive: boolean }[] | undefined
  }
}

describe('sessions', () => {
  useTestDatabase()
  let app: FastifyInstance
  let url = ''
  const sockets: Client[] = []
  let album: Awaited<ReturnType<typeof createAlbum>>
  let user: { id: string; token: string }

  beforeAll(async () => {
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    album = await createAlbum({ owned: true })
  })
  beforeEach(async () => {
    configureSessions({ deviceGraceMs: 20_000, now: () => Date.now(), timers: null })
    vi.mocked(requestRecording).mockClear()
    vi.mocked(suggestAutoplay).mockReset().mockResolvedValue([])
    onDemand.clear()
    // May have tracks fetched, so on-demand tracks are kept in its queues.
    user = await newUser({ canAcquire: true })
  })
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await sessionsModule.stop!()
  })
  afterAll(async () => {
    await app.close()
  })

  async function newUser(input: Parameters<typeof createUser>[0] = {}) {
    const row = await createUser(input)
    const { token } = await createSession(db, { userId: row.id, clientKind: 'test' })
    return { id: row.id, token }
  }

  async function open(deviceId: string, token = user.token): Promise<Peer> {
    const socket: Client = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, auth: { token } })
    sockets.push(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
    })
    return new Peer(socket, deviceId)
  }

  async function device(deviceId: string, options: { canPlay?: boolean; token?: string; prepareHandoff?: boolean } = {}): Promise<Peer> {
    const peer = await open(deviceId, options.token)
    await peer.hello(options.canPlay ?? true, options.prepareHandoff)
    return peer
  }

  const seeds = (tracks = album.tracks): QueueSeed[] => tracks.map((track) => ({ trackId: track.recordingId, albumId: album.albumId, durationMs: 1 }))
  const playAlbum = (startIndex?: number): Extract<SessionCommand, { type: 'playTracks' }> => ({ type: 'playTracks', tracks: seeds(), startIndex, seed: 1, context: { type: 'album', id: album.albumId, title: album.title } })
  const get = (path: string, token = user.token) => app.inject({ method: 'GET', url: `/api/v1${path}`, headers: { authorization: `Bearer ${token}` } })

  it('answers hello with the server time, the snapshot and the connected devices', async () => {
    const a = await open('device-a-0001')
    const before = Date.now()
    const reply = await a.hello()
    expect(reply.serverTime).toBeGreaterThanOrEqual(before)
    expect(reply.snapshot).toMatchObject({ version: 0, queueVersion: 0, state: { current: null, playing: false, activeDeviceId: null }, queue: { queue: [] } })
    expect(reply.devices).toEqual([{ id: 'device-a-0001', name: 'Device device-a-0001', kind: 'web', canPlay: true, isActive: false, isCurrent: true, lastSeenAt: expect.any(Number) }])
    expect(reply.devices[0]!.lastSeenAt).toBeGreaterThanOrEqual(before)

    const b = await open('device-b-0001')
    const second = await b.hello(false)
    expect(second.devices.map((item) => [item.id, item.isCurrent])).toEqual([['device-a-0001', false], ['device-b-0001', true]])
    // Each socket gets the list as its own device sees it.
    await eventually(() => a.lastDevices()?.map((item) => item.id), (value) => expect(value).toEqual(['device-a-0001', 'device-b-0001']))
    expect(a.events('devices').at(-1)).toEqual(second.devices.map((item) => ({ ...item, isCurrent: item.id === 'device-a-0001' })))
    expect(b.events('devices')).toEqual([])
    expect(await db.select({ id: devices.id }).from(devices).where(eq(devices.userId, user.id))).toHaveLength(2)

    // Over HTTP, the current device is the one the sign-in was made from; this one named none.
    const unnamed = second.devices.map((item) => ({ ...item, isCurrent: false }))
    expect((await get('/me/devices')).json()).toEqual({ items: unnamed, nextCursor: null })
    const { token } = await createSession(db, { userId: user.id, clientKind: 'test', device: { id: 'device-b-0001', name: 'Device device-b-0001', kind: 'web' } })
    expect((await get('/me/devices', token)).json()).toEqual({ items: second.devices, nextCursor: null })
    expect((await get('/me/session')).json()).toEqual(second.snapshot)
    expect((await app.inject({ method: 'GET', url: '/api/v1/me/session' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/api/v1/me/devices' })).statusCode).toBe(401)

    b.socket.disconnect()
    await eventually(() => a.lastDevices()?.map((item) => item.id), (value) => expect(value).toEqual(['device-a-0001']))
  })

  it('says when each device was last seen, sending the list again once a minute has passed', async () => {
    const clock = stoppedClock()
    const a = await device('device-a-0003')
    const b = await device('device-b-0003', { canPlay: false })
    const seen = (peer: Peer) => Object.fromEntries((peer.events('devices').at(-1) as { id: string; lastSeenAt: number }[]).map((item) => [item.id, item.lastSeenAt]))
    await eventually(() => a.events('devices').length, (count) => expect(count).toBe(1))
    const start = clock.now()
    expect(seen(a)).toEqual({ 'device-a-0003': start, 'device-b-0003': start })

    // Within the minute, a command moves the time on without sending the list.
    clock.advance(30_000)
    expect(await b.send({ type: 'setShuffle', value: true, seed: 1 })).toMatchObject({ ok: true })
    expect(b.events('devices')).toEqual([])
    clock.advance(30_000)
    expect(await b.send({ type: 'setShuffle', value: false, seed: 1 })).toMatchObject({ ok: true })
    await eventually(() => seen(a)['device-b-0003'], (value) => expect(value).toBe(start + 60_000))
    expect(seen(a)['device-a-0003']).toBe(start)
    expect((await get('/me/devices')).json().items.map((item: { lastSeenAt: number }) => item.lastSeenAt)).toEqual([start, start + 60_000])
  })

  it('acks before it broadcasts, sends the queue just before the state of the same version, and versions both halves', async () => {
    const a = await device('device-a-0002')
    const b = await device('device-b-0002')

    expect(await a.send(playAlbum(), 'play-1')).toEqual({ ok: true, version: 1 })
    const state = await a.state(1)
    // The four arrive in order on one socket, but not necessarily in one read: wait for the
    // last of them before checking the order.
    // Starting an album is also a play of it, so the Library's All and Home are invalidated: on the
    // user's own channel, and only after the session's broadcast, never between its events.
    const all = () => a.log.slice(a.log.findIndex(([event]) => event === 'ack')).map(([event, payload]) => ({ event, payload }))
    const fromAck = () => all().filter(({ event }) => event !== 'invalidate')
    await eventually(() => all().map(({ event }) => event), (events) => expect(events).toEqual(expect.arrayContaining(['devices', 'invalidate'])))
    expect(fromAck().map(({ event }) => event)).toEqual(['ack', 'session:queue', 'session:state', 'devices'])
    expect(fromAck()[1]!.payload).toMatchObject({ version: 1, queueVersion: 1 })
    const events = all().map(({ event }) => event)
    expect(events.indexOf('invalidate')).toBeGreaterThan(events.indexOf('session:state'))
    expect(all().find(({ event }) => event === 'invalidate')!.payload).toEqual({ keys: [['library', 'items'], ['home']], seq: expect.stringMatching(/^\d+$/) })
    expect(state).toMatchObject({ playing: true, activeDeviceId: 'device-a-0002', current: { id: 'play-1.0', trackId: album.tracks[0]!.recordingId } })
    expect(a.lastDevices()?.find((item) => item.isActive)?.id).toBe('device-a-0002')

    await b.state(1)
    expect(b.queues().map((update) => update.version)).toEqual([1])
    expect(b.queues()[0]!.queue.queue.map((entry) => entry.id)).toEqual(['play-1.1', 'play-1.2'])

    expect(await b.send({ type: 'pause' })).toEqual({ ok: true, version: 2 })
    expect(await a.state(2)).toMatchObject({ playing: false })
    expect(a.queues()).toHaveLength(1)
    expect((await get('/me/session')).json()).toMatchObject({ version: 2, queueVersion: 1 })

    expect(await b.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'last' }, 'add-1')).toEqual({ ok: true, version: 3 })
    await a.state(3)
    expect(a.queues().at(-1)).toMatchObject({ version: 3, queueVersion: 2 })
  })

  it('acks duplicate command ids and no-op commands with the current version without broadcasting', async () => {
    const a = await device('device-a-0003')
    await a.send(playAlbum(), 'once')
    await a.state(1)
    expect(await a.send(playAlbum(), 'once')).toEqual({ ok: true, version: 1 })
    expect(await a.send({ type: 'setRepeat', value: 'off' })).toEqual({ ok: true, version: 1 })
    expect(await a.send({ type: 'pause' })).toEqual({ ok: true, version: 2 })
    await a.state(2)
    expect(a.states().map((update) => update.version)).toEqual([1, 2])
    expect((await getSnapshot(user.id)).state.current?.id).toBe('once.0')
  })

  it('won’t replay an offline selection over a newly claimed output or different entry', async () => {
    const phone = await device('phone-guard')
    const web = await device('web-guard')
    const first = { commandId: 'offline', command: playAlbum(), ifPlayback: { activeDeviceId: null, entryId: null } }
    expect(await phone.socket.emitWithAck('session:command', first)).toEqual({ ok: true, version: 1 })
    expect(await web.send({ type: 'transfer', deviceId: web.deviceId, play: false })).toEqual({ ok: true, version: 2 })

    // A lost ack is still a success, even after the guard is no longer true.
    expect(await phone.socket.emitWithAck('session:command', first)).toEqual({ ok: true, version: 2 })
    for (const [index, ifPlayback] of [
      first.ifPlayback,
      { activeDeviceId: phone.deviceId, entryId: 'offline.0' },
      { activeDeviceId: web.deviceId, entryId: 'other.0' },
    ].entries()) {
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: `stale-${index}`, command: { type: 'next' }, ifPlayback,
      })).toEqual({ ok: false, error: 'output_changed' })
    }
    expect(await getSnapshot(user.id)).toMatchObject({
      version: 2, state: { playing: false, activeDeviceId: web.deviceId, current: { id: 'offline.0' } },
    })
  })

  it('keeps a later seek or resume ahead of an in-flight offline position correction', async () => {
    const clock = stoppedClock()
    const phone = await device('phone-clock')
    const web = await device('web-clock')
    await phone.send(playAlbum(), 'album')
    await phone.send({ type: 'pause' })
    const { anchorAt, positionMs } = await phone.state(2)
    const ifPlayback = { activeDeviceId: phone.deviceId, entryId: 'album.0', trackId: seeds()[0]!.trackId, playing: false, anchorAt, positionMs }
    const correction = { commandId: 'adjust', command: { type: 'seek' as const, positionMs: 12_000 }, ifPlayback }
    // A recording merge can keep the same queue entry and playback clock.
    expect(await phone.socket.emitWithAck('session:command', {
      ...correction, commandId: 'before-merge', ifPlayback: { ...ifPlayback, trackId: 'replaced-recording' },
    })).toEqual({ ok: false, error: 'output_changed' })
    // A queue preference is independent of the playback clock.
    await web.send({ type: 'setRepeat', value: 'one' })
    expect(await phone.socket.emitWithAck('session:command', correction)).toEqual({ ok: true, version: 4 })
    const applied = await phone.state(4)
    const last = { ...ifPlayback, positionMs: applied.positionMs, anchorAt: applied.anchorAt }
    const stale = { ...correction, commandId: 'late', ifPlayback: last }
    await web.send({ type: 'seek', positionMs: 74_000 })
    expect(await phone.socket.emitWithAck('session:command', stale)).toEqual({ ok: false, error: 'output_changed' })
    expect((await getSnapshot(user.id)).state).toMatchObject({ playing: false, positionMs: 74_000 })
    await web.send({ type: 'play' })
    expect(await phone.socket.emitWithAck('session:command', {
      ...stale, ifPlayback: { ...last, positionMs: 74_000 },
    })).toEqual({ ok: false, error: 'output_changed' })
    clock.advance(500)
    await web.send({ type: 'pause' })
    const paused = (await getSnapshot(user.id)).state
    expect(await phone.socket.emitWithAck('session:command', {
      ...stale, ifPlayback: { ...last, positionMs: paused.positionMs },
    })).toEqual({ ok: false, error: 'output_changed' })
    expect((await getSnapshot(user.id)).state).toEqual(paused)
  })

  it('still knows the command ids of a stored session after a restart', async () => {
    const a = await device('device-a-0022')
    await a.send(playAlbum(), 'first')
    expect(await a.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'last' }, 'added')).toEqual({ ok: true, version: 2 })
    await sessionsModule.stop!()
    // A client re-sends what it has no confirmed state for after reconnecting.
    expect(await a.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'last' }, 'added')).toEqual({ ok: true, version: 2 })
    expect((await getSnapshot(user.id)).queue.manual.map((entry) => entry.id)).toEqual(['added.0'])
  })

  it('continues from another list around the song playing, trusting its tracks like playTracks', async () => {
    const clock = stoppedClock()
    const a = await device('device-a-0040')
    const liked: PlaybackContext = { type: 'liked', id: null, title: 'Liked Songs' }
    await a.send({ type: 'playTracks', tracks: seeds().slice(1, 2), seed: 1, context: liked })
    await a.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'last' }, 'queued-40')
    await a.send({ type: 'removeFromQueue', entryId: 'queued-40.0' }, 'removed-40')
    await a.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'last' })
    clock.advance(5000)
    const before = await getSnapshot(user.id)
    const albumContext: PlaybackContext = { type: 'album', id: album.albumId, title: album.title }
    // A track the server cannot play is dropped, and the index follows the row's track.
    const tracks: QueueSeed[] = [{ trackId: newId(), durationMs: 1 }, ...seeds()]
    expect(await a.send({ type: 'continueFrom', tracks, index: 2, seed: 1, context: albumContext })).toMatchObject({ ok: true })
    const after = await getSnapshot(user.id)
    expect(after.state).toMatchObject({ current: before.state.current, playing: true, positionMs: before.state.positionMs, anchorAt: before.state.anchorAt, context: albumContext })
    expect(after.queue.manual).toEqual(before.queue.manual)
    expect(after.queue.queue.map((entry) => entry.trackId)).toEqual(album.tracks.slice(2).map((track) => track.recordingId))
    expect(after.queue.playedInCycle.map((entry) => entry.trackId)).toEqual([album.tracks[0]!.recordingId])
    // It is a play of the album, and the edits before it are no longer undone.
    await eventually(() => db.select({ id: collectionPlays.entityId }).from(collectionPlays).where(eq(collectionPlays.userId, user.id)), (rows) => expect(rows).toContainEqual({ id: album.albumId }))
    expect(await a.send({ type: 'undo', commandId: 'removed-40' })).toEqual({ ok: false, error: 'nothing_to_undo' })
    // The row's own track dropped: nothing to go on from.
    expect(await a.send({ type: 'continueFrom', tracks, index: 0, seed: 1, context: albumContext })).toEqual({ ok: false, error: 'nothing_playable' })
  })

  it('enforces who may send which command', async () => {
    const stranger = await open('device-x-0004')
    expect(await stranger.send({ type: 'play' })).toEqual({ ok: false, error: 'hello_required' })
    expect(await new Promise((resolve) => stranger.socket.emit('session:command', { commandId: '', command: { type: 'play' } }, resolve)))
      .toEqual({ ok: false, error: 'invalid_command' })

    const a = await device('device-a-0004')
    const b = await device('device-b-0004')
    const remote = await device('remote-0004', { canPlay: false })
    await a.send(playAlbum(), 'start')
    await a.state(1)

    expect(await b.send({ type: 'trackEnded', entryId: 'start.0' })).toEqual({ ok: false, error: 'not_active_device' })
    expect(await b.send({ type: 'transfer', deviceId: 'remote-0004' })).toEqual({ ok: false, error: 'device_unavailable' })
    expect(await b.send({ type: 'transfer', deviceId: 'nowhere-0004' })).toEqual({ ok: false, error: 'device_unavailable' })
    expect(await b.send({ type: 'setVolume', deviceId: 'nowhere-0004', value: 0.5 })).toEqual({ ok: false, error: 'unknown_device' })
    await db.insert(devices).values({ userId: user.id, id: 'offline-0004', name: 'Offline' })
    expect(await b.send({ type: 'setVolume', deviceId: 'offline-0004', value: 0.5 })).toEqual({ ok: true, version: 2 })

    // A remote that cannot play never becomes the active device.
    await a.send({ type: 'transfer', deviceId: 'device-b-0004', play: false })
    expect((await remote.state(3)).activeDeviceId).toBe('device-b-0004')
    await remote.send({ type: 'playTracks', tracks: seeds(), seed: 1 })
    expect((await remote.state(4)).activeDeviceId).toBe('device-b-0004')

    expect(await a.send({ type: 'trackEnded', entryId: 'start.0' })).toEqual({ ok: false, error: 'not_active_device' })
  })

  it('transfers playback, keeping the position', async () => {
    const clock = stoppedClock()
    const a = await device('device-a-0005')
    const b = await device('device-b-0005')
    await a.send(playAlbum())
    await b.state(1)
    clock.advance(42_000)
    expect(await b.send({ type: 'transfer', deviceId: 'device-b-0005' })).toEqual({ ok: true, version: 2 })
    expect(await a.state(2)).toMatchObject({ activeDeviceId: 'device-b-0005', playing: true, positionMs: 42_000, anchorAt: clock.now() })
    await eventually(() => a.lastDevices()?.find((item) => item.isActive)?.id, (value) => expect(value).toBe('device-b-0005'))
  })

  it('applies deviceLost when the active device does not return within the grace period', async () => {
    const clock = stoppedClock()
    configureSessions({ deviceGraceMs: 100 })
    const a = await device('device-a-0006')
    const b = await device('device-b-0006')
    await a.send(playAlbum())
    await b.state(1)
    clock.advance(10_000)
    a.socket.disconnect()
    await eventually(() => b.lastDevices()?.map((item) => item.id), (value) => expect(value).toEqual(['device-b-0006']))
    expect(await b.state(3)).toMatchObject({ activeDeviceId: null, playing: false, stalled: false, positionMs: 10_000 })
  })

  it('stops the clock the moment the active device goes away, so the others hold its position', async () => {
    const clock = stoppedClock()
    const timers = manualTimers()
    const a = await device('device-a-0030')
    const b = await device('device-b-0030')
    await a.send(playAlbum())
    await b.state(1)
    clock.advance(9_000)
    a.socket.disconnect()
    const away = await b.state(2)
    expect(away).toMatchObject({ activeDeviceId: 'device-a-0030', playing: true, stalled: true, positionMs: 9_000, anchorAt: clock.now() })
    clock.advance(20_000)
    expect(positionAt(away, clock.now())).toBe(9_000)
    timers.fireAll()
    // Paused where the clock stopped: nothing jumps back.
    expect(await b.state(3)).toMatchObject({ activeDeviceId: null, playing: false, stalled: false, positionMs: 9_000 })
  })

  it('pauses a lost device where it was when it went away, and counts no play time after', async () => {
    const clock = stoppedClock()
    const timers = manualTimers()
    const a = await device('device-a-0023')
    const b = await device('device-b-0023')
    await a.send(playAlbum())
    await b.state(1)
    clock.advance(10_000)
    a.socket.disconnect()
    await eventually(() => b.lastDevices()?.map((item) => item.id), (value) => expect(value).toEqual(['device-b-0023']))
    clock.advance(20_000)
    timers.fireAll()
    expect(await b.state(3)).toMatchObject({ activeDeviceId: null, playing: false, positionMs: 10_000 })
    // The paused play is still open; shutdown writes it as counted so far.
    await sessionsModule.stop!()
    expect(await db.select({ msPlayed: plays.msPlayed }).from(plays).where(eq(plays.userId, user.id))).toEqual([{ msPlayed: 10_000 }])
  })

  it('advertises playback guards without marking an overlapping socket’s remote seek as a clock restart', async () => {
    const clock = stoppedClock()
    const phone = await device('device-overlap')
    const web = await device('web-overlap')
    // Ordinary commands from clients without ifPlayback are still accepted.
    await phone.send(playAlbum())
    clock.advance(9500)
    await web.send({ type: 'seek', positionMs: 74_000 })
    clock.advance(500)
    const hello = await (await open(phone.deviceId)).hello()
    expect(hello.supportsIfPlayback).toBe(true)
    expect(hello.restartedFromAnchorAt).toBeUndefined()
    expect(hello.snapshot.state).toMatchObject({
      activeDeviceId: phone.deviceId, playing: true, stalled: false, positionMs: 74_000, anchorAt: clock.now() - 500,
    })
  })

  it('keeps the active device when it reconnects within the grace period, its clock going on from its player', async () => {
    // However slow the reconnect, the grace period only ends when the test says so.
    const timers = manualTimers()
    const clock = stoppedClock()
    const a = await device('device-a-0007')
    const b = await device('device-b-0007')
    await a.send(playAlbum())
    const { current } = await b.state(1)
    clock.advance(5_000)
    a.socket.disconnect()
    await eventually(() => b.lastDevices()?.map((item) => item.id), (value) => expect(value).toEqual(['device-b-0007']))
    expect(await b.state(2)).toMatchObject({ stalled: true, positionMs: 5_000 })
    expect(timers.pending()).toBe(1)
    clock.advance(3_000)
    const back = await open('device-a-0007')
    // Only the connection dropped: the player played on, and says where it is.
    const hello = await back.hello(true, true, { entryId: current!.id, positionMs: 7_900, at: clock.now() - 100 })
    expect(timers.pending()).toBe(0)
    timers.fireAll()
    expect(hello.snapshot.state).toMatchObject({ activeDeviceId: 'device-a-0007', playing: true, stalled: false, positionMs: 8_000, anchorAt: clock.now() })
    expect(await b.state(3)).toEqual(hello.snapshot.state)
    expect(b.states().map((update) => update.version)).toEqual([1, 2, 3])
  })

  it('resumes a device back within the grace period from where it stopped when its player did not play on', async () => {
    const timers = manualTimers()
    const clock = stoppedClock()
    const a = await device('device-a-0031')
    const b = await device('device-b-0031')
    await a.send(playAlbum())
    await b.state(1)
    clock.advance(12_000)
    a.socket.disconnect()
    expect(await b.state(2)).toMatchObject({ stalled: true, positionMs: 12_000 })
    clock.advance(11_000)
    // As an app relaunched: its player has nothing, so the gap is not skipped.
    const hello = await (await open('device-a-0031')).hello()
    timers.fireAll()
    expect(hello).toMatchObject({ supportsIfPlayback: true, restartedFromAnchorAt: clock.now() - 23_000 })
    expect(hello.snapshot.state).toMatchObject({ activeDeviceId: 'device-a-0031', playing: true, stalled: false, positionMs: 12_000, anchorAt: clock.now() })
    expect(await b.state(3)).toEqual(hello.snapshot.state)
    // A player on another song (one this device moved to offline) says nothing of this one's position.
    const returned = hello.snapshot.state
    clock.advance(1_000)
    sockets.at(-1)!.disconnect()
    expect(await b.state(4)).toMatchObject({ stalled: true, positionMs: 13_000 })
    clock.advance(5_000)
    const again = await (await open('device-a-0031')).hello(true, true, { entryId: 'another-entry', positionMs: 2_000, at: clock.now() })
    expect(returned.current?.id).not.toBe('another-entry')
    expect(again.snapshot.state).toMatchObject({ stalled: false, positionMs: 13_000, anchorAt: clock.now() })
  })

  it('never shows one user the session of another', async () => {
    const other = await newUser()
    const mine = await device('device-a-0008')
    const theirs = await device('device-a-0008', { token: other.token })
    await mine.send(playAlbum())
    await mine.state(1)
    expect(await theirs.send({ type: 'setRepeat', value: 'all' })).toEqual({ ok: true, version: 1 })
    await theirs.state(1)
    expect(mine.states()).toHaveLength(1)
    expect(theirs.states()).toHaveLength(1)
    expect(theirs.states()[0]!.state).toMatchObject({ current: null, repeat: 'all' })
    expect(theirs.lastDevices()).toBeUndefined()
    expect((await getSnapshot(user.id)).state.repeat).toBe('off')
  })

  it('persists sessions, reloads them, and starts fresh from a corrupt stored session', async () => {
    const a = await device('device-a-0009')
    await a.send(playAlbum(1))
    await a.send({ type: 'setRepeat', value: 'one' })
    await a.state(2)
    // Written about a second after the change, without waiting for shutdown. The rest of
    // the deadline is slack for a loaded database; a write that never comes still fails.
    await eventually(async () => (await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id)))[0]?.version, (value) => expect(value).toBe(2), 10_000)
    const before = await getSnapshot(user.id)

    await sessionsModule.stop!()
    expect(await getSnapshot(user.id)).toEqual(before)

    await a.send({ type: 'pause' })
    await sessionsModule.stop!()
    const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
    expect(row).toMatchObject({ version: 3, queueVersion: 1 })

    await db.update(playbackSessions).set({ state: { state: { current: 'not an entry' }, queue: [] } }).where(eq(playbackSessions.userId, user.id))
    const reloaded = await getSnapshot(user.id)
    expect(reloaded.state).toMatchObject({ current: null, playing: false, repeat: 'off' })
    expect(reloaded.version).toBe(3)
  })

  describe('handoff', () => {
    async function playback(paused = false) {
      const clock = stoppedClock()
      const timers = manualTimers()
      const source = await device('handoff-source')
      const receiver = await device('handoff-receiver')
      await source.send(playAlbum(), 'handoff-album')
      clock.advance(3000)
      if (paused) await source.send({ type: 'pause' })
      const before = await getSnapshot(user.id)
      return { clock, timers, source, receiver, before, entryId: before.state.current!.id, trialVersion: before.version + 1 }
    }

    async function report(peer: Peer, engine: EngineReport) {
      peer.socket.emit('session:report', engine)
      // A sync on the same socket queues after the report, even when the report is ignored.
      await peer.socket.emitWithAck('session:sync', {})
    }

    function expectFinalStateBeforeAck(peer: Peer, version: number) {
      const state = peer.log.findIndex(([event, payload]) => event === 'session:state' && (payload as { version: number }).version === version)
      expect(state).toBeGreaterThanOrEqual(0)
      expect(state).toBeLessThan(peer.log.findIndex(([event]) => event === 'handoffAck'))
    }

    async function prepare(receiver: Peer, attempt = 1): Promise<SessionHandoffPrepare> {
      await eventually(() => receiver.events('session:handoffPrepare'), (events) => expect(events).toHaveLength(attempt))
      return receiver.events('session:handoffPrepare').at(-1) as SessionHandoffPrepare
    }

    it.each([true, false])('moves the output only after ready with playing=%s', async (playing) => {
      const { clock, timers, source, receiver, before, entryId, trialVersion } = await playback(!playing)
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000)
      const trial = await prepare(receiver)
      expect(trial).toMatchObject({ entry: { id: entryId }, playing, stalled: false })
      expect(timers.delays()).toEqual([12_000])
      clock.advance(2000)
      const sourcePosition = playing ? 5000 : 3000
      expect(positionAt((await getSnapshot(user.id)).state, clock.now())).toBe(sourcePosition)

      const status = playing ? 'playing' : 'paused'
      const ready = { entryId, status, positionMs: sourcePosition, at: clock.now(), handoffId: trial.id } as const
      await report(source, ready)
      await report(receiver, { ...ready, entryId: 'earlier-entry' })
      await report(receiver, { ...ready, handoffId: 'earlier-handoff' })
      await report(receiver, { ...ready, status: 'buffering' })
      await report(receiver, { ...ready, status: playing ? 'paused' : 'playing' })
      expect(source.events('handoffAck')).toEqual([])
      expect(await getSnapshot(user.id)).toEqual(before)

      // Receiver position does not overwrite the live source clock.
      receiver.socket.emit('session:report', { ...ready, positionMs: 3100 })
      expect(await pending).toEqual({ ok: true, version: trialVersion })
      expectFinalStateBeforeAck(source, trialVersion)
      expect(await receiver.state(trialVersion)).toMatchObject({ activeDeviceId: receiver.deviceId, playing, stalled: false, positionMs: sourcePosition, anchorAt: ready.at })
      expect(timers.pending()).toBe(0)
      clock.advance(1000)
      expect(positionAt((await getSnapshot(user.id)).state, clock.now())).toBe(playing ? 6000 : 3000)
    })

    it.each([true, false])('leaves the source as it was on receiver refusal with playing=%s', async (playing) => {
      const { clock, timers, source, receiver, before, entryId } = await playback(!playing)
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000)
      const trial = await prepare(receiver)
      clock.advance(2000)
      receiver.socket.emit('session:report', { entryId, status: 'error', positionMs: 9000, at: clock.now(), handoffId: trial.id })
      expect(await pending).toEqual({ ok: false, error: 'receiver_failed' })
      expect(await getSnapshot(user.id)).toEqual(before)
      expect(positionAt(before.state, clock.now())).toBe(playing ? 5000 : 3000)
      expect(timers.pending()).toBe(0)
    })

    it('leaves the source running when the preparing socket disappears', async () => {
      const { clock, timers, source, receiver, before } = await playback()
      await device(receiver.deviceId) // A different socket cannot confirm this preparation.
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000)
      await prepare(receiver)
      receiver.socket.disconnect()
      expect(await pending).toEqual({ ok: false, error: 'receiver_disconnected' })
      expect(await getSnapshot(user.id)).toEqual(before)
      expect(timers.pending()).toBe(0)
    })

    it('times out a silent receiver at the earlier deadline without holding the source clock', async () => {
      const { clock, timers, source, receiver, before } = await playback()
      const pending = source.handoff(receiver.deviceId, clock.now() + 4000)
      await prepare(receiver)
      expect(timers.delays()).toEqual([4000])
      clock.advance(1000)
      timers.fireAll()
      await eventually(timers.delays, (delays) => expect(delays).toEqual([3000]))
      expect(source.events('handoffAck')).toEqual([])
      clock.advance(3000)
      timers.fireAll()
      expect(await pending).toEqual({ ok: false, error: 'receiver_timeout' })
      expect(await getSnapshot(user.id)).toEqual(before)
      expect(positionAt(before.state, clock.now())).toBe(7000)
      expect(timers.pending()).toBe(0)
    })

    it('follows the source to its next song when the song ends during preparation, and completes there', async () => {
      const { clock, timers, source, receiver, entryId, trialVersion } = await playback()
      const pending = source.handoff(receiver.deviceId, clock.now() + 30_000, 'boundary-handoff')
      const first = await prepare(receiver)
      expect(first).toMatchObject({ id: 'boundary-handoff', entry: { id: entryId } })
      clock.advance(10_000)
      expect(await source.send({ type: 'trackEnded', entryId })).toEqual({ ok: true, version: trialVersion })
      const second = await prepare(receiver, 2)
      // Same handoff, the new song, from its start, with a fresh window up to the requester's deadline.
      expect(second).toMatchObject({ id: 'boundary-handoff', entry: { id: 'handoff-album.1' }, playing: true, positionMs: 0, anchorAt: clock.now(), deadlineAt: clock.now() + 12_000 })
      // The receiver has the song as current before it is asked for it.
      const stateAt = receiver.log.findIndex(([event, payload]) => event === 'session:state' && (payload as { version: number }).version === trialVersion)
      expect(stateAt).toBeGreaterThanOrEqual(0)
      expect(stateAt).toBeLessThan(receiver.log.findIndex(([event, payload]) => event === 'session:handoffPrepare' && payload === second))
      expect(receiver.events('session:handoffEnd')).toEqual([])
      expect(source.events('handoffAck')).toEqual([])
      // The source plays on meanwhile, and a ready report about the song that ended counts for nothing.
      expect((await getSnapshot(user.id)).state).toMatchObject({ activeDeviceId: source.deviceId, playing: true, current: { id: 'handoff-album.1' } })
      clock.advance(1000)
      await report(receiver, { entryId, status: 'playing', positionMs: 13_000, at: clock.now(), handoffId: second.id })
      expect(source.events('handoffAck')).toEqual([])
      // Past the first window: the new song's one holds.
      clock.advance(2000)
      timers.fireAll()
      await eventually(timers.delays, (delays) => expect(delays).toEqual([9000]))
      receiver.socket.emit('session:report', { entryId: 'handoff-album.1', status: 'playing', positionMs: 3000, at: clock.now(), handoffId: second.id })
      expect(await pending).toEqual({ ok: true, version: trialVersion + 1 })
      expectFinalStateBeforeAck(source, trialVersion + 1)
      expect(await receiver.state(trialVersion + 1)).toMatchObject({ activeDeviceId: receiver.deviceId, current: { id: 'handoff-album.1' }, playing: true, positionMs: 3000 })
      expect(timers.pending()).toBe(0)
    })

    it('follows a skip during preparation, but never past the requester’s deadline', async () => {
      const { clock, timers, source, receiver, before } = await playback()
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000)
      await prepare(receiver)
      clock.advance(9000)
      await source.send({ type: 'next' })
      const second = await prepare(receiver, 2)
      expect(second).toMatchObject({ entry: { id: 'handoff-album.1' }, deadlineAt: before.state.anchorAt + 3000 + 14_000 })
      clock.advance(5000)
      timers.fireAll()
      expect(await pending).toEqual({ ok: false, error: 'receiver_timeout' })
      expect((await getSnapshot(user.id)).state).toMatchObject({ activeDeviceId: source.deviceId, playing: true, current: { id: 'handoff-album.1' } })
      await eventually(() => receiver.events('session:handoffEnd'), (ends) => expect(ends).toEqual([{ id: second.id }]))
      expect(timers.pending()).toBe(0)
    })

    it('times out a silent receiver at the fresh window after a song end late in the first one, within the requester’s deadline', async () => {
      // The watch asks for 26 s. The song ends 11 s in, the receiver never answers: the handoff
      // ends at 23 s (11 + 12), once the first window's timer has passed on to the new one.
      const { clock, timers, source, receiver, entryId } = await playback()
      const requestedAt = clock.now()
      const pending = source.handoff(receiver.deviceId, requestedAt + 26_000)
      await prepare(receiver)
      clock.advance(11_000)
      await source.send({ type: 'trackEnded', entryId })
      const second = await prepare(receiver, 2)
      expect(second.deadlineAt).toBe(requestedAt + 23_000)
      clock.advance(1000)
      timers.fireAll()
      await eventually(timers.delays, (delays) => expect(delays).toEqual([11_000]))
      expect(source.events('handoffAck')).toEqual([])
      clock.advance(11_000)
      timers.fireAll()
      expect(await pending).toEqual({ ok: false, error: 'receiver_timeout' })
      expect(clock.now() - requestedAt).toBeLessThanOrEqual(26_000)
      await eventually(() => receiver.events('session:handoffEnd'), (ends) => expect(ends).toEqual([{ id: second.id }]))
      expect((await getSnapshot(user.id)).state).toMatchObject({ activeDeviceId: source.deviceId, playing: true, current: { id: 'handoff-album.1' } })
      expect(timers.pending()).toBe(0)
    })

    it('ends with track_not_ready when the next song is still being fetched, and leaves the source playing', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const source = await device('handoff-source')
      const receiver = await device('handoff-receiver')
      const partial = await createAlbum({ owned: [0] })
      const [ready, fetching] = partial.tracks
      onDemand.add(fetching!.recordingId)
      const tracks = [ready!, fetching!].map((track) => ({ trackId: track.recordingId, albumId: partial.albumId, durationMs: 1 }))
      await source.send({ type: 'playTracks', tracks, seed: 1 }, 'fetching-album')
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000)
      const trial = await prepare(receiver)
      expect(await source.send({ type: 'trackEnded', entryId: trial.entry.id })).toMatchObject({ ok: true })
      expect(await pending).toEqual({ ok: false, error: 'track_not_ready' })
      expect(receiver.events('session:handoffPrepare')).toHaveLength(1)
      await eventually(() => receiver.events('session:handoffEnd'), (ends) => expect(ends).toEqual([{ id: trial.id }]))
      expect((await getSnapshot(user.id)).state).toMatchObject({ activeDeviceId: source.deviceId, current: { id: 'fetching-album.1', state: 'preparing' } })
      expect(timers.pending()).toBe(0)
    })

    it('ignores readiness at the deadline even when the timer has yet to run', async () => {
      const { clock, timers, source, receiver, entryId, before } = await playback()
      const pending = source.handoff(receiver.deviceId, clock.now() + 30_000)
      const trial = await prepare(receiver)
      clock.advance(12_000)
      receiver.socket.emit('session:report', { entryId, status: 'playing', positionMs: 3000, at: clock.now() - 1, handoffId: trial.id })
      expect(await pending).toEqual({ ok: false, error: 'receiver_timeout' })
      expect(await getSnapshot(user.id)).toEqual(before)
      expect(timers.pending()).toBe(0)
    })

    it('refuses a receiver that cannot prepare without selecting it', async () => {
      const { clock, source, before } = await playback()
      const legacy = await device('legacy-receiver', { prepareHandoff: false })
      expect(await source.handoff(legacy.deviceId, clock.now() + 14_000)).toEqual({ ok: false, error: 'receiver_unsupported' })
      expect(await getSnapshot(user.id)).toEqual(before)
    })

    it('refuses an active output and an expired request without changing playback', async () => {
      const { clock, timers, source, receiver, before } = await playback()
      expect(await source.handoff(source.deviceId, clock.now() + 14_000)).toEqual({ ok: false, error: 'already_selected' })
      expect(await source.handoff(receiver.deviceId, clock.now())).toEqual({ ok: false, error: 'timeout' })
      expect(await getSnapshot(user.id)).toEqual(before)
      expect(timers.pending()).toBe(0)
    })

    it('refuses a track still preparing without starting a handoff', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const source = await device('handoff-source')
      const receiver = await device('handoff-receiver')
      const track = (await createAlbum()).tracks[0]!
      onDemand.add(track.recordingId)
      await source.send({ type: 'playTracks', tracks: seeds([track]), seed: 1 })
      const before = await getSnapshot(user.id)
      expect(before.state.current?.state).toBe('preparing')
      expect(await source.handoff(receiver.deviceId, clock.now() + 14_000)).toEqual({ ok: false, error: 'track_not_ready' })
      expect(await getSnapshot(user.id)).toEqual(before)
      expect(timers.pending()).toBe(0)
    })

    it('keeps transport reachable during preparation and ignores reports from a cancelled attempt', async () => {
      const { clock, source, receiver, entryId, trialVersion } = await playback()
      const controller = await device('handoff-controller', { canPlay: false })
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000, 'first-handoff')
      const old = await prepare(receiver)
      expect(await controller.handoff(receiver.deviceId, clock.now() + 14_000)).toEqual({ ok: false, error: 'handoff_busy' })
      controller.socket.emit('session:handoffCancel', { id: old.id })
      await controller.socket.emitWithAck('session:sync', {})
      expect(await controller.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'next' })).toEqual({ ok: true, version: trialVersion })
      source.socket.emit('session:handoffCancel', { id: old.id })
      expect(await pending).toEqual({ ok: false, error: 'cancelled' })

      const next = source.handoff(receiver.deviceId, clock.now() + 14_000)
      const trial = await prepare(receiver, 2)
      const ready = { entryId, status: 'playing', positionMs: 3000, at: clock.now() } as const
      await report(receiver, { ...ready, handoffId: old.id })
      expect(source.events('handoffAck')).toHaveLength(1)
      expect(await controller.send({ type: 'pause' })).toEqual({ ok: true, version: trialVersion + 1 })
      expect(await next).toEqual({ ok: false, error: 'output_changed' })
      await report(receiver, { ...ready, handoffId: trial.id })
      expect((await getSnapshot(user.id)).state).toMatchObject({ activeDeviceId: source.deviceId, playing: false, stalled: false })
    })

    it('aborts when the sleep timer pauses the confirmed source', async () => {
      const { clock, timers, source, receiver, trialVersion } = await playback()
      await source.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } })
      clock.advance(58_000)
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000)
      await prepare(receiver)
      clock.advance(2000)
      timers.fireAll()
      expect(await pending).toEqual({ ok: false, error: 'output_changed' })
      expectFinalStateBeforeAck(source, trialVersion + 1)
      expect(await source.state(trialVersion + 1)).toMatchObject({ activeDeviceId: source.deviceId, playing: false, stalled: false })
      expect((await getSnapshot(user.id)).state.sleepTimer).toBeUndefined()
      expect(timers.pending()).toBe(0)
    })

    it('keeps the source grace period when the receiver fails after a source disconnect', async () => {
      const { clock, source, receiver, entryId, trialVersion } = await playback()
      const remote = await device('handoff-remote', { canPlay: false })
      const pending = remote.handoff(receiver.deviceId, clock.now() + 14_000)
      const trial = await prepare(receiver)
      source.socket.disconnect()
      await eventually(() => remote.lastDevices()?.map(item => item.id), (ids) => expect(ids).not.toContain(source.deviceId))
      receiver.socket.emit('session:report', { entryId, status: 'error', positionMs: 3000, at: clock.now(), handoffId: trial.id })
      expect(await pending).toEqual({ ok: false, error: 'receiver_failed' })
      expect(await remote.state(trialVersion)).toMatchObject({ activeDeviceId: source.deviceId, playing: true, stalled: true, positionMs: 3000 })
    })

    it('confirms and persists the ready receiver when the source disconnects first', async () => {
      const { clock, timers, source, receiver, entryId, trialVersion } = await playback()
      const remote = await device('handoff-remote', { canPlay: false })
      const pending = remote.handoff(receiver.deviceId, clock.now() + 14_000)
      const trial = await prepare(receiver)
      source.socket.disconnect()
      await eventually(() => remote.lastDevices()?.map(item => item.id), (ids) => expect(ids).not.toContain(source.deviceId))
      receiver.socket.emit('session:report', { entryId, status: 'playing', positionMs: 3000, at: clock.now(), handoffId: trial.id })
      expect(await pending).toEqual({ ok: true, version: trialVersion + 1 })
      await sessionsModule.stop!()
      const [stored] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
      expect(stored).toMatchObject({
        version: trialVersion + 1, state: { state: { activeDeviceId: receiver.deviceId, playing: true, stalled: false, positionMs: 3000 } },
      })
      expect(timers.pending()).toBe(0)
    })

    it('persists only the live source during preparation and shutdown', async () => {
      const { clock, timers, source, receiver, before } = await playback()
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000)
      await prepare(receiver)
      const stored = async () => (await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id)))[0]
      await eventually(stored, (row) => expect(row).toMatchObject({
        version: before.version, state: { state: { activeDeviceId: source.deviceId, playing: true, stalled: false } },
      }))
      clock.advance(5000)
      await sessionsModule.stop!()
      expect(await pending).toEqual({ ok: false, error: 'server_stopped' })
      expect(await stored()).toMatchObject({ version: before.version, state: { state: before.state } })
      expect(timers.pending()).toBe(0)
    })

    it('selects a receiver immediately when there is no current song', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const source = await device('handoff-source')
      const receiver = await device('handoff-receiver')
      expect(await source.handoff(receiver.deviceId, clock.now() + 14_000)).toEqual({ ok: true, version: 1 })
      expectFinalStateBeforeAck(source, 1)
      expect(await receiver.state(1)).toMatchObject({ current: null, activeDeviceId: receiver.deviceId, playing: false, stalled: false })
      expect(timers.pending()).toBe(0)
    })

    it('retargets a host handoff when a guest skips and directs later volume changes to the new output', async () => {
      const { clock, source, receiver } = await playback()
      expect(await source.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id) })
      const guest = remotes.guestFor(joined.guestToken)
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000)
      await prepare(receiver)
      expect(await guestCommand(guest, { commandId: 'skip', command: { type: 'next' } })).toMatchObject({ ok: true })
      const second = await prepare(receiver, 2)
      expect(second.entry.id).toBe('handoff-album.1')
      receiver.socket.emit('session:report', { entryId: second.entry.id, status: 'playing', positionMs: 0, at: clock.now(), handoffId: second.id })
      expect(await pending).toMatchObject({ ok: true })
      expect(await guestCommand(guest, { commandId: 'volume', command: { type: 'setVolume', value: 0.32 } })).toMatchObject({ ok: true })
      expect((await getSnapshot(user.id)).state).toMatchObject({
        current: { id: second.entry.id }, activeDeviceId: receiver.deviceId, volumes: { [receiver.deviceId]: 0.32 },
      })
      expect(await remotes.poll(guest, {}, new AbortController().signal)).toMatchObject({ deviceName: 'Device handoff-receiver', volume: 0.32 })
    })

    it('keeps a detached device out of a shared handoff and protects the scope during preparation', async () => {
      const { clock, source, receiver, trialVersion, entryId } = await playback()
      const other = await device('handoff-detached')
      expect(await other.socket.emitWithAck('session:detach', {})).toMatchObject({ ok: true })
      expect(await source.handoff(other.deviceId, clock.now() + 14_000)).toEqual({ ok: false, error: 'device_unavailable' })
      expect(await other.handoff(receiver.deviceId, clock.now() + 14_000)).toEqual({ ok: false, error: 'device_unavailable' })
      const pending = source.handoff(receiver.deviceId, clock.now() + 14_000)
      const trial = await prepare(receiver)
      expect(await receiver.socket.emitWithAck('session:detach', {})).toEqual({ ok: false, error: 'handoff_busy' })
      expect(await other.socket.emitWithAck('session:attach', { bringQueue: true })).toEqual({ ok: false, error: 'handoff_busy' })
      expect(await other.socket.emitWithAck('session:attach', {})).toMatchObject({
        ok: true, snapshot: { scope: { type: 'shared' }, state: { activeDeviceId: source.deviceId } },
      })
      receiver.socket.emit('session:report', { entryId, status: 'playing', positionMs: 3000, at: clock.now(), handoffId: trial.id })
      expect(await pending).toEqual({ ok: true, version: trialVersion })
    })

    it('keeps immediate transfer, detach and bring-queue attach for clients that use ordinary commands', async () => {
      const { clock, timers, source, receiver, trialVersion } = await playback()
      expect(await source.send({ type: 'transfer', deviceId: receiver.deviceId })).toEqual({ ok: true, version: trialVersion })
      expect(await receiver.state(trialVersion)).toMatchObject({ activeDeviceId: receiver.deviceId, positionMs: 3000, playing: true, stalled: false })
      clock.advance(2000)
      const detached = await receiver.socket.emitWithAck('session:detach', {})
      expect(detached).toMatchObject({
        ok: true, snapshot: { scope: { type: 'device', deviceId: receiver.deviceId }, state: { activeDeviceId: receiver.deviceId, playing: true, stalled: false } },
      })
      expect(await source.state(trialVersion + 1)).toMatchObject({ activeDeviceId: null, playing: false, positionMs: 5000 })
      clock.advance(2000)
      expect(await receiver.socket.emitWithAck('session:attach', { bringQueue: true })).toMatchObject({
        ok: true, snapshot: { scope: { type: 'shared' }, state: { activeDeviceId: receiver.deviceId, playing: true, stalled: false } },
      })
      const attached = await source.state(trialVersion + 2)
      expect(attached).toMatchObject({ activeDeviceId: receiver.deviceId, playing: true })
      expect(positionAt(attached, clock.now())).toBe(7000)
      expect(timers.pending()).toBe(0)
    })
  })

  describe('sleep timer', () => {
    const minutes = (count: number) => count * 60_000

    it('pauses the session when a timer set from another device runs out, on the device that plays', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const tv = await device('device-tv-0041')
      const phone = await device('device-ph-0041', { canPlay: false })
      await tv.send(playAlbum())
      expect(await phone.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(30) } })).toEqual({ ok: true, version: 2 })
      expect((await tv.state(2)).sleepTimer).toEqual({ kind: 'time', endsAt: clock.now() + minutes(30), durationMs: minutes(30) })
      expect(timers.delays()).toEqual([minutes(30)])

      clock.advance(minutes(30))
      timers.fireAll()
      const stopped = await tv.state(3)
      expect(stopped).toMatchObject({ playing: false, activeDeviceId: 'device-tv-0041', anchorAt: clock.now() })
      expect(stopped.sleepTimer).toBeUndefined()
      expect(await phone.state(3)).toEqual(stopped)
    })

    it('waits for the rest when woken early, and does nothing for a timer replaced meanwhile', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const a = await device('device-a-0042')
      await a.send(playAlbum())
      await a.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(10) } })
      await a.state(2)
      clock.advance(minutes(4))
      timers.fireAll()
      await eventually(() => timers.delays(), (delays) => expect(delays).toEqual([minutes(6)]))
      expect((await getSnapshot(user.id)).state).toMatchObject({ playing: true, sleepTimer: { kind: 'time' } })
    })

    it('cancels the scheduled stop when the timer is replaced, turned off or set to the end of a song', async () => {
      stoppedClock()
      const timers = manualTimers()
      const a = await device('device-a-0043')
      await a.send(playAlbum())
      await a.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(30) } })
      await a.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(5) } })
      expect(timers.delays()).toEqual([minutes(5)])
      await a.send({ type: 'setSleepTimer', timer: { kind: 'track' } })
      expect(timers.pending()).toBe(0)
      await a.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(5) } })
      await a.send({ type: 'setSleepTimer', timer: null })
      expect(timers.pending()).toBe(0)
      expect((await a.state(6)).sleepTimer).toBeUndefined()
    })

    it('stops at the end of the song on the server too, for a device that only says the song ended', async () => {
      const a = await device('device-a-0044')
      await a.send(playAlbum())
      await a.send({ type: 'setSleepTimer', timer: { kind: 'track' } })
      const before = await a.state(2)
      await a.send({ type: 'trackEnded', entryId: before.current!.id })
      const after = await a.state(3)
      expect(after).toMatchObject({ playing: false, positionMs: 0, current: { trackId: album.tracks[1]!.recordingId } })
      expect(after.sleepTimer).toBeUndefined()
    })

    it('keeps the timer through a restart, and stops one that ran out meanwhile as soon as the session loads', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const a = await device('device-a-0045', { canPlay: false })
      const tv = await device('device-tv-0045')
      await tv.send(playAlbum())
      await a.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(1) } })
      await a.state(2)
      await sessionsModule.stop!()
      expect(timers.pending()).toBe(0)
      expect((await getSnapshot(user.id)).state.sleepTimer).toEqual({ kind: 'time', endsAt: clock.now() + minutes(1), durationMs: minutes(1) })

      await sessionsModule.stop!()
      clock.advance(minutes(2))
      await getSnapshot(user.id)
      expect(timers.delays()).toContain(0)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), (snapshot) => {
        expect(snapshot.state.playing).toBe(false)
        expect(snapshot.state.sleepTimer).toBeUndefined()
      })
    })
  })

  it('starts the grace period for an active device that is not connected when a session loads', async () => {
    configureSessions({ deviceGraceMs: 100 })
    const a = await device('device-a-0010')
    await a.send(playAlbum())
    await a.state(1)
    a.socket.disconnect()
    await sessionsModule.stop!()
    const b = await device('device-b-0010')
    // Whether the clock stopped first depends on when the disconnect was handled.
    await eventually(() => b.states().at(-1)?.state, (state) => expect(state).toMatchObject({ activeDeviceId: null, playing: false, stalled: false }))
  })

  it('takes durations from the database and drops tracks that cannot be played', async () => {
    const partial = await createAlbum({ owned: [0, 2], tracks: [{ title: 'One', durationMs: 100_000 }, { title: 'Two' }, { title: 'Three', durationMs: 300_000 }] })
    const merged = newId()
    await db.insert(recordings).values({ id: merged, title: 'Old', artistCredit: 'x', titleKey: matchKey('Old'), matchKey: 'x|old', mergedIntoId: partial.tracks[0]!.recordingId })
    const a = await device('device-a-0011')
    const tracks: QueueSeed[] = [
      { trackId: newId(), durationMs: 5 },
      { trackId: partial.tracks[1]!.recordingId, albumId: partial.albumId, durationMs: 5 },
      { trackId: partial.tracks[2]!.recordingId, albumId: partial.albumId, durationMs: 5, state: 'preparing' },
      { trackId: merged, albumId: newId(), durationMs: 5 },
    ]
    expect(await a.send({ type: 'playTracks', tracks, startIndex: 1, seed: 1 }, 'checked')).toEqual({ ok: true, version: 1 })
    expect((await a.state(1)).current).toEqual({ id: 'checked.0', trackId: partial.tracks[2]!.recordingId, albumId: partial.albumId, durationMs: 300_000, state: 'ready' })
    expect(a.queues()[0]!.queue.queue).toEqual([{ id: 'checked.1', trackId: partial.tracks[0]!.recordingId, albumId: null, durationMs: 100_000, state: 'ready' }])

    expect(await a.send({ type: 'enqueue', tracks: tracks.slice(0, 2), placement: 'next' })).toEqual({ ok: false, error: 'nothing_playable' })
    expect(await a.send({ type: 'playTracks', tracks: tracks.slice(0, 2), seed: 1 })).toEqual({ ok: false, error: 'nothing_playable' })
  })

  it('refuses to grow the queue past QUEUE_LIMIT, counting the tracks it trusts', async () => {
    const a = await device('device-a-0019')
    const many = (count: number) => Array.from({ length: count }, (_, index) => seeds()[index % album.tracks.length]!)
    await a.send(playAlbum())
    expect(await a.send({ type: 'enqueue', tracks: many(COMMAND_TRACK_LIMIT), placement: 'last' })).toMatchObject({ ok: true })
    // Unplayable tracks are dropped before counting, so this one fits exactly.
    const room = QUEUE_LIMIT - (album.tracks.length - 1) - COMMAND_TRACK_LIMIT
    const fits = [...many(room), { trackId: newId(), durationMs: 1 }]
    expect(await a.send({ type: 'enqueue', tracks: fits, placement: 'next' })).toMatchObject({ ok: true })
    const queued = async () => {
      const { queue } = await getSnapshot(user.id)
      return queue.manual.length + queue.queue.length
    }
    expect(await queued()).toBe(QUEUE_LIMIT)

    expect(await a.send({ type: 'enqueue', tracks: many(1), placement: 'last' })).toEqual({ ok: false, error: 'queue_full' })
    expect(await a.send({ type: 'enqueue', tracks: many(2), placement: 'next' })).toEqual({ ok: false, error: 'queue_full' })
    expect(await queued()).toBe(QUEUE_LIMIT)
    // A new context keeps what was queued by hand, so the queue is still full.
    expect(await a.send({ type: 'playTracks', tracks: many(2), seed: 1 })).toMatchObject({ ok: true })
    expect((await getSnapshot(user.id)).queue.queue).toHaveLength(1)
    expect(await a.send({ type: 'clearQueue' })).toMatchObject({ ok: true })
    expect(await queued()).toBe(1)
  })

  it('acks commands past the rate limit rate_limited without applying them', async () => {
    const a = await device('device-a-0020')
    expect(await a.send(playAlbum())).toEqual({ ok: true, version: 1 })
    const acks = await Promise.all(Array.from({ length: 60 }, (_, index) => a.send({ type: 'seek', positionMs: (index + 1) * 1000 })))
    // The burst left 39 tokens; one or two more may refill while the rest arrive.
    expect(acks.slice(0, 39).every((ack) => ack.ok)).toBe(true)
    const limited = acks.filter((ack) => !ack.ok)
    expect(limited.length).toBeGreaterThanOrEqual(15)
    expect(limited).toEqual(limited.map(() => ({ ok: false, error: 'rate_limited' })))
    // Every seek that went through moved the position, and none of the others did.
    expect((await getSnapshot(user.id)).version).toBe(1 + acks.length - limited.length)
  })

  it('checks the host’s current acquisition entitlement for guest playback and attributes requests to the host', async () => {
    const catalog = await createAlbum({ tracks: [{ title: 'Available on demand' }, { title: 'Another song' }] })
    const tracks = catalog.tracks.map(({ recordingId }) => ({ trackId: recordingId, albumId: catalog.albumId, durationMs: 1 }))
    for (const track of tracks) onDemand.add(track.trackId)
    const host = await device('speaker-guest')
    await host.socket.emitWithAck('session:jam', { action: 'start' })
    const joined = await remotes.join({ token: remotes.tokenForHost(user.id) })
    const guest = remotes.guestFor(joined.guestToken)
    const command = { type: 'playTracks', tracks, seed: 1 } as const
    await db.update(users).set({ canAcquire: false }).where(eq(users.id, user.id))
    expect(await guestCommand(guest, { commandId: 'denied', command })).toEqual({ ok: false, error: 'nothing_playable' })
    expect(requestRecording).not.toHaveBeenCalled()
    await db.update(users).set({ canAcquire: true }).where(eq(users.id, user.id))
    expect(await guestCommand(guest, { commandId: 'granted', command })).toMatchObject({ ok: true })
    await eventually(() => vi.mocked(requestRecording).mock.calls.map(([request]) => request), requests => expect(requests).toEqual([
      { userId: user.id, recordingId: tracks[0]!.trackId, albumId: catalog.albumId, origin: 'play' },
      { userId: user.id, recordingId: tracks[1]!.trackId, albumId: catalog.albumId, origin: 'prefetch' },
    ]))
    expect((await getSnapshot(user.id)).state.current).toMatchObject({ addedBy: guest.id, state: 'preparing' })
    await markRecordingReady(tracks[0]!.trackId)
    expect((await getSnapshot(user.id)).state.current).toMatchObject({ addedBy: guest.id, state: 'ready' })
  })

  it('prepares on-demand tracks and follows them to ready or failed', async () => {
    const remote = await createAlbum({ tracks: [{ title: 'Far' }, { title: 'Farther' }, { title: 'Farthest' }] })
    const [far, farther, farthest] = remote.tracks.map((track) => track.recordingId) as [string, string, string]
    for (const id of [far, farther, farthest]) onDemand.add(id)
    const a = await device('device-a-0012')
    const tracks = [far, album.tracks[0]!.recordingId, farther, farthest].map((trackId) => ({ trackId, albumId: remote.albumId, durationMs: 1 }))
    await a.send({ type: 'playTracks', tracks, seed: 1 })
    const state = await a.state(1)
    expect(state).toMatchObject({ stalled: true, playing: true, current: { trackId: far, state: 'preparing' } })
    // The current entry as `play`, the next ones as `prefetch`; the owned one needs nothing.
    const requests = () => vi.mocked(requestRecording).mock.calls.map(([request]) => [request.recordingId, request.origin])
    await eventually(requests, (value) => expect(value).toEqual([[far, 'play'], [farther, 'prefetch'], [farthest, 'prefetch']]))
    expect(vi.mocked(requestRecording).mock.calls[0]![0]).toEqual({ userId: user.id, recordingId: far, albumId: remote.albumId, origin: 'play' })

    await markRecordingReady(far)
    expect(await a.state(2)).toMatchObject({ stalled: false, current: { trackId: far, state: 'ready' } })
    await markRecordingFailed(farther)
    await a.state(3)
    expect(a.queues().at(-1)!.queue.queue.map((entry) => [entry.trackId, entry.state])).toEqual([
      [album.tracks[0]!.recordingId, 'ready'], [farther, 'failed'], [farthest, 'preparing'],
    ])
    await a.send({ type: 'next' })
    await a.send({ type: 'next' })
    expect((await a.state(5)).current).toMatchObject({ trackId: farthest, state: 'preparing' })
    // Once current, a prefetched entry is asked for again as what the user waits for.
    await eventually(requests, (value) => expect(value).toEqual([[far, 'play'], [farther, 'prefetch'], [farthest, 'prefetch'], [farthest, 'play']]))

    // A session loaded from the database re-checks its preparing entries.
    await sessionsModule.stop!()
    const root = await createLibraryRoot()
    await db.insert(mediaFiles).values({ id: newId(), rootId: root.id, relPath: 'farthest.flac', size: 1, mtime: new Date(), container: 'flac', codec: 'flac', durationMs: 1000, recordingId: farthest })
    expect((await getSnapshot(user.id)).state).toMatchObject({ stalled: false, current: { trackId: farthest, state: 'ready' } })
  })

  describe('on demand', () => {
    /** An album of `count` tracks the server has no file for, all on demand. */
    async function remoteAlbum(count: number) {
      const remote = await createAlbum({ tracks: Array.from({ length: count }, (_, index) => ({ title: `Remote ${index + 1}` })) })
      const ids = remote.tracks.map((track) => track.recordingId)
      for (const id of ids) onDemand.add(id)
      return { albumId: remote.albumId, ids, seeds: ids.map((trackId) => ({ trackId, albumId: remote.albumId, durationMs: 1 })) }
    }
    const requests = () => vi.mocked(requestRecording).mock.calls.map(([request]) => [request.recordingId, request.origin])
    const queued = (peer: Peer) => peer.queues().at(-1)!.queue.queue.map((entry) => [entry.trackId, entry.state])
    const stops = (peer: Peer) => (peer.events('event') as ServerEvent[]).filter((event) => event.type === 'playback.unavailable')

    it('keeps on-demand tracks out of the queue of a user who may not have tracks fetched', async () => {
      const remote = await remoteAlbum(1)
      const member = await newUser()
      const a = await device('device-a-0030', { token: member.token })
      const owned = album.tracks[0]!.recordingId
      const tracks = [{ trackId: owned, albumId: album.albumId, durationMs: 1 }, ...remote.seeds]
      expect(await a.send({ type: 'playTracks', tracks, startIndex: 1, seed: 1 })).toEqual({ ok: true, version: 1 })
      expect((await a.state(1)).current).toMatchObject({ trackId: owned, state: 'ready' })
      expect(a.queues()[0]!.queue.queue).toEqual([])
      expect(await a.send({ type: 'enqueue', tracks: remote.seeds, placement: 'next' })).toEqual({ ok: false, error: 'nothing_playable' })
      expect(requestRecording).not.toHaveBeenCalled()
    })

    it('prepares the current entry and the next five, current first, in queue order', async () => {
      const remote = await remoteAlbum(13)
      const a = await device('device-a-0031')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      const expected = remote.ids.slice(0, 6).map((id, index) => [id, index === 0 ? 'play' : 'prefetch'])
      await eventually(requests, (value) => expect(value).toEqual(expected))

      await a.send({ type: 'next' })
      await eventually(requests, (value) => expect(value).toEqual([...expected, [remote.ids[1], 'play'], [remote.ids[6], 'prefetch']]))
    })

    it('marks a prefetched entry that fails quietly while the current one loads, and skips it when reached', async () => {
      const remote = await remoteAlbum(4)
      const [first, second, third, fourth] = remote.ids as [string, string, string, string]
      const a = await device('device-a-0032')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      await markRecordingFailed(third)
      // The current entry still loads, playing; only the third is marked.
      expect(await a.state(2)).toMatchObject({ playing: true, stalled: true, current: { trackId: first, state: 'preparing' } })
      expect(queued(a)).toEqual([[second, 'preparing'], [third, 'failed'], [fourth, 'preparing']])

      await markRecordingReady(first)
      await markRecordingReady(second)
      await a.state(4)
      await a.send({ type: 'trackEnded', entryId: (await a.state(4)).current!.id })
      expect((await a.state(5)).current).toMatchObject({ trackId: second, state: 'ready' })
      await a.send({ type: 'trackEnded', entryId: (await a.state(5)).current!.id })
      expect(await a.state(6)).toMatchObject({ playing: true, current: { trackId: fourth, state: 'preparing' } })
      // Nothing was said to the user at any point, other than why the third failed.
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(a.events('event')).toEqual([{ type: 'playback.failed', trackId: third, failure: 'error' }])
    })

    it('waits on an entry whose fetch has no answer yet rather than moving past it', async () => {
      // A provider that answers busy has its start queued again: no outcome reaches the session.
      const remote = await remoteAlbum(2)
      const [first] = remote.ids as [string, string]
      const a = await device('device-a-0033')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(a.states().at(-1)!.state).toMatchObject({ playing: true, stalled: true, current: { trackId: first, state: 'preparing' } })
      expect(requests().filter(([id]) => id === first)).toEqual([[first, 'play']])
      await markRecordingReady(first)
      expect((await a.state(2)).current).toMatchObject({ trackId: first, state: 'ready' })
    })

    it('pauses with one notice after three current entries fail in a row, keeping the queue', async () => {
      const remote = await remoteAlbum(10)
      const ids = remote.ids
      const a = await device('device-a-0034')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      await markRecordingFailed(ids[0]!)
      expect(await a.state(2)).toMatchObject({ playing: true, current: { trackId: ids[1] } })
      await markRecordingFailed(ids[1]!)
      expect(await a.state(3)).toMatchObject({ playing: true, current: { trackId: ids[2] } })
      await markRecordingFailed(ids[2]!)
      expect(await a.state(4)).toMatchObject({ playing: false, stalled: false, current: { trackId: ids[2], state: 'failed' } })
      expect(queued(a).map(([id]) => id)).toEqual(ids.slice(3))
      await eventually(() => stops(a), (events) => expect(events).toEqual([{ type: 'playback.unavailable', trackId: ids[2], kind: 'failures', reason: null }]))

      // Play moves on from the failed entry, and the count starts again.
      await a.send({ type: 'play' })
      expect(await a.state(5)).toMatchObject({ playing: true, current: { trackId: ids[3], state: 'preparing' } })
      await markRecordingFailed(ids[3]!)
      await markRecordingFailed(ids[4]!)
      expect(await a.state(7)).toMatchObject({ playing: true, current: { trackId: ids[5], state: 'preparing' } })
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(stops(a)).toHaveLength(1)
    })

    it('counts failures in a row only: a track that became ready in between starts the count again', async () => {
      const remote = await remoteAlbum(6)
      const ids = remote.ids
      const a = await device('device-a-0035')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      await markRecordingFailed(ids[0]!)
      await markRecordingFailed(ids[1]!)
      await markRecordingReady(ids[2]!)
      const playing = await a.state(4)
      expect(playing.current).toMatchObject({ trackId: ids[2], state: 'ready' })
      await a.send({ type: 'trackEnded', entryId: playing.current!.id })
      await markRecordingFailed(ids[3]!)
      await markRecordingFailed(ids[4]!)
      expect(await a.state(7)).toMatchObject({ playing: true, current: { trackId: ids[5], state: 'preparing' } })
      expect(stops(a)).toEqual([])
    })

    it('skips tracks the provider does not have and plays on', async () => {
      const remote = await remoteAlbum(6)
      const ids = remote.ids
      const a = await device('device-a-0036')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      for (const [index, id] of ids.slice(0, 4).entries()) {
        await markRecordingFailed(id, { failure: 'unavailable' })
        expect(await a.state(2 + index)).toMatchObject({ playing: true, current: { trackId: ids[index + 1], state: 'preparing' } })
      }
      // Each was said why, before the state that skipped it, and playback never stopped.
      expect(a.events('event')).toEqual(ids.slice(0, 4).map((trackId) => ({ type: 'playback.failed', trackId, failure: 'unavailable' })))
      await markRecordingReady(ids[4]!)
      expect((await a.state(6)).current).toMatchObject({ trackId: ids[4], state: 'ready' })
      expect(stops(a)).toEqual([])
    })

    it('pauses once five different songs in a row are not available, keeping the rest of the queue', async () => {
      const remote = await remoteAlbum(8)
      const ids = remote.ids
      const a = await device('device-a-0041')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      for (const [index, id] of ids.slice(0, 4).entries()) {
        await markRecordingFailed(id, { failure: 'unavailable' })
        expect(await a.state(2 + index)).toMatchObject({ playing: true, current: { trackId: ids[index + 1] } })
      }
      await markRecordingFailed(ids[4]!, { failure: 'unavailable' })
      expect(await a.state(6)).toMatchObject({ playing: false, stalled: false, current: { trackId: ids[4], state: 'failed' } })
      expect(queued(a).map(([id]) => id)).toEqual(ids.slice(5))
      expect(stops(a)).toEqual([{ type: 'playback.unavailable', trackId: ids[4], kind: 'unavailable', reason: null }])

      // Play moves on from it, and the count starts again.
      await a.send({ type: 'play' })
      expect(await a.state(7)).toMatchObject({ playing: true, current: { trackId: ids[5], state: 'preparing' } })
      await markRecordingFailed(ids[5]!, { failure: 'unavailable' })
      expect(await a.state(8)).toMatchObject({ playing: true, current: { trackId: ids[6] } })
      expect(stops(a)).toHaveLength(1)
    })

    it('counts songs passed over with the one that failed, a repeated song once, and starts again after a delivery', async () => {
      const remote = await remoteAlbum(8)
      const ids = remote.ids
      const [first, second] = remote.seeds as [QueueSeed, QueueSeed]
      const a = await device('device-a-0042')
      // The same two songs three times over, then the rest.
      await a.send({ type: 'playTracks', tracks: [first, second, first, second, first, second, ...remote.seeds.slice(2)], seed: 1 })
      await a.state(1)
      await markRecordingFailed(ids[0]!, { failure: 'unavailable' })
      await markRecordingFailed(ids[1]!, { failure: 'unavailable' })
      // Six entries passed, but two songs.
      expect(await a.state(3)).toMatchObject({ playing: true, current: { trackId: ids[2] } })
      await markRecordingFailed(ids[2]!, { failure: 'unavailable' })
      await a.state(4)
      // A fetch further down delivers: the run is over.
      await markRecordingReady(ids[7]!)
      await a.state(5)
      for (const id of ids.slice(3, 6)) await markRecordingFailed(id, { failure: 'unavailable' })
      expect(await a.state(8)).toMatchObject({ playing: true, current: { trackId: ids[6], state: 'preparing' } })
      expect(stops(a)).toEqual([])
    })

    it('stops once nothing after a track the provider does not have is playable, and says so once', async () => {
      const remote = await remoteAlbum(4)
      const ids = remote.ids
      const a = await device('device-a-0037')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      // The ones fetched ahead fail first, quietly.
      for (const id of ids.slice(1)) await markRecordingFailed(id, { failure: 'unavailable' })
      expect(await a.state(4)).toMatchObject({ playing: true, current: { trackId: ids[0], state: 'preparing' } })
      expect(stops(a)).toEqual([])
      await markRecordingFailed(ids[0]!, { failure: 'unavailable' })
      expect(await a.state(5)).toMatchObject({ playing: false, current: { trackId: ids[0], state: 'failed' } })
      await eventually(() => stops(a), (events) => expect(events).toEqual([{ type: 'playback.unavailable', trackId: ids[0], kind: 'exhausted', reason: null }]))
    })

    it('says so once when songs not to be had are skipped one by one to the end of the queue', async () => {
      const remote = await remoteAlbum(3)
      const ids = remote.ids
      const a = await device('device-a-0040')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      await markRecordingFailed(ids[0]!, { failure: 'unavailable' })
      await markRecordingFailed(ids[1]!, { failure: 'unavailable' })
      expect(await a.state(3)).toMatchObject({ playing: true, current: { trackId: ids[2], state: 'preparing' } })
      expect(queued(a)).toEqual([])
      await markRecordingFailed(ids[2]!, { failure: 'unavailable' })
      expect(await a.state(4)).toMatchObject({ playing: false, current: { trackId: ids[2], state: 'failed' } })
      await eventually(() => stops(a), (events) => expect(events).toEqual([{ type: 'playback.unavailable', trackId: ids[2], kind: 'exhausted', reason: null }]))
    })

    it('says nothing more than why when the last track of the queue is not available', async () => {
      const remote = await remoteAlbum(1)
      const a = await device('device-a-0038')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      await markRecordingFailed(remote.ids[0]!, { failure: 'unavailable' })
      expect(await a.state(2)).toMatchObject({ playing: false, current: { trackId: remote.ids[0], state: 'failed' } })
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(a.events('event')).toEqual([{ type: 'playback.failed', trackId: remote.ids[0], failure: 'unavailable' }])
    })

    it('leaves an entry further down that failed in an outage preparing, and asks again once the current entry changes', async () => {
      const remote = await remoteAlbum(4)
      const ids = remote.ids
      const a = await device('device-a-0043')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      await eventually(requests, (value) => expect(value).toHaveLength(4))
      await markRecordingFailed(ids[2]!, { failure: 'outage', reason: 'Fetching is down.' })
      // Not marked, and nothing new to show: only why it failed was said.
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(queued(a)).toEqual([[ids[1], 'preparing'], [ids[2], 'preparing'], [ids[3], 'preparing']])
      expect(a.events('event')).toEqual([{ type: 'playback.failed', trackId: ids[2], failure: 'outage' }])
      await markRecordingReady(ids[0]!)
      await a.state(2)
      expect(requests().filter(([id]) => id === ids[2])).toHaveLength(1)
      // The first song plays out: the current entry changed, so it is asked for again.
      await a.send({ type: 'trackEnded', entryId: (await a.state(2)).current!.id })
      await eventually(requests, (value) => expect(value.filter(([id]) => id === ids[2])).toHaveLength(2))
    })

    it('puts songs skipped as not available back to preparing when their failure turns out to be an outage', async () => {
      const remote = await remoteAlbum(4)
      const ids = remote.ids
      const a = await device('device-a-0044')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      await markRecordingFailed(ids[2]!, { failure: 'unavailable' })
      await a.state(2)
      expect(queued(a)).toEqual([[ids[1], 'preparing'], [ids[2], 'failed'], [ids[3], 'preparing']])
      await markRecordingFailed(ids[0]!, { failure: 'outage', reason: 'Fetching is down.' })
      expect(await a.state(3)).toMatchObject({ playing: false, current: { trackId: ids[0], state: 'failed' } })
      const asked = requests().length
      // The provider was marked failing, and the miss that grayed the third is gone.
      await markRecordingRestored(ids[2]!)
      await a.state(4)
      expect(queued(a)).toEqual([[ids[1], 'preparing'], [ids[2], 'preparing'], [ids[3], 'preparing']])
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(requests()).toHaveLength(asked)
      // Playing again moves on and asks for the restored song again (the fourth's first request is still out).
      await a.send({ type: 'play' })
      expect((await a.state(5)).current).toMatchObject({ trackId: ids[1], state: 'preparing' })
      await eventually(requests, (value) => expect(value.slice(asked)).toEqual([[ids[1], 'play'], [ids[2], 'prefetch']]))
    })

    it('pauses on the first failure of an outage, with its reason, and fetches nothing more', async () => {
      const remote = await remoteAlbum(4)
      const ids = remote.ids
      const a = await device('device-a-0039')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)
      await eventually(requests, (value) => expect(value).toHaveLength(4))
      await markRecordingFailed(ids[0]!, { failure: 'outage', reason: 'Fetching is down.' })
      expect(await a.state(2)).toMatchObject({ playing: false, current: { trackId: ids[0], state: 'failed' } })
      expect(queued(a).map(([id]) => id)).toEqual(ids.slice(1))
      expect(a.events('event')).toEqual([
        { type: 'playback.failed', trackId: ids[0], failure: 'outage' },
        { type: 'playback.unavailable', trackId: ids[0], kind: 'outage', reason: 'Fetching is down.' },
      ])
    })

    it('keeps a newly-ready on-demand track stalled at 0 when the active device is away, and starts at 0 on reconnect', async () => {
      const timers = manualTimers()
      const clock = stoppedClock()
      const remote = await remoteAlbum(1)
      const a = await device('device-a-0050')
      const b = await device('device-b-0050')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await b.state(1)

      // Active device disconnects while the on-demand track is still preparing.
      a.socket.disconnect()
      await eventually(() => b.lastDevices()?.map((item) => item.id), (value) => expect(value).toEqual(['device-b-0050']))
      expect(timers.pending()).toBe(1)

      // Track becomes ready while the active device is in its grace period.
      clock.advance(5_000)
      await markRecordingReady(remote.ids[0]!)
      expect(await b.state(2)).toMatchObject({ stalled: true, positionMs: 0, current: { trackId: remote.ids[0], state: 'ready' } })

      // Active device reconnects 15s later within grace: starts at 0, not 15s in.
      clock.advance(15_000)
      const back = await open('device-a-0050')
      const hello = await back.hello()
      expect(hello.snapshot.state).toMatchObject({
        activeDeviceId: 'device-a-0050',
        playing: true,
        stalled: false,
        positionMs: 0,
        anchorAt: clock.now(),
      })
      await sessionsModule.stop!()
      expect(await db.select({ msPlayed: plays.msPlayed }).from(plays).where(eq(plays.userId, user.id))).toEqual([])
    })

    it('resets an unconfirmed newly-ready track to 0 when a silently dead active device drops and reconnects', async () => {
      const timers = manualTimers()
      const clock = stoppedClock()
      const remote = await remoteAlbum(1)
      const a = await device('device-a-0051')
      const b = await device('device-b-0051')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await b.state(1)

      // Track becomes ready while the active device's socket is silently gone (not detected for 15s).
      await markRecordingReady(remote.ids[0]!)
      const readyState = await b.state(2)
      expect(readyState).toMatchObject({ stalled: false, positionMs: 0, current: { trackId: remote.ids[0], state: 'ready' } })

      // 15s later heartbeat times out and the socket disconnects, never having reported `playing`.
      clock.advance(15_000)
      a.socket.disconnect()
      await eventually(() => b.lastDevices()?.map((item) => item.id), (value) => expect(value).toEqual(['device-b-0051']))
      expect(await b.state(3)).toMatchObject({ stalled: true, positionMs: 0 })

      // Another 15s later (30s after ready), device reconnects within grace: starts at 0, not 30s in.
      clock.advance(15_000)
      const back = await open('device-a-0051')
      const hello = await back.hello()
      expect(hello.snapshot.state).toMatchObject({
        activeDeviceId: 'device-a-0051',
        playing: true,
        stalled: false,
        positionMs: 0,
        anchorAt: clock.now(),
      })
      expect(timers.pending()).toBe(0)
      await sessionsModule.stop!()
      expect(await db.select({ msPlayed: plays.msPlayed }).from(plays).where(eq(plays.userId, user.id))).toEqual([])
    })

    it('resumes advancing normally across reconnect once the active device confirmed playing a newly-ready track', async () => {
      const timers = manualTimers()
      const clock = stoppedClock()
      const remote = await remoteAlbum(1)
      const a = await device('device-a-0052')
      const b = await device('device-b-0052')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await b.state(1)

      await markRecordingReady(remote.ids[0]!)
      const readyState = await b.state(2)
      // Active device confirms it started playing (within drift threshold, so no syncPosition needed).
      clock.advance(500)
      a.socket.emit('session:report', { entryId: readyState.current!.id, status: 'playing', positionMs: 500, at: clock.now() })
      await new Promise((resolve) => setTimeout(resolve, 30))

      clock.advance(4_500)
      a.socket.disconnect()
      await eventually(() => b.lastDevices()?.map((item) => item.id), (value) => expect(value).toEqual(['device-b-0052']))
      expect(await b.state(3)).toMatchObject({ stalled: true, positionMs: 5_000 })

      // Its player played on through the drop, and its hello says where it is.
      clock.advance(3_000)
      const back = await open('device-a-0052')
      const hello = await back.hello(true, true, { entryId: readyState.current!.id, positionMs: 8_000, at: clock.now() })
      expect(hello.snapshot.state).toMatchObject({
        activeDeviceId: 'device-a-0052',
        playing: true,
        stalled: false,
        positionMs: 8_000,
        anchorAt: clock.now(),
      })
      expect(timers.pending()).toBe(0)
    })

    it('stalls at 0 when recheck marks a preparing entry ready while the active device is not connected', async () => {
      const timers = manualTimers()
      const clock = stoppedClock()
      const remote = await remoteAlbum(1)
      const a = await device('device-a-0053')
      await a.send({ type: 'playTracks', tracks: remote.seeds, seed: 1 })
      await a.state(1)

      // Server restarts; file lands while the server was down and the active device is still away.
      await sessionsModule.stop!()
      a.socket.disconnect()
      const root = await createLibraryRoot()
      await db.insert(mediaFiles).values({ id: newId(), rootId: root.id, relPath: 'recheck-ready.flac', size: 1, mtime: new Date(), container: 'flac', codec: 'flac', durationMs: 180_000, recordingId: remote.ids[0]! })

      // Another device loads the session first, triggering recheck while active device a is away.
      const b = await device('device-b-0053')
      expect((await getSnapshot(user.id)).state).toMatchObject({
        activeDeviceId: 'device-a-0053',
        playing: true,
        stalled: true,
        positionMs: 0,
        current: { trackId: remote.ids[0], state: 'ready' },
      })
      expect(timers.pending()).toBe(1)

      // Active device reconnects 12s later: starts at 0, not 12s in.
      clock.advance(12_000)
      const back = await open('device-a-0053')
      const hello = await back.hello()
      expect(hello.snapshot.state).toMatchObject({
        activeDeviceId: 'device-a-0053',
        playing: true,
        stalled: false,
        positionMs: 0,
        anchorAt: clock.now(),
      })
      void b
    })
  })

  it('follows a recording merged while its entry was preparing, taking its id and length', async () => {
    const stub = await createAlbum({ tracks: [{ title: 'Razorblade', durationMs: 207_000 }, { title: 'Juicebox', durationMs: 180_000 }] })
    const real = await createAlbum({ tracks: [{ title: 'Razorblade', durationMs: 209_226 }] })
    const [razorblade, juicebox] = stub.tracks.map((track) => track.recordingId) as [string, string]
    const delivered = real.tracks[0]!.recordingId
    for (const id of [razorblade, juicebox, delivered]) onDemand.add(id)
    const a = await device('device-a-0031')
    await a.send({ type: 'playTracks', tracks: [razorblade, juicebox].map((trackId) => ({ trackId, albumId: stub.albumId, durationMs: 1 })), seed: 1 }, 'merged')
    expect(await a.state(1)).toMatchObject({ current: { id: 'merged.0', trackId: razorblade, durationMs: 207_000, state: 'preparing' } })
    await eventually(() => vi.mocked(requestRecording).mock.calls.length, (count) => expect(count).toBe(2))

    // Acquisition links the file to the row it identified, merging the stub into it, and
    // answers for that row.
    await mergeRecording(razorblade, delivered)
    await db.update(albums).set({ mergedIntoId: real.albumId }).where(eq(albums.id, stub.albumId))
    const root = await createLibraryRoot()
    await db.insert(mediaFiles).values({ id: newId(), rootId: root.id, relPath: 'razorblade.flac', size: 1, mtime: new Date(), container: 'flac', codec: 'flac', durationMs: 209_226, recordingId: delivered })
    await markRecordingReady(delivered)
    await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state).toMatchObject({
      stalled: false,
      current: { id: 'merged.0', trackId: delivered, albumId: real.albumId, durationMs: 209_226, state: 'ready' },
    }))
    expect((await getSnapshot(user.id)).queue.queue).toEqual([{ id: 'merged.1', trackId: juicebox, albumId: real.albumId, durationMs: 180_000, state: 'preparing' }])
  })

  it('marks a preparing entry ready when the outcome carries the pre-merge stub id after the session refreshed to the surviving id', async () => {
    const stub = await createAlbum({ tracks: [{ title: 'You Broke Me First', durationMs: 170_000 }] })
    const real = await createAlbum({ tracks: [{ title: 'You Broke Me First', durationMs: 169_800 }] })
    const stubId = stub.tracks[0]!.recordingId
    const realId = real.tracks[0]!.recordingId
    for (const id of [stubId, realId]) onDemand.add(id)
    const a = await device('device-a-merged-outcome')
    await a.send({ type: 'playTracks', tracks: [{ trackId: stubId, albumId: stub.albumId, durationMs: 1 }], seed: 1 }, 'stub-play')
    expect(await a.state(1)).toMatchObject({ current: { id: 'stub-play.0', trackId: stubId, state: 'preparing' } })
    await eventually(() => vi.mocked(requestRecording).mock.calls.length, (count) => expect(count).toBe(1))

    // Merge the stub into the canonical recording, then trigger a session refresh (e.g. via
    // another recording's outcome or track refresh) so the session already holds `realId`.
    await mergeRecording(stubId, realId)
    await db.update(albums).set({ mergedIntoId: real.albumId }).where(eq(albums.id, stub.albumId))
    await markRecordingReady(newId())
    await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state.current).toMatchObject({
      id: 'stub-play.0', trackId: realId, albumId: real.albumId, state: 'preparing',
    }))

    // Acquisition jobs still carry the original `stubId` in `recording_ids` and announce ready
    // under `stubId`. The session must still resolve it to `realId` and become ready immediately.
    const root = await createLibraryRoot()
    await db.insert(mediaFiles).values({
      id: newId(), rootId: root.id, relPath: 'you-broke-me-first.m4a', size: 1, mtime: new Date(),
      container: 'mp4', codec: 'aac', bitrate: 320_000, durationMs: 169_800, recordingId: realId, albumId: real.albumId,
    })
    await markRecordingReady(stubId)
    await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state).toMatchObject({
      stalled: false,
      current: { id: 'stub-play.0', trackId: realId, albumId: real.albumId, state: 'ready' },
    }))
  })

  it('handles a tier failure announced under a pre-merge stub id after the session refreshed to the surviving id', async () => {
    const stub = await createAlbum({ tracks: [{ title: 'Tier Stub', durationMs: 170_000 }] })
    const real = await createAlbum({ tracks: [{ title: 'Tier Stub', durationMs: 170_000 }] })
    const stubId = stub.tracks[0]!.recordingId
    const realId = real.tracks[0]!.recordingId
    for (const id of [stubId, realId]) onDemand.add(id)
    const a = await device('device-a-merged-tier')
    await a.send({ type: 'playTracks', tracks: [{ trackId: stubId, albumId: stub.albumId, durationMs: 1 }], seed: 1 }, 'tier-stub')
    expect(await a.state(1)).toMatchObject({ current: { id: 'tier-stub.0', trackId: stubId, state: 'preparing' } })
    await eventually(() => vi.mocked(requestRecording).mock.calls.length, (count) => expect(count).toBe(1))

    await mergeRecording(stubId, realId)
    await markRecordingReady(newId())
    await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state.current).toMatchObject({
      id: 'tier-stub.0', trackId: realId, state: 'preparing',
    }))

    // An owned stereo copy exists on `realId`: failing a higher tier under `stubId` must
    // resolve to `realId` and mark the owned copy ready instead of stalling in `preparing`.
    const root = await createLibraryRoot()
    await db.insert(mediaFiles).values({
      id: newId(), rootId: root.id, relPath: 'tier-stub.m4a', size: 1, mtime: new Date(),
      container: 'mp4', codec: 'aac', bitrate: 320_000, durationMs: 170_000, recordingId: realId, albumId: real.albumId,
    })
    await markRecordingTierFailed(stubId, 'dolby_atmos', { failure: 'unavailable' })
    await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state).toMatchObject({
      stalled: false,
      current: { id: 'tier-stub.0', trackId: realId, state: 'ready' },
    }))
  })

  it('still requests an upcoming entry whose stub id merged before its queued ask ran', async () => {
    const stub = await createAlbum({ tracks: [{ title: 'First Stub', durationMs: 120_000 }, { title: 'Second Stub', durationMs: 130_000 }] })
    const real = await createAlbum({ tracks: [{ title: 'Second Real', durationMs: 130_500 }] })
    const [firstStub, secondStub] = stub.tracks.map((track) => track.recordingId) as [string, string]
    const secondReal = real.tracks[0]!.recordingId
    for (const id of [firstStub, secondStub, secondReal]) onDemand.add(id)

    // While the first queued ask is running, merge the second entry's stub and refresh the session
    // so the second entry's trackId changes to `secondReal` before its ask executes.
    vi.mocked(requestRecording).mockImplementationOnce(async () => {
      await mergeRecording(secondStub, secondReal)
      await markRecordingReady(newId())
      await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.queue.queue[0]).toMatchObject({
        trackId: secondReal, state: 'preparing',
      }))
    })

    const a = await device('device-a-queued-merge')
    await a.send({
      type: 'playTracks',
      tracks: [firstStub, secondStub].map((trackId) => ({ trackId, albumId: stub.albumId, durationMs: 1 })),
      seed: 1,
    }, 'queued-merge')
    expect(await a.state(1)).toMatchObject({ current: { id: 'queued-merge.0', trackId: firstStub, state: 'preparing' } })
    await eventually(
      () => vi.mocked(requestRecording).mock.calls.map(([request]) => request.recordingId),
      (ids) => expect(ids).toEqual([firstStub, secondReal]),
    )
  })

  it('looks the current entry and the next ones up again as playback moves on', async () => {
    const queued = await createAlbum({ owned: true, tracks: [{ title: 'One', durationMs: 100_000 }, { title: 'Two', durationMs: 200_000 }] })
    const matched = await createAlbum({ owned: true, tracks: [{ title: 'Two', durationMs: 201_500 }] })
    const [one, two] = queued.tracks.map((track) => track.recordingId) as [string, string]
    const a = await device('device-a-0032')
    await a.send({ type: 'playTracks', tracks: [one, two].map((trackId) => ({ trackId, albumId: queued.albumId, durationMs: 1 })), seed: 1 })
    await a.state(1)
    // Matching merges the library's row into the catalog's after it was queued.
    await mergeRecording(two, matched.tracks[0]!.recordingId)
    await a.send({ type: 'next' })
    await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state.current).toMatchObject({ trackId: matched.tracks[0]!.recordingId, durationMs: 201_500, state: 'ready' }))
  })

  it('fails an on-demand entry whose request could not be made, rather than leave it preparing', async () => {
    const remote = await createAlbum({ tracks: [{ title: 'Unreachable' }] })
    const far = remote.tracks[0]!.recordingId
    onDemand.add(far)
    vi.mocked(requestRecording).mockRejectedValueOnce(new Error('connection terminated'))
    const a = await device('device-a-0020')
    const tracks = [far, album.tracks[0]!.recordingId].map((trackId) => ({ trackId, albumId: remote.albumId, durationMs: 1 }))
    await a.send({ type: 'playTracks', tracks, seed: 1 })
    expect((await a.state(1)).current).toMatchObject({ trackId: far, state: 'preparing' })
    expect((await a.state(2)).current).toMatchObject({ trackId: album.tracks[0]!.recordingId, state: 'ready' })
  })

  it('asks again for an on-demand track that left the queue before its answer came', async () => {
    const remote = await createAlbum({ tracks: [{ title: 'Again' }] })
    const far = remote.tracks[0]!.recordingId
    onDemand.add(far)
    const a = await device('device-a-0021')
    const play = (...trackIds: string[]) => a.send({ type: 'playTracks', tracks: trackIds.map((trackId) => ({ trackId, albumId: remote.albumId, durationMs: 1 })), seed: 1 })
    // Requested while up next, then gone with the queue it was in.
    await play(album.tracks[0]!.recordingId, far)
    await play(album.tracks[1]!.recordingId)
    await a.state(2)
    // The fetch failed while the session no longer held the track; it is still on demand.
    await markRecordingFailed(far)
    await play(far)
    expect((await a.state(3)).current).toMatchObject({ trackId: far, state: 'preparing' })
    expect(vi.mocked(requestRecording).mock.calls.map(([request]) => request.recordingId)).toEqual([far, far])
  })

  it('refills autoplay from the radio module once per entry, and never loops on an empty answer', async () => {
    const extra = await createAlbum({ owned: true, tracks: [{ title: 'Suggested' }] })
    const suggestion: QueueSeed = { trackId: extra.tracks[0]!.recordingId, albumId: extra.albumId, durationMs: extra.tracks[0]!.durationMs, state: 'ready' }
    vi.mocked(suggestAutoplay).mockResolvedValueOnce([]).mockResolvedValueOnce([suggestion])
    const a = await device('device-a-0013')
    const [first, second] = album.tracks

    await a.send({ type: 'playTracks', tracks: seeds([first!]), seed: 1 })
    await a.state(1)
    await a.send({ type: 'pause' })
    await a.send({ type: 'play' })
    await a.state(3)
    expect(suggestAutoplay).toHaveBeenCalledTimes(1)
    expect(suggestAutoplay).toHaveBeenCalledWith({ userId: user.id, seeds: [first!.recordingId], exclude: [first!.recordingId], limit: 10 })

    await a.send({ type: 'playTracks', tracks: seeds([second!]), seed: 1 })
    await eventually(() => a.queues().at(-1)!.queue.autoplayQueue.map((entry) => entry.trackId), (value) => expect(value).toEqual([suggestion.trackId]))
    expect(suggestAutoplay).toHaveBeenCalledTimes(2)
    expect(vi.mocked(suggestAutoplay).mock.calls[1]![0].seeds).toEqual([first!.recordingId, second!.recordingId])
  })

  it('suggests what follows a long queue as soon as it starts, seeded from its end', async () => {
    const long = await createAlbum({ owned: true, tracks: Array.from({ length: 12 }, (_, index) => ({ title: `Long ${index + 1}` })) })
    const extra = await createAlbum({ owned: true, tracks: [{ title: 'Suggested' }] })
    const suggestion: QueueSeed = { trackId: extra.tracks[0]!.recordingId, albumId: extra.albumId, durationMs: extra.tracks[0]!.durationMs, state: 'ready' }
    vi.mocked(suggestAutoplay).mockResolvedValueOnce([suggestion])
    const a = await device('device-a-0013b')
    const ids = long.tracks.map((track) => track.recordingId)

    await a.send({ type: 'playTracks', tracks: long.tracks.map((track) => ({ trackId: track.recordingId, albumId: long.albumId, durationMs: 1 })), seed: 1 })
    await eventually(() => a.queues().at(-1)?.queue.autoplayQueue.map((entry) => entry.trackId), (value) => expect(value).toEqual([suggestion.trackId]))
    expect(suggestAutoplay).toHaveBeenCalledTimes(1)
    expect(suggestAutoplay).toHaveBeenCalledWith({ userId: user.id, seeds: ids.slice(-10), exclude: ids, limit: 10 })
    expect(a.queues().at(-1)!.queue.queue).toHaveLength(11)
  })

  it('drops suggestions asked for a queue that was played over while they were on their way', async () => {
    const extra = await createAlbum({ owned: true, tracks: [{ title: 'Suggested' }] })
    const suggestion: QueueSeed = { trackId: extra.tracks[0]!.recordingId, albumId: extra.albumId, durationMs: extra.tracks[0]!.durationMs, state: 'ready' }
    let answerFirst: (tracks: QueueSeed[]) => void = () => {}
    vi.mocked(suggestAutoplay)
      .mockImplementationOnce(() => new Promise((resolve) => { answerFirst = resolve }))
      .mockResolvedValueOnce([])
    const a = await device('device-a-0013c')
    const [first, second] = album.tracks

    await a.send({ type: 'playTracks', tracks: seeds([first!]), seed: 1 })
    await a.send({ type: 'playTracks', tracks: seeds([second!]), seed: 1 })
    await eventually(() => vi.mocked(suggestAutoplay).mock.calls.length, (calls) => expect(calls).toBe(2))
    answerFirst([suggestion])
    await a.send({ type: 'pause' })
    expect(a.queues().at(-1)?.queue.autoplayQueue ?? []).toEqual([])
  })

  it('tops up autoplay continuously as it drains, keeping existing entry ids and excluding dismissed tracks', async () => {
    const pool = await createAlbum({ owned: true, tracks: Array.from({ length: 16 }, (_, index) => ({ title: `Auto ${index + 1}` })) })
    const toSeed = (index: number): QueueSeed => ({
      trackId: pool.tracks[index]!.recordingId, albumId: pool.albumId, durationMs: pool.tracks[index]!.durationMs, state: 'ready',
    })
    const batch1 = Array.from({ length: 10 }, (_, index) => toSeed(index))
    const batch2 = Array.from({ length: 5 }, (_, index) => toSeed(10 + index))
    const extra = toSeed(15)
    vi.mocked(suggestAutoplay)
      .mockResolvedValueOnce(batch1)
      .mockResolvedValueOnce(batch2)
      .mockResolvedValueOnce([extra])
    const a = await device('device-a-0013d')
    const [first] = album.tracks

    await a.send({ type: 'playTracks', tracks: seeds([first!]), seed: 1 })
    await eventually(() => a.queues().at(-1)?.queue.autoplayQueue.length ?? 0, (len) => expect(len).toBe(10))
    const initialEntries = a.queues().at(-1)!.queue.autoplayQueue

    // Advance through the first 5 autoplay tracks: the first 4 keep playable count above 5; the 5th hits low water (5).
    for (let step = 0; step < 5; step += 1) await a.send({ type: 'next' })
    await eventually(() => a.queues().at(-1)?.queue.autoplayQueue.length ?? 0, (len) => expect(len).toBe(10))
    expect(suggestAutoplay).toHaveBeenCalledTimes(2)
    const secondCall = vi.mocked(suggestAutoplay).mock.calls[1]![0]
    expect(secondCall.limit).toBe(5)
    expect(secondCall.instantFirst).toBe(false)
    expect(secondCall.seeds).toEqual(batch1.map(item => item.trackId))
    const afterTopUp = a.queues().at(-1)!.queue.autoplayQueue
    expect(afterTopUp.slice(0, 5).map(entry => entry.id)).toEqual(initialEntries.slice(5).map(entry => entry.id))
    expect(afterTopUp.map(entry => entry.trackId)).toEqual([...batch1.slice(5), ...batch2].map(item => item.trackId))

    // Removing 5 entries from autoplayQueue triggers a top-up that excludes the dismissed tracks.
    const removed = afterTopUp.slice(5)
    for (const entry of removed) await a.send({ type: 'removeFromQueue', entryId: entry.id })
    await eventually(() => vi.mocked(suggestAutoplay).mock.calls.length, (calls) => expect(calls).toBe(3))
    const thirdCall = vi.mocked(suggestAutoplay).mock.calls[2]![0]
    for (const entry of removed) expect(thirdCall.exclude).toContain(entry.trackId)
    await eventually(() => a.queues().at(-1)?.queue.autoplayQueue.map(entry => entry.trackId),
      (ids) => expect(ids).toEqual([...batch1.slice(5).map(item => item.trackId), extra.trackId]))
  })

  it('accounts plays from the anchor arithmetic and records early skips with their context', async () => {
    const clock = stoppedClock()
    const start = clock.now()
    const a = await device('device-a-0014')
    const [first, second, third] = album.tracks
    await a.send(playAlbum(), 'acct')
    await a.state(1)
    clock.advance(60_000)
    await a.send({ type: 'pause' })
    clock.advance(300_000)
    await a.send({ type: 'play' })
    clock.advance(20_000)
    await a.send({ type: 'seek', positionMs: 170_000 })
    clock.advance(30_000) // capped: only 10 s remain
    await a.send({ type: 'seek', positionMs: 0 })
    clock.advance(5_000)
    await a.send({ type: 'next' })
    await a.state(6)
    clock.advance(2_000)
    await a.send({ type: 'next' })
    clock.advance(500_000)
    await a.send({ type: 'trackEnded', entryId: 'acct.2' })
    expect(await a.state(8)).toMatchObject({ playing: false, current: { id: 'acct.2' } })

    await eventually(() => db.select().from(plays).where(eq(plays.userId, user.id)).orderBy(plays.startedAt), (rows) => expect(rows).toMatchObject([
      { recordingId: first!.recordingId, albumId: album.albumId, deviceId: 'device-a-0014', client: 'app', msPlayed: 95_000, completed: true, startedAt: new Date(start) },
      { recordingId: second!.recordingId, albumId: album.albumId, contextType: 'album', contextId: album.albumId, msPlayed: 2000, skipped: true, completed: false },
      { recordingId: third!.recordingId, msPlayed: third!.durationMs, completed: true },
    ]))
    await eventually(() => a.events('invalidate'), (value) => expect(value).toContainEqual({ keys: [['history'], ['home']] }))
  })

  it('records a play under the album and recording its track resolves to when it closes', async () => {
    const clock = stoppedClock()
    // A catalog stub named as the queue's album: it has no tracks of its own.
    const stub = await createAlbum({ tracks: [] })
    const fetched = await createAlbum({ owned: true, tracks: [{ title: 'Fetched' }, { title: 'Also fetched' }] })
    const [first, second] = fetched.tracks as [typeof fetched.tracks[0], typeof fetched.tracks[0]]
    const a = await device('device-a-0018')
    const tracks = [first, second].map((track) => ({ trackId: track.recordingId, albumId: stub.albumId, durationMs: 1 }))
    await a.send({ type: 'playTracks', tracks, seed: 1 })
    await a.state(1)
    clock.advance(30_000)
    await a.send({ type: 'next' })
    clock.advance(30_000)
    // Identification merges the recording while it plays.
    const winner = (await createAlbum({ tracks: [{ title: 'Canonical' }] })).tracks[0]!.recordingId
    await mergeRecording(second.recordingId, winner)
    await a.send({ type: 'pause' })
    await a.send({ type: 'next' })
    await a.state(4)
    await eventually(() => db.select({ recordingId: plays.recordingId, albumId: plays.albumId }).from(plays).where(eq(plays.userId, user.id)).orderBy(plays.startedAt), (rows) => expect(rows).toEqual([
      { recordingId: first.recordingId, albumId: fetched.albumId },
      { recordingId: winner, albumId: fetched.albumId },
    ]))
  })

  it('keeps one play row for a listen that spans a restart', async () => {
    const clock = stoppedClock()
    const a = await device('device-a-0019')
    await a.send(playAlbum(), 'span')
    await a.state(1)
    clock.advance(60_000)
    await sessionsModule.stop!()
    clock.advance(30_000)
    // The device kept playing; its next report re-anchors the reloaded session.
    expect(await a.send({ type: 'seek', positionMs: 90_000 })).toEqual({ ok: true, version: 2 })
    clock.advance(30_000)
    await a.send({ type: 'next' })
    await a.state(3)
    await sessionsModule.stop!()
    expect(await db.select({ recordingId: plays.recordingId, msPlayed: plays.msPlayed }).from(plays).where(eq(plays.userId, user.id)))
      .toEqual([{ recordingId: album.tracks[0]!.recordingId, msPlayed: 120_000 }])
  })

  it('does not record an early skip when a still-open play is interrupted by shutdown', async () => {
    const clock = stoppedClock()
    const a = await device('device-a-0020')
    await a.send(playAlbum())
    await a.state(1)
    clock.advance(2000)
    await sessionsModule.stop!()
    expect(await db.select().from(plays).where(eq(plays.userId, user.id))).toEqual([])
    clock.advance(60_000)
    await a.send({ type: 'next' })
    await a.state(2)
    await eventually(() => db.select().from(plays).where(eq(plays.userId, user.id)), (rows) => expect(rows).toMatchObject([
      { recordingId: album.tracks[0]!.recordingId, msPlayed: 62_000, skipped: false },
    ]))
  })

  it('waits for the write of a play that closed just before shutdown', async () => {
    const clock = stoppedClock()
    const a = await device('device-a-0017')
    await a.send(playAlbum(), 'late')
    await a.state(1)
    clock.advance(60_000)
    let stopped = false
    let stopping: Promise<void> | undefined
    // Holding the table lock keeps the play's insert waiting while the sessions stop.
    await db.transaction(async (tx) => {
      await tx.execute(sql`lock table plays in exclusive mode`)
      await a.send({ type: 'next' })
      stopping = Promise.resolve(sessionsModule.stop!()).then(() => { stopped = true })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(stopped).toBe(false)
    })
    await stopping
    expect(await db.select({ recordingId: plays.recordingId, msPlayed: plays.msPlayed }).from(plays).where(eq(plays.userId, user.id)))
      .toEqual([{ recordingId: album.tracks[0]!.recordingId, msPlayed: 60_000 }])
  })

  it('tells play-start listeners once per play that starts on the active device', async () => {
    const started: string[] = []
    const unsubscribe = onPlayStart((userId, play) => {
      if (userId === user.id) started.push(play.recordingId)
    })
    try {
      const a = await device('device-a-0016')
      const [first, second] = album.tracks
      await a.send(playAlbum(), 'start')
      await a.state(1)
      await a.send({ type: 'pause' })
      await a.send({ type: 'play' })
      await a.send({ type: 'next' })
      await a.state(4)
      expect(started).toEqual([first!.recordingId, second!.recordingId])
    } finally {
      unsubscribe()
    }
  })

  it('records a play of a collection when playback starts from it, and of nothing else', async () => {
    const clock = stoppedClock()
    const a = await device('device-a-0020')
    // A second device, such as the iPhone beside a web tab, hears that its Library moved.
    const b = await device('device-b-0020', { canPlay: false })
    const playedRows = () => db.select({ type: collectionPlays.entityType, id: collectionPlays.entityId, at: collectionPlays.playedAt })
      .from(collectionPlays).where(eq(collectionPlays.userId, user.id)).orderBy(collectionPlays.playedAt)
    // The Library and Home, each new place played moves both.
    const itemsInvalidations = () => b.events('invalidate').filter((event) => JSON.stringify(event).includes('[["library","items"],["home"]]')).length
    const playFrom = (context: PlaybackContext, startIndex?: number): Extract<SessionCommand, { type: 'playTracks' }> =>
      ({ type: 'playTracks', tracks: seeds(), startIndex, startedFrom: startIndex === undefined ? 'collection' : 'song', seed: 1, context })

    // A song row of the album page counts for the album.
    await a.send(playFrom({ type: 'album', id: album.albumId, title: album.title }, 1))
    expect(await playedRows()).toEqual([{ type: 'album', id: album.albumId, at: new Date(clock.now()) }])
    await eventually(itemsInvalidations, (count) => expect(count).toBe(1))

    // Carrying on, pausing, resuming and skipping are not new plays.
    clock.advance(60_000)
    for (const command of [{ type: 'pause' }, { type: 'play' }, { type: 'next' }, { type: 'previous' }] as const) await a.send(command)
    // Nor are songs started from Search, a song row on Home or the history, whatever album they are on.
    for (const type of ['search', 'other', 'history', 'mix'] as const) await a.send(playFrom({ type, id: null, title: type }, 0))
    await a.send(playFrom({ type: 'other', id: 'most-played', title: 'Most played' }, 0))
    // A context naming no place, or one that does not exist, records nothing either.
    await a.send(playFrom({ type: 'album', id: null, title: 'Album' }))
    await a.send(playFrom({ type: 'album', id: newId(), title: 'Gone' }))

    // Play and Shuffle on an artist, a playlist, Liked Songs and a mix each count.
    const playlistId = newId()
    const mixId = newId()
    const played: PlaybackContext[] = [
      { type: 'artist', id: album.artist.id, title: album.artist.name },
      { type: 'playlist', id: playlistId, title: 'Mix' },
      { type: 'liked', id: null, title: 'Liked Songs' },
      { type: 'mix', id: mixId, title: 'Mix 1' },
    ]
    for (const context of played) {
      clock.advance(1000)
      await a.send({ ...playFrom(context), shuffle: context.type === 'playlist' })
    }
    const start = clock.now() - played.length * 1000
    await eventually(playedRows, (rows) => expect(rows).toEqual([
      { type: 'album', id: album.albumId, at: new Date(start - 60_000) },
      { type: 'artist', id: album.artist.id, at: new Date(start + 1000) },
      { type: 'playlist', id: playlistId, at: new Date(start + 2000) },
      { type: 'liked', id: '00000000-0000-0000-0000-000000000000', at: new Date(start + 3000) },
      { type: 'mix', id: mixId, at: new Date(start + 4000) },
    ]))
    await eventually(itemsInvalidations, (count) => expect(count).toBe(5))

    // Starting the latest played again moves nothing, so no list is fetched again.
    clock.advance(1000)
    await a.send(playFrom({ type: 'mix', id: mixId, title: 'Mix 1' }, 0))
    await eventually(playedRows, (rows) => expect(rows.at(-1)?.at).toEqual(new Date(clock.now())))
    // The album played again comes to the front.
    clock.advance(1000)
    await a.send(playFrom({ type: 'album', id: album.albumId, title: album.title }))
    await eventually(playedRows, (rows) => expect(rows.at(-1)).toEqual({ type: 'album', id: album.albumId, at: new Date(clock.now()) }))
    await eventually(itemsInvalidations, (count) => expect(count).toBe(6))
  })

  it('makes the latest collection’s new timestamp available to sync at acknowledgment', async () => {
    const clock = stoppedClock()
    const a = await device('device-played-at')
    const liked = { type: 'liked' as const, id: null, title: 'Liked Songs' }
    await a.send({ ...playAlbum(), context: liked })
    const since = await currentSeq()
    const library = await syncLibrary(user.id)

    clock.advance(1000)
    await a.send({ ...playAlbum(), context: liked })
    const delta = await syncChanges(user.id, { since, library: library.hash })
    expect(delta.library?.playedAt?.[LIKED_SONGS_ID]).toBe(new Date(clock.now()).toISOString())
    expect(delta.library?.order).toEqual({})
  })

  it('re-anchors on engine reports that drift or stall, and ignores the rest', async () => {
    const clock = stoppedClock()
    const a = await device('device-a-0015')
    const b = await device('device-b-0015')
    await a.send(playAlbum(), 'rep')
    await b.state(1)
    clock.advance(10_000)
    const at = clock.now()
    b.socket.emit('session:report', { entryId: 'rep.0', status: 'playing', positionMs: 20_000, at })
    a.socket.emit('session:report', { entryId: 'rep.0', status: 'playing', positionMs: 10_500, at })
    a.socket.emit('session:report', { entryId: 'rep.1', status: 'playing', positionMs: 0, at })
    a.socket.emit('session:report', { entryId: 'rep.0', status: 'buffering', positionMs: 9_000, at })
    expect(await b.state(2)).toMatchObject({ positionMs: 9_000, anchorAt: at, stalled: true })
    clock.advance(3_000)
    a.socket.emit('session:report', { entryId: 'rep.0', status: 'playing', positionMs: 9_000, at: clock.now() })
    expect(await b.state(3)).toMatchObject({ positionMs: 9_000, anchorAt: clock.now(), stalled: false })
    expect(b.states().map((update) => update.version)).toEqual([1, 2, 3])
  })

  it('passes on what the active device plays, and answers a hello with it while it holds', async () => {
    const a = await device('device-a-0017')
    const b = await device('device-b-0017', { canPlay: false })
    await a.send(playAlbum(), 'sig')
    await b.state(1)
    const report: SignalReport = {
      entryId: 'sig.0',
      trackId: album.tracks[0]!.recordingId,
      source: { codec: 'flac', lossless: true, bitrate: 4_608_000, sampleRate: 96_000, bitDepth: 24, channels: 2, bytes: 1000, versionId: null },
      delivery: { profile: 'original', transcoded: false, codec: 'flac', lossless: true, bitrate: 4_608_000, sampleRate: 96_000, bitDepth: 24, reason: null, local: false },
      normalization: { mode: 'auto', applied: 'album', gainDb: -2 },
    }
    // Only the active device's report about the current entry counts.
    b.socket.emit('session:signal', report)
    a.socket.emit('session:signal', { ...report, entryId: 'sig.1' })
    a.socket.emit('session:signal', { ...report, delivery: { ...report.delivery, profile: 'nonsense' } } as unknown as SignalReport)
    a.socket.emit('session:signal', report)
    await eventually(() => b.events('session:signal'), (events) => expect(events).toEqual([{ ...report, deviceId: 'device-a-0017' }]))
    await eventually(() => a.events('session:signal'), (events) => expect(events).toHaveLength(1))

    const c = await open('device-c-0017')
    const reply = await c.hello(false)
    expect(reply.signal).toEqual({ ...report, deviceId: 'device-a-0017' })
    // Once the entry is no longer current, it describes nothing and is not handed out.
    await a.send({ type: 'next' })
    const d = await open('device-d-0017')
    expect((await d.hello(false)).signal).toBeUndefined()
  })

  it('replaces the queue for Subsonic and records external plays', async () => {
    const a = await device('device-a-0016')
    const ids = album.tracks.map((track) => track.recordingId)
    const snapshot = await replaceQueue(user.id, { trackIds: [newId(), ...ids], currentId: ids[1], positionMs: 12_000 })
    expect(snapshot.state).toMatchObject({ playing: false, positionMs: 12_000, current: { trackId: ids[1], durationMs: album.tracks[1]!.durationMs } })
    expect(snapshot.queue.queue.map((entry) => entry.trackId)).toEqual([ids[2]])
    expect((await a.state(snapshot.version)).current?.trackId).toBe(ids[1])
    expect((await replaceQueue(user.id, { trackIds: [] })).queue.queue).toEqual([])

    // A Subsonic client may save far more ids than a session holds or one query may bind.
    const unknown = Array.from({ length: 70_000 }, () => newId())
    const huge = await replaceQueue(user.id, { trackIds: [...unknown.slice(0, 10), ...ids, ...unknown], currentId: ids[0] })
    expect(huge.state.current?.trackId).toBe(ids[0])
    expect(huge.queue.queue.map((entry) => entry.trackId)).toEqual(ids.slice(1))
    const long = Array.from({ length: COMMAND_TRACK_LIMIT + 50 }, (_, index) => ids[index % ids.length]!)
    const capped = await replaceQueue(user.id, { trackIds: long, currentId: ids[1] })
    expect(capped.state.current?.trackId).toBe(ids[1])
    expect(capped.queue.queue).toHaveLength(COMMAND_TRACK_LIMIT - 1)

    expect(await recordExternalPlay(user.id, newId())).toBe(false)
    expect(await recordExternalPlay(user.id, ids[0]!, { playedAt: new Date('2026-01-01T00:00:00Z') })).toBe(true)
    expect(await db.select().from(plays).where(eq(plays.userId, user.id))).toMatchObject([
      { recordingId: ids[0], client: 'subsonic', msPlayed: album.tracks[0]!.durationMs, completed: true, startedAt: new Date('2026-01-01T00:00:00Z') },
    ])
  })

  it('removes individual entries from session history and playedInCycle across devices without touching DB plays', async () => {
    const clock = stoppedClock()
    const a = await device('device-a-history-remove')
    const b = await device('device-b-history-remove')

    // Play track 1 long enough to record a completed DB play, then advance to track 2 and track 3.
    await a.send(playAlbum(), 'hist-play')
    clock.advance(album.tracks[0]!.durationMs)
    await a.send({ type: 'next' }, 'hist-next-1')
    clock.advance(5_000)
    await a.send({ type: 'next' }, 'hist-next-2')
    await b.state(3)

    // Ensure both async DB listening history rows have settled before snapshotting.
    await eventually(
      () => db.select({ id: plays.id, recordingId: plays.recordingId }).from(plays).where(eq(plays.userId, user.id)),
      (rows) => expect(rows.map((row) => row.recordingId)).toEqual(
        expect.arrayContaining([album.tracks[0]!.recordingId, album.tracks[1]!.recordingId]),
      ),
    )
    const playsBefore = await db.select({ id: plays.id, recordingId: plays.recordingId }).from(plays).where(eq(plays.userId, user.id))

    const before = await getSnapshot(user.id)
    expect(before.queue.history.map((entry) => entry.id)).toEqual(['hist-play.0', 'hist-play.1'])
    expect(before.queue.playedInCycle.map((entry) => entry.id)).toEqual(['hist-play.0', 'hist-play.1'])

    // Remove the first entry from both history and playedInCycle.
    expect(await a.send({ type: 'removeFromQueue', entryId: 'hist-play.0' }, 'rm-hist-0')).toEqual({ ok: true, version: 4 })
    await b.state(4)

    const after = await getSnapshot(user.id)
    expect(after.queue.history.map((entry) => entry.id)).toEqual(['hist-play.1'])
    expect(after.queue.playedInCycle.map((entry) => entry.id)).toEqual(['hist-play.1'])
    // Synced to the other device through queueOps.
    expect(b.queues().at(-1)?.queue).toEqual(after.queue)
    // DB listening history records are untouched.
    expect(await db.select({ id: plays.id, recordingId: plays.recordingId }).from(plays).where(eq(plays.userId, user.id))).toEqual(playsBefore)

    // Undo puts the entry back into both history and playedInCycle across devices.
    expect(await b.send({ type: 'undo', commandId: 'rm-hist-0' })).toEqual({ ok: true, version: 5 })
    await a.state(5)
    const restored = await getSnapshot(user.id)
    expect(restored.queue.history.map((entry) => entry.id)).toEqual(['hist-play.0', 'hist-play.1'])
    expect(restored.queue.playedInCycle.map((entry) => entry.id)).toEqual(['hist-play.0', 'hist-play.1'])
    expect(a.queues().at(-1)?.queue).toEqual(restored.queue)
  })

  it('syncs cross-list moveInQueue and its undo across devices via queueOps', async () => {
    const a = await device('device-a-cross-move')
    const b = await device('device-b-cross-move')

    await a.send(playAlbum(), 'xm-play')
    await a.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'last' }, 'xm-enq')
    await b.state(2)

    const initial = await getSnapshot(user.id)
    expect(initial.queue.manual.map((entry) => entry.id)).toEqual(['xm-enq.0'])
    expect(initial.queue.queue.map((entry) => entry.id)).toEqual(['xm-play.1', 'xm-play.2'])

    // Move the only entry in manual down into queue.
    expect(await a.send({ type: 'moveInQueue', entryId: 'xm-enq.0', toIndex: 1, toList: 'queue' }, 'xm-down')).toEqual({ ok: true, version: 3 })
    await b.state(3)
    const afterDown = await getSnapshot(user.id)
    expect(afterDown.queue.manual).toEqual([])
    expect(afterDown.queue.queue.map((entry) => entry.id)).toEqual(['xm-play.1', 'xm-enq.0', 'xm-play.2'])
    expect(b.queues().at(-1)?.queue).toEqual(afterDown.queue)

    // Move a queue entry up into the now-empty manual list from device b.
    expect(await b.send({ type: 'moveInQueue', entryId: 'xm-play.2', toIndex: 0, toList: 'manual' }, 'xm-up')).toEqual({ ok: true, version: 4 })
    await a.state(4)
    const afterUp = await getSnapshot(user.id)
    expect(afterUp.queue.manual.map((entry) => entry.id)).toEqual(['xm-play.2'])
    expect(afterUp.queue.queue.map((entry) => entry.id)).toEqual(['xm-play.1', 'xm-enq.0'])
    expect(a.queues().at(-1)?.queue).toEqual(afterUp.queue)

    // Undo both cross-list moves from the opposite devices.
    expect(await a.send({ type: 'undo', commandId: 'xm-up' })).toEqual({ ok: true, version: 5 })
    await b.state(5)
    expect((await getSnapshot(user.id)).queue).toEqual(afterDown.queue)
    expect(b.queues().at(-1)?.queue).toEqual(afterDown.queue)

    expect(await b.send({ type: 'undo', commandId: 'xm-down' })).toEqual({ ok: true, version: 6 })
    await a.state(6)
    expect((await getSnapshot(user.id)).queue).toEqual(initial.queue)
    expect(a.queues().at(-1)?.queue).toEqual(initial.queue)
  })

  it('splits the queue into its own column, updates only state on pause/play, and upgrades legacy single-column rows seamlessly', async () => {
    const a = await device('device-a-split')
    await a.send(playAlbum(0), 'split-play')
    await sessionsModule.stop!()

    const [splitRow] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
    expect(splitRow?.queue).toBeTruthy()
    expect((splitRow!.state as Record<string, unknown>).queue).toBeUndefined()
    const savedQueue = splitRow!.queue

    // Reload, pause (queueVersion unchanged), and persist: state updates while queue column stays intact.
    const a2 = await device('device-a-split')
    expect(await a2.send({ type: 'pause' }, 'split-pause')).toEqual({ ok: true, version: 2 })
    await sessionsModule.stop!()

    const [afterPause] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
    expect(afterPause).toMatchObject({ version: 2, queueVersion: 1, queue: savedQueue })
    expect((afterPause!.state as { state: { playing: boolean } }).state.playing).toBe(false)
    expect((afterPause!.state as Record<string, unknown>).queue).toBeUndefined()
    const reloaded = await getSnapshot(user.id)
    expect(reloaded.state.playing).toBe(false)
    expect(reloaded.queue.queue.map((entry) => entry.id)).toEqual(['split-play.1', 'split-play.2'])

    // Legacy single-column playback_sessions row (queue column null, queue inside state JSON).
    await sessionsModule.stop!()
    const legacyPayload = { ...(afterPause!.state as Record<string, unknown>), queue: savedQueue }
    await db.update(playbackSessions).set({ state: legacyPayload, queue: null }).where(eq(playbackSessions.userId, user.id))
    const fromLegacy = await getSnapshot(user.id)
    expect(fromLegacy.queue.queue.map((entry) => entry.id)).toEqual(['split-play.1', 'split-play.2'])

    // First state-only write after loading a legacy row populates the queue column instead of dropping it.
    const a3 = await device('device-a-split')
    expect(await a3.send({ type: 'play' }, 'legacy-resume')).toEqual({ ok: true, version: 3 })
    await sessionsModule.stop!()
    const [migrated] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
    expect(migrated?.queue).toEqual(savedQueue)
    expect((migrated!.state as Record<string, unknown>).queue).toBeUndefined()

    // Legacy single-column detached_sessions row restores cleanly too.
    const legacyDeviceId = 'device-legacy-detached'
    await db.insert(devices).values({ userId: user.id, id: legacyDeviceId, name: 'Legacy', kind: 'web' })
    await db.insert(detachedSessions).values({
      userId: user.id,
      deviceId: legacyDeviceId,
      state: legacyPayload,
      queue: null,
      version: 2,
      queueVersion: 1,
      lastSeenAt: new Date(),
    })
    const detachedPeer = await open(legacyDeviceId)
    const detachedReply: SessionHelloAck = await detachedPeer.socket.emitWithAck('session:hello', {
      device: { id: legacyDeviceId, name: 'Legacy', kind: 'web' },
      canPlay: true,
      detached: true,
    })
    expect(detachedReply.snapshot.scope).toEqual({ type: 'device', deviceId: legacyDeviceId })
    expect(detachedReply.snapshot.queue.queue.map((entry) => entry.id)).toEqual(['split-play.1', 'split-play.2'])
  })

  it('coalesces device-list broadcasts during a simultaneous multi-device reconnect burst', async () => {
    const peers = await Promise.all(Array.from({ length: 10 }, (_, i) => open(`burst-dev-${i}`)))
    await Promise.all(peers.map((peer) => peer.hello()))
    await eventually(
      () => peers.every((peer) => peer.lastDevices()?.length === 10 || peer === peers.at(-1)),
      () => {
        for (const peer of peers) {
          // Every peer has seen all 10 devices either via hello ack or a coalesced devices event.
          const latest = peer.lastDevices()
          if (latest) expect(latest).toHaveLength(10)
        }
      },
    )
    const totalDeviceEvents = peers.reduce((sum, peer) => sum + peer.events('devices').length, 0)
    // Uncoalesced 10-socket burst emits ~45 events; coalesced emits at most ~10-20.
    expect(totalDeviceEvents).toBeLessThan(25)
  })

  describe('undo block state refresh', () => {
    const put = (path: string, token = user.token) =>
      app.inject({ method: 'PUT', url: `/api/v1${path}`, headers: { authorization: `Bearer ${token}` } })
    const del = (path: string, token = user.token) =>
      app.inject({ method: 'DELETE', url: `/api/v1${path}`, headers: { authorization: `Bearer ${token}` } })

    it.each([
      { kind: 'song' as const, block: true },
      { kind: 'song' as const, block: false },
      { kind: 'artist' as const, block: true },
      { kind: 'artist' as const, block: false },
    ])('refreshes blocked state when undoing removeFromQueue after $kind block=$block on another device', async ({ kind, block }) => {
      const otherAlbum = await createAlbum({ owned: true })
      const trackA = seeds()[0]!
      const trackB: QueueSeed = { trackId: otherAlbum.tracks[0]!.recordingId, albumId: otherAlbum.albumId, durationMs: 1 }
      const trackC = seeds()[1]!
      const trackD = seeds()[2]!
      const blockPath = kind === 'song'
        ? `/me/blocked-tracks/${trackB.trackId}`
        : `/me/blocked-artists/${otherAlbum.artist.id}`

      if (!block) {
        expect((await put(blockPath)).statusCode).toBe(200)
      }

      const a = await device(`undo-rm-${kind}-${block}-a`)
      const b = await device(`undo-rm-${kind}-${block}-b`)

      expect(await a.send({ type: 'playTracks', tracks: [trackA, trackC], seed: 1 }, 'play')).toEqual({ ok: true, version: 1 })
      expect(await a.send({ type: 'enqueue', tracks: [trackB, trackD], placement: 'next' }, 'enq')).toEqual({ ok: true, version: 2 })
      await b.state(2)

      const beforeRemove = await getSnapshot(user.id)
      const originalB = beforeRemove.queue.manual[0]!
      expect(originalB.trackId).toBe(trackB.trackId)
      expect(originalB.blocked).toBe(block ? undefined : true)

      // Remove B from manual queue, then toggle block state from another device while B is absent.
      expect(await a.send({ type: 'removeFromQueue', entryId: originalB.id }, 'rm-b')).toEqual({ ok: true, version: 3 })
      await b.state(3)
      expect((await getSnapshot(user.id)).queue.manual.map((entry) => entry.trackId)).toEqual([trackD.trackId])

      const toggle = block ? await put(blockPath) : await del(blockPath)
      expect(toggle.statusCode).toBe(200)

      // Undo refreshes only the restored entry against current blocks before committing.
      const lookup = vi.spyOn(queueEntries, 'blockedQueueRecordings')
      try {
        expect(await a.send({ type: 'undo', commandId: 'rm-b' }, 'undo-rm-b')).toEqual({ ok: true, version: 4 })
        expect(lookup).toHaveBeenCalledExactlyOnceWith(user.id, [trackB.trackId])
      } finally {
        lookup.mockRestore()
      }
      await b.state(4)

      const restored = await getSnapshot(user.id)
      const restoredB = restored.queue.manual[0]!
      expect(restoredB).toEqual(block ? { ...originalB, blocked: true } : { ...originalB, blocked: undefined })
      if (!block) expect('blocked' in restoredB).toBe(false)
      expect(b.queues().at(-1)?.queue).toEqual(restored.queue)

      // Playback advancement respects the refreshed blocked flag.
      expect(await a.send({ type: 'trackEnded', entryId: restored.state.current!.id }, 'end-a')).toEqual({ ok: true, version: 5 })
      expect((await getSnapshot(user.id)).state.current?.trackId).toBe(block ? trackD.trackId : trackB.trackId)
    })

    it.each([true, false])('refreshes blocked state when undoing clearQueue after song and artist block=%s on another device', async (block) => {
      const otherAlbum = await createAlbum({ owned: true })
      const extraAlbum = await createAlbum({ owned: true })
      const trackA = seeds()[0]!
      const trackC = seeds()[1]!
      const artistTrack: QueueSeed = { trackId: otherAlbum.tracks[0]!.recordingId, albumId: otherAlbum.albumId, durationMs: 1 }
      const songTrack = seeds()[2]!
      const keptTrack: QueueSeed = { trackId: extraAlbum.tracks[0]!.recordingId, albumId: extraAlbum.albumId, durationMs: 1 }
      const alwaysAllowed: QueueSeed = { trackId: extraAlbum.tracks[1]!.recordingId, albumId: extraAlbum.albumId, durationMs: 1 }

      const songPath = `/me/blocked-tracks/${songTrack.trackId}`
      const artistPath = `/me/blocked-artists/${otherAlbum.artist.id}`

      if (!block) {
        expect((await put(songPath)).statusCode).toBe(200)
        expect((await put(artistPath)).statusCode).toBe(200)
      }

      const a = await device(`undo-clear-${block}-a`)
      const b = await device(`undo-clear-${block}-b`)

      expect(await a.send({ type: 'playTracks', tracks: [trackA, trackC], seed: 1 }, 'play')).toEqual({ ok: true, version: 1 })
      expect(await a.send({ type: 'enqueue', tracks: [artistTrack, songTrack, alwaysAllowed], placement: 'next' }, 'enq')).toEqual({ ok: true, version: 2 })
      await b.state(2)

      const beforeClear = await getSnapshot(user.id)
      const [origArtist, origSong, origAllowed] = beforeClear.queue.manual
      expect(origArtist!.blocked).toBe(block ? undefined : true)
      expect(origSong!.blocked).toBe(block ? undefined : true)
      expect(origAllowed!.blocked).toBeUndefined()

      // Clear manual queue and add a newer track that remains present during the block change.
      expect(await a.send({ type: 'clearQueue' }, 'clear-manual')).toEqual({ ok: true, version: 3 })
      expect(await a.send({ type: 'enqueue', tracks: [keptTrack], placement: 'last' }, 'enq-kept')).toEqual({ ok: true, version: 4 })
      await b.state(4)

      if (block) {
        expect((await put(songPath)).statusCode).toBe(200)
        expect((await put(artistPath)).statusCode).toBe(200)
      } else {
        expect((await del(songPath)).statusCode).toBe(200)
        expect((await del(artistPath)).statusCode).toBe(200)
      }

      // Undo refreshes only the restored entries, not the rest of the queue or newly added manual items.
      const lookup = vi.spyOn(queueEntries, 'blockedQueueRecordings')
      try {
        expect(await a.send({ type: 'undo', commandId: 'clear-manual' }, 'undo-clear')).toEqual({ ok: true, version: 5 })
        expect(lookup).toHaveBeenCalledExactlyOnceWith(user.id, [artistTrack.trackId, songTrack.trackId, alwaysAllowed.trackId])
      } finally {
        lookup.mockRestore()
      }
      await b.state(5)

      const restored = await getSnapshot(user.id)
      expect(restored.queue.manual.map((entry) => entry.id)).toEqual([origArtist!.id, origSong!.id, origAllowed!.id, 'enq-kept.0'])
      expect(restored.queue.manual[0]).toEqual(block ? { ...origArtist!, blocked: true } : { ...origArtist!, blocked: undefined })
      expect(restored.queue.manual[1]).toEqual(block ? { ...origSong!, blocked: true } : { ...origSong!, blocked: undefined })
      expect(restored.queue.manual[2]).toEqual(origAllowed!)
      expect(restored.queue.manual[3]!.blocked).toBeUndefined()
      if (!block) {
        expect('blocked' in restored.queue.manual[0]!).toBe(false)
        expect('blocked' in restored.queue.manual[1]!).toBe(false)
      }
      expect(b.queues().at(-1)?.queue).toEqual(restored.queue)

      // Advancing skips both newly blocked entries (artist + song) or plays the newly unblocked artist track.
      expect(await a.send({ type: 'trackEnded', entryId: restored.state.current!.id }, 'end-a')).toEqual({ ok: true, version: 6 })
      expect((await getSnapshot(user.id)).state.current?.trackId).toBe(block ? alwaysAllowed.trackId : artistTrack.trackId)
    })

    it('keeps a removed song blocked when its catalog recording merges before undo', async () => {
      const original = await createAlbum({ owned: true })
      const target = await createAlbum({ owned: true })
      const oldId = original.tracks[0]!.recordingId
      const targetId = target.tracks[0]!.recordingId
      const a = await device('undo-merged-recording')
      expect((await put(`/me/blocked-tracks/${oldId}`)).statusCode).toBe(200)
      expect(await a.send({ type: 'playTracks', tracks: seeds(), seed: 1 })).toMatchObject({ ok: true })
      const song = { trackId: oldId, albumId: original.albumId, durationMs: 1 }
      expect(await a.send({ type: 'enqueue', tracks: [song, seeds()[1]!], placement: 'next' }, 'add')).toMatchObject({ ok: true })
      expect((await getSnapshot(user.id)).queue.manual[0]).toMatchObject({ id: 'add.0', blocked: true })
      expect(await a.send({ type: 'removeFromQueue', entryId: 'add.0' }, 'remove')).toMatchObject({ ok: true })
      await mergeRecording(oldId, targetId)
      expect(await a.send({ type: 'undo', commandId: 'remove' })).toMatchObject({ ok: true })
      const restored = await getSnapshot(user.id)
      expect(restored.queue.manual[0]).toMatchObject({ id: 'add.0', blocked: true })
      // An unrelated block triggers another queue sync before the player refreshes catalog ids.
      expect((await put(`/me/blocked-tracks/${target.tracks[1]!.recordingId}`)).statusCode).toBe(200)
      expect((await getSnapshot(user.id)).queue.manual[0]).toMatchObject({ id: 'add.0', blocked: true })
      expect(await a.send({ type: 'trackEnded', entryId: restored.state.current!.id })).toMatchObject({ ok: true })
      expect((await getSnapshot(user.id)).state.current?.id).toBe('add.1')
    })

    it('skips block queries on move and enqueue undo, preserves queue_full, and retries after transient DB errors', async () => {
      const a = await device('undo-guards-a')
      const [trackA, trackB, trackC] = seeds()

      expect(await a.send({ type: 'playTracks', tracks: [trackA!, trackC!], seed: 1 }, 'play')).toEqual({ ok: true, version: 1 })

      expect(await a.send({ type: 'enqueue', tracks: [trackB!, trackC!], placement: 'last' }, 'enq-undo')).toEqual({ ok: true, version: 2 })
      expect(await a.send({ type: 'moveInQueue', entryId: 'enq-undo.0', toIndex: 1 }, 'mv-undo')).toEqual({ ok: true, version: 3 })

      const noQuerySpy = vi.spyOn(queueEntries, 'blockedQueueRecordings')
      try {
        expect(await a.send({ type: 'undo', commandId: 'mv-undo' }, 'undo-mv')).toEqual({ ok: true, version: 4 })
        expect(await a.send({ type: 'undo', commandId: 'enq-undo' }, 'undo-enq')).toEqual({ ok: true, version: 5 })
        expect(noQuerySpy).not.toHaveBeenCalled()
      } finally {
        noQuerySpy.mockRestore()
      }

      // Transient DB error during undo does not consume the undo step or remember commandId, so retrying succeeds.
      expect(await a.send({ type: 'enqueue', tracks: [trackB!, trackC!], placement: 'next' }, 'enq-retry')).toEqual({ ok: true, version: 6 })
      expect(await a.send({ type: 'removeFromQueue', entryId: 'enq-retry.0' }, 'rm-retry')).toEqual({ ok: true, version: 7 })
      expect((await put(`/me/blocked-tracks/${trackB!.trackId}`)).statusCode).toBe(200)
      await getSnapshot(user.id)

      const failOnceSpy = vi.spyOn(queueEntries, 'blockedQueueRecordings').mockRejectedValueOnce(new Error('transient db failure'))
      try {
        expect(await a.send({ type: 'undo', commandId: 'rm-retry' }, 'undo-retry-cmd')).toEqual({ ok: false, error: 'internal_error' })
      } finally {
        failOnceSpy.mockRestore()
      }
      expect((await getSnapshot(user.id)).queue.manual.map((entry) => entry.id)).toEqual(['enq-retry.1'])

      // Retrying with the same commandId succeeds and restores the entry with the refreshed blocked flag.
      expect(await a.send({ type: 'undo', commandId: 'rm-retry' }, 'undo-retry-cmd')).toEqual({ ok: true, version: 8 })
      expect((await getSnapshot(user.id)).queue.manual[0]).toMatchObject({ id: 'enq-retry.0', trackId: trackB!.trackId, blocked: true })
      expect((await del(`/me/blocked-tracks/${trackB!.trackId}`)).statusCode).toBe(200)

      // Queue limit is checked before querying blocks, and the undo step remains retryable once space frees up.
      const many = (count: number) => Array.from({ length: count }, (_, index) => seeds()[index % album.tracks.length]!)
      expect(await a.send({ type: 'playTracks', tracks: [trackA!, trackC!], seed: 2 }, 'play-limit')).toMatchObject({ ok: true })
      const snapBeforeFill = await getSnapshot(user.id)
      const roomAfterPlay = QUEUE_LIMIT - snapBeforeFill.queue.manual.length - snapBeforeFill.queue.queue.length
      for (let remaining = roomAfterPlay; remaining > 0;) {
        const batch = Math.min(remaining, COMMAND_TRACK_LIMIT)
        expect(await a.send({ type: 'enqueue', tracks: many(batch), placement: 'last' })).toMatchObject({ ok: true })
        remaining -= batch
      }
      const fullSnap = await getSnapshot(user.id)
      expect(fullSnap.queue.manual.length + fullSnap.queue.queue.length).toBe(QUEUE_LIMIT)
      const targetEntry = fullSnap.queue.manual.find((entry) => entry.trackId === trackB!.trackId)!
      expect(targetEntry).toBeDefined()

      expect(await a.send({ type: 'removeFromQueue', entryId: targetEntry.id }, 'rm-full')).toMatchObject({ ok: true })
      expect(await a.send({ type: 'enqueue', tracks: [trackC!], placement: 'last' }, 'refill-full')).toMatchObject({ ok: true })
      expect((await put(`/me/blocked-tracks/${trackB!.trackId}`)).statusCode).toBe(200)
      await getSnapshot(user.id)

      const fullSpy = vi.spyOn(queueEntries, 'blockedQueueRecordings')
      try {
        expect(await a.send({ type: 'undo', commandId: 'rm-full' }, 'undo-full-1')).toEqual({ ok: false, error: 'queue_full' })
        expect(fullSpy).not.toHaveBeenCalled()
      } finally {
        fullSpy.mockRestore()
      }

      // Free one slot and retry undo: it now succeeds and refreshes the blocked flag.
      expect(await a.send({ type: 'removeFromQueue', entryId: 'refill-full.0' }, 'free-slot')).toMatchObject({ ok: true })
      expect(await a.send({ type: 'undo', commandId: 'rm-full' }, 'undo-full-2')).toMatchObject({ ok: true })
      const afterFree = await getSnapshot(user.id)
      const restoredAtLimit = afterFree.queue.manual.find((entry) => entry.id === targetEntry.id)
      expect(restoredAtLimit).toMatchObject({ id: targetEntry.id, trackId: trackB!.trackId, blocked: true })
    })
  })
})
