import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMockProvider, type MockProvider } from '@squirmy/adapter-mock'
import { AlbumDetail, CachePinsResponse, Ok, PlaylistSummary, queryKeys } from '@squirmy/contracts'
import { and, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance, InjectOptions } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, acquisitionProviders, albums, cachePins, likes } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { updateServerSettings } from '../../lib/settings.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { invalidateAcquisitionPolicy, updateAcquisitionPolicy } from '../acquisition/policy.js'
import { createProvider, invalidateProviders } from '../acquisition/providers.js'
import { albumDetailRun } from '../enrichment/detail.js'
import { insertRoot } from '../library/roots.js'
import { mergeAlbum, mergeRecording } from '../matching/merge.js'
import { cleanupStubs } from '../search/cleanup.js'
import { userdataModule } from './index.js'
import { fetchSaved } from './library.js'

vi.mock('../../realtime/index.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../realtime/index.js')>(),
  invalidate: vi.fn(async () => {}),
  publishChanges: vi.fn(async () => {}),
}))
vi.mock('../enrichment/detail.js', () => ({
  ensureAlbumDetail: vi.fn(async () => {}),
  ensureArtistDetail: vi.fn(async () => {}),
  ensureLyrics: vi.fn(async () => true),
  warmAlbums: vi.fn(async () => {}),
  albumDetailRun: vi.fn(async () => {}),
}))
const invalidated = vi.mocked(invalidate)
const changed = vi.mocked(publishChanges)

/** `PUT/DELETE /me/likes/:type/:id` (the heart): saves, removals, merges, and fetching what a save lacks. */
describe('library saves', () => {
  useTestDatabase()
  let app: FastifyInstance
  let mira: Awaited<ReturnType<typeof signIn>>
  let fan: Awaited<ReturnType<typeof signIn>>
  let mock: MockProvider
  let mockUrl = ''
  let rootDir = ''

  const call = (who: { headers: Record<string, string> }, options: InjectOptions) =>
    app.inject({ ...options, url: `/api/v1${options.url as string}`, headers: who.headers })
  const saved = (userId: string) => db.select().from(likes).where(eq(likes.userId, userId))

  beforeAll(async () => {
    app = await buildApp()
    mira = await signIn({ username: 'mira' })
    fan = await signIn({ username: 'fan', canAcquire: true })
    // Only this module's job runs, so the fetches it asks for stay queued for inspection.
    await userdataModule.jobs!(jobs)
    await startJobs({ work: true })
    mock = createMockProvider({ secret: 'library-secret', onError: () => {} })
    mockUrl = await mock.listen()
    rootDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-library-saves-')))
    const root = await insertRoot({ name: 'Fetched', path: rootDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: root.id })
  })
  beforeEach(async () => {
    invalidated.mockClear()
    changed.mockClear()
    await db.delete(acquisitionProviders)
    invalidateProviders()
    await updateAcquisitionPolicy({ keepSavedMusic: true, cachePinsEnabled: false })
    invalidateAcquisitionPolicy()
  })
  afterAll(async () => {
    invalidateAcquisitionPolicy()
    await stopJobs()
    await mock.close()
    await app.close()
    await rm(rootDir, { recursive: true, force: true })
  })

  it('saves and removes idempotently, and refuses unknown ids', async () => {
    const album = await createAlbum()
    const [track] = album.tracks
    for (let round = 0; round < 2; round++) {
      body(await call(mira, { method: 'PUT', url: `/me/likes/album/${album.albumId}` }), Ok)
      body(await call(mira, { method: 'PUT', url: `/me/likes/track/${track!.recordingId}` }), Ok)
    }
    expect((await saved(mira.id)).map((row) => row.entityType).sort()).toEqual(['album', 'recording'])
    // The user's devices refetch the likes lists, the library's lists and Home, and patch the
    // rest in place: the album page and the album's songs wherever they show. No search runs again.
    const keys = invalidated.mock.calls.flatMap(([target, list]) => (expect(target).toEqual({ user: mira.id }), list))
    expect(new Set(keys.map((key) => JSON.stringify(key)))).toEqual(new Set([queryKeys.likes(), queryKeys.library(), queryKeys.home()].map((key) => JSON.stringify(key))))
    const changes = changed.mock.calls.flatMap(([target, list]) => (expect(target).toEqual({ user: mira.id }), list))
    expect(changes).toContainEqual({ kind: 'patch', entity: 'album', id: album.albumId, fields: { liked: true, library: 'saved' } })
    // Saving an album does not bring its artist into the library: only the artist's heart does.
    expect(changes.filter((change) => change.kind === 'patch' && change.entity === 'artist')).toEqual([])
    expect(changes).toContainEqual({ kind: 'patch', entity: 'track', id: track!.recordingId, fields: { liked: true, inLibrary: true } })
    changed.mockClear()

    for (let round = 0; round < 2; round++) {
      body(await call(mira, { method: 'DELETE', url: `/me/likes/album/${album.albumId}` }), Ok)
      body(await call(mira, { method: 'DELETE', url: `/me/likes/track/${track!.recordingId}` }), Ok)
    }
    expect(await saved(mira.id)).toEqual([])
    expect(changed.mock.calls.at(-1)![1]).toEqual([{ kind: 'patch', entity: 'track', id: track!.recordingId, fields: { liked: false, inLibrary: false } }])
    expect(changed.mock.calls.flatMap(([, list]) => list)).toContainEqual({ kind: 'patch', entity: 'album', id: album.albumId, fields: { liked: false, library: null } })

    const missing = '01900000-0000-7000-8000-000000000000'
    expect(errorCode(await call(mira, { method: 'PUT', url: `/me/likes/album/${missing}` }), 404)).toBe('album_not_found')
    expect(errorCode(await call(mira, { method: 'PUT', url: `/me/likes/track/${missing}` }), 404)).toBe('track_not_found')
    expect(errorCode(await call(mira, { method: 'PUT', url: `/me/likes/playlist/${album.artist.id}` }), 400)).toBe('invalid_request')
    body(await call(mira, { method: 'DELETE', url: `/me/likes/album/${missing}` }), Ok)
    expect(errorCode(await app.inject({ method: 'PUT', url: `/api/v1/me/likes/album/${album.albumId}` }), 401)).toBe('unauthorized')
  })

  it('follows merges: saves of a merged id land on the survivor and merges repoint saves', async () => {
    const [loser, winner, other] = [await createAlbum(), await createAlbum(), await createAlbum()]
    await mergeAlbum(loser.albumId, winner.albumId)
    body(await call(mira, { method: 'PUT', url: `/me/likes/album/${loser.albumId}` }), Ok)
    expect((await saved(mira.id)).map((row) => row.entityId)).toEqual([winner.albumId])
    expect(body(await call(mira, { url: `/albums/${loser.albumId}` }), AlbumDetail).library).toBe('saved')
    body(await call(mira, { method: 'DELETE', url: `/me/likes/album/${loser.albumId}` }), Ok)
    expect(await saved(mira.id)).toEqual([])

    // A merge moves saves; where the user saved both, the older save stays.
    const older = new Date('2026-01-01T00:00:00Z')
    await db.insert(likes).values([
      { userId: mira.id, entityType: 'album', entityId: other.albumId, createdAt: older },
      { userId: mira.id, entityType: 'album', entityId: winner.albumId },
      { userId: fan.id, entityType: 'album', entityId: other.albumId },
      { userId: mira.id, entityType: 'recording', entityId: other.tracks[0]!.recordingId },
    ])
    await mergeAlbum(other.albumId, winner.albumId)
    await mergeRecording(other.tracks[0]!.recordingId, winner.tracks[0]!.recordingId)
    const rows = await db.select().from(likes)
    expect(rows.filter((row) => row.entityType === 'album').map((row) => [row.userId, row.entityId, row.createdAt.getTime() === older.getTime() || row.userId === fan.id]))
      .toEqual(expect.arrayContaining([[mira.id, winner.albumId, true], [fan.id, winner.albumId, true]]))
    expect(rows.filter((row) => row.entityType === 'album')).toHaveLength(2)
    expect(rows.find((row) => row.entityType === 'recording')!.entityId).toBe(winner.tracks[0]!.recordingId)
    await db.delete(likes)
  })

  it('keeps saved search stubs through the stub cleanup', async () => {
    const [stub, unkept] = [await createAlbum({ title: 'Stub' }), await createAlbum({ title: 'Unkept' })]
    await db.update(albums).set({ detailLevel: 0, createdAt: new Date(Date.now() - 60 * 86_400_000) }).where(inArray(albums.id, [stub.albumId, unkept.albumId]))
    await db.insert(likes).values({ userId: mira.id, entityType: 'album', entityId: stub.albumId })
    await cleanupStubs()
    const left = await db.select({ id: albums.id }).from(albums).where(inArray(albums.id, [stub.albumId, unkept.albumId]))
    expect(left.map((row) => row.id)).toEqual([stub.albumId])
    await db.delete(likes)
  })

  it('asks the provider for what a requester saved, and never fails the save', async () => {
    const stub = await createAlbum({ title: 'Not here yet' })
    // Nothing is fetched without a provider, or for a member who may not fetch.
    body(await call(fan, { method: 'PUT', url: `/me/likes/album/${stub.albumId}` }), Ok)
    await createProvider({ name: 'Mock', baseUrl: mockUrl, secret: 'library-secret', enabled: true, priority: 0 })
    body(await call(mira, { method: 'PUT', url: `/me/likes/album/${stub.albumId}` }), Ok)
    await drainJobs()
    expect(await db.select().from(acquisitionJobs)).toEqual([])

    await db.delete(likes).where(eq(likes.userId, fan.id))
    body(await call(fan, { method: 'PUT', url: `/me/likes/album/${stub.albumId}` }), Ok)
    await drainJobs()
    expect(vi.mocked(albumDetailRun)).toHaveBeenCalledWith(stub.albumId)
    const fetches = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.requestedBy, fan.id))
    expect(fetches.flatMap((job) => job.recordingIds).sort()).toEqual(stub.tracks.map((track) => track.recordingId).sort())
    expect(fetches.every((job) => job.albumId === stub.albumId)).toBe(true)

    // A single track the same way; one already fetching is not asked for twice.
    const single = await createAlbum({ title: 'One song' })
    body(await call(fan, { method: 'PUT', url: `/me/likes/track/${single.tracks[1]!.recordingId}` }), Ok)
    await drainJobs()
    const [job] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.recordingId, single.tracks[1]!.recordingId))
    expect(job).toMatchObject({ requestedBy: fan.id, recordingIds: [single.tracks[1]!.recordingId] })

    // A provider gone by the time the fetch runs refuses it, but the save stands.
    const later = await createAlbum({ title: 'Later' })
    body(await call(fan, { method: 'PUT', url: `/me/likes/album/${later.albumId}` }), Ok)
    await db.delete(acquisitionProviders)
    invalidateProviders()
    await drainJobs()
    expect(await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.albumId, later.albumId))).toEqual([])
    expect(await db.select().from(likes).where(and(eq(likes.userId, fan.id), eq(likes.entityId, later.albumId)))).toHaveLength(1)
  })

  it('does not fetch on save when keepSavedMusic is off, while keeping the library save', async () => {
    await db.delete(acquisitionJobs)
    await createProvider({ name: 'Mock', baseUrl: mockUrl, secret: 'library-secret', enabled: true, priority: 0 })
    await updateAcquisitionPolicy({ keepSavedMusic: false })
    const album = await createAlbum({ title: 'On-Demand Save' })
    const track = album.tracks[0]!
    vi.mocked(albumDetailRun).mockClear()

    body(await call(fan, { method: 'PUT', url: `/me/likes/album/${album.albumId}` }), Ok)
    body(await call(fan, { method: 'PUT', url: `/me/likes/track/${track.recordingId}` }), Ok)
    await drainJobs()

    expect(await db.select().from(acquisitionJobs)).toEqual([])
    expect(vi.mocked(albumDetailRun)).not.toHaveBeenCalled()
    expect(body(await call(fan, { url: `/albums/${album.albumId}` }), AlbumDetail).library).toBe('saved')
    expect((await saved(fan.id)).map((row) => row.entityId)).toEqual(expect.arrayContaining([album.albumId, track.recordingId]))

    // A fetch-saved job already queued before the switch was turned off also fetches nothing.
    await fetchSaved({ userId: fan.id, type: 'album', id: album.albumId })
    await fetchSaved({ userId: fan.id, type: 'track', id: track.recordingId })
    expect(await db.select().from(acquisitionJobs)).toEqual([])
  })

  it('manages explicit cache pins behind cachePinsEnabled, follows merges, and fetches pinned items', async () => {
    const album = await createAlbum({ title: 'Pinned Album' })
    const duplicate = await createAlbum({ title: 'Merged Album' })
    const playlist = body(await call(fan, { method: 'POST', url: '/playlists', payload: { name: 'Keep Mix' } }), PlaylistSummary, 201)
    const smart = body(await call(fan, {
      method: 'POST', url: '/playlists', payload: { name: 'Smart Mix', rules: { source: 'library', match: 'all', conditions: [], sort: 'recentlyAdded', limit: 50 } },
    }), PlaylistSummary, 201)

    // Off by default: empty read, 404 on write.
    expect(body(await call(fan, { method: 'GET', url: '/me/cache-pins' }), CachePinsResponse)).toEqual({ albumIds: [], trackIds: [], playlistIds: [] })
    expect(errorCode(await call(fan, { method: 'PUT', url: `/me/cache-pins/album/${album.albumId}` }), 404)).toBe('cache_pins_disabled')

    // Enable cache pins and connect a provider.
    await updateAcquisitionPolicy({ keepSavedMusic: false, cachePinsEnabled: true })
    await createProvider({ name: 'Mock', baseUrl: mockUrl, secret: 'library-secret', enabled: true, priority: 0 })

    body(await call(fan, { method: 'PUT', url: `/me/cache-pins/album/${duplicate.albumId}` }), Ok)
    body(await call(fan, { method: 'PUT', url: `/me/cache-pins/track/${album.tracks[0]!.recordingId}` }), Ok)
    body(await call(fan, { method: 'PUT', url: `/me/cache-pins/playlist/${playlist.id}` }), Ok)
    expect(errorCode(await call(fan, { method: 'PUT', url: `/me/cache-pins/playlist/${smart.id}` }), 400)).toBe('smart_playlist_cannot_cache_pin')
    await drainJobs()

    // Pinning an album or track asks the provider for missing files for a requester.
    expect(await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.albumId, duplicate.albumId))).not.toEqual([])
    expect(await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.recordingId, album.tracks[0]!.recordingId))).not.toEqual([])

    // Merges repoint cache pins cleanly.
    await mergeAlbum(duplicate.albumId, album.albumId)
    expect(body(await call(fan, { method: 'GET', url: '/me/cache-pins' }), CachePinsResponse)).toEqual({
      albumIds: [album.albumId],
      trackIds: [album.tracks[0]!.recordingId],
      playlistIds: [playlist.id],
    })

    // Deleting a playlist cleans up its cache pin; unpinning removes album/track pins.
    body(await call(fan, { method: 'DELETE', url: `/playlists/${playlist.id}` }), Ok)
    expect(await db.select().from(cachePins).where(eq(cachePins.entityId, playlist.id))).toEqual([])
    body(await call(fan, { method: 'DELETE', url: `/me/cache-pins/album/${duplicate.albumId}` }), Ok)
    body(await call(fan, { method: 'DELETE', url: `/me/cache-pins/track/${album.tracks[0]!.recordingId}` }), Ok)
    expect(body(await call(fan, { method: 'GET', url: '/me/cache-pins' }), CachePinsResponse)).toEqual({ albumIds: [], trackIds: [], playlistIds: [] })
  })
})
