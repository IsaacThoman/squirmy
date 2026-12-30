import type { AddressInfo } from 'node:net'
import { applyQueueOps } from '@squirmy/client-core'
import type {
  ClientToServerEvents, CommandAck, QueueSeed, ServerToClientEvents, SessionCommand, SessionHello, SessionHelloAck, SessionMoveAck, SessionQueue,
  SessionQueueOps, SessionSyncAck,
} from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { io as connect, type Socket } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { startRealtime } from '../../realtime/index.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createUser } from '../../test/factories.js'
import { createSession } from '../auth/service.js'
import { sessionsModule } from './index.js'
import { configureSessions, getSnapshot } from './service.js'

vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async () => new Set<string>()),
  requestRecording: vi.fn(async () => {}),
}))
vi.mock('../radio/suggest.js', () => ({ suggestAutoplay: vi.fn(async () => []) }))

type Client = Socket<ServerToClientEvents, ClientToServerEvents>
type QueueUpdate = { version: number; queueVersion: number; queue: SessionQueue }

async function eventually(check: () => void, timeoutMs = 5000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    try {
      check()
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** A raw socket for one device, logging the queue messages it receives in order, with their size on the wire. */
class Peer {
  readonly log: { event: 'session:queue' | 'session:queueOps' | 'session:state' | 'session:moved'; payload: unknown; bytes: number }[] = []
  private serial = 0

  constructor(readonly socket: Client, readonly deviceId: string) {
    for (const event of ['session:queue', 'session:queueOps', 'session:state', 'session:moved'] as const) {
      socket.on(event, (payload: unknown) => this.log.push({ event, payload, bytes: JSON.stringify(payload).length }))
    }
  }

  hello(): Promise<SessionHelloAck> {
    const hello: SessionHello = { device: { id: this.deviceId, name: this.deviceId, kind: 'web' }, canPlay: true, detached: false }
    return this.socket.emitWithAck('session:hello', hello)
  }

  send(command: SessionCommand, commandId = `${this.socket.id}-${++this.serial}`): Promise<CommandAck> {
    return this.socket.emitWithAck('session:command', { commandId, command })
  }

  detach(): Promise<SessionMoveAck> {
    return this.socket.emitWithAck('session:detach', {})
  }

  attach(bringQueue?: boolean): Promise<SessionMoveAck> {
    return this.socket.emitWithAck('session:attach', bringQueue === undefined ? {} : { bringQueue })
  }

  sync(): Promise<SessionSyncAck> {
    return this.socket.emitWithAck('session:sync', {})
  }

  events<T>(name: string): T[] {
    return this.log.filter(({ event }) => event === name).map(({ payload }) => payload as T)
  }

  clear(): void {
    this.log.length = 0
  }
}

describe('queue operations', () => {
  useTestDatabase()
  let app: FastifyInstance
  let url = ''
  const sockets: Client[] = []
  let album: Awaited<ReturnType<typeof createAlbum>>
  let user: { id: string; token: string }
  let time = 0

  beforeAll(async () => {
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    album = await createAlbum({ owned: true, tracks: [{ title: 'One', durationMs: 200_000 }, { title: 'Two', durationMs: 200_000 }, { title: 'Three', durationMs: 200_000 }] })
  })
  beforeEach(async () => {
    time = 1_800_000_000_000
    configureSessions({ deviceGraceMs: 20_000, now: () => time, timers: null })
    const row = await createUser()
    user = { id: row.id, token: (await createSession(db, { userId: row.id, clientKind: 'test' })).token }
  })
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await sessionsModule.stop!()
  })
  afterAll(async () => {
    await app.close()
  })

  async function open(deviceId: string): Promise<Peer> {
    const socket: Client = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, auth: { token: user.token } })
    sockets.push(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
    })
    return new Peer(socket, deviceId)
  }

  async function device(deviceId: string): Promise<Peer> {
    const peer = await open(deviceId)
    await peer.hello()
    return peer
  }

  /** `count` seeds, cycling through the album's tracks: entries are per seed, so repeats make a long queue. */
  const seeds = (count: number): QueueSeed[] => Array.from({ length: count }, (_, i) => {
    const track = album.tracks[i % album.tracks.length]!
    return { trackId: track.recordingId, albumId: album.albumId, durationMs: 0 }
  })
  /** Waits until each peer has the state of `version`: whatever it was sent before has arrived. */
  async function reached(peers: Peer[], version: number): Promise<void> {
    for (const peer of peers) await eventually(() => expect(peer.events<{ version: number }>('session:state').at(-1)?.version).toBe(version))
  }
  const ok = (reply: SessionMoveAck) => {
    if (!reply.ok) throw new Error(`refused: ${reply.error}`)
    return reply
  }

  it('sends a track end on a 10,000-entry queue in under a kilobyte, to every socket in the session', async () => {
    const a = await device('queue-ops-a-2')
    const other = await device('queue-ops-other-2')
    expect((await a.send({ type: 'playTracks', tracks: seeds(5000), seed: 1 })).ok).toBe(true)
    expect((await a.send({ type: 'enqueue', tracks: seeds(5000), placement: 'last' })).ok).toBe(true)
    expect((await a.send({ type: 'enqueue', tracks: seeds(1), placement: 'last' })).ok).toBe(true)
    const before = await getSnapshot(user.id)
    expect(before.queue.manual.length + before.queue.queue.length).toBe(10_000)
    // Everything up to now has arrived, so what comes next is the track end alone.
    await reached([a, other], before.version)
    a.clear()
    other.clear()

    expect((await a.send({ type: 'trackEnded', entryId: before.state.current!.id })).ok).toBe(true)
    const after = await getSnapshot(user.id)
    await reached([a, other], after.version)

    // Operations, then the state, and no whole queue.
    expect(a.log.map(({ event }) => event)).toEqual(['session:queueOps', 'session:state'])
    expect(other.log.map(({ event }) => event)).toEqual(['session:queueOps', 'session:state'])
    const [update] = a.events<SessionQueueOps>('session:queueOps')
    expect(a.log[0]!.bytes).toBeLessThan(1024)
    expect(update).toMatchObject({ version: after.version, queueVersion: after.queueVersion, baseQueueVersion: before.queueVersion, scope: { type: 'shared' } })
    expect(applyQueueOps(before.queue, update!.ops, update!.lengths)).toEqual(after.queue)

  })

  it('sends the whole queue to everyone when the change is large', async () => {
    const a = await device('queue-ops-a-3')
    await reached([a], (await a.send({ type: 'playTracks', tracks: seeds(10), seed: 1 }) as { version: number }).version)
    a.clear()
    await reached([a], (await a.send({ type: 'playTracks', tracks: seeds(600), seed: 2 }) as { version: number }).version)
    expect(a.log.map(({ event }) => event)).toEqual(['session:queue', 'session:state'])
    expect(a.events<QueueUpdate>('session:queue')[0]!.queue).toEqual((await getSnapshot(user.id)).queue)
  })

  it('answers a sync with the whole session it is in, and refuses one before a hello or past the budget', async () => {
    const stranger = await open('queue-ops-s-4')
    expect(await stranger.sync()).toEqual({ ok: false, error: 'hello_required' })
    const a = await device('queue-ops-a-4')
    await a.send({ type: 'playTracks', tracks: seeds(3), seed: 1 })
    expect(await a.sync()).toEqual({ ok: true, snapshot: await getSnapshot(user.id) })
    const replies = await Promise.all(Array.from({ length: 5 }, () => a.sync()))
    expect(replies.filter((reply) => !reply.ok)).toEqual([{ ok: false, error: 'rate_limited' }])
  })

  it('keeps operations to each session through detach, attach and session:moved', async () => {
    const shared = await device('queue-ops-shared-5')
    const x = await device('queue-ops-x-5')
    const xSecond = await device('queue-ops-x-5')
    await reached([shared, x, xSecond], (await shared.send({ type: 'playTracks', tracks: seeds(20), seed: 1 }) as { version: number }).version)

    const detached = ok(await x.detach())
    expect(detached.snapshot.scope).toEqual({ type: 'device', deviceId: 'queue-ops-x-5' })
    await eventually(() => expect(xSecond.events('session:moved')).toHaveLength(1))
    for (const peer of [shared, x, xSecond]) peer.clear()

    // The own session's changes go to its device's sockets as operations of that session.
    const own = detached.snapshot
    await reached([x, xSecond], (await x.send({ type: 'removeFromQueue', entryId: own.queue.queue[0]!.id }) as { version: number }).version)
    for (const peer of [x, xSecond]) {
      const [update] = peer.events<SessionQueueOps>('session:queueOps')
      expect(update).toMatchObject({ scope: { type: 'device', deviceId: 'queue-ops-x-5' }, baseQueueVersion: own.queueVersion })
      expect(applyQueueOps(own.queue, update!.ops, update!.lengths)!.queue).toEqual(own.queue.queue.slice(1))
    }
    expect(shared.log).toEqual([])

    // Back with the queue: the shared session's sockets follow, the device's other socket is moved there.
    const sharedBefore = await getSnapshot(user.id)
    const attached = ok(await x.attach(true))
    expect(attached.snapshot.scope).toEqual({ type: 'shared' })
    await eventually(() => expect(xSecond.events('session:moved')).toHaveLength(1))
    const sharedAfter = await getSnapshot(user.id)
    await reached([shared], sharedAfter.version)
    const [change] = shared.log
    if (change!.event === 'session:queueOps') {
      const update = change!.payload as SessionQueueOps
      expect(update.baseQueueVersion).toBe(sharedBefore.queueVersion)
      expect(applyQueueOps(sharedBefore.queue, update.ops, update.lengths)).toEqual(sharedAfter.queue)
    } else {
      expect((change!.payload as QueueUpdate).queue).toEqual(sharedAfter.queue)
    }

    // The moved socket is in the shared session's operations room now.
    for (const peer of [shared, x, xSecond]) peer.clear()
    await shared.send({ type: 'next' })
    const latest = await getSnapshot(user.id)
    await reached([shared, x, xSecond], latest.version)
    for (const peer of [shared, x, xSecond]) {
      const [update] = peer.events<SessionQueueOps>('session:queueOps')
      expect(update).toMatchObject({ scope: { type: 'shared' }, baseQueueVersion: sharedAfter.queueVersion })
      expect(applyQueueOps(sharedAfter.queue, update!.ops, update!.lengths)).toEqual(latest.queue)
    }
  })

  it('undoes a queue edit from any device, once, as an ordinary change', async () => {
    const a = await device('queue-ops-a-6')
    const b = await device('queue-ops-b-6')
    await a.send({ type: 'playTracks', tracks: seeds(6), seed: 1 })
    const before = await getSnapshot(user.id)
    await a.send({ type: 'removeFromQueue', entryId: before.queue.queue[2]!.id }, 'remove-6')
    await b.send({ type: 'moveInQueue', entryId: before.queue.queue[0]!.id, toIndex: 9 })
    const edited = await getSnapshot(user.id)
    await reached([a], edited.version)
    a.clear()

    expect(await b.send({ type: 'undo', commandId: 'remove-6' })).toEqual({ ok: true, version: edited.version + 1 })
    const after = await getSnapshot(user.id)
    const ids = before.queue.queue.map((entry) => entry.id)
    expect(after.queue.queue.map((entry) => entry.id)).toEqual([...ids.slice(1), ids[0]])
    await reached([a], after.version)
    const [update] = a.events<SessionQueueOps>('session:queueOps')
    expect(applyQueueOps(edited.queue, update!.ops, update!.lengths)).toEqual(after.queue)

    expect(await b.send({ type: 'undo', commandId: 'remove-6' })).toEqual({ ok: false, error: 'nothing_to_undo' })
    expect(await b.send({ type: 'undo', commandId: 'never-sent' })).toEqual({ ok: false, error: 'nothing_to_undo' })
  })

  it('forgets the edits when something new plays', async () => {
    const a = await device('queue-ops-a-7')
    await a.send({ type: 'playTracks', tracks: seeds(4), seed: 1 })
    await a.send({ type: 'enqueue', tracks: seeds(1), placement: 'last' })
    await a.send({ type: 'clearQueue' }, 'clear-7')
    await a.send({ type: 'playTracks', tracks: seeds(3), seed: 2 })
    expect(await a.send({ type: 'undo', commandId: 'clear-7' })).toEqual({ ok: false, error: 'nothing_to_undo' })
  })

  it('keeps >256 forward-skipped entries incremental over session:queueOps and persists skipped across reload', async () => {
    const a = await device('queue-ops-a-8')
    const b = await device('queue-ops-b-8')
    expect((await a.send({ type: 'playTracks', tracks: seeds(5000), seed: 1, shuffle: false })).ok).toBe(true)
    const before = await getSnapshot(user.id)
    await reached([a, b], before.version)
    a.clear()
    b.clear()

    // Forward jump past 300 entries sends incremental queueOps (not a full queue snapshot).
    expect((await a.send({ type: 'playQueueEntry', entryId: before.queue.queue[300]!.id })).ok).toBe(true)
    const afterJump = await getSnapshot(user.id)
    await reached([a, b], afterJump.version)
    expect(b.log.map(({ event }) => event)).toEqual(['session:queueOps', 'session:state'])
    expect(b.log[0]!.bytes).toBeLessThan(32 * 1024)
    const [jumpOps] = b.events<SessionQueueOps>('session:queueOps')
    expect(applyQueueOps(before.queue, jumpOps!.ops, jumpOps!.lengths)).toEqual(afterJump.queue)
    expect(afterJump.queue.playedInCycle[0]!.skipped).toBeUndefined()
    expect(afterJump.queue.playedInCycle.slice(1).every((entry) => entry.skipped === true)).toBe(true)

    // Unload and reload from Postgres: skipped flags survive persistence without any migration.
    for (const socket of sockets.splice(0)) socket.disconnect()
    await sessionsModule.stop!()
    const c = await device('queue-ops-c-8')
    const reloaded = await getSnapshot(user.id)
    expect(reloaded.queue.playedInCycle[0]!.skipped).toBeUndefined()
    expect(reloaded.queue.playedInCycle.slice(1).every((entry) => entry.skipped === true)).toBe(true)

    // Clear history and shuffle on: the 300 skipped entries return to queue (without skipped), while the heard first entry stays behind.
    expect((await c.send({ type: 'clearHistory' })).ok).toBe(true)
    expect((await c.send({ type: 'setShuffle', value: true, seed: 9 })).ok).toBe(true)
    const shuffled = await getSnapshot(user.id)
    expect(shuffled.queue.playedInCycle.map((entry) => entry.id)).toEqual([afterJump.queue.playedInCycle[0]!.id])
    expect(shuffled.queue.queue.every((entry) => entry.skipped === undefined)).toBe(true)
    expect(shuffled.queue.queue).toHaveLength(5000 - 2)
  })

  it('does not re-queue heard songs past the 50-entry history cap on server round-trip', async () => {
    const a1 = await device('queue-ops-a-9')
    const a2 = await device('queue-ops-a-9')
    expect((await a1.send({ type: 'playTracks', tracks: seeds(56), seed: 1, shuffle: false })).ok).toBe(true)
    for (let i = 0; i < 51; i += 1) {
      const snap = await getSnapshot(user.id)
      const sender = i < 30 ? a1 : a2
      expect((await sender.send({ type: 'trackEnded', entryId: snap.state.current!.id })).ok).toBe(true)
    }
    const beforeShuffle = await getSnapshot(user.id)
    expect(beforeShuffle.queue.history).toHaveLength(50)
    expect(beforeShuffle.queue.playedInCycle).toHaveLength(51)
    expect(beforeShuffle.queue.queue).toHaveLength(4)

    expect((await a2.send({ type: 'setShuffle', value: true, seed: 7 })).ok).toBe(true)
    const afterShuffle = await getSnapshot(user.id)
    expect(afterShuffle.queue.playedInCycle).toHaveLength(51)
    expect(afterShuffle.queue.queue.map((entry) => entry.id).sort()).toEqual(beforeShuffle.queue.queue.map((entry) => entry.id).sort())
  })

  it('preserves undo album order across shuffle, repeat-one, stale trackEnded and clearHistory on the server', async () => {
    const a = await device('queue-ops-a-10')
    // Duplicate track IDs: [0, 1, 2, 1, 0]
    const dupSeeds: QueueSeed[] = [0, 1, 2, 1, 0].map((idx) => ({
      trackId: album.tracks[idx]!.recordingId,
      albumId: album.albumId,
      durationMs: 0,
    }))
    for (const moveToManual of [false, true]) {
      expect((await a.send({ type: 'playTracks', tracks: dupSeeds, startIndex: 1, seed: 1, shuffle: false })).ok).toBe(true)
      expect((await a.send({ type: 'setRepeat', value: 'one' })).ok).toBe(true)
      const initial = await getSnapshot(user.id)
      const originalCurrentId = initial.state.current!.id
      const targetId = initial.queue.queue[0]!.id
      const editId = moveToManual ? 'move-rep-10' : 'rm-rep-10'
      expect((await a.send(
        moveToManual
          ? { type: 'moveInQueue', entryId: targetId, toList: 'manual', toIndex: 0 }
          : { type: 'removeFromQueue', entryId: targetId },
        editId,
      )).ok).toBe(true)
      expect((await a.send({ type: 'setShuffle', value: true, seed: 7 })).ok).toBe(true)
      // Two repeat-one endings plus a stale trackEnded referencing the old entry id.
      for (let i = 0; i < 2; i += 1) {
        const cur = (await getSnapshot(user.id)).state.current!.id
        expect((await a.send({ type: 'trackEnded', entryId: cur })).ok).toBe(true)
      }
      expect((await a.send({ type: 'trackEnded', entryId: originalCurrentId })).ok).toBe(true)
      expect((await a.send({ type: 'clearHistory' })).ok).toBe(true)
      expect((await a.send({ type: 'undo', commandId: editId })).ok).toBe(true)
      expect((await a.send({ type: 'setShuffle', value: false, seed: 0 })).ok).toBe(true)

      const after = await getSnapshot(user.id)
      expect(after.queue.playedInCycle.map((e) => e.trackId)).toEqual([dupSeeds[0]!.trackId])
      expect(after.queue.playedInCycle[0]?.skipped).toBe(true)
      expect(after.queue.queue.map((e) => e.id)).toEqual(initial.queue.queue.map((e) => e.id))
      expect(after.queue.manual).toEqual([])
    }
  })
})
