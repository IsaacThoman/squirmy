import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { AlbumDetail, AlbumPage, ArtistDetail, GenreRecommendations, PlaylistDetail, PlaylistPage, queryKeys } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../app.js'
import { resetConfig } from '../config.js'
import { db, getSql } from '../database/client.js'
import { albums } from '../database/schema.js'
import { announce } from '../modules/matching/match.js'
import { mergeAlbum } from '../modules/matching/merge.js'
import { flushInvalidations, invalidateSoon } from '../modules/library/progress.js'
import { invalidate, startRealtime } from '../realtime/index.js'
import { body, signIn } from '../test/api.js'
import { createFile } from '../test/catalog.js'
import { createAsset } from '../test/catalog.js'
import { useTestDatabase } from '../test/database.js'
import { createAlbum, createArtist, createLibraryRoot } from '../test/factories.js'
import { listenRealtime } from '../test/realtime.js'
import { cachedRead, clearReadCache, dropCachedReads, dropCatalogStubReads, readCacheStats } from './read-cache.js'

describe('read cache', () => {
  useTestDatabase()
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>

  beforeAll(async () => {
    process.env.SQUIRMY_READ_CACHE_MB = '16'
    resetConfig()
    app = await buildApp()
    await startRealtime(app)
    user = await signIn({ settings: { libraryIncludesServerMusic: true } })
  })
  afterAll(async () => {
    await app.close()
    delete process.env.SQUIRMY_READ_CACHE_MB
    resetConfig()
  })
  beforeEach(() => clearReadCache())

  const get = (url: string, as = user) => app.inject({ url: `/api/v1${url}`, headers: as.headers })
  const call = (method: 'PUT' | 'DELETE' | 'POST' | 'PATCH', url: string, payload?: object) =>
    app.inject({ method, url: `/api/v1${url}`, headers: user.headers, payload })
  const rename = (albumId: string, title: string) => db.update(albums).set({ title }).where(eq(albums.id, albumId))
  /** Waits for the NOTIFY round trip, which drops the API process's entries a second time. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 100))

  it('serves a repeated read from memory until a like invalidates it', async () => {
    const album = await createAlbum({ title: 'Kept', owned: true })
    const first = body(await get(`/albums/${album.albumId}`), AlbumDetail)
    expect(first.liked).toBe(false)
    // A change nothing announces is not seen: the answer came from the cache.
    await rename(album.albumId, 'Renamed quietly')
    const cached = await get(`/albums/${album.albumId}`)
    expect(body(cached, AlbumDetail).title).toBe('Kept')
    expect(cached.headers.etag).toBeDefined()
    expect((await app.inject({ url: `/api/v1/albums/${album.albumId}`, headers: { ...user.headers, 'if-none-match': cached.headers.etag } })).statusCode).toBe(304)

    expect((await call('PUT', `/me/likes/track/${album.tracks[0]!.recordingId}`)).statusCode).toBe(200)
    const after = body(await get(`/albums/${album.albumId}`), AlbumDetail)
    expect(after.title).toBe('Renamed quietly')
    expect(after.discs[0]!.tracks[0]!.liked).toBe(true)
    const elsewhere = await createAlbum({ title: 'Not here yet' })
    const library = async () => body(await get('/library/albums'), AlbumPage).items.map((item) => item.id)
    expect(await library()).not.toContain(elsewhere.albumId)
    expect((await call('PUT', `/me/likes/album/${elsewhere.albumId}`)).statusCode).toBe(200)
    // The heart saves the album, so the library lists it at once.
    expect(await library()).toContain(elsewhere.albumId)
  })

  it('keeps users apart: one user’s like leaves the other’s cache alone', async () => {
    const other = await signIn()
    const album = await createAlbum({ title: 'Shared', owned: true })
    await get(`/albums/${album.albumId}`, other)
    await rename(album.albumId, 'Changed')
    await call('PUT', `/me/likes/album/${album.albumId}`)
    expect(body(await get(`/albums/${album.albumId}`, other), AlbumDetail).title).toBe('Shared')
    expect(body(await get(`/albums/${album.albumId}`), AlbumDetail).title).toBe('Changed')
  })

  it('drops lists when a scan adds music, through the coalesced invalidation', async () => {
    const root = await createLibraryRoot()
    await createAlbum({ title: 'Already here', owned: true, rootId: root.id })
    const ids = async () => ((await get('/library/albums?sort=title')).json().items as { id: string }[]).map((item) => item.id)
    const before = await ids()
    const added = await createAlbum({ title: 'Arrived', tracks: [{ title: 'New' }] })
    await createFile({ rootId: root.id, recordingId: added.tracks[0]!.recordingId, albumId: added.albumId })
    expect(await ids()).toEqual(before)
    invalidateSoon([queryKeys.library(), queryKeys.home(), queryKeys.album(added.albumId)])
    await flushInvalidations()
    expect(await ids()).toContain(added.albumId)
  })

  it('drops playlist reads when the playlist is edited', async () => {
    const album = await createAlbum({ title: 'Mix source', owned: true })
    const playlist = (await call('POST', '/playlists', { name: 'Mix' })).json() as { id: string }
    expect(body(await get(`/playlists/${playlist.id}`), PlaylistDetail).items).toHaveLength(0)
    expect(body(await get('/playlists'), PlaylistPage).items[0]!.trackCount).toBe(0)
    await call('POST', `/playlists/${playlist.id}/items`, { tracks: [{ trackId: album.tracks[0]!.recordingId }] })
    expect(body(await get(`/playlists/${playlist.id}`), PlaylistDetail).items).toHaveLength(1)
    expect(body(await get('/playlists'), PlaylistPage).items[0]!.trackCount).toBe(1)
    await call('PATCH', `/playlists/${playlist.id}`, { name: 'Renamed mix' })
    expect(body(await get(`/playlists/${playlist.id}`), PlaylistDetail).name).toBe('Renamed mix')
  })

  it('follows a merge once matching announces it', async () => {
    const loser = await createAlbum({ title: 'Local copy', owned: true })
    const winner = await createAlbum({ title: 'Canonical', tracks: loser.tracks.map(() => ({ title: 'x' })) })
    expect(body(await get(`/albums/${loser.albumId}`), AlbumDetail).id).toBe(loser.albumId)
    await mergeAlbum(loser.albumId, winner.albumId)
    expect(body(await get(`/albums/${loser.albumId}`), AlbumDetail).id).toBe(loser.albumId)
    await announce([winner.albumId, loser.albumId], [])
    expect(body(await get(`/albums/${loser.albumId}`), AlbumDetail).id).toBe(winner.albumId)
  })

  it('drops entries when another process announces a change over NOTIFY', async () => {
    const album = await createAlbum({ title: 'From the worker', owned: true })
    await get(`/albums/${album.albumId}`)
    await rename(album.albumId, 'Enriched')
    // What `invalidate` in a worker process sends; nothing in this process is told directly.
    await getSql()`select pg_notify('squirmy_events', ${JSON.stringify({ kind: 'invalidate', target: 'all', keys: [queryKeys.album(album.albumId)] })})`
    await settled()
    expect(body(await get(`/albums/${album.albumId}`), AlbumDetail).title).toBe('Enriched')
  })

  describe('an entity that changed', () => {
    const artistPage = async (artistId: string) => body(await get(`/artists/${artistId}`), ArtistDetail)
    const titles = (page: ArtistDetail) => page.sections.flatMap((section) => section.items.map((item) => item.title))

    it('drops the reads that show it and keeps the others', async () => {
      const shown = await createAlbum({ title: 'Enriched' })
      const other = await createAlbum({ title: 'Untouched' })
      await get(`/albums/${shown.albumId}`)
      await get(`/albums/${other.albumId}`)
      await artistPage(other.artist.id)
      await artistPage(shown.artist.id)
      await rename(shown.albumId, 'Enriched, renamed')
      await rename(other.albumId, 'Untouched, renamed quietly')
      await invalidate('all', [queryKeys.album(shown.albumId)])
      expect(body(await get(`/albums/${shown.albumId}`), AlbumDetail).title).toBe('Enriched, renamed')
      expect(titles(await artistPage(shown.artist.id))).toEqual(['Enriched, renamed'])
      // Reads that do not show it stay: nothing they show changed.
      expect(body(await get(`/albums/${other.albumId}`), AlbumDetail).title).toBe('Untouched')
      expect(titles(await artistPage(other.artist.id))).toEqual(['Untouched'])
    })

    it('drops the pages that list it for the first time: its artists’ and its editions’', async () => {
      const first = await createAlbum({ title: 'First' })
      const artist = { id: first.artist.id, name: first.artist.name }
      expect(titles(await artistPage(artist.id))).toEqual(['First'])
      const group = await createAlbum({ title: 'Group', artist })
      expect(body(await get(`/albums/${group.albumId}`), AlbumDetail).versions).toEqual([])
      // Enrichment writes a new release of the artist, an edition of the group, then says so.
      const edition = await createAlbum({ title: 'Group (Deluxe)', artist, year: 2025 })
      await db.update(albums).set({ editionOfId: group.albumId }).where(eq(albums.id, edition.albumId))
      await invalidate('all', [queryKeys.album(edition.albumId)])
      // The artist page lists the release once, by the group, which it did not list before.
      expect(titles(await artistPage(artist.id))).toEqual(['First', 'Group'])
      expect(body(await get(`/albums/${group.albumId}`), AlbumDetail).versions.map((one) => one.id)).toContain(edition.albumId)
    })

    it('drops the lists of an album in a library by root, since what enrichment writes can move it', async () => {
      const owned = await createAlbum({ title: 'Owned', owned: true })
      const ids = async () => body(await get('/library/albums?sort=title'), AlbumPage).items.map((item) => item.title)
      expect(await ids()).toContain('Owned')
      const other = await createAlbum({ title: 'Also owned', owned: true })
      await invalidate('all', [queryKeys.album(owned.albumId)])
      expect(await ids()).toContain(other.title)
    })

    it('drops related pages another process names over NOTIFY', async () => {
      const album = await createAlbum({ title: 'Seen' })
      expect(titles(await artistPage(album.artist.id))).toEqual(['Seen'])
      await createAlbum({ title: 'New to the page', artist: { id: album.artist.id, name: album.artist.name } })
      const related = { ids: [album.artist.id], roots: [] }
      await getSql()`select pg_notify('squirmy_events', ${JSON.stringify({ kind: 'invalidate', target: 'all', keys: [], related })})`
      await settled()
      expect(titles(await artistPage(album.artist.id))).toContain('New to the page')
    })

    it('shares one entry between a read with wait and one without', async () => {
      const album = await createAlbum({ title: 'Waited for' })
      await get(`/albums/${album.albumId}`)
      await rename(album.albumId, 'Changed quietly')
      const started = Date.now()
      expect(body(await get(`/albums/${album.albumId}?wait=5000`), AlbumDetail).title).toBe('Waited for')
      // A finished page has nothing to wait for.
      expect(Date.now() - started).toBeLessThan(1000)
    })
  })

  it('ignores invalidations that change nothing it holds', async () => {
    const album = await createAlbum({ title: 'Steady', owned: true })
    await get(`/albums/${album.albumId}`)
    await call('PATCH', '/me/settings', { qualityWifi: 'high' })
    dropCachedReads('admins', [queryKeys.adminJobs()])
    expect(readCacheStats().entries).toBe(1)
  })

  it('does not keep a result computed across an invalidation, and shares one computation', async () => {
    const small = Fastify()
    let value = 'old'
    let computed = 0
    let release: () => void = () => {}
    small.get('/api/v1/thing', (request, reply) => cachedRead(request, reply, { userId: 'u', tags: ['album'] }, async () => {
      computed++
      const seen = value
      await new Promise<void>((resolve) => { release = resolve })
      return { value: seen }
    }))
    const first = small.inject({ url: '/api/v1/thing' })
    const second = small.inject({ url: '/api/v1/thing' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    value = 'new'
    dropCachedReads('all', [queryKeys.album('x')])
    release()
    expect((await first).json()).toEqual({ value: 'old' })
    expect((await second).json()).toEqual({ value: 'old' })
    expect(computed).toBe(1)
    const third = small.inject({ url: '/api/v1/thing' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()
    expect((await third).json()).toEqual({ value: 'new' })
    await small.close()
  })

  it('drops /genres/recommended read-cache on artist block/unblock and invalidates customMixes on explicit and block changes', async () => {
    const freshUser = await signIn({ settings: { libraryIncludesServerMusic: false } })
    const artist = await createArtist({ name: 'Cached Genre Artist' })
    const album = await createAlbum({ artist, title: 'Cached Ambient LP', owned: true, tracks: [{ title: 'Drift' }] })
    await db.update(albums).set({ genres: ['ambient'], artworkAssetId: (await createAsset()).id }).where(eq(albums.id, album.albumId))

    const rec = async () => body(await get('/genres/recommended?genre=ambient', freshUser), GenreRecommendations).albums.map((a) => a.id)
    expect(await rec()).toContain(album.albumId)

    const events = await listenRealtime()
    const waitForKey = async (key: unknown[]) => {
      await expect.poll(() => events.keys.some((seen) => JSON.stringify(seen) === JSON.stringify(key)), { timeout: 3000, interval: 20 }).toBe(true)
    }
    try {
      // Block artist -> drops cached /genres/recommended immediately & invalidates customMixes.
      expect((await app.inject({ method: 'PUT', url: `/api/v1/me/blocked-artists/${artist.id}`, headers: freshUser.headers })).statusCode).toBe(200)
      expect(await rec()).not.toContain(album.albumId)
      await waitForKey([...queryKeys.customMixes()])

      // Unblock artist -> drops cached /genres/recommended (even though blocked artist wasn't in the cached body!) & invalidates customMixes.
      events.keys.length = 0
      expect((await app.inject({ method: 'DELETE', url: `/api/v1/me/blocked-artists/${artist.id}`, headers: freshUser.headers })).statusCode).toBe(200)
      expect(await rec()).toContain(album.albumId)
      await waitForKey([...queryKeys.customMixes()])

      // Block/unblock track & toggle allowExplicit -> invalidate customMixes.
      events.keys.length = 0
      expect((await app.inject({ method: 'PUT', url: `/api/v1/me/blocked-tracks/${album.tracks[0]!.recordingId}`, headers: freshUser.headers })).statusCode).toBe(200)
      await waitForKey([...queryKeys.customMixes()])

      events.keys.length = 0
      expect((await app.inject({ method: 'PATCH', url: '/api/v1/me/settings', headers: freshUser.headers, payload: { allowExplicit: false } })).statusCode).toBe(200)
      await waitForKey([...queryKeys.customMixes()])
    } finally {
      await events.stop()
    }
  })

  it('serves lazily pre-compressed br/gzip hits, checks If-None-Match before sending bytes, and accounts compressed bytes', async () => {
    const small = Fastify()
    const payload = { id: 'a0000000-0000-4000-8000-000000000001', items: Array.from({ length: 40 }, (_, i) => ({ idx: i, title: `Song ${i} ${'x'.repeat(40)}` })) }
    const expectedJson = JSON.stringify(payload)
    let calls = 0
    small.get('/api/v1/big', (request, reply) => cachedRead(request, reply, { userId: 'u-comp', tags: ['library'] }, async () => {
      calls++
      return payload
    }))
    try {
      const plain = await small.inject({ url: '/api/v1/big' })
      expect(plain.statusCode).toBe(200)
      expect(plain.headers['content-encoding']).toBeUndefined()
      expect(plain.body).toBe(expectedJson)
      const baseBytes = readCacheStats().bytes
      expect(baseBytes).toBe(Buffer.byteLength(expectedJson))

      const br = await small.inject({ url: '/api/v1/big', headers: { 'accept-encoding': 'gzip, br' } })
      expect(br.statusCode).toBe(200)
      expect(br.headers['content-encoding']).toBe('br')
      expect(String(br.headers.vary).toLowerCase()).toContain('accept-encoding')
      expect(brotliDecompressSync(br.rawPayload).toString()).toBe(expectedJson)
      const afterBrBytes = readCacheStats().bytes
      expect(afterBrBytes).toBe(baseBytes + br.rawPayload.length)

      const gz = await small.inject({ url: '/api/v1/big', headers: { 'accept-encoding': 'gzip;q=1, br;q=0.5' } })
      expect(gz.statusCode).toBe(200)
      expect(gz.headers['content-encoding']).toBe('gzip')
      expect(gunzipSync(gz.rawPayload).toString()).toBe(expectedJson)
      expect(readCacheStats().bytes).toBe(afterBrBytes + gz.rawPayload.length)

      // 304 must short-circuit before sending compressed bytes or Content-Encoding.
      const notModified = await small.inject({ url: '/api/v1/big', headers: { 'accept-encoding': 'br', 'if-none-match': String(br.headers.etag) } })
      expect(notModified.statusCode).toBe(304)
      expect(notModified.headers['content-encoding']).toBeUndefined()
      expect(notModified.body).toBe('')

      // HEAD responses are never pre-compressed.
      const head = await small.inject({ method: 'HEAD', url: '/api/v1/big', headers: { 'accept-encoding': 'br' } })
      expect(head.statusCode).toBe(200)
      expect(head.headers['content-encoding']).toBeUndefined()

      expect(calls).toBe(1)
      dropCachedReads({ user: 'u-comp' }, [['library']])
      expect(readCacheStats()).toEqual({ entries: 0, bytes: 0 })
    } finally {
      await small.close()
    }
  })

  it('bounds concurrent background rewarms when many entries are invalidated at once', async () => {
    const small = Fastify()
    let active = 0
    let peak = 0
    let rewarmed = 0
    small.get('/api/v1/rewarm/:id', (request, reply) => {
      const id = (request.params as { id: string }).id
      return cachedRead(request, reply, { userId: id, tags: ['home'], rewarm: true }, async () => {
        active++
        if (active > peak) peak = active
        await new Promise((resolve) => setTimeout(resolve, 20))
        active--
        rewarmed++
        return { id }
      })
    })
    try {
      for (let i = 0; i < 6; i++) {
        expect((await small.inject({ url: `/api/v1/rewarm/u-${i}` })).statusCode).toBe(200)
      }
      peak = 0
      rewarmed = 0
      dropCachedReads('all', [['home']])
      await expect.poll(() => rewarmed, { timeout: 6000, interval: 25 }).toBe(6)
      expect(peak).toBeLessThanOrEqual(2)
      expect(readCacheStats().entries).toBe(6)
    } finally {
      await small.close()
    }
  })

  it('drops matching entries via inverted indexes on dropCatalogStubReads without disturbing unrelated reads', async () => {
    const small = Fastify()
    const targetEntity = '11111111-1111-4111-8111-111111111111'
    const targetArtist = '22222222-2222-4222-8222-222222222222'
    const otherAlbum = '33333333-3333-4333-8333-333333333333'
    small.get('/api/v1/albums/:id', (request, reply) => {
      const id = (request.params as { id: string }).id
      return cachedRead(request, reply, { userId: 'u1', tags: ['album'] }, async () => ({
        id,
        ref: id === otherAlbum ? otherAlbum : targetEntity,
      }))
    })
    small.get('/api/v1/artists/:id/releases', (request, reply) => {
      const id = (request.params as { id: string }).id
      return cachedRead(request, reply, { userId: 'u1', tags: ['artist'] }, async () => ({ items: [], artist: id }))
    })
    try {
      await small.inject({ url: `/api/v1/albums/${targetEntity}` })
      await small.inject({ url: `/api/v1/albums/${otherAlbum}` })
      await small.inject({ url: `/api/v1/artists/${targetArtist}/releases` })
      expect(readCacheStats().entries).toBe(3)

      dropCatalogStubReads({ entities: new Set([targetEntity]), discographies: new Set([targetArtist]) })
      expect(readCacheStats().entries).toBe(1)
    } finally {
      await small.close()
    }
  })

  it('keeps album and playlist pages cached when libraryItems or another playlist invalidates', async () => {
    const album = await createAlbum({ title: 'Kept Across Play', owned: true })
    const p1 = (await call('POST', '/playlists', { name: 'One' })).json() as { id: string }
    const p2 = (await call('POST', '/playlists', { name: 'Two' })).json() as { id: string }
    await get(`/albums/${album.albumId}`)
    await get(`/playlists/${p1.id}`)
    await get(`/playlists/${p2.id}`)
    await get('/library/items')

    await rename(album.albumId, 'Changed Quietly')
    dropCachedReads({ user: user.id }, [queryKeys.libraryItems()])
    // Collection play / pin invalidation drops `/library/items` without evicting album pages.
    expect(body(await get(`/albums/${album.albumId}`), AlbumDetail).title).toBe('Kept Across Play')

    const beforeP2 = readCacheStats().entries
    dropCachedReads({ user: user.id }, [queryKeys.playlist(p1.id)])
    // Per-playlist invalidation drops p1 and list endpoints without evicting unrelated p2 or albums.
    expect(readCacheStats().entries).toBeLessThan(beforeP2)
    expect(body(await get(`/albums/${album.albumId}`), AlbumDetail).title).toBe('Kept Across Play')
  })

  it('does not coalesce an in-flight wait=15000 request with a concurrent wait=0 request', async () => {
    const small = Fastify()
    let releaseWait!: () => void
    let calls = 0
    small.get('/api/v1/albums/:id', (request, reply) => {
      const hasWait = request.url.includes('wait=')
      const url = request.url.split('?')[0]!
      return cachedRead(request, reply, { userId: 'u1', tags: ['album'], url }, async () => {
        calls++
        if (hasWait) {
          await new Promise<void>((resolve) => { releaseWait = resolve })
          return { id: 'a1', waited: true }
        }
        return { id: 'a1', waited: false }
      })
    })
    try {
      const waiting = small.inject({ url: '/api/v1/albums/a1?wait=15000' })
      await new Promise((resolve) => setTimeout(resolve, 10))
      const fast = await small.inject({ url: '/api/v1/albums/a1' })
      expect(fast.json()).toEqual({ id: 'a1', waited: false })
      releaseWait()
      expect((await waiting).json()).toEqual({ id: 'a1', waited: true })
      expect(calls).toBe(2)
    } finally {
      await small.close()
    }
  })
})
