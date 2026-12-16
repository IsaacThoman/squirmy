/**
 * The library lists on a server that streams through a provider: 200,000 search stubs, a
 * library of 50 albums (30 in the collection, 20 saved, half of those with cached files),
 * and 2,000 more albums with cached files from playing that are in no library. Slow to
 * seed, so it only runs with SQUIRMY_PERF=1, like performance.test.ts:
 *
 *   SQUIRMY_PERF=1 npx vitest run src/modules/catalog/stubs-performance.test.ts --reporter=verbose
 *
 * Walking the catalog's sort index would read every stub for one page; these pages must
 * be read from the library's members instead (`libraryShape`).
 */
import { AlbumPage, ArtistPage, TrackPage } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { body, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { seedHoldings, seedStubCatalog } from '../../test/library-seed.js'
import { invalidateProviders } from '../acquisition/providers.js'
import { libraryItemsQuery } from './library-items.js'
import { libraryAlbumsQuery, libraryArtistsQuery, libraryGenresQuery, libraryShape, libraryShapeQuery, libraryTracksQuery } from './library.js'

const TRACKS_PER_ALBUM = 12

/** Execution time, the faster of two runs: a freshly seeded database starts with a cold buffer cache. */
async function explain(query: SQL) {
  const times: number[] = []
  for (let run = 0; run < 2; run++) {
    const [row] = await db.execute<{ 'QUERY PLAN': [{ 'Execution Time': number }] }>(sql`explain (analyze, format json) ${query}`)
    times.push(row!['QUERY PLAN'][0]['Execution Time'])
  }
  return Math.min(...times)
}

describe.skipIf(!process.env.SQUIRMY_PERF)('library lists in a catalog of stubs', () => {
  useTestDatabase()
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>
  const report: string[] = []

  beforeAll(async () => {
    app = await buildApp()
    user = await signIn({ settings: { libraryIncludesServerMusic: true } })
    const started = performance.now()
    await seedStubCatalog({ stubs: 200_000, artists: 20_000, collectionAlbums: 30, savedAlbums: 20, fetchedAlbums: 2_000, tracksPerAlbum: TRACKS_PER_ALBUM, userId: user.id })
    report.push(`seeded in ${Math.round(performance.now() - started)} ms`)
  }, 600_000)
  afterEach(() => {
    console.log(report.splice(0).join('\n'))
  })
  afterAll(async () => {
    await app.close()
  })

  it('lists exactly the library, each page read from its members', async () => {
    expect(await libraryShape(user.id, 'albums')).toBe('small')
    expect(await libraryShape(user.id, 'tracks')).toBe('small')
    const cases: [string, SQL][] = [
      ['albums shape', libraryShapeQuery(user.id, 'albums')],
      ['tracks shape', libraryShapeQuery(user.id, 'tracks')],
    ]
    for (const sort of ['recent', 'title', 'artist', 'year'] as const) cases.push([`albums ${sort}`, libraryAlbumsQuery(user.id, { sort, limit: 50 }, 'small')])
    for (const sort of ['recent', 'title', 'artist', 'year'] as const) cases.push([`tracks ${sort}`, libraryTracksQuery(user.id, { sort, limit: 50 }, 'small')])
    cases.push(['artists', libraryArtistsQuery(user.id, { limit: 50 }, 'small')], ['genres', libraryGenresQuery(user.id, { limit: 50 }, 'small')])
    for (const sort of ['played', 'recent', 'title', 'artist', 'year'] as const) cases.push([`items ${sort}`, await libraryItemsQuery(user.id, { sort, limit: 50 })])
    for (const [name, query] of cases) {
      const time = await explain(query)
      report.push(`query ${name}: ${time.toFixed(2)} ms`)
      expect(time, name).toBeLessThan(50)
    }

    // Cached files of albums nobody saved stay out; saved albums count before their files arrive.
    for (const sort of ['recent', 'title', 'artist', 'year']) {
      const albums = body(await app.inject({ url: `/api/v1/library/albums?sort=${sort}&limit=200`, headers: user.headers }), AlbumPage)
      expect(albums.items, sort).toHaveLength(50)
    }
    let tracks = 0
    let cursor: string | null = null
    do {
      const page: TrackPage = body(await app.inject({ url: `/api/v1/library/tracks?sort=title&limit=200${cursor ? `&cursor=${cursor}` : ''}`, headers: user.headers }), TrackPage)
      tracks += page.items.length
      cursor = page.nextCursor
    } while (cursor)
    expect(tracks).toBe((30 + 10) * TRACKS_PER_ALBUM)
    const artists = body(await app.inject({ url: '/api/v1/library/artists?limit=200', headers: user.headers }), ArtistPage)
    // The collection's artists; saving an album does not bring its artist in.
    expect(artists.items).toHaveLength(30)
  }, 120_000)
})

/**
 * The same catalog once a provider's holdings count as part of the collection: 50,000
 * remote rows on 5,000 albums next to the 200,000 stubs. The library is no longer small,
 * and its pages must still come from their indexes, which the remote rows are part of.
 */
describe.skipIf(!process.env.SQUIRMY_PERF)('library lists in a catalog of stubs with 50,000 holdings', () => {
  useTestDatabase()
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>
  const report: string[] = []
  const HELD_ALBUMS = 5_000

  beforeAll(async () => {
    app = await buildApp()
    user = await signIn({ settings: { libraryIncludesServerMusic: true } })
    await seedStubCatalog({ stubs: 200_000, artists: 20_000, collectionAlbums: 30, savedAlbums: 20, fetchedAlbums: 2_000, tracksPerAlbum: TRACKS_PER_ALBUM, userId: user.id })
    await seedHoldings({ albums: HELD_ALBUMS, tracksPerAlbum: 10 })
    invalidateProviders()
  }, 600_000)
  afterEach(() => {
    console.log(report.splice(0).join('\n'))
  })
  afterAll(async () => {
    await app.close()
  })

  it('lists the library with the holdings, each page from an index', async () => {
    const shapes = { albums: await libraryShape(user.id, 'albums'), tracks: await libraryShape(user.id, 'tracks') }
    report.push(`shapes: albums ${shapes.albums}, tracks ${shapes.tracks}`)
    const cases: [string, SQL][] = [
      ['albums shape', libraryShapeQuery(user.id, 'albums')],
      ['tracks shape', libraryShapeQuery(user.id, 'tracks')],
    ]
    for (const sort of ['recent', 'title', 'artist', 'year'] as const) cases.push([`albums ${sort}`, libraryAlbumsQuery(user.id, { sort, limit: 50 }, shapes.albums)])
    for (const sort of ['recent', 'title', 'artist'] as const) cases.push([`tracks ${sort}`, libraryTracksQuery(user.id, { sort, limit: 50 }, shapes.tracks)])
    cases.push(['artists', libraryArtistsQuery(user.id, { limit: 50 }, shapes.albums)])
    for (const sort of ['played', 'recent', 'title', 'artist', 'year'] as const) cases.push([`items ${sort}`, await libraryItemsQuery(user.id, { sort, limit: 50 })])
    const slow: string[] = []
    for (const [name, query] of cases) {
      const time = await explain(query)
      report.push(`query ${name}: ${time.toFixed(2)} ms`)
      if (time >= 50) slow.push(name)
    }
    if (process.env.SQUIRMY_PERF_COMPARE) {
      await db.execute(sql`update media_files set source = 'scan', missing_since = null where remote`)
      await db.execute(sql`vacuum (analyze)`)
      for (const [name, query] of cases) report.push(`as local files, query ${name}: ${(await explain(query)).toFixed(2)} ms`)
      return
    }
    expect(slow).toEqual([])

    // Every held album is listed, with the 50 that were there before, and plays for everyone.
    let albums = 0
    let cursor: string | null = null
    do {
      const page: AlbumPage = body(await app.inject({ url: `/api/v1/library/albums?sort=title&limit=200${cursor ? `&cursor=${cursor}` : ''}`, headers: user.headers }), AlbumPage)
      albums += page.items.length
      cursor = page.nextCursor
    } while (cursor)
    expect(albums).toBe(50 + HELD_ALBUMS)
    for (const url of ['/api/v1/library/albums?limit=50', '/api/v1/library/tracks?limit=50', '/api/v1/library/items?limit=50', '/api/v1/home']) {
      const times: number[] = []
      for (let run = 0; run < 3; run++) {
        const started = performance.now()
        expect((await app.inject({ url, headers: user.headers })).statusCode).toBe(200)
        times.push(performance.now() - started)
      }
      report.push(`route ${url}: ${Math.min(...times).toFixed(1)} ms`)
      expect(Math.min(...times), url).toBeLessThan(500)
    }
    const page = body(await app.inject({ url: '/api/v1/library/tracks?sort=recent&limit=50', headers: user.headers }), TrackPage)
    expect(page.items.some((track) => track.availability === 'remote')).toBe(true)
  }, 300_000)
})
