import { access, mkdtemp, readdir, realpath, rm, truncate } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMockProvider, type MockProvider } from '@squirmy/adapter-mock'
import { FakeEngine, SessionClient } from '@squirmy/client-core'
import { createSocketTransport, type SquirmySocket } from '@squirmy/client-core/socket'
import {
  AcquireResponse, AcquisitionProviderList, AcquisitionUsage, AlbumDetail, ImportList, LibraryRootList, LibraryStats, MatchReviewList, Ok, PlaybackDescriptor, TrackSummary, type EntityChange, type QueueEntry, type ServerEvent,
} from '@squirmy/contracts'
import { deliver } from '@squirmy/provider-kit'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, acquisitionMisses, acquisitionProviders, imports, likes, matchReviews, mediaFiles, playbackSessions, recordings } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { startRealtime } from '../../realtime/index.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { createAppPassword } from '../auth/service.js'
import { subsonicClient, tokenAuth } from '../../test/subsonic-client.js'
import { makeTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { attachFetchGate, cleanupAcquisitionWork, withFetchGate, type FetchGate } from '../../test/mock-sync.js'
import { trackAvailability } from '../catalog/availability.js'
import { resolveOne } from '../catalog/redirects.js'
import { importsModule } from '../imports/index.js'
import * as importProcess from '../imports/process.js'
import { libraryModule } from '../library/index.js'
import { insertRoot } from '../library/roots.js'
import { matchingModule } from '../matching/index.js'
import { realFileOps } from '../organize/files.js'
import { sessionsModule } from '../sessions/index.js'
import { acquireAndWait, requestRecording } from './coverage.js'
import * as delivery from './delivery.js'
import { acquisitionModule } from './index.js'
import { configureEviction, deleteCachedFile, evictCache } from './evict.js'
import { configureAcquisition, finishJob, providerFailed, sweepJobs } from './jobs.js'
import { applyOutcome, recentOutcomes } from './outcomes.js'
import { updateAcquisitionPolicy } from './policy.js'
import { createProvider, updateProvider } from './providers.js'

/**
 * The whole on-demand path against the mock provider on a local port: availability, a
 * session entry going from `preparing` to `ready` (or `failed`), the job's life cycle, the
 * delivery endpoints and the import pipeline. MusicBrainz and the other metadata sources
 * are off, so delivered files are identified from their tags only.
 */

async function eventually(check: () => void | Promise<void>, timeoutMs = 60_000): Promise<void> {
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
type Device = { client: SessionClient; engine: FakeEngine; socket: SquirmySocket; events: ServerEvent[] }

describe('acquisition end to end', () => {
  useTestDatabase()
  const secret = 'flow-provider-secret'
  let app: FastifyInstance
  let url = ''
  let mock: MockProvider
  let providerId = ''
  let rootDir = ''
  let fixtures = ''
  let fan: User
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
    // The API half: outcomes reach the sessions. The sweep is run by hand.
    await acquisitionModule.start!({ role: 'api' })
    configureAcquisition({ pollMs: 100 })

    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-acquired-')))
    fixtures = await mkdtemp(path.join(tmpdir(), 'squirmy-acquisition-fixtures-'))
    const root = await insertRoot({ name: 'Acquired', path: rootDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: root.id })
    await updateAcquisitionPolicy({ deliveryBaseUrl: url })

    mock = createMockProvider({ secret, onError: () => {} })
    const created = await createProvider({ name: 'Mock', baseUrl: await mock.listen(), secret, enabled: true, priority: 0 })
    providerId = created.id
    fan = await signIn({ canAcquire: true })
  }, 60_000)

  const resetMockSettings = () => {
    Object.assign(mock.settings, {
      beforeFetch: undefined,
      delayMs: 0,
      fail: false,
      wrongFile: false,
      priced: false,
      busyTimes: 0,
      rateLimitedTimes: 0,
      rateLimits: undefined,
    })
  }

  beforeEach(() => {
    resetMockSettings()
  })
  afterEach(async (ctx) => {
    for (const device of devices.splice(0)) {
      device.client.dispose()
      device.socket.disconnect()
    }
    await sessionsModule.stop!()
    const failed = ctx.task.result?.state === 'fail'
    if (gates.length > 0 || failed) {
      await cleanupAcquisitionWork({ mock, gates, restoreSettings: resetMockSettings })
      if (failed) {
        await db.update(acquisitionProviders).set({ failingSince: null, failingRecordings: [], lastError: null })
      }
    } else {
      resetMockSettings()
    }
  })
  afterAll(async () => {
    await cleanupAcquisitionWork({ mock, gates, restoreSettings: resetMockSettings })
    await acquisitionModule.stop!()
    await stopJobs()
    await mock.close()
    await app.close()
    await rm(rootDir, { recursive: true, force: true })
    await rm(fixtures, { recursive: true, force: true })
  })

  async function device(user: User): Promise<Device> {
    const token = user.headers.authorization.slice('Bearer '.length)
    const socket: SquirmySocket = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, auth: { token } })
    const events: ServerEvent[] = []
    socket.on('event', (event) => events.push(event))
    const engine = new FakeEngine()
    const client = new SessionClient({
      transport: createSocketTransport(socket),
      device: { id: `device-${newId()}`, name: 'Test device', kind: 'web' },
      player: {
        engine,
        // The real descriptor, so the requested id must play after any merge.
        resolvePlayback: async (entry: QueueEntry) => body(await app.inject({ url: `/api/v1/tracks/${entry.trackId}/playback`, headers: user.headers }), PlaybackDescriptor),
        baseUrl: url,
        normalization: 'off',
      },
      reportIntervalMs: 3_600_000,
    })
    client.start()
    const created = { client, engine, socket, events }
    devices.push(created)
    await eventually(() => expect(client.getSnapshot().connection).toBe('online'), 5000)
    return created
  }

  /** Another user's open screens: every `invalidate` and `changes` their socket receives. */
  async function observe(user: User) {
    const token = user.headers.authorization.slice('Bearer '.length)
    const socket: SquirmySocket = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, auth: { token } })
    const seen = { keys: [] as (readonly unknown[])[], changes: [] as EntityChange[], close: () => socket.disconnect() }
    socket.on('invalidate', ({ keys }) => seen.keys.push(...keys))
    socket.on('changes', ({ changes }) => seen.changes.push(...changes))
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
    })
    return seen
  }
  const availabilityIn = (changes: readonly EntityChange[], id: string) => changes.flatMap((change) => change.kind === 'availability'
    ? [...change.tracks, ...change.albums].filter((entity) => entity.id === id).map((entity) => entity.availability)
    : [])

  const play = (target: Device, trackIds: string[], albumId: string) => target.client.dispatch({
    type: 'playTracks', tracks: trackIds.map((trackId) => ({ trackId, albumId, durationMs: 0 })), seed: 1,
  })
  const summaryOf = async (id: string) => body(await app.inject({ url: `/api/v1/tracks/${id}`, headers: fan.headers }), TrackSummary)
  const jobsFor = (recordingId: string) => db.select().from(acquisitionJobs).where(sql`${acquisitionJobs.recordingIds} @> array[${recordingId}]::uuid[]`).orderBy(acquisitionJobs.id)
  const acquire = (user: User, recordingId: string) => app.inject({ method: 'POST', url: `/api/v1/tracks/${recordingId}/acquire`, headers: user.headers })
  /**
   * Waits until the recording's jobs have ended and the background work they started
   * (filing, discarding, eviction) is done. A job that has not been created yet does not
   * count as ended.
   */
  const settle = async (recordingId: string) => {
    await eventually(async () => {
      const found = await jobsFor(recordingId)
      expect(found.length > 0 && found.every((job) => job.completedAt !== null)).toBe(true)
    })
    await drainJobs()
  }

  it('turns a gray track on demand, fetches it when played and plays it once it is imported', async () => {
    const album = await createAlbum({ title: 'Never Owned', tracks: [{ title: 'Quiet Song', durationMs: 4000 }, { title: 'Another One', durationMs: 3000 }] })
    const wanted = album.tracks[0]!.recordingId
    const summary = async () => body(await app.inject({ url: `/api/v1/tracks/${wanted}`, headers: fan.headers }), TrackSummary)
    await updateProvider(providerId, { enabled: false })
    expect((await summary()).availability).toBe('none')

    await updateProvider(providerId, { enabled: true })
    expect((await summary()).availability).toBe('on_demand')

    const phone = await device(fan)
    const gate = holdFetch((item) => item.kind === 'recording' && item.recording.title === 'Quiet Song')
    const started = Date.now()
    await withFetchGate(gate, async () => {
      play(phone, [wanted], album.albumId)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'preparing' }), 5000)
      expect(phone.client.getSnapshot().session.stalled).toBe(true)
    })

    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'ready' }))
    await eventually(() => expect(phone.engine.getStatus().state).toBe('playing'), 5000)
    expect(Date.now() - started).toBeLessThan(60_000)

    await settle(wanted)
    const [job] = await jobsFor(wanted)
    expect(job).toMatchObject({
      status: 'completed', error: null, providerId, requestedBy: fan.id, recordingId: wanted, albumId: album.albumId, recordingIds: [wanted],
      idempotencyKey: `recording:${wanted}:${job!.id}`,
    })
    expect(job!.providerJobId).toBe(job!.id)
    expect(job!.uploadTokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(job!.offer).toMatchObject({ format: 'flac', lossless: true })

    const files = await db.select().from(mediaFiles).where(eq(mediaFiles.importId, job!.importId!))
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ source: `provider:${providerId}`, durationMs: 4000 })
    expect(await resolveOne('recordings', files[0]!.recordingId!)).toBe(wanted)
    const [delivered] = await db.select().from(imports).where(eq(imports.id, job!.importId!))
    expect(delivered).toMatchObject({ kind: 'acquisition', status: 'completed', acquisitionJobId: job!.id, userId: fan.id })

    expect((await summary()).availability).toBe('server')
    // Events reach the socket after the job row is written.
    const statuses = () => phone.events.flatMap((event) => event.type === 'acquisition.updated' && event.jobId === job!.id ? [event.status] : [])
    await eventually(() => expect(statuses()).toEqual(['resolving', 'queued', 'downloading', 'importing', 'completed']), 5000)
    expect(phone.engine.calls.filter(([method]) => method === 'load')).toHaveLength(1)
  })

  it('tells other users of a delivery with patches and page refetches only: no search, library or Home runs again', async () => {
    // One song: a play queues the whole album, and a prefetch of another would outlive the test.
    const album = await createAlbum({ title: 'Quietly Delivered', tracks: [{ title: 'Arrives', durationMs: 4000 }] })
    const wanted = album.tracks[0]!.recordingId
    const other = await signIn()
    const watching = await observe(other)
    try {
      const phone = await device(fan)
      play(phone, [wanted], album.albumId)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'ready' }))
      await settle(wanted)
      await eventually(() => expect(availabilityIn(watching.changes, wanted)).toContain('server'), 5000)
      // The delivery is cache: in nobody's library. Rows show it in place; nothing that
      // lists it is fetched again, and no search goes back to the providers for it.
      const roots = new Set(watching.keys.map((key) => key[0]))
      expect(roots.has('search')).toBe(false)
      expect(roots.has('library')).toBe(false)
      expect(roots.has('home')).toBe(false)
      expect(availabilityIn(watching.changes, album.albumId).at(-1)).toBe('full')
      expect(watching.changes).toContainEqual(expect.objectContaining({ kind: 'updated', entity: 'album', ids: expect.arrayContaining([album.albumId]) }))
    } finally {
      watching.close()
    }
  })

  /** Hold the import after it checks and places the delivery, before it can file it. */
  function holdIdentification() {
    let open!: () => void
    let arrived!: () => void
    const gate = new Promise<void>((resolve) => { open = resolve })
    const placed = new Promise<void>((resolve) => { arrived = resolve })
    const settle = delivery.settleDelivery
    const spy = vi.spyOn(delivery, 'settleDelivery').mockImplementation(async (...args) => {
      await settle(...args)
      arrived()
      await gate
    })
    return {
      placed,
      async release() {
        open()
        try {
          await drainJobs()
        } finally {
          spy.mockRestore()
        }
      },
    }
  }

  it('plays an on-demand track as soon as its file is usable, while identification is still running', async () => {
    const album = await createAlbum({ title: 'Slow To Identify', tracks: [{ title: 'Early Bird', durationMs: 4000 }] })
    const wanted = album.tracks[0]!.recordingId
    const identification = holdIdentification()
    let elapsed: number
    try {
      // A user of their own: the fan's session still names the first test's device as active.
      const phone = await device(await signIn({ canAcquire: true }))
      const started = performance.now()
      play(phone, [wanted], album.albumId)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'preparing' }), 5000)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'ready' }), 20_000)
      elapsed = performance.now() - started
      await eventually(() => expect(phone.engine.getStatus().state).toBe('playing'), 5000)

      const [job] = await jobsFor(wanted)
      expect(job!.status).toBe('importing')
      const [identifying] = await db.select().from(imports).where(eq(imports.id, job!.importId!))
      expect(identifying).toMatchObject({ status: 'processing', step: 'identifying' })
      expect((await summaryOf(wanted)).availability).toBe('server')
    } finally {
      await identification.release()
    }
    await settle(wanted)
    expect((await jobsFor(wanted))[0]).toMatchObject({ status: 'completed', error: null })
    expect(elapsed).toBeLessThan(10_000)
  })

  it('fails future plays of a track identification later finds to be another recording, and deletes its file', async () => {
    const album = await createAlbum({ title: 'Mistaken Identity', tracks: [{ title: 'Lookalike', durationMs: 4000, mbid: crypto.randomUUID() }] })
    const wanted = album.tracks[0]!.recordingId
    const [other] = await db.insert(recordings).values({
      id: newId(), mbid: crypto.randomUUID(), title: 'Lookalike (Live)', artistCredit: album.artist.name, titleKey: 'lookalike live', matchKey: 'x|lookalike live',
    }).returning()
    const identification = holdIdentification()
    let phone: Device
    try {
      phone = await device(await signIn({ canAcquire: true }))
      play(phone, [wanted, wanted], album.albumId)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'preparing' }), 5000)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'ready' }), 20_000)
      await eventually(() => expect(phone.engine.getStatus().state).toBe('playing'), 5000)
      const [job] = await jobsFor(wanted)
      await identification.placed
      const delivered = () => db.select().from(mediaFiles).where(sql`starts_with(${mediaFiles.relPath}, ${`_Incoming/${job!.importId}/`})`)
      // A delivery of one file is placed on its album while it is identified. Relinking it
      // while that runs would be overwritten by the placement, so wait for it to be done.
      await eventually(async () => expect(await delivered()).toMatchObject([{ recordingId: wanted, matchSource: 'request', matchStatus: 'matched' }]), 10_000)
      // What matching does when it decides the file is another recording.
      const linked = await db.update(mediaFiles).set({ recordingId: other!.id, matchStatus: 'matched' })
        .where(sql`starts_with(${mediaFiles.relPath}, ${`_Incoming/${job!.importId}/`})`).returning()
      expect(linked).toHaveLength(1)
    } finally {
      await identification.release()
    }
    await settle(wanted)
    const [job] = await jobsFor(wanted)
    expect(job).toMatchObject({ status: 'failed', error: 'Identification found the delivery is a different recording after it was reported ready' })
    // Another song under the requested track's name is not kept for anyone to play.
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.recordingId, other!.id))).toEqual([])
    expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, wanted))).toHaveLength(1)
    await eventually(() => expect(phone.client.getSnapshot().queue.queue[0]).toMatchObject({ trackId: wanted, state: 'failed' }), 5000)
    expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'ready' })
    expect(phone.engine.getStatus().state).toBe('playing')
  })

  it('collapses requests for the same track into one job', async () => {
    const album = await createAlbum({ tracks: [{ title: 'Popular', durationMs: 3000 }] })
    const wanted = album.tracks[0]!.recordingId
    const other = await signIn({ canAcquire: true })
    const gate = holdFetch()
    await withFetchGate(gate, async () => {
      const responses = await Promise.all([acquire(fan, wanted), acquire(other, wanted), acquire(fan, wanted)])
      const ids = responses.map((response) => body(response, AcquireResponse, 202).items[0]!.id)
      expect(new Set(ids).size).toBe(1)
      expect(await jobsFor(wanted)).toHaveLength(1)
    })
    await settle(wanted)
    expect((await jobsFor(wanted))[0]!.status).toBe('completed')
    expect(errorCode(await acquire(fan, wanted), 409)).toBe('already_available')
  })

  it('never takes a priced offer', async () => {
    const album = await createAlbum({ tracks: [{ title: 'For Sale', durationMs: 3000 }] })
    const wanted = album.tracks[0]!.recordingId
    mock.settings.priced = true
    const watching = await observe(await signIn())
    body(await acquire(fan, wanted), AcquireResponse, 202)
    await settle(wanted)
    const [job] = await jobsFor(wanted)
    expect(job).toMatchObject({ status: 'failed', error: 'No provider has a free offer for it', importId: null })
    expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, wanted))).toHaveLength(1)
    expect((await trackAvailability([wanted])).get(wanted)).toBe('none')
    // Every open list that shows it grays it out where it is.
    await eventually(() => expect(availabilityIn(watching.changes, wanted).at(-1)).toBe('none'), 5000)
    watching.close()
  })

  it('refuses users who may not fetch, and their session skips the track', async () => {
    const album = await createAlbum({ tracks: [{ title: 'Forbidden', durationMs: 3000 }, { title: 'Owned', durationMs: 3000 }], owned: [1] })
    const [forbidden, owned] = album.tracks.map((track) => track.recordingId) as [string, string]
    const member = await signIn()
    expect(errorCode(await acquire(member, forbidden), 403)).toBe('acquire_not_allowed')

    const phone = await device(member)
    play(phone, [forbidden, owned], album.albumId)
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: owned, state: 'ready' }), 10_000)
    expect(phone.client.getSnapshot().queue.history).toEqual([])
    expect(await jobsFor(forbidden)).toEqual([])
  })

  it.each([
    ['EACCES', 'The server does not have permission to write there'],
    ['EPERM', 'The server does not have permission to write there'],
    ['EROFS', 'The destination is on a read-only filesystem'],
    ['ENOSPC', 'The disk is full'],
  ])('fails a delivered import on %s without blaming the provider', async (code, message) => {
    const album = await createAlbum({ tracks: [{ title: 'Delivered', durationMs: 3000 }, { title: 'Owned Fallback', durationMs: 3000 }], owned: [1] })
    const [wanted, owned] = album.tracks.map((track) => track.recordingId) as [string, string]
    const tone = await makeTone(fixtures, { path: `${code}.flac`, durationSec: 3, tags: { title: 'Delivered', artist: album.artist.name, album: album.title } })
    holdFetch()
    const phone = await device(await signIn({ canAcquire: true }))
    phone.client.dispatch({ type: 'setAutoplay', value: false })
    play(phone, [wanted, owned], album.albumId)
    await eventually(async () => expect((await jobsFor(wanted))[0]?.status).toBe('queued'), 10_000)
    const [queued] = await jobsFor(wanted)

    const denied = Object.assign(new Error('Could not move the file'), { code })
    const link = vi.spyOn(realFileOps, 'link').mockRejectedValue(denied)
    const rename = vi.spyOn(realFileOps, 'rename').mockRejectedValue(denied)
    try {
      await deliver(mock.jobs.get(queued!.id)!, [{ path: tone, name: 'delivered.flac' }])
      await drainJobs()
    } finally {
      rename.mockRestore()
      link.mockRestore()
    }

    const [job] = await jobsFor(wanted)
    expect(job).toMatchObject({ status: 'failed', error: `The import failed: ${message}` })
    const [imported] = await db.select().from(imports).where(eq(imports.id, job!.importId!))
    expect(imported).toMatchObject({ status: 'failed', receivedFiles: 1, error: message })
    expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, wanted))).toEqual([])
    const [provider] = await db.select().from(acquisitionProviders).where(eq(acquisitionProviders.id, providerId))
    expect(provider).toMatchObject({ failingSince: null, failingRecordings: [], lastError: null })
    expect((await trackAvailability([wanted])).get(wanted)).toBe('on_demand')

    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: owned, state: 'ready' }), 5000)
    expect(phone.events.filter((event) => event.type === 'playback.failed' && event.trackId === wanted))
      .toEqual([{ type: 'playback.failed', trackId: wanted, failure: 'error' }])
    const reconciled = (await recentOutcomes()).find((outcome) => outcome.failed.includes(wanted))
    expect(reconciled).toBeDefined()
    expect(reconciled?.cause).toBeUndefined()
  })

  it('keeps coverage when the import cannot read the audio', async () => {
    const album = await createAlbum({ tracks: [{ title: 'Unreadable', durationMs: 3000 }] })
    const wanted = album.tracks[0]!.recordingId
    const tone = await makeTone(fixtures, { path: 'unreadable.flac' })
    await truncate(tone, 3)
    holdFetch()
    body(await acquire(fan, wanted), AcquireResponse, 202)
    await eventually(async () => expect((await jobsFor(wanted))[0]?.status).toBe('queued'), 10_000)
    const [queued] = await jobsFor(wanted)
    await deliver(mock.jobs.get(queued!.id)!, [{ path: tone, name: 'unreadable.flac' }])
    await settle(wanted)

    expect((await jobsFor(wanted))[0]).toMatchObject({ status: 'failed', error: 'The import could not read every delivered audio file' })
    expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, wanted))).toEqual([])
    expect((await trackAvailability([wanted])).get(wanted)).toBe('on_demand')
  })

  it('keeps coverage when the import runs out of time to identify the delivery', async () => {
    const album = await createAlbum({ tracks: [{ title: 'Unidentified', durationMs: 3000 }] })
    const wanted = album.tracks[0]!.recordingId
    const tone = await makeTone(fixtures, { path: 'unidentified.flac', durationSec: 3, frequency: 325 })
    holdFetch()
    body(await acquire(fan, wanted), AcquireResponse, 202)
    await eventually(async () => expect((await jobsFor(wanted))[0]?.status).toBe('queued'), 10_000)
    const [queued] = await jobsFor(wanted)
    const { processImport } = importProcess
    const process = vi.spyOn(importProcess, 'processImport').mockImplementation((id) => processImport(id, { identifyTimeoutMs: 0 }))
    try {
      await deliver(mock.jobs.get(queued!.id)!, [{ path: tone, name: 'unidentified.flac' }])
      await settle(wanted)
    } finally {
      process.mockRestore()
    }

    expect((await jobsFor(wanted))[0]).toMatchObject({ status: 'failed', error: 'The import timed out while identifying the delivery' })
    expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, wanted))).toEqual([])
    expect((await trackAvailability([wanted])).get(wanted)).toBe('on_demand')
  })

  it('fails a delivery that is not what was asked for, deletes it, records a miss and skips the entry', async () => {
    const album = await createAlbum({ tracks: [{ title: 'The Right One', durationMs: 4000 }, { title: 'Owned Next', durationMs: 3000 }], owned: [1] })
    const [wanted, owned] = album.tracks.map((track) => track.recordingId) as [string, string]
    const tone = await makeTone(fixtures, { path: 'wrong.flac', durationSec: 4, tags: { title: 'A Different Recording', artist: 'A Different Artist' } })
    holdFetch()
    const watching = await observe(await signIn())
    const phone = await device(fan)
    play(phone, [wanted, owned], album.albumId)
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'preparing' }), 5000)
    await eventually(async () => expect((await jobsFor(wanted))[0]?.status).toBe('queued'), 10_000)
    const [queued] = await jobsFor(wanted)
    await deliver(mock.jobs.get(queued!.id)!, [{ path: tone, name: 'wrong.flac' }])
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: owned }))
    expect(phone.client.failureOf(wanted)).toBe('unavailable')

    await eventually(async () => expect((await jobsFor(wanted))[0]).toMatchObject({ status: 'failed', error: 'The delivered files are not what was asked for' }))
    const [job] = await jobsFor(wanted)
    // Nothing of it is kept, on disk or in the library, and nothing waits for review. The
    // rows go first and the folder after them, both after the job has ended.
    await eventually(async () => expect(await db.select().from(mediaFiles).where(eq(mediaFiles.importId, job!.importId!))).toEqual([]))
    await eventually(async () => expect(await readdir(path.join(rootDir, '_Incoming')).catch(() => [])).not.toContain(job!.importId))
    await drainJobs()
    expect(await db.select().from(matchReviews)).toEqual([])
    const [requested] = await db.select().from(recordings).where(eq(recordings.id, wanted))
    expect(requested!.mergedIntoId).toBeNull()
    expect(await db.select().from(acquisitionMisses).where(and(eq(acquisitionMisses.providerId, providerId), eq(acquisitionMisses.entityId, wanted)))).toHaveLength(1)
    expect((await trackAvailability([wanted])).get(wanted)).toBe('none')
    await eventually(() => expect(availabilityIn(watching.changes, wanted).at(-1)).toBe('none'), 5000)
    watching.close()
  })

  it('times out a provider that never delivers, and refuses its late delivery', async () => {
    await updateAcquisitionPolicy({ timeoutSeconds: 30 })
    const album = await createAlbum({ tracks: [{ title: 'Slowpoke', durationMs: 3000 }] })
    const wanted = album.tracks[0]!.recordingId
    holdFetch()
    const phone = await device(fan)
    play(phone, [wanted], album.albumId)
    await eventually(async () => expect((await jobsFor(wanted))[0]?.status).toBe('queued'), 10_000)

    await sweepJobs(Date.now() + 31_000)
    const [job] = await jobsFor(wanted)
    expect(job).toMatchObject({ status: 'failed', error: 'Nothing was delivered within 30 seconds' })
    // The entry failed and the session moved past it.
    await eventually(() => expect(phone.client.getSnapshot().session.current?.trackId).not.toBe(wanted), 5000)

    const late = await makeTone(fixtures, { path: 'late.flac', durationSec: 1, frequency: 700, tags: { title: 'Slowpoke' } })
    await expect(deliver(mock.jobs.get(job!.id)!, [{ path: late, name: 'late.flac' }])).rejects.toThrow(/409.*job_not_active/)
    await updateAcquisitionPolicy({ timeoutSeconds: 900 })
  })

  it('accepts a delivery token only for its own job, and fails the job on an oversized file', async () => {
    const album = await createAlbum({ tracks: [{ title: 'First Token', durationMs: 3000 }, { title: 'Second Token', durationMs: 3000 }] })
    const [first, second] = album.tracks.map((track) => track.recordingId) as [string, string]
    holdFetch()
    body(await acquire(fan, first), AcquireResponse, 202)
    body(await acquire(fan, second), AcquireResponse, 202)
    await eventually(async () => expect([(await jobsFor(first))[0]?.status, (await jobsFor(second))[0]?.status]).toEqual(['queued', 'queued']), 10_000)
    const [firstJob] = await jobsFor(first)
    const [secondJob] = await jobsFor(second)
    const firstDelivery = mock.jobs.get(firstJob!.id)!.delivery
    const secondDelivery = mock.jobs.get(secondJob!.id)!.delivery
    expect(firstDelivery.uploadUrl).toBe(`${url}/api/v1/acquisition/deliveries/${firstJob!.id}/files`)

    const complete = (target: string, token?: string) => app.inject({
      method: 'POST', url: `/api/v1/acquisition/deliveries/${target}/complete`, payload: { status: 'completed' },
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    })
    expect(errorCode(await complete(secondJob!.id, firstDelivery.token), 401)).toBe('invalid_delivery_token')
    expect(errorCode(await complete(secondJob!.id), 401)).toBe('invalid_delivery_token')
    expect(errorCode(await complete(newId(), secondDelivery.token), 401)).toBe('invalid_delivery_token')
    // A session token is not a delivery token either.
    expect(errorCode(await complete(secondJob!.id, fan.headers.authorization.slice(7)), 401)).toBe('invalid_delivery_token')

    await updateAcquisitionPolicy({ maxFileBytes: 1000 })
    const big = await makeTone(fixtures, { path: 'big.flac', durationSec: 2, frequency: 800, tags: { title: 'First Token' } })
    await expect(deliver({ delivery: firstDelivery }, [{ path: big, name: 'big.flac' }])).rejects.toThrow(/413.*file_too_large/)
    await eventually(async () => expect((await jobsFor(first))[0]).toMatchObject({ status: 'failed' }), 10_000)
    const [failed] = await jobsFor(first)
    expect(failed!.error).toMatch(/over the limit: Files may be at most 1000 bytes/)
    await eventually(async () => expect((await db.select().from(imports).where(eq(imports.id, failed!.importId!)))[0]).toMatchObject({ status: 'failed', receivedFiles: 0 }), 10_000)
    await updateAcquisitionPolicy({ maxFileBytes: 500 * 1024 ** 2 })

    // The other job is untouched and still takes its own delivery.
    const small = await makeTone(fixtures, { path: 'second.flac', durationSec: 3, frequency: 610, tags: { title: 'Second Token', artist: album.artist.name, album: album.title } })
    await deliver({ delivery: secondDelivery }, [{ path: small, name: 'second.flac' }])
    await settle(second)
    expect((await jobsFor(second))[0]).toMatchObject({ status: 'completed' })
  })

  it('holds a delivery to what its job may receive: no empty audio, and no more files than the request needs', async () => {
    const album = await createAlbum({ tracks: [{ title: 'Budgeted', durationMs: 3000 }] })
    const wanted = album.tracks[0]!.recordingId
    holdFetch()
    body(await acquire(fan, wanted), AcquireResponse, 202)
    await eventually(async () => expect((await jobsFor(wanted))[0]?.status).toBe('queued'), 10_000)
    const [job] = await jobsFor(wanted)
    const { delivery } = mock.jobs.get(job!.id)!
    const upload = async (name: string, content: string) => {
      const form = new FormData()
      form.append('relativePath', name)
      form.append('file', new Blob([content]), name)
      const response = await fetch(delivery.uploadUrl, { method: 'POST', headers: { authorization: `Bearer ${delivery.token}` }, body: form })
      return { status: response.status, body: await response.json() as { files?: { status: string; reason: string | null }[]; error?: { code: string } } }
    }

    expect(await upload('Empty.flac', '')).toMatchObject({ status: 200, body: { files: [{ status: 'rejected', reason: 'empty_file' }] } })
    // One track: its audio, a cover, lyrics and a cue sheet, and two more.
    for (const index of [1, 2, 3, 4, 5, 6]) expect((await upload(`notes ${index}.lrc`, 'lyrics')).status).toBe(200)
    expect(await upload('notes 7.lrc', 'lyrics')).toMatchObject({ status: 413, body: { error: { code: 'import_too_many_files' } } })
    await eventually(async () => expect((await jobsFor(wanted))[0]).toMatchObject({ status: 'failed' }), 10_000)
    expect((await jobsFor(wanted))[0]!.error).toMatch(/over the limit: An import may hold at most 6 files/)
  })

  it('finishes jobs that were in flight when the server restarted, so no session waits forever', async () => {
    const album = await createAlbum({ tracks: [{ title: 'Interrupted', durationMs: 3000 }, { title: 'Stuck Resolving', durationMs: 3000 }, { title: 'Gone Quiet', durationMs: 3000 }] })
    const [interrupted, stuck, quiet] = album.tracks.map((track) => track.recordingId) as [string, string, string]

    // A delivery that was imported just before the restart; its `acquisition.finish` job was lost.
    const tone = await makeTone(fixtures, { path: 'interrupted.flac', durationSec: 3, frequency: 530, tags: { title: 'Interrupted', artist: album.artist.name, album: album.title } })
    const holdInterrupted = holdFetch((item) => item.kind === 'recording' && item.recording.title === 'Interrupted')
    const response = body(await acquire(fan, interrupted), AcquireResponse, 202)
    const jobId = response.items[0]!.id
    await eventually(async () => expect((await jobsFor(interrupted))[0]?.status).toBe('queued'), 10_000)
    await deliver({ delivery: mock.jobs.get(jobId)!.delivery }, [{ path: tone, name: 'interrupted.flac' }])
    await settle(interrupted)
    holdInterrupted.abort()
    expect((await jobsFor(interrupted))[0]).toMatchObject({ status: 'completed', error: null })
    // Put it back as a restart would have left it: imported, but the job still `importing`.
    await db.update(acquisitionJobs).set({ status: 'importing', completedAt: null, idempotencyKey: `recording:${interrupted}` }).where(eq(acquisitionJobs.id, jobId))

    // A session that reloaded holds it preparing; its request joins the open job.
    const phone = await device(fan)
    play(phone, [interrupted], album.albumId)
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: interrupted }), 5000)
    expect(await jobsFor(interrupted)).toHaveLength(1)

    // A job whose start was lost, and one whose provider went quiet and then failed.
    await db.insert(acquisitionJobs).values({
      id: newId(), providerId, requestedBy: fan.id, recordingId: stuck, recordingIds: [stuck], status: 'resolving',
      idempotencyKey: `recording:${stuck}`, updatedAt: new Date(Date.now() - 10 * 60_000),
    })
    const holdQuiet = holdFetch((item) => item.kind === 'recording' && item.recording.title === 'Gone Quiet')
    body(await acquire(fan, quiet), AcquireResponse, 202)
    await eventually(async () => expect((await jobsFor(quiet))[0]?.status).toBe('queued'), 10_000)
    const [quietJob] = await jobsFor(quiet)
    Object.assign(mock.jobs.get(quietJob!.id)!, { status: 'failed', error: 'disk on fire' })

    await sweepJobs(Date.now() + 2 * 60_000)
    holdQuiet.abort()
    await drainJobs()
    await settle(stuck)
    expect((await jobsFor(interrupted))[0]).toMatchObject({ status: 'completed' })
    expect((await jobsFor(stuck))[0]).toMatchObject({ status: 'completed' })
    expect((await jobsFor(quiet))[0]).toMatchObject({ status: 'failed', error: 'The provider failed: disk on fire' })
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: interrupted, state: 'ready' }), 10_000)

    // Lost notifications are made up for by the reconciliation in the API process.
    const outcomes = await recentOutcomes()
    expect(outcomes.flatMap((outcome) => outcome.ready)).toEqual(expect.arrayContaining([interrupted, stuck]))
    // The provider failed it, which recorded a miss: the track is not to be had, as the job said.
    expect(outcomes.find((outcome) => outcome.cause === 'unavailable')?.failed).toContain(quiet)
    for (const outcome of outcomes) await applyOutcome(outcome)
  })

  it('fetches a whole album in one job', async () => {
    const album = await createAlbum({ title: 'Complete Works', tracks: [{ title: 'Opening', durationMs: 3000 }, { title: 'Closing', durationMs: 4000 }] })
    const ids = album.tracks.map((track) => track.recordingId)
    const response = body(await app.inject({ method: 'POST', url: `/api/v1/albums/${album.albumId}/acquire`, headers: fan.headers }), AcquireResponse, 202)
    expect(response.items).toHaveLength(1)
    expect(response.items[0]).toMatchObject({ albumId: album.albumId, trackId: null, title: `Complete Works — ${album.artist.name}` })
    await settle(ids[0]!)
    const [job] = await jobsFor(ids[0]!)
    expect(job).toMatchObject({ status: 'completed', error: null, recordingIds: ids })
    expect(mock.resolved.at(-1)).toMatchObject({ kind: 'album', album: { title: 'Complete Works', tracks: [{ title: 'Opening' }, { title: 'Closing' }] } })
    expect([...(await trackAvailability(ids)).values()]).toEqual(['server', 'server'])
  })

  it('keeps a delivery out of reviews, imports and the library counts, counts it as cache, and files it under _Fetched', async () => {
    const admin = await signIn({ role: 'admin' })
    const stats = async () => body(await app.inject({ url: '/api/v1/admin/library/stats', headers: admin.headers }), LibraryStats)
    const usage = async () => body(await app.inject({ url: '/api/v1/admin/acquisition/usage', headers: admin.headers }), AcquisitionUsage)
    const before = { stats: await stats(), usage: await usage() }
    const album = await createAlbum({ title: 'Heard Once', tracks: [{ title: 'Sampled', durationMs: 3000 }] })
    const wanted = album.tracks[0]!.recordingId
    expect(body(await acquire(fan, wanted), AcquireResponse, 202).items[0]).toMatchObject({ origin: 'library' })
    await settle(wanted)
    const [job] = await jobsFor(wanted)
    expect(job).toMatchObject({ status: 'completed', origin: 'library' })

    const reviews = body(await app.inject({ url: '/api/v1/admin/reviews?status=open&limit=200', headers: admin.headers }), MatchReviewList)
    expect(reviews.items).toEqual([])
    const listed = body(await app.inject({ url: '/api/v1/imports?limit=200', headers: admin.headers }), ImportList)
    expect(listed.items.map((item) => item.id)).not.toContain(job!.importId)
    expect(listed.items.every((item) => item.kind !== 'acquisition')).toBe(true)
    const deliveries = body(await app.inject({ url: '/api/v1/imports?kind=acquisition&limit=200', headers: admin.headers }), ImportList)
    expect(deliveries.items.map((item) => item.id)).toContain(job!.importId)

    expect(await stats()).toEqual(before.stats)
    const [file] = await db.select().from(mediaFiles).where(eq(mediaFiles.importId, job!.importId!))
    expect(await usage()).toMatchObject({ cachedFiles: before.usage.cachedFiles + 1, cachedBytes: before.usage.cachedBytes + file!.size, limitBytes: 0 })
    expect(file!.relPath).toBe(`_Fetched/${album.artist.name}/Heard Once (2024)/01 Sampled.flac`)
    await access(path.join(rootDir, file!.relPath))
    // The folder counts the delivery, and says how many of its files are cache, so its count adds up with the stats.
    const roots = body(await app.inject({ url: '/api/v1/admin/library/roots', headers: admin.headers }), LibraryRootList)
    const folder = roots.items.find((root) => root.id === file!.rootId)!
    expect(folder.cachedFileCount).toBeGreaterThanOrEqual(1)
  })

  it('accepts a play while the cache is over its limit, and evicts nothing that was just fetched', async () => {
    await updateAcquisitionPolicy({ storageQuotaBytes: 1 })
    try {
      const album = await createAlbum({ title: 'Over The Limit', tracks: [{ title: 'Still Plays', durationMs: 3000 }] })
      const wanted = album.tracks[0]!.recordingId
      const phone = await device(fan)
      play(phone, [wanted], album.albumId)
      // The client shows its own entry first; the server's answer makes it preparing.
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'preparing' }), 5000)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'ready' }))
      await settle(wanted)
      expect(await jobsFor(wanted)).toMatchObject([{ status: 'completed', origin: 'play' }])
      expect(await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.status, 'rejected'))).toEqual([])
      // Completing over the limit queued an eviction; the new file is too young to go.
      expect((await trackAvailability([wanted])).get(wanted)).toBe('server')
      // Playing is not adding: the fetched track serves playback and is in nobody's library.
      expect(await db.select().from(likes).where(inArray(likes.entityId, [wanted, album.albumId]))).toEqual([])
    } finally {
      await updateAcquisitionPolicy({ storageQuotaBytes: 0 })
    }
  })

  it('evicts a saved on-demand track when keepSavedMusic is off and fetches it back on demand when played again', async () => {
    await updateAcquisitionPolicy({ keepSavedMusic: false, storageQuotaBytes: 0 })
    try {
      const album = await createAlbum({ title: 'Ephemeral Save', tracks: [{ title: 'Come Back', durationMs: 3000 }] })
      const wanted = album.tracks[0]!.recordingId

      // Saving to the library does not fetch the album while keepSavedMusic is off.
      body(await app.inject({ method: 'PUT', url: `/api/v1/me/likes/album/${album.albumId}`, headers: fan.headers }), Ok)
      expect(await jobsFor(wanted)).toEqual([])
      expect(body(await app.inject({ url: `/api/v1/albums/${album.albumId}`, headers: fan.headers }), AlbumDetail)).toMatchObject({
        library: 'saved', availability: 'on_demand',
      })

      // Playing fetches it on demand.
      const phone = await device(fan)
      play(phone, [wanted], album.albumId)
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'ready' }))
      await settle(wanted)
      expect((await trackAvailability([wanted])).get(wanted)).toBe('server')

      // Once no longer queued or inside arrival grace, eviction clears it despite the library save.
      for (const dev of devices.splice(0)) {
        dev.client.dispose()
        dev.socket.disconnect()
      }
      await sessionsModule.stop!()
      await db.delete(playbackSessions).where(eq(playbackSessions.userId, fan.id))
      configureEviction({ graceMs: 0 })
      await updateAcquisitionPolicy({ storageQuotaBytes: 1 })
      const evicted = await evictCache()
      expect(evicted.files).toBeGreaterThanOrEqual(1)
      expect((await trackAvailability([wanted])).get(wanted)).toBe('on_demand')
      expect(body(await app.inject({ url: `/api/v1/albums/${album.albumId}`, headers: fan.headers }), AlbumDetail)).toMatchObject({
        library: 'saved', availability: 'on_demand',
      })

      // Playing it again loads it back in on demand.
      await updateAcquisitionPolicy({ storageQuotaBytes: 0 })
      const phone2 = await device(fan)
      play(phone2, [wanted], album.albumId)
      await eventually(() => expect(phone2.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'ready' }))
      await eventually(async () => {
        expect((await jobsFor(wanted)).filter((job) => job.status === 'completed')).toHaveLength(2)
      })
      await drainJobs()
      expect((await trackAvailability([wanted])).get(wanted)).toBe('server')
    } finally {
      configureEviction({ graceMs: 60 * 60_000 })
      await updateAcquisitionPolicy({ keepSavedMusic: true, storageQuotaBytes: 0 })
    }
  })

  it('waits out a provider that says it is busy: no miss, and the entry never fails', async () => {
    configureAcquisition({ slotWaitSeconds: 1 })
    try {
      mock.settings.busyTimes = 2
      const album = await createAlbum({ title: 'Busy Signal', tracks: [{ title: 'Second Try', durationMs: 3000 }] })
      const wanted = album.tracks[0]!.recordingId
      const phone = await device(fan)
      const states: string[] = []
      const unsubscribe = phone.client.subscribe(() => {
        const current = phone.client.getSnapshot().session.current
        if (current?.trackId === wanted && current.state !== states.at(-1)) states.push(current.state)
      })
      play(phone, [wanted], album.albumId)
      await eventually(() => expect(states).toContain('preparing'), 5000)
      await eventually(() => expect(states.at(-1)).toBe('ready'), 30_000)
      unsubscribe()
      await settle(wanted)
      expect(mock.settings.busyTimes).toBe(0)
      expect(await jobsFor(wanted)).toMatchObject([{ status: 'completed', error: null }])
      expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, wanted))).toEqual([])
      expect(states).not.toContain('failed')
    } finally {
      configureAcquisition({ slotWaitSeconds: 5 })
    }
  })

  it('hands a job back to a provider that took it and then failed as rate limited: no miss, no failure counted', async () => {
    configureAcquisition({ slotWaitSeconds: 1 })
    try {
      const album = await createAlbum({ title: 'Rate Limited', tracks: [{ title: 'Third Time', durationMs: 3000 }] })
      const wanted = album.tracks[0]!.recordingId
      // Only this job is rate limited: a fetch still running from an earlier test must not use the limits up.
      mock.settings.rateLimits = (item) => item.kind === 'recording' && item.recording.title === 'Third Time'
      mock.settings.rateLimitedTimes = 2
      const phone = await device(fan)
      // Seeded as preparing, as clients send on-demand tracks: ready is then only ever the server's word.
      phone.client.dispatch({ type: 'playTracks', tracks: [{ trackId: wanted, albumId: album.albumId, durationMs: 0, state: 'preparing' }], seed: 1 })
      await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: wanted, state: 'ready' }), 30_000)
      await settle(wanted)
      expect(mock.settings.rateLimitedTimes).toBe(0)
      // One job throughout: the provider ran it again rather than the server starting another.
      expect(await jobsFor(wanted)).toMatchObject([{ status: 'completed', error: null }])
      expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, wanted))).toEqual([])
      const [provider] = await db.execute<{ failing: string[] }>(sql`select failing_recordings as failing from acquisition_providers where id = ${providerId}`)
      expect(provider!.failing).not.toContain(wanted)
    } finally {
      mock.settings.rateLimitedTimes = 0
      delete mock.settings.rateLimits
      configureAcquisition({ slotWaitSeconds: 5 })
    }
  })

  it('hands a job back as busy even when the provider fails it before its acceptance is recorded', async () => {
    // A fast provider rate limited at once can report the job failed before the server has
    // moved it from resolving to queued. It must go back to waiting, not fail.
    holdFetch()
    const album = await createAlbum({ title: 'Too Quick', tracks: [{ title: 'At Once', durationMs: 3000 }] })
    const wanted = album.tracks[0]!.recordingId
    body(await acquire(fan, wanted), AcquireResponse, 202)
    await eventually(async () => expect((await jobsFor(wanted))[0]).toMatchObject({ status: 'queued' }), 10_000)
    const [job] = await db.update(acquisitionJobs).set({ status: 'resolving' }).where(eq(acquisitionJobs.recordingId, wanted)).returning()
    await providerFailed(job!, 'The provider failed: Rate limited by the source', { reason: 'busy' })
    expect((await jobsFor(wanted))[0]).toMatchObject({ status: 'resolving', completedAt: null, uploadTokenHash: null })
    expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, wanted))).toEqual([])
    await finishJob(job!.id, { status: 'failed', error: 'Ended by the test' })
  })

  it('starts the track being played before prefetches and library saves that were asked for earlier', async () => {
    const admin = await signIn({ role: 'admin' })
    const refresh = async () => expect((await app.inject({ method: 'POST', url: `/api/v1/admin/acquisition/providers/${providerId}/test`, headers: admin.headers })).statusCode).toBe(200)
    configureAcquisition({ slotWaitSeconds: 1 })
    mock.settings.maxConcurrent = 1
    await refresh()
    // The one slot must be free. Earlier tests can leave a job the provider holds for minutes
    // (a prefetch for an old queue, taken while the mock was told to be slow); end them.
    for (const left of await db.select({ id: acquisitionJobs.id }).from(acquisitionJobs).where(isNull(acquisitionJobs.completedAt))) {
      await finishJob(left.id, { status: 'failed', error: 'Ended by the test' })
    }
    try {
      const album = await createAlbum({ title: 'One At A Time', tracks: ['Holder', 'Saved', 'Ahead', 'Playing'].map((title) => ({ title, durationMs: 2000 })) })
      const [holder, saved, ahead, playing] = album.tracks.map((track) => track.recordingId) as [string, string, string, string]
      const gate = holdFetch((item) => item.kind === 'recording' && item.recording.title === 'Holder')
      await withFetchGate(gate, async () => {
        body(await app.inject({ method: 'POST', url: `/api/v1/tracks/${holder}/acquire`, headers: fan.headers }), AcquireResponse, 202)
        await eventually(async () => expect((await jobsFor(holder))[0]).toMatchObject({ status: 'queued' }), 10_000)
        await gate.waitEntered(1)

        body(await app.inject({ method: 'POST', url: `/api/v1/tracks/${saved}/acquire?origin=library`, headers: fan.headers }), AcquireResponse, 202)
        await requestRecording({ userId: fan.id, recordingId: ahead, albumId: album.albumId, origin: 'prefetch' })
        await requestRecording({ userId: fan.id, recordingId: playing, albumId: album.albumId, origin: 'play' })
        // All three have chosen the provider and wait for its one slot.
        await eventually(async () => {
          for (const id of [saved, ahead, playing]) expect((await jobsFor(id))[0]).toMatchObject({ status: 'resolving', offer: expect.anything() })
        }, 10_000)
        expect((await jobsFor(holder))[0]!.completedAt).toBeNull()
      })

      for (const id of [holder, saved, ahead, playing]) await settle(id)
      const order = (await Promise.all([holder, playing, ahead, saved].map(async (id) => (await jobsFor(id))[0]!.id)))
      expect([...mock.jobs.keys()].filter((id) => order.includes(id))).toEqual(order)
      expect((await Promise.all([saved, ahead, playing].map(async (id) => (await jobsFor(id))[0]!.origin)))).toEqual(['library', 'prefetch', 'play'])
    } finally {
      configureAcquisition({ slotWaitSeconds: 5 })
      mock.settings.maxConcurrent = 4
      await refresh()
    }
  }, 60_000)

  it('moves a job up when the track it fetches is played', async () => {
    const album = await createAlbum({ title: 'Promoted', tracks: [{ title: 'Saved First', durationMs: 2000 }] })
    const wanted = album.tracks[0]!.recordingId
    const gate = holdFetch()
    await withFetchGate(gate, async () => {
      body(await app.inject({ method: 'POST', url: `/api/v1/tracks/${wanted}/acquire?origin=library`, headers: fan.headers }), AcquireResponse, 202)
      await requestRecording({ userId: fan.id, recordingId: wanted, albumId: album.albumId, origin: 'play' })
    })
    await settle(wanted)
    expect(await jobsFor(wanted)).toMatchObject([{ status: 'completed', origin: 'play' }])
  })

  it('caps how many fetches a member may have running, but not an admin', async () => {
    // Two jobs at most: each import holds one of the test database's four connections.
    configureAcquisition({ memberJobLimit: 1 })
    const gate = holdFetch()
    try {
      const album = await createAlbum({ title: 'Many At Once', tracks: ['One', 'Two'].map((title) => ({ title, durationMs: 2000 })) })
      const [first, second] = album.tracks.map((track) => track.recordingId) as [string, string]
      const admin = await withFetchGate(gate, async () => {
        const member = await signIn({ canAcquire: true })
        body(await acquire(member, first), AcquireResponse, 202)
        expect(errorCode(await acquire(member, second), 429)).toBe('acquire_limit_reached')
        // Joining a job already running costs nothing.
        expect(body(await acquire(member, first), AcquireResponse, 202).items).toHaveLength(1)
        const adminUser = await signIn({ role: 'admin' })
        body(await acquire(adminUser, second), AcquireResponse, 202)
        return adminUser
      })
      for (const id of [first, second]) await settle(id)
      expect((await jobsFor(second))[0]).toMatchObject({ status: 'completed', requestedBy: admin.id })
    } finally {
      configureAcquisition({ memberJobLimit: 100 })
    }
  })

  it("does not show a member who may not fetch anything about other users' jobs", async () => {
    const album = await createAlbum({ title: 'Private Fetch', tracks: [{ title: 'Mine', durationMs: 2000 }] })
    const wanted = album.tracks[0]!.recordingId
    const gate = holdFetch()
    await withFetchGate(gate, async () => {
      body(await acquire(fan, wanted), AcquireResponse, 202)
      const member = await signIn()
      const refused = await acquire(member, wanted)
      expect(errorCode(refused, 403)).toBe('acquire_not_allowed')
      expect(refused.body).not.toContain(fan.username)
    })
    await settle(wanted)
  })

  it('marks a provider that fails different tracks as failing instead of graying each track, until it delivers again', async () => {
    const admin = await signIn({ role: 'admin' })
    const health = async () => body(await app.inject({ url: '/api/v1/admin/acquisition/providers', headers: admin.headers }), AcquisitionProviderList).items.find((item) => item.id === providerId)!
    const missesOf = (ids: string[]) => db.select().from(acquisitionMisses).where(and(eq(acquisitionMisses.providerId, providerId), inArray(acquisitionMisses.entityId, ids)))
    const album = await createAlbum({ title: 'Signed Out', tracks: ['One', 'Two', 'Three', 'Four'].map((title) => ({ title, durationMs: 3000 })) })
    const ids = album.tracks.map((track) => track.recordingId)
    mock.settings.fail = true
    // Two tracks fail: each could just be missing at the source, so each gets a miss.
    for (const id of ids.slice(0, 2)) {
      body(await acquire(fan, id), AcquireResponse, 202)
      await settle(id)
    }
    expect(await missesOf(ids)).toHaveLength(2)
    const before = await health()
    expect(before.failingSince).toBeNull()
    expect(before.lastError).toBe('The provider failed: The mock provider was told to fail')

    // A third different track: the provider is what fails. The misses go, the tracks stay playable.
    body(await acquire(fan, ids[2]!), AcquireResponse, 202)
    await settle(ids[2]!)
    expect(await missesOf(ids)).toEqual([])
    expect((await trackAvailability(ids)).get(ids[0]!)).toBe('on_demand')
    const failing = await health()
    expect(failing.failingSince).not.toBeNull()
    expect(failing.lastError).toBe('The provider failed: The mock provider was told to fail')

    // Once it delivers again, it is healthy.
    mock.settings.fail = false
    body(await acquire(fan, ids[3]!), AcquireResponse, 202)
    await settle(ids[3]!)
    expect(await health()).toMatchObject({ failingSince: null, lastError: null })
    expect((await jobsFor(ids[3]!))[0]?.status).toBe('completed')
  })

  // Fetches run side by side: one that fails just before the provider is marked failing
  // finishes after the streak's misses were cleared. It must not leave its miss behind,
  // nor may one that recovery comes after: the outage was never about these tracks.
  it('leaves no miss for any track whose failure was part of an outage, however the failures raced', async () => {
    const missesOf = (ids: string[]) => db.select().from(acquisitionMisses).where(and(eq(acquisitionMisses.providerId, providerId), inArray(acquisitionMisses.entityId, ids)))
    const album = await createAlbum({ title: 'All at Once', tracks: Array.from({ length: 10 }, (_, index) => ({ title: `Together ${index + 1}`, durationMs: 3000 })) })
    const ids = album.tracks.map((track) => track.recordingId)
    const screens = await observe(await signIn())
    mock.settings.fail = true
    await Promise.all(ids.map(async (id) => body(await acquire(fan, id), AcquireResponse, 202)))
    for (const id of ids) await settle(id)
    // What open screens were told last about each track is what they show.
    await eventually(() => expect(ids.map((id) => availabilityIn(screens.changes, id).at(-1))).toEqual(ids.map(() => 'on_demand')), 5000)
    expect((await Promise.all(ids.map(async (id) => (await jobsFor(id))[0]?.status)))).toEqual(ids.map(() => 'failed'))
    expect(await missesOf(ids)).toEqual([])
    expect([...(await trackAvailability(ids)).values()]).toEqual(ids.map(() => 'on_demand'))

    // Recovery keeps them playable, and the first delivery ends the outage.
    mock.settings.fail = false
    body(await acquire(fan, ids[0]!), AcquireResponse, 202)
    await settle(ids[0]!)
    expect(await missesOf(ids)).toEqual([])
    expect([...(await trackAvailability(ids.slice(1))).values()]).toEqual(ids.slice(1).map(() => 'on_demand'))
    screens.close()
  })

  it('bounds Subsonic waits per account while the shared job finishes after client timeouts', async () => {
    const album = await createAlbum({ tracks: [{ title: 'Slow Delivery', durationMs: 2000 }] })
    const track = album.tracks[0]!.recordingId
    const id = `tr-${track}`
    const listener = await signIn({ canAcquire: true })
    const credentials = { username: listener.username, secret: (await createAppPassword(listener.id, 'player')).secret! }
    const client = subsonicClient(app, credentials)
    const gate = holdFetch()
    await updateAcquisitionPolicy({ subsonicOnDemand: true, subsonicStreamWaitSeconds: 5 })
    try {
      await withFetchGate(gate, async () => {
        const replies = await Promise.all(Array.from({ length: 7 }, () => client.json('stream', { id })))
        expect(replies.every((reply) => reply.error?.code === 0)).toBe(true)
        expect(replies.filter((reply) => reply.error.message.includes('Too many'))).toHaveLength(1)
        expect(replies.filter((reply) => reply.error.message.includes('Try again'))).toHaveLength(6)
      })
      const retry = await client.raw('stream', { id }, { headers: { range: 'bytes=0-1' } })
      expect(retry.statusCode).toBe(206)
      await settle(track)
      expect(await jobsFor(track)).toHaveLength(1)
    } finally {
      await updateAcquisitionPolicy({ subsonicOnDemand: false, subsonicStreamWaitSeconds: 30 })
    }
  })

  it('serves a first Subsonic probe, download and transcode decision from one delivery after a waiter disconnects', async () => {
    const album = await createAlbum({ title: 'First Subsonic play', tracks: [{ title: 'First probe', durationMs: 3000 }, { title: 'Coming up', durationMs: 3000 }] })
    const track = album.tracks[0]!.recordingId
    const next = album.tracks[1]!.recordingId
    const id = `tr-${track}`
    const listener = await signIn({ canAcquire: true })
    const credentials = { username: listener.username, secret: (await createAppPassword(listener.id, 'player')).secret! }
    const client = subsonicClient(app, credentials)
    expect(await client.error('getSong', { id })).toBe(70)
    await updateAcquisitionPolicy({ subsonicOnDemand: true })
    try {
      expect((await client.json('getSong', { id })).song).toMatchObject({ id, suffix: 'flac', duration: 3, albumId: `al-${album.albumId}` })
      expect((await client.json('getAlbum', { id: `al-${album.albumId}` })).album.songCount).toBe(2)
      expect((await client.json('search3', { query: '""' })).searchResult3.song ?? []).toEqual([])
      const viewer = await signIn({ canAcquire: false })
      const denied = subsonicClient(app, { username: viewer.username, secret: (await createAppPassword(viewer.id, 'player')).secret! })
      expect(await denied.error('stream', { id })).toBe(70)
      expect(await jobsFor(track)).toHaveLength(0)

      let gatedFirst = false
      const gate = holdFetch((item) => {
        if (gatedFirst || item.kind !== 'recording' || item.recording.title !== 'First probe') return false
        gatedFirst = true
        return true
      })
      const controller = new AbortController()
      const query = new URLSearchParams({ ...tokenAuth(credentials), id, c: 'player', v: '1.16.1' })
      const first = fetch(`${url}/rest/stream?${query}`, { signal: controller.signal, headers: { range: 'bytes=0-1' } }).catch(() => null)
      let waiters: Promise<[
        Awaited<ReturnType<typeof client.raw>>,
        Awaited<ReturnType<typeof client.raw>>,
        Awaited<ReturnType<typeof client.json>>,
        Awaited<ReturnType<typeof app.inject>>,
      ]> | undefined
      let timeout!: Awaited<ReturnType<typeof acquireAndWait>>
      let probe!: Awaited<ReturnType<typeof client.raw>>
      let download!: Awaited<ReturnType<typeof client.raw>>
      let decision!: Awaited<ReturnType<typeof client.json>>
      let head!: Awaited<ReturnType<typeof app.inject>>
      try {
        await withFetchGate(gate, async () => {
          await eventually(async () => expect(await jobsFor(track)).toHaveLength(1))
          await gate.waitEntered(1)
          controller.abort()
          await first
          waiters = Promise.all([
            client.raw('stream', { id }, { headers: { range: 'bytes=0-1' } }),
            client.raw('download', { id }),
            client.json('getTranscodeDecision', { mediaId: id, mediaType: 'song' }, {
              jsonBody: { name: 'test', platform: 'test', transcodingProfiles: [{ container: 'mp3', audioCodec: 'mp3', protocol: 'http' }] },
            }),
            app.inject({ method: 'HEAD', url: `/rest/stream?${query}` }),
          ])
          timeout = await acquireAndWait(listener.id, track, 10, new AbortController().signal)
        })
        ;[probe, download, decision, head] = await waiters!
      } catch (error) {
        controller.abort()
        await first
        waiters?.catch(() => {})
        throw error
      }
      expect(timeout).toBe('timeout')
      expect(probe.statusCode).toBe(206)
      expect(probe.rawPayload).toEqual(download.rawPayload.subarray(0, 2))
      expect(probe.headers['content-range']).toBe(`bytes 0-1/${download.rawPayload.length}`)
      expect(head.rawPayload.length).toBe(0)
      expect(decision.transcodeDecision.sourceStream.codec).toBe('flac')
      await settle(track)
      expect(await jobsFor(next)).toHaveLength(0)
      expect((await client.raw('stream', { id })).statusCode).toBe(200)
      await settle(next)
      expect(await jobsFor(track)).toHaveLength(1)
      expect((await jobsFor(next))[0]?.origin).toBe('prefetch')

      // A negotiated client may come back with yesterday's signed decision after eviction.
      const transcodeParams = decision.transcodeDecision.transcodeParams
      expect(await deleteCachedFile(transcodeParams.split('.')[2])).toBeTruthy()
      const replay = await client.raw('getTranscodeStream', { mediaType: 'song', mediaId: id, transcodeParams })
      expect(replay.statusCode, replay.body.slice(0, 150)).toBe(200)
      expect(replay.headers['content-type']).toBe('audio/mpeg')
      await settle(track)
      expect(await jobsFor(track)).toHaveLength(2)
    } finally {
      await updateAcquisitionPolicy({ subsonicOnDemand: false })
    }
  }, 90_000)
})
