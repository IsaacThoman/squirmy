import { mkdtemp, realpath, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMockProvider, type MockProvider } from '@squirmy/adapter-mock'
import { FakeEngine, SessionClient } from '@squirmy/client-core'
import { createSocketTransport, type SquirmySocket } from '@squirmy/client-core/socket'
import { AlbumDetail, JamJoined, JamLink, JamSnapshot, PlaybackDescriptor, TrackSummary, type QueueEntry, type ServerEvent } from '@squirmy/contracts'
import { eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, acquisitionProviders, libraryRoots, mediaFiles, recordings, releases, releaseTracks, versionPicks } from '../../database/schema.js'
import { jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { startRealtime } from '../../realtime/index.js'
import { body, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { attachFetchGate, cleanupAcquisitionWork, createFetchGate, flushSocket, type FetchGate } from '../../test/mock-sync.js'
import { listenRealtime } from '../../test/realtime.js'
import { OUTAGE_REASON } from '../acquisition/health.js'
import { acquisitionModule } from '../acquisition/index.js'
import { configureAcquisition } from '../acquisition/jobs.js'
import { currentMisses } from '../acquisition/misses.js'
import { updateAcquisitionPolicy } from '../acquisition/policy.js'
import { createProvider } from '../acquisition/providers.js'
import { importsModule } from '../imports/index.js'
import { libraryModule } from '../library/index.js'
import { insertRoot } from '../library/roots.js'
import { matchingModule } from '../matching/index.js'
import { sessionsModule } from './index.js'
import { backgroundSettled } from './service.js'

/**
 * Sessions against the real acquisition module and the mock provider on a local port:
 * how many entries are fetched ahead and in which order, and what an outage looks like.
 */

/** Polls until `check` passes. Gives up well inside the tests' own timeouts, so a failure shows what it saw. */
async function eventually(check: () => void | Promise<void>, timeoutMs = 30_000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    try {
      await check()
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

type User = Awaited<ReturnType<typeof signIn>>
type Device = { client: SessionClient; socket: SquirmySocket; events: ServerEvent[] }

describe('sessions with on-demand tracks', () => {
  useTestDatabase()
  const secret = 'sessions-provider-secret'
  let app: FastifyInstance
  let url = ''
  let mock: MockProvider
  let rootDir = ''
  const devices: Device[] = []
  const gates: FetchGate[] = []
  const holdFetch = (match?: Parameters<typeof attachFetchGate>[2]) => attachFetchGate(mock, gates, match)

  beforeAll(async () => {
    await updateServerSettings({ musicBrainzEnabled: false, deezerEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false, lrclibEnabled: false })
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    for (const module of [libraryModule, matchingModule, importsModule, acquisitionModule]) await module.jobs!(jobs)
    await startJobs({ work: true })
    await acquisitionModule.start!({ role: 'api' })
    configureAcquisition({ pollMs: 100, slotWaitSeconds: 1 })

    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-sessions-acquired-')))
    const root = await insertRoot({ name: 'Acquired', path: rootDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: root.id })
    await updateAcquisitionPolicy({ deliveryBaseUrl: url })
    mock = createMockProvider({ secret, onError: () => {} })
    await createProvider({ name: 'Mock', baseUrl: await mock.listen(), secret, enabled: true, priority: 0 })
  }, 60_000)
  const resetMockSettings = () => {
    Object.assign(mock.settings, { beforeFetch: undefined, has: () => true, fail: false, delayMs: 0, busyTimes: 0, rateLimitedTimes: 0 })
  }

  afterEach(async (ctx) => {
    for (const device of devices.splice(0)) {
      device.client.dispose()
      device.socket.disconnect()
    }
    await sessionsModule.stop!()
    // Clean up held fetch gates and any failed test's in-flight work before restoring settings
    // so neither newly-woken tone synthesis nor deferred retries leak into the next test.
    if (gates.length > 0 || ctx.task.result?.state === 'fail') {
      await cleanupAcquisitionWork({ mock, gates, restoreSettings: resetMockSettings })
    } else {
      resetMockSettings()
    }
    // Nor may the server still count it failing (acquisition/health.ts): each test starts
    // from a provider that delivers, as a test that fails it would otherwise depend on
    // whether the one before ended an outage.
    await db.update(acquisitionProviders).set({ failingSince: null, failingRecordings: [], lastError: null })
  })
  afterAll(async () => {
    await cleanupAcquisitionWork({ mock, gates, restoreSettings: resetMockSettings })
    await mock.close()
    await acquisitionModule.stop!()
    await stopJobs()
    await app.close()
    await rm(rootDir, { recursive: true, force: true })
  })

  async function device(user: User): Promise<Device> {
    const token = user.headers.authorization.slice('Bearer '.length)
    const socket: SquirmySocket = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, auth: { token } })
    const events: ServerEvent[] = []
    socket.on('event', (event) => events.push(event))
    const client = new SessionClient({
      transport: createSocketTransport(socket),
      device: { id: `device-${newId()}`, name: 'Test device', kind: 'web' },
      player: {
        engine: new FakeEngine(),
        resolvePlayback: async (entry: QueueEntry) => body(await app.inject({ url: `/api/v1/tracks/${entry.trackId}/playback`, headers: user.headers }), PlaybackDescriptor),
        baseUrl: url,
        normalization: 'off',
      },
      reportIntervalMs: 3_600_000,
    })
    client.start()
    const created = { client, socket, events }
    devices.push(created)
    await eventually(() => expect(client.getSnapshot().connection).toBe('online'), 5000)
    return created
  }

  async function remoteAlbum(count: number, title = (index: number) => `Far ${index + 1}`) {
    const album = await createAlbum({ tracks: Array.from({ length: count }, (_, index) => ({ title: title(index), durationMs: 2000 })) })
    return { albumId: album.albumId, ids: album.tracks.map((track) => track.recordingId) }
  }
  /** The mock has no offer for tracks whose title says so, as a provider without them. */
  const lacking = (item: Parameters<MockProvider['settings']['has']>[0]) => item.kind !== 'recording' || !item.recording.title.startsWith('Missing')
  const play = (target: Device, album: { albumId: string; ids: string[] }) => target.client.dispatch({
    type: 'playTracks', tracks: album.ids.map((trackId) => ({ trackId, albumId: album.albumId, durationMs: 0 })), seed: 1,
  })
  const jobsFor = (ids: string[]) => db.select({ recordingId: acquisitionJobs.recordingId, status: acquisitionJobs.status }).from(acquisitionJobs)
    .where(inArray(acquisitionJobs.recordingId, ids)).orderBy(acquisitionJobs.id)

  /** Waits until every started job for `ids` finishes, its outcome reaches `target`, and session follow-ups settle. */
  async function settleSessionOutcomes(target: Device, ids: string[]) {
    await backgroundSettled()
    let settled: { recordingId: string | null; status: string }[] = []
    await eventually(async () => {
      const rows = await db.select({
        recordingId: acquisitionJobs.recordingId,
        status: acquisitionJobs.status,
        completedAt: acquisitionJobs.completedAt,
      }).from(acquisitionJobs).where(inArray(acquisitionJobs.recordingId, ids))
      expect(rows.every((job) => job.completedAt !== null)).toBe(true)
      settled = rows
    }, 30_000)
    await eventually(() => {
      const snapshot = target.client.getSnapshot()
      const entries = [...snapshot.queue.history, ...(snapshot.session.current ? [snapshot.session.current] : []), ...snapshot.queue.queue]
      for (const job of settled) {
        if (!job.recordingId) continue
        const expected = job.status === 'completed' ? 'ready' : 'failed'
        for (const entry of entries) {
          if (entry.trackId === job.recordingId) expect(entry.state).toBe(expected)
        }
      }
    }, 10_000)
    await backgroundSettled()
    await flushSocket(target.socket)
  }

  async function startRemote(host: User) {
    const phone = await device(host)
    expect(await phone.client.jam({ action: 'start' })).toMatchObject({ ok: true })
    const link = body(await app.inject({ url: '/api/v1/me/jam/link', headers: host.headers }), JamLink)
    const token = new URL(link.url).pathname.split('/').at(-1)!
    const joined = body(await app.inject({ method: 'POST', url: '/api/v1/jam/join', payload: { token } }), JamJoined)
    return { phone, joined, headers: { 'x-jam-token': joined.guestToken } }
  }

  it('uses the host’s preferred on-demand edition while keeping version picks private', async () => {
    const { albumId, ids } = await remoteAlbum(2)
    const host = await signIn({ canAcquire: true })
    const releaseId = newId()
    await db.insert(releases).values({ id: releaseId, albumId, title: 'Alternate edition', trackCount: 1, fetchedAt: new Date() })
    await db.insert(releaseTracks).values({ id: newId(), releaseId, recordingId: ids[1]!, disc: 1, position: 1, title: 'Far 2' })
    await db.insert(versionPicks).values({ userId: host.id, entityType: 'album', entityId: albumId, releaseId, tier: 'lossless' })
    const { headers } = await startRemote(host)
    const detail = body(await app.inject({ url: `/api/v1/jam/albums/${albumId}?wait=0`, headers }), AlbumDetail)
    expect(detail.discs[0]!.tracks.map(song => song.id)).toEqual([ids[1]])
    expect(detail).toMatchObject({ ownedVersions: [], versionId: null, canAcquireFormats: false })
  })

  it('delivers a song chosen by an anonymous remote only when the host may acquire it', async () => {
    const album = await remoteAlbum(1, () => 'Radio Lights')
    const trackId = album.ids[0]!
    const command = { type: 'playTracks', tracks: [{ trackId, albumId: album.albumId, durationMs: 0 }], seed: 1 }
    for (const canAcquire of [false, true]) {
      const host = await signIn({ canAcquire })
      const { phone, joined, headers } = await startRemote(host)
      const get = (path: string) => app.inject({ url: `/api/v1/jam${path}`, headers })
      const track = () => get(`/tracks/${trackId}`).then(response => body(response, TrackSummary))
      expect((await track()).availability).toBe(canAcquire ? 'on_demand' : 'none')
      const response = await app.inject({ method: 'POST', url: '/api/v1/jam/command', headers, payload: { commandId: newId(), command } })
      if (!canAcquire) {
        expect(response.statusCode).toBe(409)
        expect(await jobsFor(album.ids)).toEqual([])
        continue
      }
      expect(response.statusCode).toBe(200)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({
        trackId, state: 'ready', addedBy: joined.participantId,
      }))
      expect(body(await get('/session'), JamSnapshot).state).toMatchObject({ playing: true, current: { trackId, state: 'ready' } })
      const requests = await db.select({ requester: acquisitionJobs.requestedBy }).from(acquisitionJobs).where(eq(acquisitionJobs.recordingId, trackId))
      expect(requests).toEqual([{ requester: host.id }])
      const playback = `/api/v1/tracks/${trackId}/playback`
      expect((await app.inject({ url: playback, headers })).statusCode).toBe(401)
      expect(body(await app.inject({ url: playback, headers: host.headers }), PlaybackDescriptor).trackId).toBe(trackId)
    }
  }, 60_000)

  it('checks an opened album, publishes its miss live, and reuses both answers', async () => {
    mock.settings.has = lacking
    const suffix = newId()
    const album = await remoteAlbum(2, (index) => `${index === 0 ? 'Missing' : 'Here'} ${suffix}`)
    const user = await signIn({ canAcquire: true })
    const availability = async () => body(await app.inject({ url: `/api/v1/albums/${album.albumId}`, headers: user.headers }), AlbumDetail)
      .discs.flatMap((disc) => disc.tracks.map((track) => track.availability))
    const resolved = () => mock.resolved.filter((item) => item.kind === 'recording' && item.recording.title.endsWith(suffix))
    const events = await listenRealtime()
    try {
      expect(await availability()).toEqual(['on_demand', 'on_demand'])
      await eventually(() => {
        expect(events.availability.get(album.ids[0]!)).toBe('none')
        expect(events.availability.get(album.albumId)).toBe('on_demand')
      })
      expect(await availability()).toEqual(['none', 'on_demand'])
      expect(resolved().map((item) => item.ref).sort()).toEqual(['0', '1'])
      expect(await jobsFor(album.ids)).toEqual([])

      const phone = await device(user)
      play(phone, album)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: album.ids[1], state: 'ready' }))
      expect(resolved()).toHaveLength(2)
    } finally {
      await events.stop()
    }
  })

  it('batches the next five entries, marks a missing one ahead of time, and skips it', async () => {
    mock.settings.has = lacking
    const suffix = newId()
    const album = await remoteAlbum(8, (index) => `${index === 1 ? 'Missing' : 'Here'} ${index} ${suffix}`)
    const phone = await device(await signIn({ canAcquire: true }))
    play(phone, album)
    await eventually(() => {
      expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: album.ids[0], state: 'ready' })
      expect(phone.client.getSnapshot().queue.queue[0]).toMatchObject({ trackId: album.ids[1], state: 'failed' })
    })
    const resolved = () => mock.resolved.flatMap((item) => item.kind === 'recording' && item.recording.title.endsWith(suffix) ? [item] : [])
    expect(resolved()).toHaveLength(6)
    expect(resolved().map((item) => item.ref).sort()).toEqual(['0', '0', '1', '2', '3', '4'])
    expect(phone.client.failureOf(album.ids[1]!)).toBe('unavailable')

    phone.client.dispatch({ type: 'next' })
    await eventually(() => {
      expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: album.ids[2], state: 'ready' })
      expect(resolved()).toHaveLength(8)
    })
    expect(phone.events.filter((event) => event.type === 'playback.unavailable')).toEqual([])
  })

  // Failing everything makes the provider failing (acquisition/health.ts): the notice says why.
  it('pauses with one notice when the provider fails everything, keeping the rest of the queue', async () => {
    mock.settings.fail = true
    const album = await remoteAlbum(20)
    const phone = await device(await signIn({ canAcquire: true }))
    // The event comes before the state that pauses, so the pause is never seen without its reason.
    const pauses: unknown[] = []
    phone.client.subscribe(() => {
      const { session, outage } = phone.client.getSnapshot()
      if (!session.playing && session.current?.state === 'failed') pauses.push(outage)
    })
    play(phone, album)
    await eventually(() => expect(phone.client.getSnapshot().session).toMatchObject({ playing: false, current: { state: 'failed' } }))
    const { session: { current }, queue: { queue } } = phone.client.getSnapshot()
    expect(pauses[0]).toEqual({ trackId: current!.trackId, kind: 'outage', reason: OUTAGE_REASON })
    const at = album.ids.indexOf(current!.trackId)
    // Entries that failed as prefetches were passed quietly; the ones after the pause stay.
    expect(queue.length).toBeGreaterThan(0)
    expect(queue.map((entry) => entry.trackId)).toEqual(album.ids.slice(at + 1).filter((id) => queue.some((entry) => entry.trackId === id)))
    expect(queue.at(-1)!.trackId).toBe(album.ids.at(-1))
    await eventually(() => expect(phone.events.filter((event) => event.type === 'playback.unavailable')).toEqual([{ type: 'playback.unavailable', trackId: current!.trackId, kind: 'outage', reason: OUTAGE_REASON }]))

    // Nothing more is fetched or said until the user plays again. A request that was
    // already going out when playback paused may still land: count once it has.
    await backgroundSettled()
    const requested = (await jobsFor(album.ids)).length
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect((await jobsFor(album.ids)).length).toBe(requested)
    expect(phone.events.filter((event) => event.type === 'playback.unavailable')).toHaveLength(1)
    expect(phone.client.getSnapshot().session).toMatchObject({ playing: false, current: { trackId: current!.trackId } })
  }, 90_000)

  // A provider outage is not about the tracks: none it failed during it may stay gray.
  it('leaves no track gray after an outage, however its failures raced, and plays once the provider recovers', async () => {
    mock.settings.fail = true
    const album = await remoteAlbum(12)
    const user = await signIn({ canAcquire: true })
    const phone = await device(user)
    play(phone, album)
    await eventually(() => expect(phone.client.getSnapshot()).toMatchObject({ session: { playing: false }, outage: { kind: 'outage' } }))
    // Every fetch that went out has ended.
    await eventually(async () => {
      const started = await db.select({ status: acquisitionJobs.status, completedAt: acquisitionJobs.completedAt }).from(acquisitionJobs).where(inArray(acquisitionJobs.recordingId, album.ids))
      expect(started.length).toBeGreaterThan(0)
      expect(started.every((job) => job.completedAt !== null)).toBe(true)
    })
    expect(await currentMisses(album.ids)).toEqual([])
    const shown = body(await app.inject({ url: `/api/v1/albums/${album.albumId}`, headers: user.headers }), AlbumDetail)
    expect(shown.discs.flatMap((disc) => disc.tracks.map((track) => track.availability))).toEqual(album.ids.map(() => 'on_demand'))
    // Nor does the queue read any of them as not available: only the song it paused on is failed.
    await eventually(() => {
      const { session: { current }, queue: { queue } } = phone.client.getSnapshot()
      expect(queue.filter((entry) => entry.state === 'failed')).toEqual([])
      expect(current).toMatchObject({ state: 'failed' })
    })
    const held = phone.client.getSnapshot().session.current!

    // Nothing is asked for while paused. Once the provider is back, playing on fetches what is next.
    mock.settings.fail = false
    phone.client.dispatch({ type: 'play' })
    await eventually(() => expect(phone.client.getSnapshot().session).toMatchObject({ playing: true, current: { state: 'ready' } }))
    expect(album.ids.indexOf(phone.client.getSnapshot().session.current!.trackId)).toBe(album.ids.indexOf(held.trackId) + 1)
  }, 90_000)

  it('skips songs the provider does not have and plays on, without pausing', async () => {
    mock.settings.has = lacking
    const album = await remoteAlbum(6, (index) => index < 4 ? `Missing ${newId()}` : `Here ${newId()}`)
    const phone = await device(await signIn({ canAcquire: true }))
    play(phone, album)
    await eventually(() => expect(phone.client.getSnapshot().session).toMatchObject({ playing: true, current: { trackId: album.ids[4], state: 'ready' } }))
    expect(phone.events.filter((event) => event.type === 'playback.unavailable')).toEqual([])
    const failed = phone.events.flatMap((event) => event.type === 'playback.failed' ? [event] : [])
    expect(failed.map((event) => event.trackId).sort()).toEqual(album.ids.slice(0, 4).sort())
    expect(failed.every((event) => event.failure === 'unavailable')).toBe(true)
    expect(phone.client.failureOf(album.ids[0]!)).toBe('unavailable')
  }, 60_000)

  it('stays on a song the listener picked when it cannot be had, rather than start another', async () => {
    mock.settings.has = lacking
    const album = await remoteAlbum(4, (index) => index === 1 ? `Missing ${newId()}` : `Here ${newId()}`)
    const phone = await device(await signIn({ canAcquire: true }))
    // The second song, clicked in its album.
    phone.client.dispatch({ type: 'playTracks', tracks: album.ids.map((trackId) => ({ trackId, albumId: album.albumId, durationMs: 0, state: 'preparing' as const })), startIndex: 1, seed: 1, startedFrom: 'song' })
    await eventually(() => expect(phone.client.getSnapshot().session).toMatchObject({ playing: false, current: { trackId: album.ids[1], state: 'failed' } }))
    await settleSessionOutcomes(phone, album.ids)
    expect(phone.client.getSnapshot().session).toMatchObject({ playing: false, current: { trackId: album.ids[1] } })
    // No stop notice: the client tells it as a song that could not play.
    expect(phone.events.filter((event) => event.type === 'playback.unavailable')).toEqual([])
    expect(phone.client.getSnapshot().queue.queue.map((entry) => entry.trackId)).toEqual(album.ids.slice(2))
    // Next goes on as usual.
    phone.client.dispatch({ type: 'next' })
    await eventually(() => expect(phone.client.getSnapshot().session).toMatchObject({ playing: true, current: { trackId: album.ids[2], state: 'ready' } }))
  }, 60_000)

  it.each([
    ['played as a whole (a header\'s Play)', 'collection' as const],
    ['from a client that does not say how it was started', undefined],
  ])('moves past a first song it cannot have when the album is %s', async (_case, startedFrom) => {
    mock.settings.has = lacking
    const album = await remoteAlbum(3, (index) => index === 0 ? `Missing ${newId()}` : `Here ${newId()}`)
    const phone = await device(await signIn({ canAcquire: true }))
    phone.client.dispatch({ type: 'playTracks', tracks: album.ids.map((trackId) => ({ trackId, albumId: album.albumId, durationMs: 0, state: 'preparing' as const })), startIndex: 0, seed: 1, ...(startedFrom ? { startedFrom } : {}) })
    await eventually(() => expect(phone.client.getSnapshot().session).toMatchObject({ playing: true, current: { trackId: album.ids[1], state: 'ready' } }))
  }, 60_000)

  it('stops once nothing left in the queue is available, saying so once', async () => {
    mock.settings.has = lacking
    const album = await remoteAlbum(4, () => `Missing ${newId()}`)
    const phone = await device(await signIn({ canAcquire: true }))
    // With autoplay on, the session would go on to suggestions the server has.
    phone.client.dispatch({ type: 'setAutoplay', value: false })
    play(phone, album)
    await eventually(() => expect(phone.client.getSnapshot()).toMatchObject({ session: { playing: false, current: { state: 'failed' } }, outage: { kind: 'exhausted' } }))
    await settleSessionOutcomes(phone, album.ids)
    const stops = phone.events.filter((event) => event.type === 'playback.unavailable')
    expect(stops).toEqual([{ type: 'playback.unavailable', trackId: phone.client.getSnapshot().session.current!.trackId, kind: 'exhausted', reason: null }])
  }, 60_000)

  it('pauses once, rather than skipping on, when song after song is not available', async () => {
    // A provider that wrongly says it has nothing would otherwise run down the whole queue.
    mock.settings.has = lacking
    // Ten it lacks: the run reaches five well before the queue runs out.
    const album = await remoteAlbum(10, () => `Missing ${newId()}`)
    const phone = await device(await signIn({ canAcquire: true }))
    phone.client.dispatch({ type: 'setAutoplay', value: false })
    play(phone, album)
    await eventually(() => expect(phone.client.getSnapshot()).toMatchObject({ session: { playing: false, current: { state: 'failed' } }, outage: { kind: 'unavailable' } }))
    await settleSessionOutcomes(phone, album.ids)
    const { session: { current }, queue: { queue } } = phone.client.getSnapshot()
    expect(phone.events.filter((event) => event.type === 'playback.unavailable')).toEqual([{ type: 'playback.unavailable', trackId: current!.trackId, kind: 'unavailable', reason: null }])
    // It stopped short of the end: the rest of the queue is kept for when the user plays on.
    expect(album.ids.indexOf(current!.trackId)).toBeLessThan(9)
    expect(queue.at(-1)!.trackId).toBe(album.ids.at(-1))
  }, 60_000)

  it('pauses on the first track when the provider cannot be asked, with the outage reason', async () => {
    // A resolve that throws answers 500: the provider is there but cannot look anything up.
    mock.settings.has = () => {
      throw new Error('The source is down')
    }
    const album = await remoteAlbum(5, () => `Down ${newId()}`)
    const phone = await device(await signIn({ canAcquire: true }))
    play(phone, album)
    await eventually(() => expect(phone.client.getSnapshot()).toMatchObject({ session: { playing: false, current: { state: 'failed' } }, outage: { kind: 'outage', reason: OUTAGE_REASON } }))
    // Paused on the first one that was current, not skipped through the queue.
    const { session: { current }, queue: { queue } } = phone.client.getSnapshot()
    expect(current!.trackId).toBe(album.ids[0])
    expect(queue.map((entry) => entry.trackId)).toEqual(album.ids.slice(1))
    expect(phone.events.filter((event) => event.type === 'playback.unavailable')).toHaveLength(1)
  }, 60_000)

  it('fetches the current entry and the next five, in queue order', async () => {
    // Hold deliveries so nothing finishes and moves the queue while the jobs are counted.
    const album = await remoteAlbum(13, (index) => `Queued ${index + 1}`)
    holdFetch((item) => item.kind === 'recording' && item.recording.title.startsWith('Queued '))
    const phone = await device(await signIn({ canAcquire: true }))
    play(phone, album)
    await eventually(async () => expect((await jobsFor(album.ids)).map((job) => job.recordingId)).toEqual(album.ids.slice(0, 6)), 10_000)
    await backgroundSettled()
    await flushSocket(phone.socket)
    expect((await jobsFor(album.ids)).map((job) => job.recordingId)).toEqual(album.ids.slice(0, 6))
    expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: album.ids[0], state: 'preparing' })
  }, 30_000)

  it('fetches ahead and pauses on an outage in a detached device\'s own session, telling that device alone', async () => {
    const user = await signIn({ canAcquire: true })
    const laptop = await device(user)
    const phone = await device(user)
    expect(await phone.client.detach()).toEqual({ ok: true })

    // Five ahead, as in the shared session.
    const ahead = await remoteAlbum(13, (index) => `Detached ${index + 1}`)
    const isDetached = (item: Parameters<MockProvider['settings']['has']>[0]) =>
      item.kind === 'recording' && item.recording.title.startsWith('Detached ')
    const aheadGate = holdFetch(isDetached)
    play(phone, ahead)
    await eventually(async () => expect((await jobsFor(ahead.ids)).map((job) => job.recordingId)).toEqual(ahead.ids.slice(0, 6)), 10_000)
    await backgroundSettled()
    expect((await jobsFor(ahead.ids)).map((job) => job.recordingId)).toEqual(ahead.ids.slice(0, 6))

    // Hold Phase 2's album while Phase 1's detached jobs are ended and drained so late
    // `ahead` fetches cannot synthesize tones or contaminate Phase 2's provider outage count.
    const album = await remoteAlbum(20, (index) => `Outage ${index + 1}`)
    const albumGate = createFetchGate((item) => item.kind === 'recording' && item.recording.title.startsWith('Outage '))
    gates.push(albumGate)
    mock.settings.beforeFetch = (item, context) => {
      if (isDetached(item)) return Promise.reject(new Error('Detached phase fetch discarded'))
      return albumGate.beforeFetch(item, context)
    }
    play(phone, album)
    await eventually(() => expect(phone.client.getSnapshot().session.current?.trackId).toBe(album.ids[0]), 5_000)

    await cleanupAcquisitionWork({
      mock,
      gates: [aheadGate],
      recordingIds: ahead.ids,
      rejectMatch: isDetached,
    })
    const aheadIdx = gates.indexOf(aheadGate)
    if (aheadIdx >= 0) gates.splice(aheadIdx, 1)
    await db.update(acquisitionProviders).set({ failingSince: null, failingRecordings: [], lastError: null })

    mock.settings.beforeFetch = (item) => {
      if (isDetached(item)) return Promise.reject(new Error('Detached phase fetch discarded'))
    }
    mock.settings.fail = true
    albumGate.release()

    await eventually(() => expect(phone.client.getSnapshot().session).toMatchObject({ playing: false, current: { state: 'failed' } }))
    const current = phone.client.getSnapshot().session.current!
    await eventually(() => expect(phone.events.filter((event) => event.type === 'playback.unavailable')).toEqual([{ type: 'playback.unavailable', trackId: current.trackId, kind: 'outage', reason: OUTAGE_REASON }]))
    expect(laptop.events.filter((event) => event.type === 'playback.unavailable')).toEqual([])
    expect(laptop.client.getSnapshot().session.current).toBeNull()
  }, 90_000)

  it('re-requests a preparing track when play is pressed again after its file arrives without an outcome', async () => {
    // Hold the provider so the track stays in `preparing` while marked as already requested.
    const album = await remoteAlbum(1, () => 'Missed Outcome')
    holdFetch((item) => item.kind === 'recording' && item.recording.title === 'Missed Outcome')
    const phone = await device(await signIn({ canAcquire: true }))
    play(phone, album)
    await eventually(async () => expect((await jobsFor(album.ids)).length).toBe(1), 10_000)
    expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: album.ids[0], state: 'preparing' })

    // Simulate the recording becoming owned on disk while the session missed the outcome NOTIFY.
    const [rec] = await db.select().from(recordings).where(eq(recordings.id, album.ids[0]!))
    const root = await db.select().from(libraryRoots).limit(1)
    await db.insert(mediaFiles).values({
      id: newId(),
      rootId: root[0]!.id,
      relPath: `manual-${newId()}.flac`,
      size: 1024,
      mtime: new Date(),
      container: 'flac',
      codec: 'flac',
      lossless: true,
      durationMs: rec!.durationMs ?? 3000,
      tags: {},
      recordingId: rec!.id,
      albumId: album.albumId,
      matchStatus: 'matched',
      matchSource: 'request',
      probeStage: 1,
    })

    // Pressing play (including with playHere from CarPlay) must re-check acquisition and mark the entry ready.
    phone.client.dispatch({ type: 'play', playHere: true })
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: album.ids[0], state: 'ready' }), 10_000)
  }, 30_000)
})
