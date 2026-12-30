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
import { configureSessions, controlPlayback, getDevices, getSnapshot, guestCommand, remotes, markRecordingFailed, markRecordingReady, markRecordingRestored, markRecordingTierFailed, recordExternalPlay, replaceQueue, runCommand } from './service.js'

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

  it.each(['seek', 'seek while playing', 'rate', 'timer and repeat'] as const)(
    'handles a remote %s in the same millisecond as a disconnect', async edit => {
      const timers = manualTimers()
      const clock = stoppedClock()
      const phone = await device('same-tick-phone')
      const web = await device('same-tick-web')
      await phone.send(playAlbum())
      const started = await web.state(1)
      clock.advance(500)
      const frozenAt = clock.now()
      phone.socket.disconnect()
      expect(await web.state(2)).toMatchObject({ stalled: true, positionMs: 500, anchorAt: frozenAt })

      if (edit === 'timer and repeat') {
        await web.send({ type: 'setSleepTimer', timer: null })
        await web.send({ type: 'setRepeat', value: 'all' })
      } else if (edit === 'rate') {
        await web.send({ type: 'setRate', rate: 2 })
      } else {
        await web.send({ type: 'seek', positionMs: 3_456 })
      }
      clock.advance(2_000)
      const heard = edit === 'seek while playing' ? { entryId: started.current!.id, positionMs: 2_500, at: clock.now() } : undefined
      const hello = await (await open(phone.deviceId)).hello(true, true, heard)
      expect(timers.pending()).toBe(0)
      if (edit === 'timer and repeat') {
        expect(hello.snapshot.state).toMatchObject({ stalled: false, positionMs: 500, anchorAt: clock.now(), repeat: 'all' })
        expect(hello.restartedFromAnchorAt).toBe(started.anchorAt)
      } else {
        expect(hello.snapshot.state).toMatchObject({
          activeDeviceId: phone.deviceId, playing: true, stalled: true, anchorAt: frozenAt,
          positionMs: edit === 'rate' ? 500 : 3_456, rate: edit === 'rate' ? 2 : 1,
        })
        expect(hello.restartedFromAnchorAt).toBeUndefined()
      }
    },
  )

  it.each(['timer', 'seek'] as const)('distinguishes a same-millisecond %s on a legacy session without a playback revision', async edit => {
    manualTimers()
    const clock = stoppedClock()
    const phone = await device('legacy-clock-phone')
    await phone.send(playAlbum())
    await phone.state(1)
    // Keep the phone connected while reloading the legacy row. Only the disconnect below should freeze playback.
    await sessionsModule.stop!()
    const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
    const raw = row!.state as { state: Record<string, unknown> }
    const { playbackRevision: _dropped, ...state } = raw.state
    await db.update(playbackSessions).set({ state: { ...raw, state } }).where(eq(playbackSessions.userId, user.id))

    const started = (await getSnapshot(user.id)).state
    expect(started).toMatchObject({ activeDeviceId: phone.deviceId, playing: true, stalled: false })
    expect(started.playbackRevision).toBeUndefined()
    const web = await device('legacy-clock-web')
    clock.advance(500)
    phone.socket.disconnect()
    await eventually(() => getSnapshot(user.id), snapshot => expect(snapshot.state).toMatchObject({
      stalled: true, positionMs: started.positionMs + 500, anchorAt: clock.now(),
    }))
    await web.send(edit === 'timer' ? { type: 'setSleepTimer', timer: { kind: 'time', durationMs: 300_000 } } : { type: 'seek', positionMs: 3_456 })
    clock.advance(1_000)
    const hello = await (await open(phone.deviceId)).hello()
    // Both edits create the first playback revision, but only the seek supersedes the frozen position.
    expect(hello.snapshot.state.playbackRevision).toEqual(expect.any(String))
    expect(hello.snapshot.state).toMatchObject({
      stalled: edit === 'seek', positionMs: edit === 'seek' ? 3_456 : started.positionMs + 500,
    })
    expect(hello.restartedFromAnchorAt).toBe(edit === 'seek' ? undefined : started.anchorAt)
  })

  it.each([
    { name: 'remote seek(23s)', action: 'seek23' as const, expectedMs: 23_100 },
    { name: 'same-position seek(0)', action: 'seek0' as const, expectedMs: 100 },
    { name: 'remote seek(23s) then owner setRate', action: 'seekThenOwnerRate' as const, expectedMs: 23_125 },
    { name: 'remote seek(23s) then guest setRate', action: 'seekThenGuestRate' as const, expectedMs: 23_125 },
    { name: 'guest jam seek(23s)', action: 'guestSeek23' as const, expectedMs: 23_100 },
  ])('rejects stale hello.playing.revision on within-grace reconnect after $name', async ({ action, expectedMs }) => {
    manualTimers()
    const clock = stoppedClock()
    const phone = await device('stale-hello-phone')
    const web = await device('stale-hello-web')
    await phone.send(playAlbum())
    const started = await web.state(1)
    const entryId = started.current!.id
    const staleRev = started.playbackRevision!

    let guest: ReturnType<typeof remotes.guestFor> | undefined
    if (action === 'seekThenGuestRate' || action === 'guestSeek23') {
      expect((await phone.socket.emitWithAck('session:jam', { action: 'start' })).ok).toBe(true)
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id), name: 'Guest' })
      guest = remotes.guestFor(joined.guestToken)
    }

    clock.advance(4_000)
    if (action === 'seek23' || action === 'seekThenOwnerRate' || action === 'seekThenGuestRate') {
      await web.send({ type: 'seek', positionMs: 23_000 })
      if (action === 'seekThenOwnerRate') await web.send({ type: 'setRate', rate: 1.25 })
      if (action === 'seekThenGuestRate') {
        expect(await guestCommand(guest!, { commandId: 'guest-rate', command: { type: 'setRate', rate: 1.25 } })).toMatchObject({ ok: true })
      }
    } else if (action === 'seek0') {
      await web.send({ type: 'seek', positionMs: 0 })
    } else if (action === 'guestSeek23') {
      expect(await guestCommand(guest!, { commandId: 'guest-seek', command: { type: 'seek', positionMs: 23_000 } })).toMatchObject({ ok: true })
    }

    clock.advance(100)
    phone.socket.disconnect()
    await eventually(() => getSnapshot(user.id), snapshot => expect(snapshot.state).toMatchObject({
      stalled: true, positionMs: expectedMs,
    }))

    clock.advance(3_000)
    const hello = await (await open(phone.deviceId)).hello(true, true, {
      entryId, positionMs: 7_100, at: clock.now(), revision: staleRev,
    })
    expect(hello.playheadChanged).toBe(true)
    expect(hello.snapshot.state).toMatchObject({
      activeDeviceId: phone.deviceId, playing: true, stalled: false, positionMs: expectedMs, anchorAt: clock.now(),
    })
  })

  it('accepts hello.playing.revision across clean disconnects, repeated owner/guest setRate, server restart, and legacy clients/sessions', async () => {
    manualTimers()
    const clock = stoppedClock()
    const phone = await device('rate-hello-phone')
    const web = await device('rate-hello-web')
    await phone.send(playAlbum())
    const started = await web.state(1)
    const entryId = started.current!.id
    const rev1 = started.playbackRevision!

    // Clean reconnect with matching revision + non-playback edit advances without rewind.
    clock.advance(2_000)
    await web.send({ type: 'setRepeat', value: 'all' })
    phone.socket.disconnect()
    await eventually(() => getSnapshot(user.id), snapshot => expect(snapshot.state.stalled).toBe(true))
    clock.advance(3_000)
    const cleanHello = await (await open(phone.deviceId)).hello(true, true, {
      entryId, positionMs: 5_000, at: clock.now(), revision: rev1,
    })
    expect(cleanHello.snapshot.state).toMatchObject({ stalled: false, positionMs: 5_000, repeat: 'all' })

    // A guest and an owner both change speed. Neither changes where the player is.
    expect((await sockets.at(-1)!.emitWithAck('session:jam', { action: 'start' })).ok).toBe(true)
    const joined = await remotes.join({ token: remotes.tokenForHost(user.id), name: 'Guest' })
    const guest = remotes.guestFor(joined.guestToken)
    await web.send({ type: 'setRate', rate: 1.25 })
    expect((await getSnapshot(user.id)).state.playheadRevision).toBe(rev1)
    expect(await guestCommand(guest, { commandId: 'guest-rate', command: { type: 'setRate', rate: 2 } })).toMatchObject({ ok: true })
    expect((await getSnapshot(user.id)).state).toMatchObject({ rate: 2, playheadRevision: rev1 })

    // A fresh server has no in-memory history of the speed changes.
    await sessionsModule.stop!()
    sockets.at(-1)!.disconnect()
    await eventually(() => web.lastDevices()?.map((item) => item.id), (ids) => expect(ids).toEqual([web.deviceId]))
    const reloaded = await getSnapshot(user.id)
    expect(reloaded.state).toMatchObject({ stalled: true, playheadRevision: rev1 })
    clock.advance(2_000)
    const afterRestart = await (await open(phone.deviceId)).hello(true, true, {
      entryId, positionMs: 7_000, at: clock.now(), revision: rev1,
    })
    expect(afterRestart.playheadChanged).toBeUndefined()
    expect(afterRestart.snapshot.state).toMatchObject({ stalled: false, positionMs: 7_000, rate: 2 })

    // Legacy client omitting playing.revision keeps existing advance behavior even after a remote seek.
    await web.send({ type: 'seek', positionMs: 23_000 })
    expect((await getSnapshot(user.id)).state.playheadRevision).toBeUndefined()
    sockets.at(-1)!.disconnect()
    await eventually(() => getSnapshot(user.id), snapshot => expect(snapshot.state).toMatchObject({ stalled: true, positionMs: 23_000 }))
    clock.advance(1_000)
    const legacyClientHello = await (await open(phone.deviceId)).hello(true, true, {
      entryId, positionMs: 14_000, at: clock.now(),
    })
    expect(legacyClientHello.snapshot.state).toMatchObject({ stalled: false, positionMs: 14_000 })
  })

  it.each(['clean', 'timer', 'seek'] as const)('handles hello.playing.revision: null on a legacy pre-revision session (%s)', async mode => {
    manualTimers()
    const clock = stoppedClock()
    const phone = await device('legacy-null-phone')
    await phone.send(playAlbum())
    await phone.state(1)
    await sessionsModule.stop!()
    const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
    const raw = row!.state as { state: Record<string, unknown> }
    const { playbackRevision: _dropped, ...state } = raw.state
    await db.update(playbackSessions).set({ state: { ...raw, state } }).where(eq(playbackSessions.userId, user.id))

    const started = (await getSnapshot(user.id)).state
    const entryId = started.current!.id
    expect(started.playbackRevision).toBeUndefined()
    const web = await device('legacy-null-web')
    clock.advance(1_000)
    if (mode === 'timer') {
      await web.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 300_000 } })
      await sessionsModule.stop!()
      expect((await getSnapshot(user.id)).state.playheadRevision).toBeNull()
    }
    if (mode === 'seek') await web.send({ type: 'seek', positionMs: 23_000 })
    phone.socket.disconnect()
    await eventually(() => getSnapshot(user.id), snapshot => expect(snapshot.state.stalled).toBe(true))
    clock.advance(3_000)

    const hello = await (await open(phone.deviceId)).hello(true, true, {
      entryId, positionMs: 4_000, at: clock.now(), revision: null,
    })
    expect(hello.snapshot.state).toMatchObject({
      stalled: false,
      positionMs: mode === 'seek' ? 23_000 : 4_000,
    })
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

  function replayGuards(state: SessionState) {
    const { activeDeviceId, current, playing, anchorAt, positionMs } = state
    return {
      ifPlayback: {
        activeDeviceId, entryId: current?.id ?? null, trackId: current?.trackId, playing, anchorAt, positionMs,
        revision: state.playbackRevision ?? null,
      },
      ifSleepTimerRevision: state.sleepTimerRevision ?? null,
    }
  }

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

    it.each(['playing', 'paused', 'unclaimed', 'controller', 'controller without timer'] as const)('consumes a late timer revision exactly once while %s', async mode => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await device('late-replay-phone')
      const controller = mode === 'controller' || mode === 'controller without timer'
      const web = await device('late-replay-web', { canPlay: !controller })
      await phone.send(playAlbum())
      if (mode === 'paused') await phone.send({ type: 'pause' })
      const unclaimed = mode === 'unclaimed' || controller
      if (unclaimed) {
        const armed = mode !== 'controller without timer'
        if (armed) await phone.send({ type: 'setSleepTimer', timer: { kind: 'track' } })
        phone.socket.disconnect()
        await web.state(armed ? 3 : 2)
        timers.fireAll()
        await web.state(armed ? 4 : 3)
      }
      const sender = unclaimed ? web : phone
      const before = await getSnapshot(user.id)
      if (unclaimed) expect(before.state).toMatchObject({ activeDeviceId: null, playing: false })
      const timer = { kind: 'time', durationMs: minutes(5), endsAt: clock.now() } as const
      const command = { type: 'setSleepTimer', timer } as const
      const guards = replayGuards(before.state)
      const send = (commandId: string) => sender.socket.emitWithAck('session:command', { commandId, command, ...guards })
      expect(await send('late-1')).toMatchObject({ ok: true })
      const after = await getSnapshot(user.id)
      expect(after.state.playing).toBe(false)
      expect(after.state.sleepTimer).toBeUndefined()
      expect(after.state.sleepTimerRevision).toBeTruthy()
      expect(after.state.sleepTimerRevision).not.toBe(before.state.sleepTimerRevision)
      expect(after.state.sleepTimerClearedBy).toEqual({ commandId: 'late-1' })
      expect(await send('late-1')).toEqual({ ok: true, version: after.version })
      expect(await send('new-id-old-guards')).toMatchObject({ ok: false })
      expect(await getSnapshot(user.id)).toEqual(after)
    })

    it('uses the original deadline after reconnect without changing the selected preset', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await open('timer-deadline-phone')
      expect((await phone.hello()).supportsSleepTimerDeadline).toBe(true)
      await phone.send(playAlbum())
      const timer = { kind: 'time', durationMs: minutes(15), endsAt: clock.now() + minutes(15) } as const
      clock.advance(13_600)
      const command = { type: 'setSleepTimer', timer } as const
      const guards = replayGuards(await phone.state(1))
      expect(await phone.send(command)).toEqual({ ok: false, error: 'invalid_command' })
      expect(await phone.socket.emitWithAck('session:command', { commandId: 'later', command, ...guards })).toMatchObject({ ok: true })
      expect((await phone.state(2)).sleepTimer).toEqual(timer)
      expect(timers.delays()).toEqual([minutes(15) - 13_600])
      clock.advance(minutes(15) - 13_600)
      timers.fireAll()
      const stopped = await phone.state(3)
      expect(stopped.playing).toBe(false)
      expect(stopped.sleepTimer).toBeUndefined()
    })

    it('rejects an expired deadline after another device seeks to the same position', async () => {
      const clock = stoppedClock()
      const phone = await device('late-seek-phone')
      const web = await device('late-seek-web')
      await phone.send(playAlbum())
      const before = await phone.state(1)
      await web.send({ type: 'seek', positionMs: before.positionMs })
      const after = await phone.state(2)
      expect(after).toMatchObject({ playing: true, anchorAt: before.anchorAt, positionMs: before.positionMs })
      expect(after.playbackRevision).not.toBe(before.playbackRevision)
      const timer = { kind: 'time', durationMs: minutes(5), endsAt: clock.now() } as const
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'before-remote-seek', command: { type: 'setSleepTimer', timer }, ...replayGuards(before),
      })).toEqual({ ok: false, error: 'output_changed' })
      expect((await getSnapshot(user.id)).state).toEqual(after)
    })

    it('does not arm a second stop if a timer expires in transit', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await device('timer-late-phone')
      const remote = await device('timer-late-remote', { canPlay: false })
      await phone.send(playAlbum())
      const timer = { kind: 'time', durationMs: minutes(5), endsAt: clock.now() } as const
      const command = { type: 'setSleepTimer', timer } as const
      const guards = replayGuards(await phone.state(1))
      expect(await remote.socket.emitWithAck('session:command', { commandId: 'late-remote', command, ...guards })).toEqual({ ok: true, version: 1 })
      const replay = { commandId: 'late', command, ...guards }
      await phone.socket.emitWithAck('session:command', replay)
      const stopped = await phone.state(2)
      expect(stopped.playing).toBe(false)
      expect(stopped.sleepTimer).toBeUndefined()
      expect(timers.pending()).toBe(0)
      await phone.send({ type: 'play' })
      expect(await phone.socket.emitWithAck('session:command', replay)).toEqual({ ok: true, version: 3 })
      expect((await getSnapshot(user.id)).state.playing).toBe(true)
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

    it('rejects a stale pause even when a timer has been set and cleared since hello', async () => {
      const phone = await open('timer-rev-phone')
      const web = await device('timer-rev-web')
      const initialHello = await phone.hello()
      expect(initialHello.supportsSleepTimerRevision).toBe(true)
      expect(initialHello.snapshot.state.sleepTimerRevision).toBeUndefined()

      // Malformed guard values are rejected by schema validation.
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'bad-empty-rev', command: { type: 'pause' }, ifSleepTimerRevision: '',
      })).toEqual({ ok: false, error: 'invalid_command' })
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'bad-long-rev', command: { type: 'pause' }, ifSleepTimerRevision: 'x'.repeat(65),
      })).toEqual({ ok: false, error: 'invalid_command' })

      // Explicit null guard succeeds before any sleep timer has ever changed.
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'start-null-rev', command: playAlbum(), ifSleepTimerRevision: null,
      })).toEqual({ ok: true, version: 1 })

      // Null guard + set/clear race: once a timer is set and cleared, sleepTimer is absent again
      // but sleepTimerRevision has rotated, so an explicit null guard must reject.
      expect(await web.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(15) } })).toEqual({ ok: true, version: 2 })
      const rev1 = (await phone.state(2)).sleepTimerRevision
      expect(typeof rev1).toBe('string')
      expect(rev1!.length).toBeGreaterThan(0)
      expect(rev1!.length).toBeLessThanOrEqual(64)

      expect(await web.send({ type: 'setSleepTimer', timer: null })).toEqual({ ok: true, version: 3 })
      const rev2 = (await phone.state(3)).sleepTimerRevision
      expect(typeof rev2).toBe('string')
      expect(rev2).not.toBe(rev1)
      expect((await getSnapshot(user.id)).state.sleepTimer).toBeUndefined()

      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'stale-null-pause', command: { type: 'pause' }, ifSleepTimerRevision: null,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      expect((await getSnapshot(user.id)).state.playing).toBe(true)
    })

    it.each(['track', 'queue', 'time'] as const)('protects an identical %s timer set again by another device', async (kind) => {
      stoppedClock()
      const phone = await device('timer-rearm-phone')
      const web = await device('timer-rearm-web')
      await phone.send(playAlbum())
      const timer = kind === 'time' ? { kind, durationMs: minutes(15) } : { kind }
      await phone.send({ type: 'setSleepTimer', timer }, 'phone-arm')
      const initial = await web.state(2)
      expect(initial.sleepTimerCommandId).toBe('phone-arm')
      const entryId = initial.current!.id
      const first = initial.sleepTimerRevision!
      expect(first).toBeTruthy()
      if (kind !== 'time') {
        expect(await phone.send({ type: 'setSleepTimer', timer })).toEqual({ ok: true, version: 2 })
        expect((await getSnapshot(user.id)).state.sleepTimerRevision).toBe(first)
        expect((await getSnapshot(user.id)).state.sleepTimerCommandId).toBe('phone-arm')
      }

      await web.send({ type: 'setSleepTimer', timer: null })
      const cleared = (await phone.state(3)).sleepTimerRevision!
      expect(cleared).not.toBe(first)
      await web.send({ type: 'setSleepTimer', timer }, 'web-arm')
      const rearmed = await phone.state(4)
      expect(rearmed.sleepTimerCommandId).toBe('web-arm')
      expect(rearmed.sleepTimer).toEqual(initial.sleepTimer)
      expect(rearmed.sleepTimerRevision).not.toBe(first)
      expect(rearmed.sleepTimerRevision).not.toBe(cleared)

      expect(await web.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'last' }, 'undo-target-rev')).toEqual({ ok: true, version: 5 })
      await web.state(5)
      const beforeReject = await getSnapshot(user.id)
      const statesBefore = web.states().length
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'stale-clear-track', command: { type: 'setSleepTimer', timer: null }, ifSleepTimerRevision: first,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'stale-pause-track',
        command: { type: 'pause' },
        ifPlayback: { activeDeviceId: phone.deviceId, entryId, playing: true },
        ifSleepTimerRevision: first,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      // Composition with ifPlayback: output mismatch reports output_changed before sleep_timer_changed.
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'wrong-output-and-rev',
        command: { type: 'pause' },
        ifPlayback: { activeDeviceId: web.deviceId, entryId, playing: true },
        ifSleepTimerRevision: first,
      })).toEqual({ ok: false, error: 'output_changed' })
      expect(await getSnapshot(user.id)).toEqual(beforeReject)
      expect(web.states()).toHaveLength(statesBefore)
      // A rejected commandId is not remembered as applied, so re-sending it still rejects,
      // and prior undo state remains intact.
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'stale-clear-track', command: { type: 'setSleepTimer', timer: null }, ifSleepTimerRevision: first,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      expect(await web.send({ type: 'undo', commandId: 'undo-target-rev' })).toEqual({ ok: true, version: 6 })
      expect((await getSnapshot(user.id)).state.sleepTimerRevision).toBe(rearmed.sleepTimerRevision)
    })

    it('preserves the timer through reconnects and acknowledges a retry without clearing a replacement', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await device('timer-rejoin-phone')
      const web = await device('timer-rejoin-web')
      await phone.send(playAlbum())
      await phone.send({ type: 'setSleepTimer', timer: { kind: 'track' } }, 'before-disconnect')
      const initial = await web.state(2)
      const entryId = initial.current!.id
      const revision = initial.sleepTimerRevision!
      expect(revision).toBeTruthy()

      // Unrelated edits, stopClock and restartClock (+2 versions) preserve sleepTimerRevision.
      await web.send({ type: 'setVolume', deviceId: phone.deviceId, value: 0.4 })
      await web.send({ type: 'setRepeat', value: 'all' })
      await web.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'last' })
      const versionBeforeDrop = (await getSnapshot(user.id)).version
      expect((await getSnapshot(user.id)).state.sleepTimerRevision).toBe(revision)

      clock.advance(4_000)
      phone.socket.disconnect()
      await eventually(() => web.lastDevices()?.map((item) => item.id), (ids) => expect(ids).not.toContain(phone.deviceId))
      const frozen = await web.state(versionBeforeDrop + 1)
      expect(frozen.stalled).toBe(true)
      expect(frozen.sleepTimerRevision).toBe(revision)

      clock.advance(2_000)
      const phoneBack = await open(phone.deviceId)
      const helloBack = await phoneBack.hello(true, true, { entryId, positionMs: 6_000, at: clock.now() })
      expect(helloBack.supportsSleepTimerRevision).toBe(true)
      expect(helloBack.snapshot.version).toBe(versionBeforeDrop + 2)
      expect(helloBack.snapshot.state.sleepTimerRevision).toBe(revision)
      expect(helloBack.snapshot.state.sleepTimerCommandId).toBe('before-disconnect')

      // Matching composed guard succeeds after unrelated edits + stopClock/restartClock.
      const clearCmd = {
        commandId: 'clear-after-rejoin',
        command: { type: 'setSleepTimer' as const, timer: null },
        ifPlayback: { activeDeviceId: phone.deviceId, entryId, playing: true },
        ifSleepTimerRevision: revision,
      }
      const clearedAck = await phoneBack.socket.emitWithAck('session:command', clearCmd)
      expect(clearedAck).toEqual({ ok: true, version: versionBeforeDrop + 3 })
      const revAfterClear = (await getSnapshot(user.id)).state.sleepTimerRevision!
      expect(revAfterClear).not.toBe(revision)
      expect((await getSnapshot(user.id)).state.sleepTimerCommandId).toBeUndefined()
      expect((await getSnapshot(user.id)).state.sleepTimerClearedBy).toEqual({ commandId: clearCmd.commandId })

      // Duplicate retry of a succeeded guarded command returns ok after a competing timer mutation
      // without re-applying or clearing the competing device's newer timer.
      expect(await web.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(20) } })).toEqual({ ok: true, version: versionBeforeDrop + 4 })
      const revWebTimer = (await getSnapshot(user.id)).state.sleepTimerRevision!
      expect(revWebTimer).not.toBe(revAfterClear)
      expect((await getSnapshot(user.id)).state.sleepTimerClearedBy).toBeUndefined()
      expect(await phoneBack.socket.emitWithAck('session:command', clearCmd)).toEqual({ ok: true, version: versionBeforeDrop + 4 })
      expect((await getSnapshot(user.id)).state).toMatchObject({
        sleepTimer: { kind: 'time', durationMs: minutes(20) },
        sleepTimerRevision: revWebTimer,
      })

      // Omitted guard remains accepted for existing/legacy clients.
      expect(await web.send({ type: 'pause' })).toEqual({ ok: true, version: versionBeforeDrop + 5 })
      expect((await getSnapshot(user.id)).state.sleepTimerRevision).toBe(revWebTimer)

      // Also verify deviceLost preserves sleepTimerRevision.
      expect(await phoneBack.send({ type: 'play' }, 'resume-before-lost')).toEqual({ ok: true, version: versionBeforeDrop + 6 })
      await web.state(versionBeforeDrop + 6)
      phoneBack.socket.disconnect()
      const stalledAgain = await web.state(versionBeforeDrop + 7)
      expect(stalledAgain).toMatchObject({ stalled: true, sleepTimerRevision: revWebTimer })
      timers.fireAll()
      const lost = await web.state(versionBeforeDrop + 8)
      expect(lost).toMatchObject({ activeDeviceId: null, playing: false, sleepTimerRevision: revWebTimer })
    })

    it.each(['track', 'queue'] as const)('invalidates the %s revision when the last song ends', async (kind) => {
      const host = await device('timer-consume-host')
      await host.send({ type: 'playTracks', tracks: seeds().slice(0, 1), seed: 1 })
      await host.send({ type: 'setSleepTimer', timer: { kind } })
      const initial = await host.state(2)
      await host.send({ type: 'trackEnded', entryId: initial.current!.id })
      const afterEnd = await host.state(3)
      expect(afterEnd.sleepTimer).toBeUndefined()
      expect(afterEnd.sleepTimerRevision).toBeTruthy()
      expect(afterEnd.sleepTimerRevision).not.toBe(initial.sleepTimerRevision)
      expect(afterEnd.sleepTimerClearedBy).toEqual({ expiredRevision: initial.sleepTimerRevision })
      expect(await host.socket.emitWithAck('session:command', {
        commandId: 'stale-after-track-end', command: { type: 'pause' }, ifSleepTimerRevision: initial.sleepTimerRevision,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
    })

    it('rejects a stale clear after the timer expires', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const host = await device('timer-expire-host')
      const remote = await device('timer-expire-remote', { canPlay: false })
      await host.send(playAlbum())
      await host.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(5) } })
      const revTimed = (await host.state(2)).sleepTimerRevision!
      clock.advance(minutes(5))
      timers.fireAll()
      const afterExpire = await host.state(3)
      expect(afterExpire.playing).toBe(false)
      expect(afterExpire.sleepTimer).toBeUndefined()
      expect(afterExpire.sleepTimerRevision).toBeTruthy()
      expect(afterExpire.sleepTimerRevision).not.toBe(revTimed)
      expect(await remote.socket.emitWithAck('session:command', {
        commandId: 'stale-after-expiry', command: { type: 'setSleepTimer', timer: null }, ifSleepTimerRevision: revTimed,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
    })

    it('protects a timer chosen by a guest from an older host clear', async () => {
      const host = await device('timer-guest-host')
      await host.send(playAlbum())
      expect(await host.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id) })
      const guest = remotes.guestFor(joined.guestToken)
      const revBeforeGuest = (await getSnapshot(user.id)).state.sleepTimerRevision ?? null
      expect(revBeforeGuest).toBeNull()
      expect(await guestCommand(guest, { commandId: 'guest-sleep', command: { type: 'setSleepTimer', timer: { kind: 'queue' } } })).toMatchObject({ ok: true })
      const revAfterGuest = (await getSnapshot(user.id)).state.sleepTimerRevision!
      expect(revAfterGuest).toBeTruthy()
      expect((await getSnapshot(user.id)).state.sleepTimerCommandId).toBeUndefined()
      expect(await host.socket.emitWithAck('session:command', {
        commandId: 'stale-after-guest', command: { type: 'setSleepTimer', timer: null }, ifSleepTimerRevision: revBeforeGuest,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      expect((await getSnapshot(user.id)).state.sleepTimer).toEqual({ kind: 'queue' })
      await host.send({ type: 'setSleepTimer', timer: { kind: 'track' } }, 'host-arm')
      expect((await getSnapshot(user.id)).state.sleepTimerCommandId).toBe('host-arm')
      expect(await guestCommand(guest, { commandId: 'guest-replace', command: { type: 'setSleepTimer', timer: { kind: 'queue' } } })).toMatchObject({ ok: true })
      expect((await getSnapshot(user.id)).state.sleepTimerCommandId).toBeUndefined()
    })

    it('keeps the revision on restart until the timer expires offline', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const host = await device('timer-persist-host')
      await host.send(playAlbum())
      await host.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(2) } }, 'before-restart')
      const revPersisted = (await getSnapshot(user.id)).state.sleepTimerRevision!
      await sessionsModule.stop!()
      const reloaded = await getSnapshot(user.id)
      expect(reloaded.state.sleepTimerRevision).toBe(revPersisted)
      expect(reloaded.state.sleepTimerCommandId).toBe('before-restart')

      await sessionsModule.stop!()
      clock.advance(minutes(3))
      await getSnapshot(user.id)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), (snapshot) => {
        expect(snapshot.state.sleepTimer).toBeUndefined()
        expect(snapshot.state.sleepTimerRevision).toBeTruthy()
        expect(snapshot.state.sleepTimerRevision).not.toBe(revPersisted)
        expect(snapshot.state.sleepTimerCommandId).toBeUndefined()
        expect(snapshot.state.sleepTimerClearedBy).toEqual({ expiredRevision: revPersisted })
      })
      await sessionsModule.stop!()
      const remote = await device('timer-after-expiry', { canPlay: false })
      await remote.send({ type: 'setRepeat', value: 'one' })
      expect((await getSnapshot(user.id)).state.sleepTimerClearedBy).toEqual({ expiredRevision: revPersisted })
      await remote.send({ type: 'setSleepTimer', timer: null }, 'off-after-expiry')
      const cleared = await getSnapshot(user.id)
      expect(cleared.state.sleepTimerClearedBy).toEqual({ commandId: 'off-after-expiry' })
      // Retrying a lost reply is harmless, but another controller's Off cancels
      // timer edits that were queued offline on top of the first receipt.
      await remote.send({ type: 'setSleepTimer', timer: null }, 'off-after-expiry')
      expect(await getSnapshot(user.id)).toEqual(cleared)
      const other = await device('other-controller', { canPlay: false })
      await other.send({ type: 'setSleepTimer', timer: null }, 'other-off')
      const newer = await getSnapshot(user.id)
      expect(newer.state.sleepTimerClearedBy).toEqual({ commandId: 'other-off' })
      expect(newer.state.sleepTimerRevision).not.toBe(cleared.state.sleepTimerRevision)
      expect(await remote.socket.emitWithAck('session:command', {
        commandId: 'offline-replacement', command: { type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(15) } },
        ifSleepTimerRevision: cleared.state.sleepTimerRevision,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      expect(await getSnapshot(user.id)).toEqual(newer)
    })

    it('accepts a null guard on a pre-upgrade persisted session without sleepTimerRevision and rotates on change', async () => {
      const a = await device('device-legacy-rev')
      await a.send(playAlbum())
      await a.send({ type: 'setSleepTimer', timer: { kind: 'track' } })
      await a.state(2)
      await sessionsModule.stop!()

      // Simulate a pre-upgrade playback_sessions row lacking sleepTimerRevision in JSON.
      const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
      const raw = row!.state as { state: Record<string, unknown>; [key: string]: unknown }
      const { sleepTimerRevision: _dropped, ...legacyState } = raw.state
      await db.update(playbackSessions).set({ state: { ...raw, state: legacyState } }).where(eq(playbackSessions.userId, user.id))

      const peer = await open('device-legacy-rev-2')
      const hello = await peer.hello()
      expect(hello.supportsSleepTimerRevision).toBe(true)
      expect(hello.snapshot.state.sleepTimer).toEqual({ kind: 'track' })
      expect(hello.snapshot.state.sleepTimerRevision).toBeUndefined()

      expect(await peer.socket.emitWithAck('session:command', {
        commandId: 'legacy-wrong-rev', command: { type: 'setSleepTimer', timer: null }, ifSleepTimerRevision: 'nonexistent',
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      expect(await peer.socket.emitWithAck('session:command', {
        commandId: 'legacy-clear', command: { type: 'setSleepTimer', timer: null }, ifSleepTimerRevision: null,
      })).toEqual({ ok: true, version: 3 })
      const rotated = (await getSnapshot(user.id)).state.sleepTimerRevision
      expect(typeof rotated).toBe('string')
      expect(await peer.socket.emitWithAck('session:command', {
        commandId: 'legacy-null-after-rotate', command: { type: 'pause' }, ifSleepTimerRevision: null,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
    })

    it('rotates sleepTimerRevision on an explicit Off even with no timer or prior marker (pristine, after guest clear, after detach)', async () => {
      // 1. Pristine session: no timer, no revision, no sleepTimerClearedBy marker.
      const phone = await device('explicit-off-phone')
      const web = await device('explicit-off-web')
      await phone.send(playAlbum())
      const initial = await web.state(1)
      expect(initial.sleepTimer).toBeUndefined()
      expect(initial.sleepTimerRevision).toBeUndefined()
      expect(initial.sleepTimerClearedBy).toBeUndefined()

      expect(await web.socket.emitWithAck('session:command', {
        commandId: 'pristine-off', command: { type: 'setSleepTimer', timer: null }, ifSleepTimerRevision: null,
      })).toEqual({ ok: true, version: 2 })
      const afterPristineOff = await phone.state(2)
      // The two sockets can receive the Off broadcast in either order.
      expect(await web.state(2)).toEqual(afterPristineOff)
      expect(afterPristineOff.sleepTimer).toBeUndefined()
      expect(typeof afterPristineOff.sleepTimerRevision).toBe('string')
      expect(afterPristineOff.sleepTimerClearedBy).toEqual({ commandId: 'pristine-off' })
      expect(afterPristineOff.playbackRevision).toBe(initial.playbackRevision)

      // An older controller holding the pristine null revision cannot arm a timer or pause over it.
      const statesBeforeReject = web.states().length
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'stale-arm-over-pristine-off',
        command: { type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(15) } },
        ifSleepTimerRevision: null,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'stale-pause-over-pristine-off',
        command: { type: 'pause' },
        ifSleepTimerRevision: null,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      await web.socket.emitWithAck('session:sync', {})
      expect(web.states()).toHaveLength(statesBeforeReject)
      expect((await getSnapshot(user.id)).state).toEqual(afterPristineOff)

      // 2. Guest cleared last: sleepTimerClearedBy is absent (guest command IDs are not exposed).
      expect(await phone.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id) })
      const guest = remotes.guestFor(joined.guestToken)
      await phone.send({ type: 'setSleepTimer', timer: { kind: 'track' } })
      const armedRev = (await getSnapshot(user.id)).state.sleepTimerRevision!
      expect(await guestCommand(guest, { commandId: 'guest-clear-1', command: { type: 'setSleepTimer', timer: null } })).toMatchObject({ ok: true })
      const afterGuestClear = await getSnapshot(user.id)
      expect(afterGuestClear.state.sleepTimer).toBeUndefined()
      expect(afterGuestClear.state.sleepTimerRevision).toBeTruthy()
      expect(afterGuestClear.state.sleepTimerRevision).not.toBe(armedRev)
      expect(afterGuestClear.state.sleepTimerClearedBy).toBeUndefined()

      // A new host Off after the guest clear rotates again and blocks older revisions from arming over it.
      expect(await web.socket.emitWithAck('session:command', {
        commandId: 'host-off-after-guest',
        command: { type: 'setSleepTimer', timer: null },
        ifSleepTimerRevision: afterGuestClear.state.sleepTimerRevision,
      })).toEqual({ ok: true, version: afterGuestClear.version + 1 })
      const afterHostOff = await phone.state(afterGuestClear.version + 1)
      expect(afterHostOff.sleepTimer).toBeUndefined()
      expect(afterHostOff.sleepTimerRevision).not.toBe(afterGuestClear.state.sleepTimerRevision)
      expect(afterHostOff.sleepTimerClearedBy).toEqual({ commandId: 'host-off-after-guest' })
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'stale-arm-after-guest-clear',
        command: { type: 'setSleepTimer', timer: { kind: 'queue' } },
        ifSleepTimerRevision: afterGuestClear.state.sleepTimerRevision,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })

      // A guest Off with no timer active also rotates sleepTimerRevision without exposing a guest commandId,
      // and retrying the same guest commandId remains idempotent.
      expect(await guestCommand(guest, { commandId: 'guest-clear-2', command: { type: 'setSleepTimer', timer: null } })).toMatchObject({ ok: true })
      const afterGuestOff2 = await getSnapshot(user.id)
      expect(afterGuestOff2.state.sleepTimerRevision).not.toBe(afterHostOff.sleepTimerRevision)
      expect(afterGuestOff2.state.sleepTimerClearedBy).toBeUndefined()
      expect(await guestCommand(guest, { commandId: 'guest-clear-2', command: { type: 'setSleepTimer', timer: null } })).toMatchObject({ ok: true })
      expect(await getSnapshot(user.id)).toEqual(afterGuestOff2)
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'stale-arm-after-guest-off-2',
        command: { type: 'setSleepTimer', timer: { kind: 'track' } },
        ifSleepTimerRevision: afterHostOff.sleepTimerRevision,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })

      // 3. After detach: both parked detached own session and left-behind shared session have no timer and no marker.
      expect(await phone.socket.emitWithAck('session:jam', { action: 'end' })).toMatchObject({ ok: true })
      await phone.send({ type: 'setSleepTimer', timer: { kind: 'track' } })
      const sharedBeforeDetach = await getSnapshot(user.id)
      const parked = await web.socket.emitWithAck('session:detach', {})
      expect(parked.ok).toBe(true)
      if (!parked.ok) throw new Error('expected detach to succeed')
      const parkedRev = parked.snapshot.state.sleepTimerRevision!
      expect(parked.snapshot.state.sleepTimer).toBeUndefined()
      expect(parked.snapshot.state.sleepTimerClearedBy).toBeUndefined()
      expect(parkedRev).toBeTruthy()

      expect(await web.socket.emitWithAck('session:command', {
        commandId: 'parked-explicit-off',
        command: { type: 'setSleepTimer', timer: null },
        ifSleepTimerRevision: parkedRev,
      })).toEqual({ ok: true, version: parked.snapshot.version + 1 })
      const parkedAfterOff = await web.state(parked.snapshot.version + 1)
      expect(parkedAfterOff.sleepTimerRevision).not.toBe(parkedRev)
      expect(parkedAfterOff.sleepTimerClearedBy).toEqual({ commandId: 'parked-explicit-off' })
      expect(await web.socket.emitWithAck('session:command', {
        commandId: 'stale-arm-parked',
        command: { type: 'setSleepTimer', timer: { kind: 'queue' } },
        ifSleepTimerRevision: parkedRev,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      // Shared session stayed isolated from web's detached explicit Off.
      expect((await getSnapshot(user.id)).state.sleepTimerRevision).toBe(sharedBeforeDetach.state.sleepTimerRevision)

      // Active device detaches: leftBehind drops shared's timer with no sleepTimerClearedBy marker.
      const extra = await device('explicit-off-extra', { canPlay: false })
      const activeDetached = await phone.socket.emitWithAck('session:detach', {})
      expect(activeDetached.ok).toBe(true)
      const sharedLeftBehind = await getSnapshot(user.id)
      expect(sharedLeftBehind.state.sleepTimer).toBeUndefined()
      expect(sharedLeftBehind.state.sleepTimerClearedBy).toBeUndefined()
      const leftBehindRev = sharedLeftBehind.state.sleepTimerRevision!

      expect(await extra.socket.emitWithAck('session:command', {
        commandId: 'shared-off-after-detach',
        command: { type: 'setSleepTimer', timer: null },
        ifSleepTimerRevision: leftBehindRev,
      })).toEqual({ ok: true, version: sharedLeftBehind.version + 1 })
      const sharedAfterOff = await extra.state(sharedLeftBehind.version + 1)
      expect(sharedAfterOff.sleepTimerRevision).not.toBe(leftBehindRev)
      expect(sharedAfterOff.sleepTimerClearedBy).toEqual({ commandId: 'shared-off-after-detach' })
      expect(await extra.socket.emitWithAck('session:command', {
        commandId: 'stale-arm-shared-after-detach',
        command: { type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(10) } },
        ifSleepTimerRevision: leftBehindRev,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
    })

    it('does not extend the countdown when the original set is retried after history eviction', async () => {
      const clock = stoppedClock()
      const phone = await device('timer-retry-arm')
      const command = { type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(15) } } as const
      await phone.send(command, 'delayed-arm')
      for (let i = 0; i < 105; i++) {
        await runCommand(user.id, phone.deviceId, {
          commandId: `repeat-${i}`, command: { type: 'setRepeat', value: i % 2 ? 'all' : 'off' },
        }, reply => expect(reply.ok).toBe(true))
      }
      await sessionsModule.stop!()
      const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
      expect((row!.state as { commandIds: string[] }).commandIds).not.toContain('delayed-arm')
      const back = await device('timer-retry-back')
      const before = await getSnapshot(user.id)
      clock.advance(minutes(2))
      expect.soft(await back.send(command, 'delayed-arm')).toEqual({ ok: true, version: before.version })
      expect(await getSnapshot(user.id)).toEqual(before)
      await back.send(command, 'fresh-arm')
      expect((await getSnapshot(user.id)).state.sleepTimer).toEqual({ ...command.timer, endsAt: clock.now() + minutes(15) })
    })

    it('recognizes retries of the active host sleep timer receipt even after >100 unrelated edits and restart', async () => {
      const clock = stoppedClock()
      const phone = await device('receipt-retry-phone')
      const web = await device('receipt-retry-web')
      await phone.send(playAlbum())
      await phone.send({ type: 'setSleepTimer', timer: { kind: 'track' } })
      const armed = await web.state(2)
      const revBeforeOff = armed.sleepTimerRevision!

      const offEnvelope = {
        commandId: 'evicted-host-off',
        command: { type: 'setSleepTimer' as const, timer: null },
        ifSleepTimerRevision: revBeforeOff,
      }
      expect(await phone.socket.emitWithAck('session:command', offEnvelope)).toEqual({ ok: true, version: 3 })
      const afterOff = await web.state(3)
      const revAfterOff = afterOff.sleepTimerRevision!
      expect(afterOff.sleepTimerClearedBy).toEqual({ commandId: 'evicted-host-off' })
      expect(revAfterOff).not.toBe(revBeforeOff)

      const restartServer = async (...peers: Peer[]) => {
        for (const peer of peers) peer.socket.disconnect()
        await eventually(async () => (await get('/me/devices')).json().items, (items) => expect(items).toHaveLength(0))
        await sessionsModule.stop!()
      }

      // Apply >100 unrelated edits so persisted commandIds (capped at 100) evict 'evicted-host-off'.
      for (let i = 0; i < 105; i += 1) {
        let reply: CommandAck | undefined
        await runCommand(user.id, web.deviceId, {
          commandId: `unrelated-${i}`,
          command: { type: 'setRepeat', value: i % 2 === 0 ? 'all' : 'off' },
        }, (ack) => { reply = ack })
        expect(reply?.ok).toBe(true)
      }
      await restartServer(phone, web)

      // Confirm 'evicted-host-off' is no longer in stored commandIds while sleepTimerClearedBy still holds it.
      const [storedRow] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
      const storedPayload = storedRow!.state as { commandIds?: string[]; state: SessionState }
      expect(storedPayload.commandIds).not.toContain('evicted-host-off')
      expect(storedPayload.state.sleepTimerClearedBy).toEqual({ commandId: 'evicted-host-off' })

      const phoneBack = await device(phone.deviceId)
      const webBack = await device(web.deviceId)
      const beforeRetry = await getSnapshot(user.id)
      const statesBefore = webBack.states().length

      // Retrying the original guarded envelope (even with stale ifPlayback) and an unguarded retry
      // both succeed without rotating sleepTimerRevision or broadcasting.
      expect(await phoneBack.socket.emitWithAck('session:command', offEnvelope)).toEqual({ ok: true, version: beforeRetry.version })
      expect(await phoneBack.socket.emitWithAck('session:command', {
        ...offEnvelope,
        ifPlayback: { activeDeviceId: web.deviceId, entryId: 'stale-entry', revision: 'stale-rev' },
      })).toEqual({ ok: true, version: beforeRetry.version })
      expect(await phoneBack.socket.emitWithAck('session:command', {
        commandId: 'evicted-host-off',
        command: { type: 'setSleepTimer', timer: null },
      })).toEqual({ ok: true, version: beforeRetry.version })
      // A different commandId carrying the old revision is still rejected by the guard.
      expect(await phoneBack.socket.emitWithAck('session:command', {
        commandId: 'other-stale-off',
        command: { type: 'setSleepTimer', timer: null },
        ifSleepTimerRevision: revBeforeOff,
      })).toEqual({ ok: false, error: 'sleep_timer_changed' })
      expect(await getSnapshot(user.id)).toEqual(beforeRetry)
      expect((await getSnapshot(user.id)).state.sleepTimerRevision).toBe(revAfterOff)
      expect(webBack.states()).toHaveLength(statesBefore)

      // A guest using the same raw string as the host receipt is scoped by guest ID and supersedes the host Off
      // without exposing guest command IDs to hosts.
      expect(await phoneBack.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id) })
      const guest = remotes.guestFor(joined.guestToken)
      expect(await guestCommand(guest, { commandId: 'evicted-host-off', command: { type: 'setSleepTimer', timer: null } })).toMatchObject({ ok: true })
      const afterGuestSupersede = await getSnapshot(user.id)
      expect(afterGuestSupersede.state.sleepTimerRevision).not.toBe(revAfterOff)
      expect(afterGuestSupersede.state.sleepTimerClearedBy).toBeUndefined()

      // Once superseded after eviction, the old guarded host receipt rejects with sleep_timer_changed (bounded idempotency).
      expect(await phoneBack.socket.emitWithAck('session:command', offEnvelope)).toEqual({ ok: false, error: 'sleep_timer_changed' })
      expect(await phoneBack.socket.emitWithAck('session:jam', { action: 'end' })).toMatchObject({ ok: true })

      // Active expired-in-transit host receipt is also recognized after >100 unrelated edits + restart,
      // even after playback has resumed, without pausing again or rotating sleepTimerRevision.
      const beforeExpired = (await getSnapshot(user.id)).state
      const expiredReplay = {
        commandId: 'evicted-expired-replay',
        command: { type: 'setSleepTimer' as const, timer: { kind: 'time' as const, durationMs: minutes(5), endsAt: clock.now() } },
        ...replayGuards(beforeExpired),
      }
      expect(await phoneBack.socket.emitWithAck('session:command', expiredReplay)).toMatchObject({ ok: true })
      const afterExpired = await getSnapshot(user.id)
      expect(afterExpired.state.playing).toBe(false)
      expect(afterExpired.state.sleepTimerClearedBy).toEqual({ commandId: 'evicted-expired-replay' })
      const revAfterExpired = afterExpired.state.sleepTimerRevision!

      // The new Peer starts its counter over. This is a new Play, not a retry of playAlbum.
      expect(await phoneBack.send({ type: 'play' }, 'resume-after-expired-replay')).toMatchObject({ ok: true })
      expect((await getSnapshot(user.id)).state.playing).toBe(true)
      for (let i = 0; i < 105; i += 1) {
        let reply: CommandAck | undefined
        await runCommand(user.id, webBack.deviceId, {
          commandId: `unrelated-expired-${i}`,
          command: { type: 'setRepeat', value: i % 2 === 0 ? 'one' : 'off' },
        }, (ack) => { reply = ack })
        expect(reply?.ok).toBe(true)
      }
      await restartServer(phoneBack, webBack)

      const phoneReloaded = await device(phone.deviceId)
      const webReloaded = await device(web.deviceId)
      const beforeExpiredRetry = await getSnapshot(user.id)
      const statesBeforeExpiredRetry = webReloaded.states().length
      expect(beforeExpiredRetry.state.playing).toBe(true)
      expect(await phoneReloaded.socket.emitWithAck('session:command', expiredReplay)).toEqual({ ok: true, version: beforeExpiredRetry.version })
      expect(await getSnapshot(user.id)).toEqual(beforeExpiredRetry)
      expect((await getSnapshot(user.id)).state.sleepTimerRevision).toBe(revAfterExpired)
      expect(webReloaded.states()).toHaveLength(statesBeforeExpiredRetry)

      // A different command reusing the evicted receipt ID is NOT falsely deduplicated as a sleep receipt retry.
      expect(await phoneReloaded.socket.emitWithAck('session:command', {
        commandId: 'evicted-expired-replay',
        command: { type: 'pause' },
      })).toEqual({ ok: true, version: beforeExpiredRetry.version + 1 })
      expect((await getSnapshot(user.id)).state.playing).toBe(false)
      expect((await getSnapshot(user.id)).state.sleepTimerRevision).toBe(revAfterExpired)

      // Detached session receipt isolation after >100 edits + restart.
      const detachedMove = await webReloaded.socket.emitWithAck('session:detach', {})
      expect(detachedMove.ok).toBe(true)
      if (!detachedMove.ok) throw new Error('expected detach to succeed')
      const detachedRevBefore = detachedMove.snapshot.state.sleepTimerRevision!
      const detachedOff = {
        commandId: 'detached-evicted-off',
        command: { type: 'setSleepTimer' as const, timer: null },
        ifSleepTimerRevision: detachedRevBefore,
      }
      expect(await webReloaded.socket.emitWithAck('session:command', detachedOff)).toEqual({ ok: true, version: detachedMove.snapshot.version + 1 })
      const detachedAfterOff = await webReloaded.state(detachedMove.snapshot.version + 1)
      const detachedRevAfter = detachedAfterOff.sleepTimerRevision!
      expect(detachedAfterOff.sleepTimerClearedBy).toEqual({ commandId: 'detached-evicted-off' })
      for (let i = 0; i < 105; i += 1) {
        let reply: CommandAck | undefined
        await runCommand(user.id, webReloaded.deviceId, {
          commandId: `detached-unrelated-${i}`,
          command: { type: 'setRepeat', value: i % 2 === 0 ? 'all' : 'off' },
        }, (ack) => { reply = ack })
        expect(reply?.ok).toBe(true)
      }
      await restartServer(phoneReloaded, webReloaded)

      const [storedDetached] = await db.select().from(detachedSessions).where(eq(detachedSessions.userId, user.id))
      const storedDetachedPayload = storedDetached!.state as { commandIds?: string[]; state: SessionState }
      expect(storedDetachedPayload.commandIds).not.toContain('detached-evicted-off')
      expect(storedDetachedPayload.state.sleepTimerClearedBy).toEqual({ commandId: 'detached-evicted-off' })

      const webOwnReloaded = await open(web.deviceId)
      const ownHello: SessionHelloAck = await webOwnReloaded.socket.emitWithAck('session:hello', {
        device: { id: web.deviceId, name: `Device ${web.deviceId}`, kind: 'web' }, canPlay: true, detached: true, prepareHandoff: true,
      })
      expect(ownHello.snapshot.scope).toEqual({ type: 'device', deviceId: web.deviceId })
      expect(ownHello.snapshot.state.sleepTimerRevision).toBe(detachedRevAfter)
      const ownStatesBefore = webOwnReloaded.states().length
      expect(await webOwnReloaded.socket.emitWithAck('session:command', detachedOff)).toEqual({ ok: true, version: ownHello.snapshot.version })
      expect(webOwnReloaded.states()).toHaveLength(ownStatesBefore)
      const ownHelloCheck: SessionHelloAck = await webOwnReloaded.socket.emitWithAck('session:hello', {
        device: { id: web.deviceId, name: `Device ${web.deviceId}`, kind: 'web' }, canPlay: true, detached: true, prepareHandoff: true,
      })
      expect(ownHelloCheck.snapshot.state.sleepTimerRevision).toBe(detachedRevAfter)

      // The same commandId on the shared session is NOT matched against the detached session's receipt.
      const phoneSharedReloaded = await device(phone.deviceId)
      const sharedBeforeSameId = await getSnapshot(user.id)
      expect(await phoneSharedReloaded.socket.emitWithAck('session:command', {
        commandId: 'detached-evicted-off',
        command: { type: 'setSleepTimer', timer: null },
      })).toEqual({ ok: true, version: sharedBeforeSameId.version + 1 })
      expect((await getSnapshot(user.id)).state.sleepTimerRevision).not.toBe(sharedBeforeSameId.state.sleepTimerRevision)
    })
  })

  describe('playbackRevision', () => {
    const minutes = (n: number) => n * 60_000

    it('distinguishes disconnected countdown expiry and harmless edits from a same-position remote seek', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await open('play-rev-phone')
      const web = await device('play-rev-web')
      const initialHello = await phone.hello()
      expect(initialHello.supportsPlaybackRevision).toBe(true)
      expect(initialHello.supportsLastPlaybackCommandId).toBe(true)
      expect(initialHello.snapshot.state.playbackRevision).toBeUndefined()
      expect(initialHello.snapshot.state.lastPlaybackCommandId).toBeUndefined()

      // Malformed guard values are rejected by schema validation.
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'bad-empty-play-rev',
        command: { type: 'pause' },
        ifPlayback: { activeDeviceId: null, entryId: null, revision: '' },
      })).toEqual({ ok: false, error: 'invalid_command' })
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'bad-long-play-rev',
        command: { type: 'pause' },
        ifPlayback: { activeDeviceId: null, entryId: null, revision: 'p'.repeat(65) },
      })).toEqual({ ok: false, error: 'invalid_command' })

      // Explicit null guard matches an untouched session before any playback change.
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'start-null-play-rev',
        command: playAlbum(),
        ifPlayback: { activeDeviceId: null, entryId: null, revision: null },
      })).toEqual({ ok: true, version: 1 })
      const started = await web.state(1)
      const rev1 = started.playbackRevision!
      expect(typeof rev1).toBe('string')
      expect(rev1.length).toBeGreaterThan(0)
      expect(rev1.length).toBeLessThanOrEqual(64)

      // Arming a timed sleep timer preserves an existing playbackRevision.
      await phone.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(5) } })
      const armed = await web.state(2)
      expect(armed.playbackRevision).toBe(rev1)
      const sleepRev1 = armed.sleepTimerRevision!

      // Phone disconnects while playing; freeze -> harmless remote edits -> natural timer expiry -> grace deviceLost
      // all advance version while preserving playbackRevision.
      clock.advance(4_000)
      phone.socket.disconnect()
      await eventually(() => web.lastDevices()?.map((item) => item.id), (ids) => expect(ids).not.toContain(phone.deviceId))
      const frozen = await web.state(3)
      expect(frozen).toMatchObject({ stalled: true, playbackRevision: rev1 })

      await web.send({ type: 'setVolume', deviceId: phone.deviceId, value: 0.4 })
      await web.send({ type: 'setRepeat', value: 'all' })
      await web.send({ type: 'setShuffle', value: true, seed: 7 })
      await web.send({ type: 'setAutoplay', value: false })
      await web.send({ type: 'enqueue', tracks: seeds().slice(0, 1), placement: 'last' }, 'harmless-enq')
      await web.send({ type: 'undo', commandId: 'harmless-enq' })
      expect((await getSnapshot(user.id)).state.playbackRevision).toBe(rev1)

      // Natural timer expiry and automatic grace deviceLost both preserve playbackRevision.
      clock.advance(minutes(5))
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), (snapshot) => {
        expect(snapshot.state).toMatchObject({
          activeDeviceId: null,
          playing: false,
          playbackRevision: rev1,
          sleepTimerClearedBy: { expiredRevision: sleepRev1 },
        })
        expect(snapshot.state.sleepTimer).toBeUndefined()
      })
      const released = await getSnapshot(user.id)
      const entryId = released.state.current!.id

      // Reconnecting client can still pass ifPlayback.revision === rev1 after freeze -> expiry -> grace release.
      const phoneBack = await device(phone.deviceId)
      const sameClock = {
        activeDeviceId: null,
        entryId,
        trackId: released.state.current!.trackId,
        playing: false,
        anchorAt: released.state.anchorAt,
        positionMs: released.state.positionMs,
        revision: rev1,
      }
      // Remote performs an explicit same-position seek at the exact same timestamp and position.
      // Every visible playback field stays identical, yet playbackRevision rotates.
      await web.send({ type: 'seek', positionMs: released.state.positionMs })
      const afterSamePosSeek = await getSnapshot(user.id)
      await web.state(afterSamePosSeek.version)
      expect(afterSamePosSeek.state).toMatchObject({
        activeDeviceId: null,
        playing: false,
        anchorAt: released.state.anchorAt,
        positionMs: released.state.positionMs,
        sleepTimerClearedBy: { expiredRevision: sleepRev1 },
      })
      const rev2 = afterSamePosSeek.state.playbackRevision!
      expect(rev2).toBeTruthy()
      expect(rev2).not.toBe(rev1)

      // Stale revision is rejected with output_changed even though activeDeviceId, entryId,
      // trackId, playing, anchorAt and positionMs all still match, and rejected commandIds are not remembered.
      const statesBefore = web.states().length
      expect(await phoneBack.socket.emitWithAck('session:command', {
        commandId: 'stale-after-same-pos-seek',
        command: { type: 'seek', positionMs: 1_000 },
        ifPlayback: sameClock,
        ifSleepTimerRevision: 'wrong-timer-rev',
      })).toEqual({ ok: false, error: 'output_changed' })
      expect(await phoneBack.socket.emitWithAck('session:command', {
        commandId: 'stale-after-same-pos-seek',
        command: { type: 'seek', positionMs: 1_000 },
        ifPlayback: sameClock,
      })).toEqual({ ok: false, error: 'output_changed' })
      expect(await getSnapshot(user.id)).toEqual(afterSamePosSeek)
      expect(web.states()).toHaveLength(statesBefore)

      // Matching revision succeeds, and duplicate retry after a later rotation stays idempotent.
      const guarded = {
        commandId: 'accepted-with-rev2',
        command: { type: 'seek' as const, positionMs: 9_000 },
        ifPlayback: { ...sameClock, revision: rev2 },
      }
      expect(await phoneBack.socket.emitWithAck('session:command', guarded)).toEqual({ ok: true, version: afterSamePosSeek.version + 1 })
      const rev3 = (await getSnapshot(user.id)).state.playbackRevision!
      expect(rev3).not.toBe(rev2)
      await web.send({ type: 'pause' })
      await web.send({ type: 'play' })
      const afterPlay = await getSnapshot(user.id)
      expect(afterPlay.state.playbackRevision).not.toBe(rev3)
      expect(await phoneBack.socket.emitWithAck('session:command', guarded)).toEqual({ ok: true, version: afterPlay.version })
      expect((await getSnapshot(user.id)).state.positionMs).toBe(afterPlay.state.positionMs)
    })

    it('rotates on deliberate playback and scope changes and preserves on reports, clock restarts, metadata and queue edits', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await device('play-rev-matrix-phone', { prepareHandoff: true })
      const web = await open('play-rev-matrix-web')
      await web.hello(true, true)

      const revOf = async () => (await getSnapshot(user.id)).state.playbackRevision!

      await phone.send(playAlbum())
      let rev = await revOf()
      const expectRotated = async () => {
        const next = await revOf()
        expect(next).toBeTruthy()
        expect(next).not.toBe(rev)
        rev = next
      }
      const expectPreserved = async () => {
        expect(await revOf()).toBe(rev)
      }

      // Deliberate playback actions rotate.
      await phone.send({ type: 'pause' })
      await expectRotated()
      await phone.send({ type: 'play' })
      await expectRotated()
      await phone.send({ type: 'seek', positionMs: 0 })
      await expectRotated()
      await phone.send({ type: 'previous' }) // restart at position 0
      await expectRotated()
      await phone.send({ type: 'setRate', rate: 1.25 })
      await expectRotated()
      await phone.send({ type: 'next' })
      await expectRotated()
      const queueEntryId = (await getSnapshot(user.id)).queue.queue[0]!.id
      await phone.send({ type: 'playQueueEntry', entryId: queueEntryId })
      await expectRotated()
      await phone.send({ type: 'transfer', deviceId: web.deviceId })
      await expectRotated()
      await controlPlayback(user.id, { type: 'previous' })
      await expectRotated()
      await controlPlayback(user.id, { type: 'volume', value: 0.6 })
      await expectPreserved()

      // Confirmed handoff rotates.
      const handoffPromise = web.socket.emitWithAck('session:handoff', {
        deviceId: phone.deviceId, deadlineAt: clock.now() + 10_000, id: 'rev-handoff',
      })
      await eventually(() => phone.events('session:handoffPrepare').length, (count) => expect(count).toBeGreaterThan(0))
      const prepare = phone.events('session:handoffPrepare').at(-1) as SessionHandoffPrepare
      phone.socket.emit('session:report', { entryId: prepare.entry.id, status: 'playing', positionMs: 0, at: clock.now(), handoffId: 'rev-handoff' })
      expect(await handoffPromise).toMatchObject({ ok: true })
      await expectRotated()

      // Reports (drift / buffering), freeze / restartClock, and queue/metadata edits preserve.
      const current = (await getSnapshot(user.id)).state.current!
      phone.socket.emit('session:report', { entryId: current.id, status: 'buffering', positionMs: 5_000, at: clock.now() })
      await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state.stalled).toBe(true))
      await expectPreserved()
      phone.socket.emit('session:report', { entryId: current.id, status: 'playing', positionMs: 7_500, at: clock.now() })
      await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state.stalled).toBe(false))
      await expectPreserved()

      clock.advance(2_000)
      phone.socket.disconnect()
      await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state.stalled).toBe(true))
      await expectPreserved()
      const phoneRejoined = await open(phone.deviceId)
      const rejoinHello = await phoneRejoined.hello(true, true, { entryId: current.id, positionMs: 9_500, at: clock.now() })
      expect(rejoinHello.restartedFromAnchorAt).toBeDefined()
      expect(rejoinHello.snapshot.state.playbackRevision).toBe(rev)

      await web.send({ type: 'continueFrom', tracks: seeds(), index: 2, seed: 1, context: { type: 'album', id: album.albumId, title: 'Album' } })
      await expectPreserved()
      await web.send({ type: 'enqueue', tracks: seeds().slice(0, 2), placement: 'last' })
      const manualId = (await getSnapshot(user.id)).queue.manual[0]!.id
      await web.send({ type: 'moveInQueue', entryId: manualId, toIndex: 1 })
      await web.send({ type: 'removeFromQueue', entryId: manualId })
      await web.send({ type: 'clearQueue' })
      await web.send({ type: 'clearHistory' })
      await expectPreserved()

      // trackEnded rotates.
      await phoneRejoined.send({ type: 'trackEnded', entryId: (await getSnapshot(user.id)).state.current!.id }, 'rejoined-track-ended')
      await expectRotated()

      // Consumed late timer expiry preserves playbackRevision while rotating sleepTimerRevision.
      const beforeConsumed = (await getSnapshot(user.id)).state
      const lateGuards = replayGuards(beforeConsumed)
      expect(await phoneRejoined.socket.emitWithAck('session:command', {
        commandId: 'consumed-preserves-play-rev',
        command: { type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(5), endsAt: clock.now() } },
        ...lateGuards,
      })).toMatchObject({ ok: true })
      await expectPreserved()

      // Jam: guest join/volume preserve, guest playback and jam away-takeover rotate.
      await phoneRejoined.send({ type: 'play' }, 'rejoined-play')
      await expectRotated()
      expect(await phoneRejoined.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      await expectPreserved()
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id) })
      await expectPreserved()
      const guest = remotes.guestFor(joined.guestToken)
      expect(await guestCommand(guest, { commandId: 'guest-vol', command: { type: 'setVolume', value: 0.5 } })).toMatchObject({ ok: true })
      await expectPreserved()
      expect(await guestCommand(guest, { commandId: 'guest-seek', command: { type: 'seek', positionMs: 0 } })).toMatchObject({ ok: true })
      await expectRotated()
      expect(await phoneRejoined.socket.emitWithAck('session:jam', { action: 'end' })).toMatchObject({ ok: true })
      await expectPreserved()

      // Jam start taking over an away device rotates playbackRevision.
      phoneRejoined.socket.disconnect()
      await eventually(() => getSnapshot(user.id), (snapshot) => expect(snapshot.state.stalled).toBe(true))
      await expectPreserved()
      expect(await web.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      await expectRotated()
      expect(await web.socket.emitWithAck('session:jam', { action: 'end' })).toMatchObject({ ok: true })

      // Subsonic replaceQueue rotates playbackRevision.
      await replaceQueue(user.id, { trackIds: album.tracks.map((track) => track.recordingId), positionMs: 1_000 })
      await expectRotated()
      timers.fireAll()
    })

    it('preserves playbackRevision across preparing-to-ready and catalog track metadata updates', async () => {
      const partial = await createAlbum({ owned: [0], tracks: [{ title: 'Ready', durationMs: 120_000 }, { title: 'OnDemand', durationMs: 180_000 }] })
      const onDemandId = partial.tracks[1]!.recordingId
      onDemand.add(onDemandId)
      const phone = await device('play-rev-meta-phone')
      await phone.send({
        type: 'playTracks',
        tracks: partial.tracks.map((track) => ({ trackId: track.recordingId, albumId: partial.albumId, durationMs: 120_000 })),
        startIndex: 1,
        seed: 1,
      })
      const preparing = (await getSnapshot(user.id)).state
      expect(preparing.current?.state).toBe('preparing')
      const rev = preparing.playbackRevision!
      expect(rev).toBeTruthy()

      await markRecordingReady(onDemandId)
      const ready = (await getSnapshot(user.id)).state
      expect(ready.current?.state).toBe('ready')
      expect(ready.playbackRevision).toBe(rev)

      // Recording merge / catalog duration update preserves playbackRevision.
      const survivor = await createAlbum({ owned: [0], tracks: [{ title: 'Merged', durationMs: 150_000 }] })
      await mergeRecording(onDemandId, survivor.tracks[0]!.recordingId)
      await sessionsModule.stop!()
      const reloaded = (await getSnapshot(user.id)).state
      expect(reloaded.current?.trackId).toBe(survivor.tracks[0]!.recordingId)
      expect(reloaded.playbackRevision).toBe(rev)
    })

    it('initializes playbackRevision on the first timed countdown of a legacy session and preserves proof across shutdown', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const a = await device('play-rev-legacy-a')
      await a.send(playAlbum())
      await a.state(1)
      a.socket.disconnect()
      await sessionsModule.stop!()

      // Simulate a pre-upgrade playback_sessions row lacking playbackRevision.
      const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
      const raw = row!.state as { state: Record<string, unknown>; [key: string]: unknown }
      const { playbackRevision: _dropped, ...legacyState } = raw.state
      await db.update(playbackSessions).set({ state: { ...raw, state: legacyState } }).where(eq(playbackSessions.userId, user.id))

      const phone = await open('play-rev-legacy-a')
      const hello = await phone.hello()
      expect(hello.snapshot.state.playbackRevision).toBeUndefined()
      const entryId = hello.snapshot.state.current!.id

      // Legacy null guard matches and omitted revision stays compatible.
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'legacy-wrong-play-rev',
        command: { type: 'setRepeat', value: 'one' },
        ifPlayback: { activeDeviceId: phone.deviceId, entryId, revision: 'nonexistent' },
      })).toEqual({ ok: false, error: 'output_changed' })
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'legacy-null-repeat',
        command: { type: 'setRepeat', value: 'one' },
        ifPlayback: { activeDeviceId: phone.deviceId, entryId, revision: null },
      })).toMatchObject({ ok: true })
      expect((await getSnapshot(user.id)).state.playbackRevision).toBeUndefined()

      // First timed countdown initializes playbackRevision even on legacy state.
      expect(await phone.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: minutes(2) } }, 'legacy-first-timed')).toMatchObject({ ok: true })
      const armed = (await getSnapshot(user.id)).state
      expect(armed.sleepTimer).toEqual({ kind: 'time', durationMs: minutes(2), endsAt: clock.now() + minutes(2) })
      const firstRev = armed.playbackRevision!
      const sleepRev = armed.sleepTimerRevision!
      expect(typeof firstRev).toBe('string')
      expect(typeof sleepRev).toBe('string')
      expect(await phone.socket.emitWithAck('session:command', {
        commandId: 'legacy-null-after-timed',
        command: { type: 'pause' },
        ifPlayback: { activeDeviceId: phone.deviceId, entryId, revision: null },
      })).toEqual({ ok: false, error: 'output_changed' })

      // Survives shutdown, offline expiry and grace release with clear/expired proof intact.
      phone.socket.disconnect()
      await sessionsModule.stop!()
      const reloadedBefore = await getSnapshot(user.id)
      expect(reloadedBefore.state.playbackRevision).toBe(firstRev)

      await sessionsModule.stop!()
      clock.advance(minutes(3))
      await getSnapshot(user.id)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), (snapshot) => {
        expect(snapshot.state).toMatchObject({
          activeDeviceId: null,
          playing: false,
          playbackRevision: firstRev,
          sleepTimerClearedBy: { expiredRevision: sleepRev },
        })
        expect(snapshot.state.sleepTimer).toBeUndefined()
      })

      // Explicit Off after expiry keeps playbackRevision while updating sleepTimerClearedBy proof.
      const remote = await device('play-rev-legacy-remote', { canPlay: false })
      await remote.send({ type: 'setSleepTimer', timer: null }, 'legacy-explicit-off')
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: firstRev,
        sleepTimerClearedBy: { commandId: 'legacy-explicit-off' },
      })
    })

    it('identifies a reclaimed output only until a later playback change, even when retrying a lost reply', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await device('reclaim-phone')
      const web = await device('reclaim-web')
      await phone.send(playAlbum())
      clock.advance(1_000)
      phone.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      clock.advance(30_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.activeDeviceId).toBeNull())

      const sender = await device(phone.deviceId)
      const transfer = { type: 'transfer', deviceId: phone.deviceId, play: true } as const
      await sender.send(transfer, 'reclaim')
      await web.send({ type: 'setRepeat', value: 'all' })
      // The first socket is still present. The second has never seen the transfer reply.
      const second = await open(phone.deviceId)
      const { snapshot } = await second.hello()
      expect(snapshot.state).toMatchObject({
        activeDeviceId: phone.deviceId, playing: true, positionMs: 1_000, lastTransferCommandId: 'reclaim',
      })
      await web.send({ type: 'seek', positionMs: snapshot.state.positionMs })
      const changed = await getSnapshot(user.id)
      expect(changed.state.playbackRevision).not.toBe(snapshot.state.playbackRevision)
      expect(changed.state.lastTransferCommandId).toBeUndefined()
      expect(await second.send(transfer, 'reclaim')).toEqual({ ok: true, version: changed.version })
      expect(await getSnapshot(user.id)).toEqual(changed)
    })

    it('preserves playbackRevision and lastTransferCommandId on automatic jam presence return after grace, and rejects stale replays after an intervening seek', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await device('jam-return-phone')
      const web = await device('jam-return-web')
      await phone.send(playAlbum())
      expect(await phone.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id) })
      const guest = remotes.guestFor(joined.guestToken)

      // First grace release so the host establishes a self-transfer proof inside the jam.
      clock.advance(1_000)
      phone.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      clock.advance(30_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.activeDeviceId).toBeNull())

      const sender = await device(phone.deviceId)
      const transfer = { type: 'transfer', deviceId: phone.deviceId, play: true } as const
      await sender.send(transfer, 'reclaim-1')
      const afterReclaim = (await getSnapshot(user.id)).state
      const rev1 = afterReclaim.playbackRevision!
      expect(afterReclaim).toMatchObject({
        activeDeviceId: phone.deviceId,
        playing: true,
        lastTransferCommandId: 'reclaim-1',
      })

      // Host drops before seeing the reply; non-playback edits and grace expiry preserve proof.
      clock.advance(1_500)
      sender.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      await web.send({ type: 'setRepeat', value: 'all' })
      await remotes.join({ token: remotes.tokenForHost(user.id) })
      clock.advance(30_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.activeDeviceId).toBeNull())
      const lost1 = await getSnapshot(user.id)
      expect(lost1.state).toMatchObject({
        activeDeviceId: null,
        playing: false,
        positionMs: 2_500,
        playbackRevision: rev1,
        lastTransferCommandId: 'reclaim-1',
      })

      // Real socket hello after grace automatically reattaches the same paused host output
      // without rotating playbackRevision or clearing lastTransferCommandId.
      const returned = await open(phone.deviceId)
      const hello1 = await returned.hello()
      expect(hello1.snapshot.state).toMatchObject({
        activeDeviceId: phone.deviceId,
        playing: false,
        positionMs: 2_500,
        anchorAt: lost1.state.anchorAt,
        playbackRevision: rev1,
        lastTransferCommandId: 'reclaim-1',
      })
      // Retrying the lost self-transfer stays deduplicated and does not restart playback.
      expect(await returned.send(transfer, 'reclaim-1')).toEqual({ ok: true, version: hello1.snapshot.version })
      expect((await getSnapshot(user.id)).state).toEqual(hello1.snapshot.state)

      // A guarded follow-up against rev1 succeeds on the reattached paused output.
      expect(await returned.socket.emitWithAck('session:command', {
        commandId: 'guarded-after-jam-return',
        command: { type: 'seek', positionMs: 4_000 },
        ifPlayback: {
          activeDeviceId: phone.deviceId,
          entryId: hello1.snapshot.state.current!.id,
          trackId: hello1.snapshot.state.current!.trackId,
          playing: false,
          anchorAt: hello1.snapshot.state.anchorAt,
          positionMs: hello1.snapshot.state.positionMs,
          revision: rev1,
        },
      })).toMatchObject({ ok: true })
      const afterGuarded = (await getSnapshot(user.id)).state
      expect(afterGuarded.positionMs).toBe(4_000)
      expect(afterGuarded.playbackRevision).not.toBe(rev1)
      expect(afterGuarded.lastTransferCommandId).toBeUndefined()

      // Intervening remote same-position seek after grace invalidates revision and transfer proof.
      await returned.send(transfer, 'reclaim-2')
      const rev2 = (await getSnapshot(user.id)).state.playbackRevision!
      expect((await getSnapshot(user.id)).state.lastTransferCommandId).toBe('reclaim-2')
      clock.advance(1_000)
      returned.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      clock.advance(30_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.activeDeviceId).toBeNull())
      const lost2 = (await getSnapshot(user.id)).state
      expect(lost2).toMatchObject({
        activeDeviceId: null,
        playing: false,
        playbackRevision: rev2,
        lastTransferCommandId: 'reclaim-2',
      })

      await web.send({ type: 'seek', positionMs: lost2.positionMs })
      const afterWebSeek = (await getSnapshot(user.id)).state
      expect(afterWebSeek.playbackRevision).not.toBe(rev2)
      expect(afterWebSeek.lastTransferCommandId).toBeUndefined()

      const returned2 = await open(phone.deviceId)
      const hello2 = await returned2.hello()
      expect(hello2.snapshot.state).toMatchObject({
        activeDeviceId: phone.deviceId,
        playing: false,
        positionMs: lost2.positionMs,
      })
      expect(hello2.snapshot.state.playbackRevision).not.toBe(rev2)
      expect(hello2.snapshot.state.playbackRevision).not.toBe(afterWebSeek.playbackRevision)
      expect(hello2.snapshot.state.lastTransferCommandId).toBeUndefined()

      // Stale replays guarded by the pre-seek revision (or intermediate seek revision) are rejected.
      const staleGuards = [
        { activeDeviceId: phone.deviceId, revision: rev2 },
        { activeDeviceId: null, revision: rev2 },
        { activeDeviceId: phone.deviceId, revision: afterWebSeek.playbackRevision! },
      ]
      for (const [index, guard] of staleGuards.entries()) {
        expect(await returned2.socket.emitWithAck('session:command', {
          commandId: `stale-after-seek-${index}`,
          command: { type: 'seek', positionMs: 9_000 },
          ifPlayback: {
            ...guard,
            entryId: lost2.current!.id,
            trackId: lost2.current!.trackId,
            playing: false,
            anchorAt: lost2.anchorAt,
            positionMs: lost2.positionMs,
          },
        })).toEqual({ ok: false, error: 'output_changed' })
      }
      expect(await returned2.send(transfer, 'reclaim-2')).toEqual({ ok: true, version: hello2.snapshot.version })
      expect((await getSnapshot(user.id)).state.lastTransferCommandId).toBeUndefined()

      // Intervening guest seek after grace also rotates revision and rejects stale replays.
      await returned2.send(transfer, 'reclaim-3')
      const rev3 = (await getSnapshot(user.id)).state.playbackRevision!
      clock.advance(1_000)
      returned2.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      clock.advance(30_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.activeDeviceId).toBeNull())
      const lost3 = (await getSnapshot(user.id)).state
      expect(await guestCommand(guest, { commandId: 'guest-seek-after-grace', command: { type: 'seek', positionMs: 12_000 } })).toMatchObject({ ok: true })
      const afterGuestSeek = (await getSnapshot(user.id)).state
      expect(afterGuestSeek.playbackRevision).not.toBe(rev3)
      expect(afterGuestSeek.lastTransferCommandId).toBeUndefined()

      const returned3 = await open(phone.deviceId)
      const hello3 = await returned3.hello()
      expect(hello3.snapshot.state).toMatchObject({
        activeDeviceId: phone.deviceId,
        playing: false,
        positionMs: 12_000,
      })
      expect(hello3.snapshot.state.playbackRevision).not.toBe(rev3)
      expect(hello3.snapshot.state.playbackRevision).not.toBe(afterGuestSeek.playbackRevision)
      expect(hello3.snapshot.state.lastTransferCommandId).toBeUndefined()
      expect(await returned3.socket.emitWithAck('session:command', {
        commandId: 'stale-after-guest-seek',
        command: { type: 'seek', positionMs: 7_000 },
        ifPlayback: {
          activeDeviceId: phone.deviceId,
          entryId: lost3.current!.id,
          trackId: lost3.current!.trackId,
          playing: false,
          revision: rev3,
        },
      })).toEqual({ ok: false, error: 'output_changed' })
      expect((await getSnapshot(user.id)).state.positionMs).toBe(12_000)
    })

    it('rotates playbackRevision and clears transfer proof on deliberate jam start and detach/attach moves', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await device('jam-guard-phone')
      const web = await device('jam-guard-web')
      await phone.send(playAlbum())

      // Establish a self-transfer proof, then release via grace with NO jam active.
      clock.advance(1_000)
      phone.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      clock.advance(30_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.activeDeviceId).toBeNull())

      const sender = await device(phone.deviceId)
      await sender.send({ type: 'transfer', deviceId: phone.deviceId, play: true }, 'reclaim-before-start')
      const rev1 = (await getSnapshot(user.id)).state.playbackRevision!
      clock.advance(1_000)
      sender.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      clock.advance(30_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.activeDeviceId).toBeNull())

      // Same device reconnects without a jam, then deliberately starts a jam: must rotate and clear proof.
      const phoneBack = await device(phone.deviceId)
      expect((await getSnapshot(user.id)).state).toMatchObject({
        activeDeviceId: null,
        playing: false,
        playbackRevision: rev1,
        lastTransferCommandId: 'reclaim-before-start',
      })
      expect(await phoneBack.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      const afterStart = (await getSnapshot(user.id)).state
      expect(afterStart).toMatchObject({ activeDeviceId: phone.deviceId, playing: false })
      expect(afterStart.playbackRevision).not.toBe(rev1)
      expect(afterStart.lastTransferCommandId).toBeUndefined()
      expect(await phoneBack.socket.emitWithAck('session:command', {
        commandId: 'stale-after-jam-start',
        command: { type: 'seek', positionMs: 5_000 },
        ifPlayback: {
          activeDeviceId: phone.deviceId,
          entryId: afterStart.current!.id,
          revision: rev1,
        },
      })).toEqual({ ok: false, error: 'output_changed' })

      // Deliberate jam start taking over an away device during grace also rotates and clears proof.
      expect(await phoneBack.socket.emitWithAck('session:jam', { action: 'end' })).toMatchObject({ ok: true })
      await phoneBack.send({ type: 'transfer', deviceId: phone.deviceId, play: true }, 'reclaim-before-takeover')
      const rev2 = (await getSnapshot(user.id)).state.playbackRevision!
      expect((await getSnapshot(user.id)).state.lastTransferCommandId).toBe('reclaim-before-takeover')
      phoneBack.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      expect(await web.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      const afterTakeover = (await getSnapshot(user.id)).state
      expect(afterTakeover).toMatchObject({ activeDeviceId: web.deviceId, playing: false })
      expect(afterTakeover.playbackRevision).not.toBe(rev2)
      expect(afterTakeover.lastTransferCommandId).toBeUndefined()

      // Detach -> attach (without bringQueue) is a session move, not automatic grace presence.
      const detached = await web.socket.emitWithAck('session:detach', {})
      expect(detached).toMatchObject({ ok: true })
      const afterDetach = (await getSnapshot(user.id)).state
      expect(afterDetach).toMatchObject({ activeDeviceId: null, playing: false })
      expect(afterDetach.playbackRevision).not.toBe(afterTakeover.playbackRevision)
      expect(afterDetach.lastTransferCommandId).toBeUndefined()

      const attached = await web.socket.emitWithAck('session:attach', {})
      expect(attached).toMatchObject({ ok: true })
      const afterAttach = (await getSnapshot(user.id)).state
      expect(afterAttach).toMatchObject({ activeDeviceId: web.deviceId, playing: false })
      expect(afterAttach.playbackRevision).not.toBe(afterDetach.playbackRevision)
      expect(afterAttach.lastTransferCommandId).toBeUndefined()
      expect(await web.socket.emitWithAck('session:command', {
        commandId: 'stale-after-jam-attach',
        command: { type: 'seek', positionMs: 6_000 },
        ifPlayback: {
          activeDeviceId: web.deviceId,
          entryId: afterAttach.current!.id,
          revision: afterDetach.playbackRevision!,
        },
      })).toEqual({ ok: false, error: 'output_changed' })

      // Detach -> evicted detached session -> hello returning to shared jam also rotates.
      expect(await web.socket.emitWithAck('session:detach', {})).toMatchObject({ ok: true })
      const afterDetach2 = (await getSnapshot(user.id)).state
      expect(afterDetach2).toMatchObject({ activeDeviceId: null, playing: false })
      web.socket.disconnect()
      await eventually(() => getDevices(user.id), (list) => expect(list.map((d) => d.id)).not.toContain(web.deviceId))
      // Evict web's stored detached session by detaching MAX_DETACHED (8) other devices.
      for (let i = 0; i < 8; i++) {
        const filler = await device(`jam-evict-filler-${i}`)
        expect(await filler.socket.emitWithAck('session:detach', {})).toMatchObject({ ok: true })
      }
      const webBack = await open(web.deviceId)
      const evictedHello: SessionHelloAck = await webBack.socket.emitWithAck('session:hello', {
        device: { id: web.deviceId, name: `Device ${web.deviceId}`, kind: 'web' },
        canPlay: true,
        detached: true,
        prepareHandoff: true,
      })
      expect(evictedHello.detachedEnded).toBe('missing')
      expect(evictedHello.snapshot.state).toMatchObject({ activeDeviceId: web.deviceId, playing: false })
      expect(evictedHello.snapshot.state.playbackRevision).not.toBe(afterDetach2.playbackRevision)
      expect(evictedHello.snapshot.state.lastTransferCommandId).toBeUndefined()
    })

    it('serializes racing remote intents against guarded playbackRevision commands', async () => {
      stoppedClock()
      const phone = await device('play-rev-race-phone')
      const web = await device('play-rev-race-web')
      await phone.send(playAlbum())
      await phone.send({ type: 'pause' })
      const paused = (await getSnapshot(user.id)).state
      const rev = paused.playbackRevision!
      const entryId = paused.current!.id

      // Enqueue both before either runs. Two independent sockets cannot guarantee arrival order.
      const replies: CommandAck[] = []
      const ack = (reply: CommandAck) => { replies.push(reply) }
      await Promise.all([
        runCommand(user.id, web.deviceId, {
          commandId: 'race-remote-seek',
          command: { type: 'seek', positionMs: paused.positionMs },
        }, ack),
        runCommand(user.id, phone.deviceId, {
          commandId: 'race-guarded-seek',
          command: { type: 'seek', positionMs: 12_000 },
          ifPlayback: {
            activeDeviceId: phone.deviceId,
            entryId,
            playing: false,
            anchorAt: paused.anchorAt,
            positionMs: paused.positionMs,
            revision: rev,
          },
        }, ack),
      ])
      expect(replies).toEqual([expect.objectContaining({ ok: true }), { ok: false, error: 'output_changed' }])
      const after = (await getSnapshot(user.id)).state
      expect(after.positionMs).toBe(paused.positionMs)
      expect(after.playbackRevision).not.toBe(rev)
    })

    it.each(['next', 'transfer'] as const)('recognizes a lost %s reply after restart and command history eviction', async type => {
      stoppedClock()
      const phone = await device('play-retry-phone')
      await phone.send(playAlbum())
      if (type === 'transfer') await phone.send({ type: 'pause' })
      const { activeDeviceId, current, playbackRevision } = (await getSnapshot(user.id)).state
      const command: SessionCommand = type === 'next' ? { type } : { type, deviceId: phone.deviceId, play: true }
      const request = {
        commandId: 'lost-playback-reply',
        command,
        ifPlayback: { activeDeviceId, entryId: current!.id, revision: playbackRevision },
      }
      expect(await phone.socket.emitWithAck('session:command', request)).toMatchObject({ ok: true })
      // The last 100 commands survive restart. None of these edits changes playback.
      for (let i = 0; i < 105; i++) {
        await runCommand(user.id, phone.deviceId, {
          commandId: `repeat-${i}`, command: { type: 'setRepeat', value: i % 2 ? 'off' : 'all' },
        }, reply => expect(reply.ok).toBe(true))
      }
      phone.socket.disconnect()
      await eventually(async () => (await get('/me/devices')).json().items, items => expect(items).toHaveLength(0))
      await sessionsModule.stop!()
      const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
      expect((row!.state as { commandIds: string[] }).commandIds).not.toContain(request.commandId)

      const back = await device(phone.deviceId)
      const before = await getSnapshot(user.id)
      expect(before.state.lastPlaybackCommandId).toBe(request.commandId)
      const ack = { ok: true, version: before.version }
      expect.soft(await back.socket.emitWithAck('session:command', request)).toEqual(ack)
      expect.soft(await back.send(command, request.commandId)).toEqual(ack)
      expect(await getSnapshot(user.id)).toEqual(before)

      // Once another controller seeks, the old receipt no longer overrides a stale guard.
      const web = await device('play-retry-web')
      expect(await web.send({ type: 'seek', positionMs: 23_000 })).toMatchObject({ ok: true })
      expect(await back.socket.emitWithAck('session:command', request)).toEqual({ ok: false, error: 'output_changed' })
      expect((await getSnapshot(user.id)).state.positionMs).toBe(23_000)
    })

    it('tracks lastPlaybackCommandId for owner playback commands, preserves across unrelated edits, undo, and grace, and clears on guest, server, or scope changes', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      const phone = await open('play-cmd-phone')
      const web = await device('play-cmd-web')

      const initial = await phone.hello()
      expect(initial.supportsLastPlaybackCommandId).toBe(true)
      expect(initial.snapshot.state.lastPlaybackCommandId).toBeUndefined()

      // Owner playback command sets lastPlaybackCommandId; non-transfer clears lastTransferCommandId.
      await phone.send(playAlbum(), 'cmd-play-album')
      expect((await getSnapshot(user.id)).state).toMatchObject({ lastPlaybackCommandId: 'cmd-play-album' })
      expect((await getSnapshot(user.id)).state.lastTransferCommandId).toBeUndefined()

      await phone.send({ type: 'next' }, 'cmd-next-1')
      const afterNext = (await getSnapshot(user.id)).state
      const nextRev = afterNext.playbackRevision!
      expect(afterNext.lastPlaybackCommandId).toBe('cmd-next-1')

      // Unrelated edits (volume, repeat, queue), dedupe retry, clock freeze/restart, and grace expiry preserve it.
      await web.send({ type: 'setVolume', deviceId: phone.deviceId, value: 0.4 })
      await web.send({ type: 'setRepeat', value: 'all' })
      await web.send({ type: 'enqueue', tracks: [seeds()[0]!], placement: 'last' })
      expect(await phone.send({ type: 'next' }, 'cmd-next-1')).toEqual({ ok: true, version: (await getSnapshot(user.id)).version })
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: nextRev,
        lastPlaybackCommandId: 'cmd-next-1',
      })

      clock.advance(5)
      phone.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: nextRev,
        lastPlaybackCommandId: 'cmd-next-1',
      })

      const phoneBack = await open(phone.deviceId)
      const restarted = await phoneBack.hello()
      expect(restarted.supportsLastPlaybackCommandId).toBe(true)
      expect(restarted.restartedFromAnchorAt).toBeDefined()
      expect(restarted.snapshot.state).toMatchObject({
        playbackRevision: nextRev,
        lastPlaybackCommandId: 'cmd-next-1',
      })

      // Self-transfer sets BOTH lastTransferCommandId and lastPlaybackCommandId; grace deviceLost preserves both.
      clock.advance(1_000)
      phoneBack.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      clock.advance(30_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.activeDeviceId).toBeNull())
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: nextRev,
        lastPlaybackCommandId: 'cmd-next-1',
      })

      const reclaimer = await device(phone.deviceId)
      await reclaimer.send({ type: 'transfer', deviceId: phone.deviceId, play: true }, 'cmd-reclaim')
      const reclaimRev = (await getSnapshot(user.id)).state.playbackRevision!
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: reclaimRev,
        lastTransferCommandId: 'cmd-reclaim',
        lastPlaybackCommandId: 'cmd-reclaim',
      })

      // Natural sleep timer expiry preserves lastPlaybackCommandId.
      await reclaimer.send({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 5_000 } })
      clock.advance(5_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.playing).toBe(false))
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: reclaimRev,
        lastTransferCommandId: 'cmd-reclaim',
        lastPlaybackCommandId: 'cmd-reclaim',
      })

      // Any intervening owner controller playback change overwrites lastPlaybackCommandId and clears lastTransferCommandId.
      const beforeWebSeek = (await getSnapshot(user.id)).state
      await web.send({ type: 'seek', positionMs: beforeWebSeek.positionMs }, 'cmd-web-seek')
      expect((await getSnapshot(user.id)).state).toMatchObject({ lastPlaybackCommandId: 'cmd-web-seek' })
      expect((await getSnapshot(user.id)).state.lastTransferCommandId).toBeUndefined()
      expect((await getSnapshot(user.id)).state.playbackRevision).not.toBe(reclaimRev)

      // Server-origin controlPlayback clears lastPlaybackCommandId.
      await controlPlayback(user.id, { type: 'play' })
      expect((await getSnapshot(user.id)).state.lastPlaybackCommandId).toBeUndefined()

      // Guest jam playback command clears lastPlaybackCommandId.
      await reclaimer.send({ type: 'seek', positionMs: 1_000 }, 'cmd-before-guest')
      expect((await getSnapshot(user.id)).state.lastPlaybackCommandId).toBe('cmd-before-guest')
      expect(await reclaimer.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id) })
      const guest = remotes.guestFor(joined.guestToken)
      expect(await guestCommand(guest, { commandId: 'guest-seek-1', command: { type: 'seek', positionMs: 2_000 } })).toMatchObject({ ok: true })
      expect((await getSnapshot(user.id)).state.lastPlaybackCommandId).toBeUndefined()
      expect(await reclaimer.socket.emitWithAck('session:jam', { action: 'end' })).toMatchObject({ ok: true })

      // Detach clears lastPlaybackCommandId in both the forked own scope and the left-behind shared scope.
      await reclaimer.send({ type: 'seek', positionMs: 3_000 }, 'cmd-before-detach')
      expect((await getSnapshot(user.id)).state.lastPlaybackCommandId).toBe('cmd-before-detach')
      const detached = await reclaimer.socket.emitWithAck('session:detach', {})
      if (!detached.ok) throw new Error(`detach refused: ${detached.error}`)
      expect(detached.snapshot.state.lastPlaybackCommandId).toBeUndefined()
      expect((await getSnapshot(user.id)).state.lastPlaybackCommandId).toBeUndefined()

      // Attach with bringQueue clears lastPlaybackCommandId on the shared session.
      await reclaimer.send({ type: 'seek', positionMs: 4_000 }, 'cmd-own-seek')
      const attached = await reclaimer.socket.emitWithAck('session:attach', { bringQueue: true })
      if (!attached.ok) throw new Error(`attach refused: ${attached.error}`)
      expect(attached.snapshot.state.lastPlaybackCommandId).toBeUndefined()
      expect((await getSnapshot(user.id)).state.lastPlaybackCommandId).toBeUndefined()

      // Queue undo does not change playback, so it preserves lastPlaybackCommandId.
      await reclaimer.send({ type: 'playTracks', tracks: seeds().slice(0, 2), seed: 1 }, 'cmd-before-undo')
      const beforeUndoRev = (await getSnapshot(user.id)).state.playbackRevision!
      const enqueue = await reclaimer.send({ type: 'enqueue', tracks: [seeds()[2]!], placement: 'next' }, 'cmd-enq-undo')
      expect(enqueue).toMatchObject({ ok: true })
      expect(await reclaimer.send({ type: 'undo', commandId: 'cmd-enq-undo' }, 'cmd-undo-1')).toMatchObject({ ok: true })
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: beforeUndoRev,
        lastPlaybackCommandId: 'cmd-before-undo',
      })
    })

    it('records rateBasePlayback on owner setRate, retains it across non-rotating edits and grace, and clears it on other playback rotations or scope moves', async () => {
      const clock = stoppedClock()
      const timers = manualTimers()
      configureSessions({ deviceGraceMs: 20_000 })

      const phone = await device('phone-rate-base')
      const web = await device('web-rate-base')

      await phone.send({ type: 'playTracks', tracks: seeds().slice(0, 2), seed: 1 }, 'cmd-play-1')
      const playRev = (await getSnapshot(user.id)).state.playbackRevision!
      expect((await getSnapshot(user.id)).state.rateBasePlayback).toBeUndefined()

      // Owner setRate records the immediately preceding revision and owner command id.
      await phone.send({ type: 'setRate', rate: 1.25 }, 'cmd-rate-1')
      const rate1 = (await getSnapshot(user.id)).state
      expect(rate1).toMatchObject({
        rate: 1.25,
        lastPlaybackCommandId: 'cmd-rate-1',
        rateBasePlayback: { revision: playRev, commandId: 'cmd-play-1' },
      })
      expect(rate1.playbackRevision).not.toBe(playRev)

      // No-op setRate leaves revision and rateBasePlayback untouched.
      await phone.send({ type: 'setRate', rate: 1.25 }, 'cmd-rate-noop')
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: rate1.playbackRevision,
        lastPlaybackCommandId: 'cmd-rate-1',
        rateBasePlayback: { revision: playRev, commandId: 'cmd-play-1' },
      })

      // Volume, queue edits, clock freeze and grace deviceLost retain rateBasePlayback.
      await web.send({ type: 'setVolume', deviceId: web.deviceId, value: 0.5 }, 'cmd-vol')
      await web.send({ type: 'enqueue', tracks: [seeds()[2]!], placement: 'last' }, 'cmd-enq')
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: rate1.playbackRevision,
        lastPlaybackCommandId: 'cmd-rate-1',
        rateBasePlayback: { revision: playRev, commandId: 'cmd-play-1' },
      })

      clock.advance(1_000)
      phone.socket.disconnect()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.stalled).toBe(true))
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: rate1.playbackRevision,
        lastPlaybackCommandId: 'cmd-rate-1',
        rateBasePlayback: { revision: playRev, commandId: 'cmd-play-1' },
      })

      clock.advance(20_000)
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), ({ state }) => expect(state.activeDeviceId).toBeNull())
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playbackRevision: rate1.playbackRevision,
        lastPlaybackCommandId: 'cmd-rate-1',
        rateBasePlayback: { revision: playRev, commandId: 'cmd-play-1' },
      })

      // Repeated owner setRate updates rateBasePlayback to the immediately preceding rate revision.
      const phone2 = await device(phone.deviceId)
      await phone2.send({ type: 'setRate', rate: 1.5 }, 'cmd-rate-2')
      const rate2 = (await getSnapshot(user.id)).state
      expect(rate2).toMatchObject({
        rate: 1.5,
        lastPlaybackCommandId: 'cmd-rate-2',
        rateBasePlayback: { revision: rate1.playbackRevision, commandId: 'cmd-rate-1' },
      })

      // Web remote setRate still rotates playbackRevision and overwrites lastPlaybackCommandId.
      await web.send({ type: 'setRate', rate: 1.75 }, 'cmd-web-rate')
      const webRate = (await getSnapshot(user.id)).state
      expect(webRate.playbackRevision).not.toBe(rate2.playbackRevision)
      expect(webRate).toMatchObject({
        rate: 1.75,
        lastPlaybackCommandId: 'cmd-web-rate',
        rateBasePlayback: { revision: rate2.playbackRevision, commandId: 'cmd-rate-2' },
      })

      // Other playback rotations clear rateBasePlayback.
      await web.send({ type: 'seek', positionMs: 23_000 }, 'cmd-web-seek')
      const afterSeek = (await getSnapshot(user.id)).state
      expect(afterSeek.lastPlaybackCommandId).toBe('cmd-web-seek')
      expect(afterSeek.rateBasePlayback).toBeUndefined()

      // Owner setRate after a server-origin rotation (no lastPlaybackCommandId) omits commandId.
      await phone2.send({ type: 'transfer', deviceId: phone.deviceId, play: true }, 'cmd-xfer')
      await controlPlayback(user.id, { type: 'pause' })
      const serverPausedRev = (await getSnapshot(user.id)).state.playbackRevision!
      expect((await getSnapshot(user.id)).state.lastPlaybackCommandId).toBeUndefined()
      await phone2.send({ type: 'setRate', rate: 1.25 }, 'cmd-rate-after-server')
      const rateAfterServer = (await getSnapshot(user.id)).state
      expect(rateAfterServer).toMatchObject({
        lastPlaybackCommandId: 'cmd-rate-after-server',
        rateBasePlayback: { revision: serverPausedRev },
      })
      expect(rateAfterServer.rateBasePlayback?.commandId).toBeUndefined()

      // Guest setRate clears both lastPlaybackCommandId and rateBasePlayback.
      expect(await phone2.socket.emitWithAck('session:jam', { action: 'start' })).toMatchObject({ ok: true })
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id) })
      const guest = remotes.guestFor(joined.guestToken)
      expect(await guestCommand(guest, { commandId: 'guest-rate-1', command: { type: 'setRate', rate: 1 } })).toMatchObject({ ok: true })
      const afterGuestRate = (await getSnapshot(user.id)).state
      expect(afterGuestRate.lastPlaybackCommandId).toBeUndefined()
      expect(afterGuestRate.rateBasePlayback).toBeUndefined()
      expect(await phone2.socket.emitWithAck('session:jam', { action: 'end' })).toMatchObject({ ok: true })

      // Detach and attach with bringQueue clear rateBasePlayback.
      await phone2.send({ type: 'play' }, 'cmd-play-before-detach')
      await phone2.send({ type: 'setRate', rate: 1.5 }, 'cmd-rate-before-detach')
      expect((await getSnapshot(user.id)).state.rateBasePlayback).toBeDefined()
      const detached = await phone2.socket.emitWithAck('session:detach', {})
      if (!detached.ok) throw new Error(`detach refused: ${detached.error}`)
      expect(detached.snapshot.state.rateBasePlayback).toBeUndefined()
      expect((await getSnapshot(user.id)).state.rateBasePlayback).toBeUndefined()

      await phone2.send({ type: 'setRate', rate: 1.25 }, 'cmd-own-rate')
      const attached = await phone2.socket.emitWithAck('session:attach', { bringQueue: true })
      if (!attached.ok) throw new Error(`attach refused: ${attached.error}`)
      expect(attached.snapshot.state.rateBasePlayback).toBeUndefined()
      expect((await getSnapshot(user.id)).state.rateBasePlayback).toBeUndefined()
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

  describe('atomic paused command replay', () => {
    const guardOf = (state: SessionState) => ({
      activeDeviceId: state.activeDeviceId,
      entryId: state.current?.id ?? null,
      ...(state.current ? { trackId: state.current.trackId } : {}),
      playing: state.playing,
      revision: state.playbackRevision ?? null,
    })

    const sendPaused = (peer: Peer, commandId: string, command: SessionCommand, ifPlayback: ReturnType<typeof guardOf>) =>
      peer.socket.emitWithAck('session:command', { commandId, command, paused: true, ifPlayback })

    async function withPlayStarts(run: (started: string[]) => Promise<void>) {
      const started: string[] = []
      const unsubscribe = onPlayStart((uid, play) => {
        if (uid === user.id) started.push(play.recordingId)
      })
      try {
        await run(started)
      } finally {
        unsubscribe()
      }
    }

    async function setupReleased(prefix: string) {
      const timers = manualTimers()
      const clock = stoppedClock()
      const a = await open(`${prefix}-a`)
      expect((await a.hello()).supportsPausedCommand).toBe(true)
      const b = await device(`${prefix}-b`, { canPlay: false })
      await a.send(playAlbum(0), `${prefix}-init`)
      await b.state(1)
      clock.advance(5_000)
      a.socket.disconnect()
      await b.state(2)
      timers.fireAll()
      const released = await b.state(3)
      const a2 = await open(`${prefix}-a`)
      expect((await a2.hello()).supportsPausedCommand).toBe(true)
      await eventually(() => b.lastDevices()?.map((item) => item.id), (ids) => expect(ids).toEqual([`${prefix}-b`, `${prefix}-a`]))
      return { a: a2, b, released, clock, timers }
    }

    it('applies released-output selections atomically paused without claiming output', async () => {
      await withPlayStarts(async (started) => {
        const { a, b, released } = await setupReleased('paused-rel')
        started.length = 0
        const devicesBefore = b.events('devices').length
        const statesBefore = b.states().length

        const steps: [string, SessionCommand, Record<string, unknown>][] = [
          ['rel-next', { type: 'next' }, { positionMs: 0, current: { id: 'paused-rel-init.1', trackId: album.tracks[1]!.recordingId } }],
          ['rel-seek', { type: 'seek', positionMs: 22_000 }, { positionMs: 22_000, current: { id: 'paused-rel-init.1' } }],
          ['rel-prev', { type: 'previous', restart: false }, { positionMs: 0, current: { id: 'paused-rel-init.0' } }],
          ['rel-jump', { type: 'playQueueEntry', entryId: 'paused-rel-init.2', playHere: true }, { positionMs: 0, current: { id: 'paused-rel-init.2' } }],
          ['rel-tracks', { ...playAlbum(1), playHere: true }, { positionMs: 0, current: { id: 'rel-tracks.1', trackId: album.tracks[1]!.recordingId } }],
        ]
        let state = released
        let version = 3
        for (const [id, command, expected] of steps) {
          expect(await sendPaused(a, id, command, guardOf(state))).toEqual({ ok: true, version: ++version })
          const next = await b.state(version)
          expect(next).toMatchObject({ activeDeviceId: null, playing: false, stalled: false, lastPlaybackCommandId: id, ...expected })
          expect(next.playbackRevision).not.toBe(state.playbackRevision)
          state = next
        }
        const emitted = b.states().slice(statesBefore)
        expect(emitted.map((u) => u.version)).toEqual([4, 5, 6, 7, 8])
        expect(emitted.every((u) => !u.state.playing && u.state.activeDeviceId === null)).toBe(true)
        expect(b.events('devices')).toHaveLength(devicesBefore)
        expect(started).toEqual([])
      })
    })

    it('keeps trackEnded active-device check and supports transfer(play:false) + paused trackEnded through terminal stop', async () => {
      await withPlayStarts(async (started) => {
        const { a, b, released } = await setupReleased('paused-end')
        started.length = 0

        expect(await sendPaused(a, 'end-unclaimed', { type: 'trackEnded', entryId: 'paused-end-init.0' }, guardOf(released)))
          .toEqual({ ok: false, error: 'not_active_device' })

        const statesBefore = b.states().length
        expect(await a.socket.emitWithAck('session:command', {
          commandId: 'end-claim', command: { type: 'transfer', deviceId: a.deviceId, play: false }, ifPlayback: guardOf(released),
        })).toEqual({ ok: true, version: 4 })
        const claimed = await b.state(4)
        expect(claimed).toMatchObject({ activeDeviceId: a.deviceId, playing: false, current: { id: 'paused-end-init.0' } })

        // Queue advance stays paused.
        expect(await sendPaused(a, 'end-1', { type: 'trackEnded', entryId: 'paused-end-init.0' }, guardOf(claimed))).toEqual({ ok: true, version: 5 })
        expect(await b.state(5)).toMatchObject({
          activeDeviceId: a.deviceId, playing: false, positionMs: 0, current: { id: 'paused-end-init.1' }, lastPlaybackCommandId: 'end-1',
        })

        // Terminal end-of-queue lands paused at durationMs.
        await a.send({ type: 'setAutoplay', value: false }, 'end-auto-off')
        expect(await sendPaused(a, 'end-jump-last', { type: 'playQueueEntry', entryId: 'paused-end-init.2' }, guardOf(await b.state(6))))
          .toEqual({ ok: true, version: 7 })
        const atLast = await b.state(7)
        expect(await sendPaused(a, 'end-terminal', { type: 'trackEnded', entryId: 'paused-end-init.2' }, guardOf(atLast)))
          .toEqual({ ok: true, version: 8 })
        expect(await b.state(8)).toMatchObject({
          activeDeviceId: a.deviceId, playing: false, positionMs: album.tracks[2]!.durationMs, current: { id: 'paused-end-init.2' },
        })
        expect(b.states().slice(statesBefore).every((u) => !u.state.playing)).toBe(true)
        expect(started).toEqual([])
      })
    })

    it('never broadcasts playing=true for the next song on within-grace restart without hello.playing followed by paused trackEnded', async () => {
      await withPlayStarts(async (started) => {
        const timers = manualTimers()
        const clock = stoppedClock()
        const a = await device('paused-grace-a')
        const b = await device('paused-grace-b', { canPlay: false })
        await a.send(playAlbum(0), 'grace-init')
        await b.state(1)
        started.length = 0

        clock.advance(4_000)
        a.socket.disconnect()
        await b.state(2) // stopClock
        expect(timers.pending()).toBe(1)

        // Reconnect within grace without hello.playing (cold restart), then send paused trackEnded.
        clock.advance(3_000)
        const a2 = await open('paused-grace-a')
        const hello = await a2.hello()
        expect(hello.supportsPausedCommand).toBe(true)
        const restarted = await b.state(3)
        expect(restarted).toMatchObject({ activeDeviceId: a2.deviceId, playing: true, stalled: false, current: { id: 'grace-init.0' } })

        expect(await sendPaused(a2, 'grace-end', { type: 'trackEnded', entryId: 'grace-init.0' }, guardOf(restarted)))
          .toEqual({ ok: true, version: 4 })
        const next = await b.state(4)
        expect(next).toMatchObject({
          activeDeviceId: a2.deviceId, playing: false, positionMs: 0, current: { id: 'grace-init.1' }, lastPlaybackCommandId: 'grace-end',
        })
        expect(b.states().some((u) => u.state.current?.id === 'grace-init.1' && u.state.playing)).toBe(false)
        expect(started).toEqual([])
      })
    })

    it('pauses owned active playback atomically on seek, previous restart, and next with exact pause position', async () => {
      await withPlayStarts(async (started) => {
        const clock = stoppedClock()
        const a = await device('paused-own-a')
        const b = await device('paused-own-b', { canPlay: false })
        await a.send(playAlbum(0), 'own-init')
        const s1 = await b.state(1)
        clock.advance(7_000)

        expect(await sendPaused(a, 'own-seek', { type: 'seek', positionMs: 42_000 }, guardOf(s1))).toEqual({ ok: true, version: 2 })
        expect(await b.state(2)).toMatchObject({ activeDeviceId: a.deviceId, playing: false, positionMs: 42_000, lastPlaybackCommandId: 'own-seek' })

        await a.send({ type: 'play' }, 'own-play-1')
        const s3 = await b.state(3)
        clock.advance(5_000)
        expect(await sendPaused(a, 'own-prev', { type: 'previous', restart: true }, guardOf(s3))).toEqual({ ok: true, version: 4 })
        expect(await b.state(4)).toMatchObject({ activeDeviceId: a.deviceId, playing: false, positionMs: 0, lastPlaybackCommandId: 'own-prev' })

        await a.send({ type: 'play' }, 'own-play-2')
        const s5 = await b.state(5)
        clock.advance(3_000)
        expect(await sendPaused(a, 'own-next', { type: 'next' }, guardOf(s5))).toEqual({ ok: true, version: 6 })
        expect(await b.state(6)).toMatchObject({
          activeDeviceId: a.deviceId, playing: false, positionMs: 0, current: { id: 'own-init.1' }, lastPlaybackCommandId: 'own-next',
        })
        expect(b.states().map((u) => u.version)).toEqual([1, 2, 3, 4, 5, 6])
        expect(started).toEqual([album.tracks[0]!.recordingId])
      })
    })

    it('rejects guard mismatches, non-canPlay controllers, live/away takeovers, and invalid/failed commands without pausing', async () => {
      const timers = manualTimers()
      const a = await device('paused-guard-a')
      const b = await device('paused-guard-b')
      const remote = await device('paused-guard-remote', { canPlay: false })
      await a.send(playAlbum(0), 'grd-init')
      const playing = await b.state(1)

      // Stale revision and other live output (even with playHere) are refused without pausing.
      expect(await sendPaused(a, 'grd-bad-rev', { type: 'next' }, { ...guardOf(playing), revision: 'stale' })).toEqual({ ok: false, error: 'output_changed' })
      expect(await sendPaused(b, 'grd-live', { type: 'playTracks', tracks: seeds(), seed: 2, playHere: true }, guardOf(playing)))
        .toEqual({ ok: false, error: 'output_changed' })

      // Another away output during grace cannot be redirected or paused.
      a.socket.disconnect()
      const away = await b.state(2)
      expect(await sendPaused(b, 'grd-away', { type: 'next' }, guardOf(away))).toEqual({ ok: false, error: 'output_changed' })
      expect((await getSnapshot(user.id)).state).toMatchObject({ activeDeviceId: 'paused-guard-a', playing: true, current: { id: 'grd-init.0' } })

      // Released output rejects canPlay: false controller.
      timers.fireAll()
      const released = await b.state(3)
      expect(await sendPaused(remote, 'grd-no-canplay', { type: 'next' }, guardOf(released))).toEqual({ ok: false, error: 'cannot_play' })

      // Invalid/failed commands on owned playing output must not pause unexpectedly.
      await b.send({ type: 'play' }, 'grd-b-play')
      const bPlaying = await b.state(4)
      expect(await b.socket.emitWithAck('session:command', {
        commandId: 'grd-invalid', command: { type: 'play' }, paused: true, ifPlayback: guardOf(bPlaying),
      } as unknown as Parameters<ClientToServerEvents['session:command']>[0])).toEqual({ ok: false, error: 'invalid_command' })
      expect(await sendPaused(b, 'grd-unplayable', { type: 'playTracks', tracks: [{ trackId: newId(), durationMs: 1 }], seed: 1 }, guardOf(bPlaying)))
        .toEqual({ ok: false, error: 'nothing_playable' })
      expect((await getSnapshot(user.id)).state).toMatchObject({ activeDeviceId: b.deviceId, playing: true, current: { id: 'grd-init.0' } })
    })

    it('handles no-ops cleanly on paused vs playing sessions', async () => {
      const clock = stoppedClock()
      const a = await device('paused-noop-a')
      const b = await device('paused-noop-b', { canPlay: false })
      await a.send(playAlbum(0), 'noop-init')
      await a.send({ type: 'pause' }, 'noop-pause')
      const s2 = await b.state(2)

      expect(await sendPaused(a, 'noop-missing', { type: 'playQueueEntry', entryId: 'missing' }, guardOf(s2))).toEqual({ ok: true, version: 2 })
      expect(await sendPaused(a, 'noop-prev', { type: 'previous', restart: false }, guardOf(s2))).toEqual({ ok: true, version: 2 })
      expect((await getSnapshot(user.id)).state).toMatchObject({
        playing: false, playbackRevision: s2.playbackRevision, lastPlaybackCommandId: 'noop-pause',
      })
      expect(b.states().map((u) => u.version)).toEqual([1, 2])

      await a.send({ type: 'play' }, 'noop-play')
      const s3 = await b.state(3)
      clock.advance(6_000)
      expect(await sendPaused(a, 'noop-playing', { type: 'playQueueEntry', entryId: 'missing' }, guardOf(s3))).toEqual({ ok: true, version: 4 })
      const s4 = await b.state(4)
      expect(s4).toMatchObject({ activeDeviceId: a.deviceId, playing: false, positionMs: 6_000, lastPlaybackCommandId: 'noop-playing' })
      expect(s4.playbackRevision).not.toBe(s3.playbackRevision)
    })

    it('handles track substitution and preparing on-demand entries while remaining paused', async () => {
      const a = await device('paused-prep-a')
      const b = await device('paused-prep-b', { canPlay: false })
      const remoteTrack = await createAlbum({ tracks: [{ title: 'Remote Paused', durationMs: 150_000 }] })
      const remoteId = remoteTrack.tracks[0]!.recordingId
      onDemand.add(remoteId)

      const empty = (await getSnapshot(user.id)).state
      expect(await sendPaused(a, 'prep-play', {
        type: 'playTracks',
        tracks: [{ trackId: newId(), durationMs: 1 }, { trackId: remoteId, albumId: remoteTrack.albumId, durationMs: 1 }],
        startIndex: 0,
        startedFrom: 'collection',
        seed: 1,
      }, guardOf(empty))).toEqual({ ok: true, version: 1 })
      expect(await b.state(1)).toMatchObject({
        activeDeviceId: null, playing: false, stalled: true, positionMs: 0, current: { id: 'prep-play.0', trackId: remoteId, state: 'preparing' },
      })
      await eventually(() => vi.mocked(requestRecording).mock.calls.length, (count) => expect(count).toBe(1))

      await markRecordingReady(remoteId)
      expect(await b.state(2)).toMatchObject({
        activeDeviceId: null, playing: false, stalled: false, positionMs: 0, current: { id: 'prep-play.0', trackId: remoteId, state: 'ready' },
      })
    })

    it('deduplicates paused replay retries after history eviction and server restart via lastPlaybackCommandId', async () => {
      const a = await device('paused-retry-a')
      await a.send(playAlbum(0), 'retry-init')
      await a.send({ type: 'pause' }, 'retry-pause')
      const guard = guardOf((await getSnapshot(user.id)).state)

      expect(await sendPaused(a, 'retry-next', { type: 'next' }, guard)).toEqual({ ok: true, version: 3 })
      for (let i = 0; i < 105; i += 1) {
        await runCommand(user.id, a.deviceId, {
          commandId: `repeat-${i}`, command: { type: 'setRepeat', value: i % 2 ? 'off' : 'all' },
        }, (reply) => expect(reply.ok).toBe(true))
      }
      await sessionsModule.stop!()
      const [row] = await db.select().from(playbackSessions).where(eq(playbackSessions.userId, user.id))
      expect((row!.state as { commandIds: string[] }).commandIds).not.toContain('retry-next')

      const a2 = await device('paused-retry-a')
      const reloaded = await getSnapshot(user.id)
      expect(reloaded.state).toMatchObject({ playing: false, current: { id: 'retry-init.1' }, lastPlaybackCommandId: 'retry-next' })
      expect(await sendPaused(a2, 'retry-next', { type: 'next' }, guard)).toEqual({ ok: true, version: reloaded.version })
      expect((await getSnapshot(user.id)).state.current?.id).toBe('retry-init.1')

      // Newer playback edit replaces the receipt, so the evicted stale command is now refused.
      await a2.send({ type: 'seek', positionMs: 5_000 }, 'newer-seek')
      expect(await sendPaused(a2, 'retry-next', { type: 'next' }, guard)).toEqual({ ok: false, error: 'output_changed' })
    })

    it('works for a reattached jam host without waking guests into playing=true and keeps guests unchanged', async () => {
      const timers = manualTimers()
      const host = await device('paused-jam-host')
      await host.send(playAlbum(0), 'jam-init')
      expect((await host.socket.emitWithAck('session:jam', { action: 'start' })).ok).toBe(true)
      const joined = await remotes.join({ token: remotes.tokenForHost(user.id), name: 'Guest' })
      const guest = remotes.guestFor(joined.guestToken)

      host.socket.disconnect()
      await eventually(() => getSnapshot(user.id), (snap) => expect(snap.state.stalled).toBe(true))
      timers.fireAll()
      await eventually(() => getSnapshot(user.id), (snap) => expect(snap.state.activeDeviceId).toBeNull())

      const host2 = await open('paused-jam-host')
      const hello = await host2.hello()
      expect(hello.snapshot.state).toMatchObject({ activeDeviceId: 'paused-jam-host', playing: false, current: { id: 'jam-init.0' } })

      const waiting = remotes.poll(guest, { version: remotes.versionFor(guest.record) }, new AbortController().signal)
      expect(await sendPaused(host2, 'jam-paused-next', { type: 'next' }, guardOf(hello.snapshot.state)))
        .toEqual({ ok: true, version: hello.snapshot.version + 1 })
      expect((await waiting).state).toMatchObject({ playing: false, current: { id: 'jam-init.1' } })

      expect(await guestCommand(guest, { commandId: 'guest-live-next', command: { type: 'next' } })).toMatchObject({ ok: true })
      expect((await getSnapshot(user.id)).state).toMatchObject({ playing: true, current: { id: 'jam-init.2' } })
    })
  })
})
