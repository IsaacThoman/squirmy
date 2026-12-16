import { mkdtemp, realpath, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createColdStorage, type ColdStorageProvider } from '@squirmy/adapter-cold-storage'
import { FakeEngine, SessionClient } from '@squirmy/client-core'
import { createSocketTransport, type SquirmySocket } from '@squirmy/client-core/socket'
import { AcquisitionProvider, AcquisitionProviderList, AlbumDetail, PlaybackDescriptor, TrackSummary, type QueueEntry, type ServerEvent } from '@squirmy/contracts'
import { createProviderServer, type ProviderServer } from '@squirmy/provider-kit'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionHoldings, acquisitionJobs, albums, libraryRoots, mediaFiles } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { startRealtime } from '../../realtime/index.js'
import { body, completedSearch, errorCode, signIn } from '../../test/api.js'
import { makeAlbum } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { listLibraryAlbums, listLibraryTracks } from '../catalog/library.js'
import { importsModule } from '../imports/index.js'
import { libraryModule } from '../library/index.js'
import { insertRoot } from '../library/roots.js'
import { matchingModule } from '../matching/index.js'
import { sessionsModule } from '../sessions/index.js'
import { deleteCachedFile } from './evict.js'
import { acquisitionModule } from './index.js'
import { configureAcquisition } from './jobs.js'
import { updateAcquisitionPolicy } from './policy.js'

/**
 * A provider's holdings as part of the collection, end to end: the real folder adapter in
 * this process over a folder of generated tones, the admin API turning the option on, the
 * real sync, ingest, session and import code, and a member who may not have music fetched.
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

describe('a folder provider as part of the collection', () => {
  useTestDatabase()
  const secret = 'holdings-flow-secret'
  let app: FastifyInstance
  let url = ''
  let cold: ColdStorageProvider
  let coldUrl = ''
  let plain: ProviderServer
  let cacheDir = ''
  let archive = ''
  let admin: User
  /** A member who may not have music fetched, with the collection in their library. */
  let member: User
  let providerId = ''
  const devices: Device[] = []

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

    cacheDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-holdings-cache-')))
    archive = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-holdings-archive-')))
    const root = await insertRoot({ name: 'Cache', path: cacheDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: root.id })
    await updateAcquisitionPolicy({ deliveryBaseUrl: url })

    await makeAlbum(archive, { artist: 'Lune Park', album: 'Low Tide', year: 2019, cover: true, tracks: [{ title: 'Foam', durationSec: 3 }, { title: 'Kelp', durationSec: 3 }, { title: 'Brine', durationSec: 3 }] })
    await makeAlbum(archive, { artist: 'Lune Park', album: 'High Water', year: 2021, tracks: [{ title: 'Spring Tide', durationSec: 3 }, { title: 'Neap', durationSec: 3 }] })
    cold = createColdStorage({ folder: archive, secret, name: 'Archive', log: () => {} })
    await cold.index.scan()
    coldUrl = await cold.listen()
    // A provider that lists nothing it holds: the option cannot be turned on for it.
    plain = createProviderServer({
      secret, onError: () => {},
      capabilities: { name: 'Plain', coverage: 'must_resolve', kinds: ['recording'], formats: ['flac'], maxConcurrent: 1 },
      resolve: () => [],
      fetch: () => {
        throw new Error('Nothing here')
      },
    })

    admin = await signIn({ role: 'admin' })
    member = await signIn({ canAcquire: false, settings: { libraryIncludesServerMusic: true } })
  }, 120_000)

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
    await cold.close()
    await plain.close()
    await app.close()
    await rm(cacheDir, { recursive: true, force: true })
    await rm(archive, { recursive: true, force: true })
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

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', route: string, payload?: object) =>
    app.inject({ method, url: `/api/v1/admin/acquisition${route}`, headers: admin.headers, ...(payload ? { payload } : {}) })
  const shown = async () => body(await call('GET', '/providers'), AcquisitionProviderList).items.find((item) => item.id === providerId)!
  const synced = async (items: number) => {
    await eventually(async () => expect((await shown()).collection).toMatchObject({ state: 'synced', items, error: null }))
    await drainJobs({ timeoutMs: 60_000 })
  }
  const memberAlbums = async () => (await listLibraryAlbums(member.id, { limit: 200, sort: 'title' })).items.map((album) => album.title)
  const memberTracks = async () => (await listLibraryTracks(member.id, { limit: 200, sort: 'title' })).items
  const summaryOf = async (id: string) => body(await app.inject({ url: `/api/v1/tracks/${id}`, headers: member.headers }), TrackSummary)
  const jobsFor = (recordingId: string) => db.select().from(acquisitionJobs).where(sql`${acquisitionJobs.recordingIds} @> array[${recordingId}]::uuid[]`).orderBy(acquisitionJobs.id)
  const settle = async (recordingId: string, count: number) => {
    await eventually(async () => {
      const found = await jobsFor(recordingId)
      expect(found.length === count && found.every((job) => job.completedAt !== null)).toBe(true)
    })
    await drainJobs({ timeoutMs: 60_000 })
  }
  const cachedOf = (recordingId: string) => db.select().from(mediaFiles).where(and(eq(mediaFiles.recordingId, recordingId), eq(mediaFiles.cached, true), isNull(mediaFiles.missingSince)))
  const holdings = () => db.select({ relPath: mediaFiles.relPath }).from(mediaFiles).where(eq(mediaFiles.remote, true)).orderBy(mediaFiles.relPath)

  it('only turns the option on for a provider that lists what it holds', async () => {
    const other = body(await call('POST', '/providers', { name: 'Plain', baseUrl: await plain.listen(), secret }), AcquisitionProvider, 201)
    expect(other.collection).toEqual({ supported: false, enabled: false, state: 'off', items: 0, lastSyncedAt: null, error: null })
    expect(errorCode(await call('PATCH', `/providers/${other.id}`, { includeInCollection: true }), 409)).toBe('provider_has_no_holdings')
    expect(errorCode(await call('POST', `/providers/${other.id}/sync-holdings`), 409)).toBe('provider_not_in_collection')
    expect((await call('DELETE', `/providers/${other.id}`)).statusCode).toBe(200)
  })

  it('puts what the folder holds in the collection once the option is on, with nothing downloaded', async () => {
    const created = body(await call('POST', '/providers', { name: 'Archive', baseUrl: coldUrl, secret }), AcquisitionProvider, 201)
    providerId = created.id
    expect(created.collection).toMatchObject({ supported: true, enabled: false, state: 'off', items: 0 })
    // Off: as before, nothing of it is in anyone's library.
    expect(await memberAlbums()).toEqual([])

    const on = body(await call('PATCH', `/providers/${providerId}`, { includeInCollection: true }), AcquisitionProvider)
    expect(on.collection).toMatchObject({ supported: true, enabled: true, state: 'syncing' })
    await synced(5)
    expect((await shown()).collection.lastSyncedAt).not.toBeNull()

    expect(await memberAlbums()).toEqual(['High Water', 'Low Tide'])
    const tracks = await memberTracks()
    expect(tracks.map((track) => track.title)).toEqual(['Brine', 'Foam', 'Kelp', 'Neap', 'Spring Tide'])
    // Nobody's "can acquire" is needed: none of them is gray.
    expect(tracks.map((track) => track.availability)).toEqual(['remote', 'remote', 'remote', 'remote', 'remote'])
    const [lowTide] = await db.select().from(albums).where(eq(albums.title, 'Low Tide'))
    expect(body(await app.inject({ url: `/api/v1/albums/${lowTide!.id}`, headers: member.headers }), AlbumDetail)).toMatchObject({ availability: 'full', library: 'collection', year: 2019 })
    // Its cover came from the provider: there is no file here to read one from.
    await eventually(async () => expect((await db.select().from(albums).where(eq(albums.id, lowTide!.id)))[0]!.artworkAssetId).not.toBeNull())
    const found = await completedSearch(() => app.inject({ url: '/api/v1/search?q=Spring%20Tide', headers: member.headers }))
    expect(found.library.tracks.map((track) => track.title)).toContain('Spring Tide')

    // No audio arrived: the cache folder is empty and no job ran.
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.remote, false))).toEqual([])
    expect(await db.select().from(acquisitionJobs)).toEqual([])
    // The stand-in root is not a folder anyone manages.
    const roots = await app.inject({ url: '/api/v1/admin/library/roots', headers: admin.headers })
    expect((roots.json() as { items: { name: string }[] }).items.map((root) => root.name)).toEqual(['Cache'])
  })

  it('plays a held track for a member who may not fetch, evicts it, and plays it again', async () => {
    const foam = (await memberTracks()).find((track) => track.title === 'Foam')!
    const phone = await device(member)
    // Autoplay would suggest the other held tracks, which the session then fetches ahead of time too.
    phone.client.dispatch({ type: 'setAutoplay', value: false })
    const play = () => phone.client.dispatch({ type: 'playTracks', tracks: [{ trackId: foam.id, albumId: foam.album!.id, durationMs: 0 }], seed: 1 })
    play()
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: foam.id, state: 'preparing' }), 5000)
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: foam.id, state: 'ready' }))
    await eventually(() => expect(phone.engine.getStatus().state).toBe('playing'), 5000)
    await settle(foam.id, 1)
    expect((await jobsFor(foam.id))[0]).toMatchObject({ status: 'completed', error: null, providerId, requestedBy: member.id })
    const cached = await cachedOf(foam.id)
    expect(cached).toHaveLength(1)
    expect((await summaryOf(foam.id)).availability).toBe('server')
    expect((await shown()).collection.items).toBe(5)

    // The cache lets the file go. The track is still in the collection, on demand.
    expect(await deleteCachedFile(cached[0]!.id)).not.toBeNull()
    expect(await cachedOf(foam.id)).toEqual([])
    expect(await memberAlbums()).toEqual(['High Water', 'Low Tide'])
    expect((await memberTracks()).find((track) => track.id === foam.id)!.availability).toBe('remote')

    play()
    await eventually(async () => expect(await jobsFor(foam.id)).toHaveLength(2))
    await eventually(() => expect(phone.client.getSnapshot().session.current).toMatchObject({ trackId: foam.id, state: 'ready' }))
    await settle(foam.id, 2)
    expect((await jobsFor(foam.id)).map((job) => job.status)).toEqual(['completed', 'completed'])
    expect(await cachedOf(foam.id)).toHaveLength(1)
  })

  it('follows the folder: what is removed there leaves the collection at the next sync', async () => {
    const before = await memberTracks()
    const foam = before.find((track) => track.title === 'Foam')!
    await rm(path.join(archive, 'Lune Park', 'High Water'), { recursive: true })
    await rm(path.join(archive, 'Lune Park', 'Low Tide', '01 Foam.flac'))
    await cold.index.scan()

    const asked = body(await call('POST', `/providers/${providerId}/sync-holdings`), AcquisitionProvider)
    expect(asked.collection.state).toBe('syncing')
    await synced(2)

    expect(await memberAlbums()).toEqual(['Low Tide'])
    expect((await memberTracks()).map((track) => track.title)).toEqual(['Brine', 'Kelp'])
    expect((await holdings()).map((row) => row.relPath)).toEqual(['Lune Park/Low Tide/02 Kelp.flac', 'Lune Park/Low Tide/03 Brine.flac'])
    expect(await db.select().from(albums).where(eq(albums.title, 'High Water'))).toEqual([])
    // The copy that was fetched earlier is cache like any other: it is in no library.
    expect(await cachedOf(foam.id)).toHaveLength(1)
    expect((await memberTracks()).some((track) => track.id === foam.id)).toBe(false)
  })

  it('takes everything out again when the option is turned off, and with the provider when it is deleted', async () => {
    const off = body(await call('PATCH', `/providers/${providerId}`, { includeInCollection: false }), AcquisitionProvider)
    expect(off.collection.enabled).toBe(false)
    await eventually(async () => expect((await shown()).collection).toEqual({ supported: true, enabled: false, state: 'off', items: 0, lastSyncedAt: null, error: null }))
    await drainJobs({ timeoutMs: 60_000 })
    expect(await holdings()).toEqual([])
    expect(await db.select().from(acquisitionHoldings)).toEqual([])
    expect(await db.select().from(libraryRoots).where(eq(libraryRoots.kind, 'provider'))).toEqual([])
    expect(await memberAlbums()).toEqual([])
    // What was fetched from it stays as cache, in no library.
    expect(await db.select({ source: mediaFiles.source }).from(mediaFiles)).toEqual([{ source: `provider:${providerId}` }])

    body(await call('PATCH', `/providers/${providerId}`, { includeInCollection: true }), AcquisitionProvider)
    await synced(2)
    expect(await memberAlbums()).toEqual(['Low Tide'])

    expect((await call('DELETE', `/providers/${providerId}`)).statusCode).toBe(200)
    expect(await holdings()).toEqual([])
    expect(await db.select().from(libraryRoots).where(eq(libraryRoots.kind, 'provider'))).toEqual([])
    expect(await memberAlbums()).toEqual([])
  })
})
