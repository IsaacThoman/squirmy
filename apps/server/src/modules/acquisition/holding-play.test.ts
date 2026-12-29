import { mkdtemp, realpath, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FakeEngine, SessionClient } from '@squirmy/client-core'
import { createSocketTransport, type SquirmySocket } from '@squirmy/client-core/socket'
import { AcquireResponse, AlbumDetail, type EntityChange, PlaybackDescriptor, TrackSummary, type ProviderHolding, type ProviderResolveItem, type QueueEntry, type ServerEvent } from '@squirmy/contracts'
import { createProviderServer, type DeliveryFile, type ProviderServer } from '@squirmy/provider-kit'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionHoldings, acquisitionJobs, acquisitionMisses, acquisitionProviders, mediaFiles } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { startRealtime } from '../../realtime/index.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { createHolding, createHoldingProvider } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { albumAvailability, trackAvailability } from '../catalog/availability.js'
import { listLibraryTracks } from '../catalog/library.js'
import { resolveOne } from '../catalog/redirects.js'
import { importsModule } from '../imports/index.js'
import { libraryModule } from '../library/index.js'
import { insertRoot } from '../library/roots.js'
import { matchingModule } from '../matching/index.js'
import { getSnapshot, sessionsModule } from '../sessions/index.js'
import { deleteCachedFile } from './evict.js'
import { OUTAGE_REASON } from './health.js'
import { acquisitionModule } from './index.js'
import { announceHoldingRetry, configureAcquisition } from './jobs.js'
import { updateAcquisitionPolicy } from './policy.js'
import { invalidateProviders } from './providers.js'
import { flushResolves } from './resolve.js'

/**
 * Playing a holding: a track whose only file a provider keeps. A real provider (the kit's
 * server, serving files this test made) delivers through the real job, import and session
 * code. The holdings are inserted by hand, as the listing would leave them.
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
type Device = { client: SessionClient; engine: FakeEngine; socket: SquirmySocket; events: ServerEvent[]; changes: EntityChange[] }

describe('playing a holding', () => {
  useTestDatabase()
  const secret = 'holding-play-secret'
  let app: FastifyInstance
  let url = ''
  let archive: ProviderServer
  let archiveUrl = ''
  let provider: { id: string; rootId: string }
  let rootDir = ''
  let fixtures = ''
  /** A member who may not have music fetched, with the collection in their library. */
  let member: User
  const devices: Device[] = []
  /** What the provider delivers for each offer it listed. */
  const shelf = new Map<string, DeliveryFile>()
  const resolved: ProviderResolveItem[] = []
  const fetched: string[] = []
  let failing = false
  /** What the provider lists at `POST /holdings`. */
  let listing: ProviderHolding[] = []

  beforeAll(async () => {
    await updateServerSettings({ musicBrainzEnabled: false, deezerEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false, lrclibEnabled: false })
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    for (const module of [libraryModule, matchingModule, importsModule, acquisitionModule]) await module.jobs!(jobs)
    await startJobs({ work: true })
    await acquisitionModule.start!({ role: 'api' })
    configureAcquisition({ pollMs: 100 })

    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-holding-cache-')))
    fixtures = await mkdtemp(path.join(tmpdir(), 'squirmy-holding-archive-'))
    const root = await insertRoot({ name: 'Cache', path: rootDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: root.id })
    await updateAcquisitionPolicy({ deliveryBaseUrl: url })

    archive = createProviderServer({
      secret,
      onError: () => {},
      capabilities: { name: 'Archive', coverage: 'must_resolve', kinds: ['recording'], formats: ['flac'], maxConcurrent: 2 },
      holdings: { revision: '1', list: () => ({ items: listing, next: null, full: true }) },
      resolve(item) {
        resolved.push(item)
        return []
      },
      async fetch(offerId) {
        fetched.push(offerId)
        if (failing) throw new Error('The disk is not answering')
        const file = shelf.get(offerId)
        if (!file) throw new Error(`Nothing is kept as ${offerId}`)
        return { files: [file] }
      },
    })
    archiveUrl = await archive.listen()
    provider = await createHoldingProvider({ baseUrl: archiveUrl, secret })
    invalidateProviders()
  }, 60_000)

  beforeEach(async () => {
    failing = false
    resolved.length = 0
    fetched.length = 0
    listing = []
    // Isolate each test's playback session so autoplay from earlier tests cannot prefetch later tracks.
    member = await signIn({ canAcquire: false, settings: { libraryIncludesServerMusic: true } })
  })
  afterEach(async () => {
    for (const device of devices.splice(0)) {
      device.client.dispose()
      device.socket.disconnect()
    }
    await sessionsModule.stop!()
  })
  afterAll(async () => {
    await acquisitionModule.stop!()
    await stopJobs()
    await archive.close()
    await app.close()
    await rm(rootDir, { recursive: true, force: true })
    await rm(fixtures, { recursive: true, force: true })
  })

  async function device(user: User): Promise<Device> {
    const token = user.headers.authorization.slice('Bearer '.length)
    const socket: SquirmySocket = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, auth: { token } })
    const events: ServerEvent[] = []
    socket.on('event', (event) => events.push(event))
    const changes: EntityChange[] = []
    socket.on('changes', ({ changes: received }) => changes.push(...received))
    const engine = new FakeEngine()
    const client = new SessionClient({
      transport: createSocketTransport(socket),
      device: { id: `device-${newId()}`, name: 'Test device', kind: 'web' },
      player: {
        engine,
        resolvePlayback: async (entry: QueueEntry) => body(await app.inject({ url: `/api/v1/tracks/${entry.trackId}/playback`, headers: user.headers }), PlaybackDescriptor),
        baseUrl: url,
        normalization: 'off',
      },
      reportIntervalMs: 3_600_000,
    })
    client.start()
    const created = { client, engine, socket, events, changes }
    devices.push(created)
    await eventually(() => expect(client.getSnapshot().connection).toBe('online'), 5000)
    return created
  }

  const play = (target: Device, trackId: string, albumId: string) => target.client.dispatch({
    type: 'playTracks', tracks: [{ trackId, albumId, durationMs: 0 }], seed: 1,
  })
  const serverCurrent = async (user: User = member) => (await getSnapshot(user.id)).state.current
  const summaryOf = async (id: string, user: User = member) => body(await app.inject({ url: `/api/v1/tracks/${id}`, headers: user.headers }), TrackSummary)
  const jobsFor = (recordingId: string) => db.select().from(acquisitionJobs).where(sql`${acquisitionJobs.recordingIds} @> array[${recordingId}]::uuid[]`).orderBy(acquisitionJobs.id)
  const settle = async (recordingId: string) => {
    await eventually(async () => {
      const found = await jobsFor(recordingId)
      expect(found.length > 0 && found.every((job) => job.completedAt !== null)).toBe(true)
    })
    await drainJobs()
  }
  const holdingOf = async (fileId: string) => (await db.select().from(acquisitionHoldings).where(eq(acquisitionHoldings.fileId, fileId)))[0]!
  const missesOf = (recordingId: string) => db.select().from(acquisitionMisses).where(eq(acquisitionMisses.entityId, recordingId))
  const cachedOf = (recordingId: string) => db.select().from(mediaFiles).where(and(eq(mediaFiles.recordingId, recordingId), eq(mediaFiles.cached, true), isNull(mediaFiles.missingSince)))

  /**
   * An album of one track that only the provider has a file of. `tagged` is what the file's
   * own tags call the track, and `fileSeconds` how long the file really is, when they differ
   * from what the catalog and the listing say.
   */
  async function held(title: string, options: { tagged?: string; seconds?: number; fileSeconds?: number } = {}) {
    const seconds = options.seconds ?? 3
    const album = await createAlbum({ title: `${title} LP`, tracks: [{ title, durationMs: seconds * 1000 }] })
    const recordingId = album.tracks[0]!.recordingId
    const itemId = `item-${newId()}`
    const file = await makeTone(fixtures, {
      path: `${itemId}.flac`, durationSec: options.fileSeconds ?? seconds, frequency: 300 + shelf.size * 7.3,
      tags: { title: options.tagged ?? title, artist: album.artist.name, album_artist: album.artist.name, album: album.title, track: 1 },
    })
    shelf.set(itemId, { path: file, name: `${album.artist.name} - ${album.title}/01 ${title}.flac` })
    const fileId = await createHolding({ provider, recordingId, albumId: album.albumId, durationMs: seconds * 1000, itemId })
    return { albumId: album.albumId, recordingId, itemId, fileId }
  }

  it('plays for a member who may not fetch, through preparing to ready, and again after the cache lets the file go', async () => {
    const track = await held('Kept Elsewhere')
    expect((await summaryOf(track.recordingId)).availability).toBe('remote')
    expect((await albumAvailability([track.albumId])).get(track.albumId)).toEqual({ availability: 'full', trackCount: 1, ownedTrackCount: 1 })
    expect(body(await app.inject({ url: `/api/v1/albums/${track.albumId}`, headers: member.headers }), AlbumDetail)).toMatchObject({ availability: 'full', library: 'collection' })
    expect((await listLibraryTracks(member.id, { limit: 200, sort: 'recent' })).items.map((item) => item.id)).toContain(track.recordingId)

    const phone = await device(member)
    play(phone, track.recordingId, track.albumId)
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: track.recordingId, state: 'preparing' }), 5000)
    await eventually(async () => {
      const current = await serverCurrent()
      expect(current).toMatchObject({ trackId: track.recordingId, state: 'ready' })
      expect(phone.client.getSnapshot().session.current).toMatchObject({ id: current!.id, trackId: track.recordingId, state: 'ready' })
      expect(phone.engine.loaded?.entryId).toBe(current!.id)
      expect(phone.engine.getStatus().state).toBe('playing')
    })
    await settle(track.recordingId)

    const firstJobs = await jobsFor(track.recordingId)
    expect(firstJobs).toHaveLength(1)
    expect(firstJobs[0]).toMatchObject({
      status: 'completed', error: null, providerId: provider.id, requestedBy: member.id, recordingId: track.recordingId, albumId: track.albumId,
      holdingFileId: track.fileId, tier: null, offer: { offerId: track.itemId },
    })
    // The stored offer went straight to `/acquire`: nobody was asked what they have.
    expect(fetched).toEqual([track.itemId])
    expect(resolved).toEqual([])

    const cached = await cachedOf(track.recordingId)
    expect(cached).toHaveLength(1)
    expect(cached[0]).toMatchObject({ source: `provider:${provider.id}`, albumId: track.albumId, collected: false, remote: false })
    // The holding is still its own row: the delivered file did not take it over.
    expect((await db.select().from(mediaFiles).where(eq(mediaFiles.id, track.fileId)))[0]).toMatchObject({ remote: true, collected: true, recordingId: track.recordingId })
    expect((await summaryOf(track.recordingId)).availability).toBe('server')

    // Eviction takes the file. The track is still in the collection and plays again.
    expect(await deleteCachedFile(cached[0]!.id)).not.toBeNull()
    expect((await summaryOf(track.recordingId)).availability).toBe('remote')
    expect((await listLibraryTracks(member.id, { limit: 200, sort: 'recent' })).items.map((item) => item.id)).toContain(track.recordingId)
    expect((await db.select().from(mediaFiles).where(eq(mediaFiles.id, track.fileId)))).toHaveLength(1)

    const previousEntryId = (await serverCurrent())!.id
    play(phone, track.recordingId, track.albumId)
    await eventually(async () => expect((await jobsFor(track.recordingId)).map((row) => row.status)).toEqual(['completed', 'completed']))
    await settle(track.recordingId)
    await eventually(async () => {
      const current = await serverCurrent()
      expect(current).toMatchObject({ trackId: track.recordingId, state: 'ready' })
      expect(current!.id).not.toBe(previousEntryId)
      expect(phone.client.getSnapshot().session.current).toMatchObject({ id: current!.id, trackId: track.recordingId, state: 'ready' })
      expect(phone.engine.loaded?.entryId).toBe(current!.id)
      expect(phone.engine.getStatus().state).toBe('playing')
    })
    expect((await jobsFor(track.recordingId)).map((row) => row.status)).toEqual(['completed', 'completed'])
    expect(await cachedOf(track.recordingId)).toHaveLength(1)
    expect((await summaryOf(track.recordingId)).availability).toBe('server')
  })

  it('lets a member who may not fetch ask for a holding, and still refuses them anything else', async () => {
    const track = await held('Asked For')
    const other = await createAlbum({ title: 'Not Held', tracks: [{ title: 'Somewhere Else', durationMs: 3000 }] })
    const refused = await app.inject({ method: 'POST', url: `/api/v1/tracks/${other.tracks[0]!.recordingId}/acquire`, headers: member.headers })
    expect(errorCode(refused, 403)).toBe('acquire_not_allowed')
    expect((await summaryOf(other.tracks[0]!.recordingId)).availability).toBe('none')

    const asked = body(await app.inject({ method: 'POST', url: `/api/v1/albums/${track.albumId}/acquire`, headers: member.headers }), AcquireResponse, 202)
    expect(asked.items).toHaveLength(1)
    expect(asked.items[0]).toMatchObject({ trackId: track.recordingId })
    await settle(track.recordingId)
    expect((await jobsFor(track.recordingId)).map((row) => row.status)).toEqual(['completed'])
    expect((await summaryOf(track.recordingId)).availability).toBe('server')
  })

  it('is on demand like any other track once the option is off', async () => {
    const track = await held('Option Off')
    await db.update(acquisitionProviders).set({ includeInCollection: false }).where(eq(acquisitionProviders.id, provider.id))
    invalidateProviders()
    try {
      // A `must_resolve` provider with no offer for it: nobody can have it fetched.
      expect((await trackAvailability([track.recordingId])).get(track.recordingId)).not.toBe('remote')
      expect((await albumAvailability([track.albumId])).get(track.albumId)).toMatchObject({ ownedTrackCount: 0 })
      const refused = await app.inject({ method: 'POST', url: `/api/v1/tracks/${track.recordingId}/acquire`, headers: member.headers })
      expect(errorCode(refused, 403)).toBe('acquire_not_allowed')
    } finally {
      await db.update(acquisitionProviders).set({ includeInCollection: true }).where(eq(acquisitionProviders.id, provider.id))
      invalidateProviders()
    }
    expect((await trackAvailability([track.recordingId])).get(track.recordingId)).toBe('remote')
  })

  it('records no miss when a fetch fails, leaves the holding alone for a while, then covers it again', async () => {
    const track = await held('Flaky Disk')
    failing = true
    const phone = await device(member)
    play(phone, track.recordingId, track.albumId)
    await eventually(() => expect(phone.events).toContainEqual({ type: 'playback.failed', trackId: track.recordingId, failure: 'unavailable' }))
    await settle(track.recordingId)

    const failedJobs = await jobsFor(track.recordingId)
    expect(failedJobs).toHaveLength(1)
    expect(failedJobs[0]).toMatchObject({ status: 'failed', holdingFileId: track.fileId })
    // Let any background lookup from the availability change finish before checking for misses.
    await flushResolves()
    await drainJobs()
    expect(await missesOf(track.recordingId)).toEqual([])
    const after = await holdingOf(track.fileId)
    expect(after.retryAfter!.getTime()).toBeGreaterThan(Date.now() + 5 * 60_000)
    // Nothing says what it listed changed: the version stays, so the next listing leaves the wait alone.
    expect(after.version).toBe('1')
    // Still in the collection, but nothing plays it until the wait is over.
    expect((await summaryOf(track.recordingId)).availability).toBe('none')
    expect((await listLibraryTracks(member.id, { limit: 200, sort: 'recent' })).items.map((item) => item.id)).toContain(track.recordingId)

    // When the wait is over, every client is told the track plays again.
    const [queued] = await db.execute<{ startAfter: Date }>(sql`
      select start_after as "startAfter" from pgboss.job where name = 'acquisition.holding-retry' and data->>'fileId' = ${track.fileId}`)
    expect(new Date(queued!.startAfter).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000)
    await announceHoldingRetry({ fileId: track.fileId })
    const announced = () => phone.changes.flatMap((change) => change.kind === 'availability' ? change.tracks.filter((one) => one.id === track.recordingId).map((one) => one.availability) : [])
    await new Promise((resolve) => setTimeout(resolve, 200))
    // Not while it waits.
    expect(announced().at(-1)).not.toBe('remote')
    await db.update(acquisitionHoldings).set({ retryAfter: new Date(Date.now() - 1000) }).where(eq(acquisitionHoldings.fileId, track.fileId))
    expect((await summaryOf(track.recordingId)).availability).toBe('remote')
    await announceHoldingRetry({ fileId: track.fileId })
    await eventually(() => expect(announced().at(-1)).toBe('remote'), 5000)
    failing = false
    const failedEntryId = (await serverCurrent())?.id
    play(phone, track.recordingId, track.albumId)
    await eventually(async () => expect((await jobsFor(track.recordingId)).map((row) => row.status)).toEqual(['failed', 'completed']))
    await settle(track.recordingId)
    await eventually(async () => {
      const current = await serverCurrent()
      expect(current).toMatchObject({ trackId: track.recordingId, state: 'ready' })
      expect(current!.id).not.toBe(failedEntryId)
      expect(phone.client.getSnapshot().session.current).toMatchObject({ id: current!.id, trackId: track.recordingId, state: 'ready' })
      expect(phone.engine.loaded?.entryId).toBe(current!.id)
      expect(phone.engine.getStatus().state).toBe('playing')
    })
    expect((await jobsFor(track.recordingId)).map((row) => row.status)).toEqual(['failed', 'completed'])
    expect(await cachedOf(track.recordingId)).toHaveLength(1)
    expect((await summaryOf(track.recordingId)).availability).toBe('server')
  })

  it('pauses playback when the provider cannot be reached, without a miss or a wait on the holding', async () => {
    const track = await held('Unplugged')
    await db.update(acquisitionProviders).set({ baseUrl: 'http://127.0.0.1:9' }).where(eq(acquisitionProviders.id, provider.id))
    invalidateProviders()
    try {
      const phone = await device(member)
      play(phone, track.recordingId, track.albumId)
      await eventually(() => expect(phone.client.getSnapshot()).toMatchObject({ session: { playing: false }, outage: { kind: 'outage', reason: OUTAGE_REASON } }))
      await settle(track.recordingId)
      const outageJobs = await jobsFor(track.recordingId)
      expect(outageJobs).toHaveLength(1)
      expect(outageJobs[0]).toMatchObject({ status: 'failed', holdingFileId: track.fileId })
      expect(await missesOf(track.recordingId)).toEqual([])
      expect(await holdingOf(track.fileId)).toMatchObject({ retryAfter: null, version: '1' })
      expect((await trackAvailability([track.recordingId])).get(track.recordingId)).toBe('remote')
    } finally {
      await db.update(acquisitionProviders).set({ baseUrl: archiveUrl, failingSince: null, failingRecordings: [], lastError: null }).where(eq(acquisitionProviders.id, provider.id))
      invalidateProviders()
    }
  })

  it('accepts the file its provider delivers although its tags spell the title another way', async () => {
    const track = await held('Proper Title', { tagged: 'proper title - take 2 (from the vault)' })
    const asked = await app.inject({ method: 'POST', url: `/api/v1/tracks/${track.recordingId}/acquire`, headers: member.headers })
    expect(asked.statusCode, asked.body).toBe(202)
    await settle(track.recordingId)

    const doneJobs = await jobsFor(track.recordingId)
    expect(doneJobs).toHaveLength(1)
    expect(doneJobs[0]).toMatchObject({ status: 'completed', error: null })
    const cached = await cachedOf(track.recordingId)
    expect(cached).toHaveLength(1)
    // On the holding's recording and album, by the request, not by its own tags.
    expect(cached[0]).toMatchObject({ albumId: track.albumId, matchStatus: 'matched', matchSource: 'request' })
    expect(await resolveOne('recordings', cached[0]!.recordingId!)).toBe(track.recordingId)
    expect((await summaryOf(track.recordingId)).title).toBe('Proper Title')
  })

  it('fails a delivery of another length under another title, without a miss, and waits while the listing still says the same', async () => {
    const track = await held('Listed Short', { tagged: 'Something Else Entirely', fileSeconds: 12 })
    const [file] = await db.update(mediaFiles).set({ matchStatus: 'matched', matchConfidence: 1 }).where(eq(mediaFiles.id, track.fileId)).returning()
    // The provider still lists the item as it did, at the same version.
    listing = [{
      id: track.itemId, version: '1', offerId: track.itemId, path: file!.relPath, bytes: file!.size, durationMs: file!.durationMs!, format: 'flac', lossless: true,
      tags: { title: 'Listed Short' },
    }]
    const asked = await app.inject({ method: 'POST', url: `/api/v1/tracks/${track.recordingId}/acquire`, headers: member.headers })
    expect(asked.statusCode, asked.body).toBe(202)
    await settle(track.recordingId)

    const mismatchJobs = await jobsFor(track.recordingId)
    expect(mismatchJobs).toHaveLength(1)
    expect(mismatchJobs[0]).toMatchObject({ status: 'failed', error: 'The delivered files are not what was asked for' })
    expect(await missesOf(track.recordingId)).toEqual([])
    await drainJobs()
    // The sync the failure queued read the listing and changed nothing: the wait holds, and the match stays.
    const holding = await holdingOf(track.fileId)
    expect(holding).toMatchObject({ version: '1' })
    expect(holding.retryAfter!.getTime()).toBeGreaterThan(Date.now() + 5 * 60_000)
    expect((await db.select().from(mediaFiles).where(eq(mediaFiles.id, track.fileId)))[0]).toMatchObject({ matchStatus: 'matched' })
    expect((await summaryOf(track.recordingId)).availability).toBe('none')
    // What came is not kept as cache under another name.
    expect(await cachedOf(track.recordingId)).toEqual([])
    expect((await db.select().from(mediaFiles).where(eq(mediaFiles.id, track.fileId)))).toHaveLength(1)
  })
})
