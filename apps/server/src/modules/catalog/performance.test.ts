/**
 * Timings of the list and page queries on a large synthetic library (10,000 albums,
 * 150,000 tracks). Slow to seed, so it only runs with SQUIRMY_PERF=1:
 *
 *   SQUIRMY_PERF=1 npx vitest run src/modules/catalog/performance.test.ts --reporter=verbose
 *
 * It prints EXPLAIN ANALYZE execution times for first and deep pages and the wall time
 * of each route, and fails if a list query loses its index (over 50 ms).
 */
import { LIBRARY_PIN_LIMIT } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { updateServerSettings } from '../../lib/settings.js'
import { signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { seedHoldings, seedLargeLibrary } from '../../test/library-seed.js'
import { invalidateProviders } from '../acquisition/providers.js'
import { libraryItemsQuery } from './library-items.js'
import { libraryAlbumsQuery, libraryArtistsQuery, libraryGenresQuery, libraryShape, libraryShapeQuery, libraryTracksQuery } from './library.js'

const ALBUMS = 10_000
const TRACKS_PER_ALBUM = 15

/** Execution time, the faster of two runs: a freshly seeded database starts with a cold buffer cache. */
async function explain(query: SQL) {
  const times: number[] = []
  for (let run = 0; run < 2; run++) {
    const [row] = await db.execute<{ 'QUERY PLAN': [{ 'Execution Time': number }] }>(sql`explain (analyze, format json) ${query}`)
    times.push(row!['QUERY PLAN'][0]['Execution Time'])
  }
  return Math.min(...times)
}

/**
 * Every case runs twice: on the library alone, and with a provider's holdings next to it
 * (50,000 remote rows on 5,000 more albums), which are collection members without a file.
 */
describe.skipIf(!process.env.SQUIRMY_PERF).each([{ holdings: 0 }, { holdings: 5_000 }])('catalog performance with $holdings held albums', ({ holdings }) => {
  useTestDatabase()
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>
  const report: string[] = []

  beforeAll(async () => {
    app = await buildApp()
    // Their library holds the collection as well as their saves: most of the catalog.
    user = await signIn({ settings: { libraryIncludesServerMusic: true } })
    // Time the wantlist queries rather than the answer for a switched-off wantlist.
    await updateServerSettings({ wantlistEnabled: true })
    const started = performance.now()
    await seedLargeLibrary({ albums: ALBUMS, tracksPerAlbum: TRACKS_PER_ALBUM, artists: 2_000, unownedEvery: 10, userId: user.id, plays: 50_000, likes: 2_000 })
    if (holdings > 0) {
      await seedHoldings({ albums: holdings, tracksPerAlbum: 10 })
      invalidateProviders()
    }
    // Saves next to the collection: albums without files, and tracks of them.
    await db.execute(sql`
      insert into likes (user_id, entity_type, entity_id, created_at)
      select ${user.id}, 'album', a.id, timestamptz '2026-01-01' + n * interval '20 minutes'
      from (select id, row_number() over (order by id) as n from albums a
        where not exists (select 1 from media_files f where f.album_id = a.id) limit 500) a
      on conflict do nothing`)
    await db.execute(sql`
      insert into likes (user_id, entity_type, entity_id, created_at)
      select ${user.id}, 'recording', rt.recording_id, timestamptz '2026-01-01' + n * interval '15 minutes'
      from (select rt.recording_id, row_number() over (order by rt.recording_id) as n from release_tracks rt
        where not exists (select 1 from media_files f where f.recording_id = rt.recording_id) limit 500) rt
      on conflict do nothing`)
    // Saved artists, and collections played from: the albums and artists of the latest plays.
    await db.execute(sql`
      insert into likes (user_id, entity_type, entity_id, created_at)
      select ${user.id}, 'artist', ar.id, timestamptz '2026-01-01' + n * interval '30 minutes'
      from (select id, row_number() over (order by id) as n from artists limit 300) ar
      on conflict do nothing`)
    await db.execute(sql`
      insert into collection_plays (user_id, entity_type, entity_id, played_at)
      select ${user.id}, kind, id, timestamptz '2026-06-01' + n * interval '1 hour'
      from (
        (select 'album' as kind, id, row_number() over (order by id) as n from albums limit 400)
        union all
        (select 'artist', id, row_number() over (order by id desc) from artists limit 200)
      ) played
      on conflict do nothing`)
    await db.execute(sql`analyze likes`)
    await db.execute(sql`analyze collection_plays`)
    report.push(`seeded in ${Math.round(performance.now() - started)} ms`)
  }, 300_000)
  afterEach(() => {
    console.log(report.splice(0).join('\n'))
  })
  afterAll(async () => {
    await app.close()
  })

  /** Cursor of the page that starts `pages * 200` rows in. */
  async function deepCursor(url: string, pages: number) {
    let cursor: string | null = null
    for (let page = 0; page < pages; page++) {
      const response: LightMyRequestResponse = await app.inject({ url: `${url}${url.includes('?') ? '&' : '?'}limit=200${cursor ? `&cursor=${cursor}` : ''}`, headers: user.headers })
      cursor = (response.json() as { nextCursor: string | null }).nextCursor
    }
    return cursor!
  }

  async function route(url: string, init: { method?: 'GET' | 'POST'; payload?: object } = {}) {
    const times: number[] = []
    for (let run = 0; run < 5; run++) {
      const started = performance.now()
      const response = await app.inject({ url, headers: user.headers, method: init.method ?? 'GET', payload: init.payload })
      times.push(performance.now() - started)
      expect(response.statusCode, response.body).toBe(200)
    }
    const median = times.sort((a, b) => a - b)[2]!
    report.push(`route ${init.method ?? 'GET'} ${url.replace(/cursor=[^&]+/, 'cursor=…')}: ${median.toFixed(1)} ms`)
  }

  it('keeps list queries on their indexes', async () => {
    const albums = await libraryShape(user.id, 'albums')
    const tracks = await libraryShape(user.id, 'tracks')
    expect([albums, tracks]).toEqual(['large', 'large'])
    for (const kind of ['albums', 'tracks'] as const) {
      const time = await explain(libraryShapeQuery(user.id, kind))
      report.push(`query ${kind} shape: ${time.toFixed(2)} ms`)
      expect(time, `${kind} shape`).toBeLessThan(50)
    }
    const cases: [string, (cursor?: string) => SQL, string][] = []
    for (const sort of ['recent', 'title', 'artist', 'year'] as const) {
      cases.push([`albums ${sort}`, (cursor) => libraryAlbumsQuery(user.id, { sort, limit: 50, cursor }, albums), `/api/v1/library/albums?sort=${sort}`])
    }
    cases.push(['albums genre=Jazz by title', (cursor) => libraryAlbumsQuery(user.id, { sort: 'title', genre: 'Jazz', limit: 50, cursor }, albums), '/api/v1/library/albums?sort=title&genre=Jazz'])
    for (const sort of ['recent', 'title', 'artist'] as const) {
      cases.push([`tracks ${sort}`, (cursor) => libraryTracksQuery(user.id, { sort, limit: 50, cursor }, tracks), `/api/v1/library/tracks?sort=${sort}`])
    }
    cases.push(['tracks genre=Jazz by title', (cursor) => libraryTracksQuery(user.id, { sort: 'title', genre: 'Jazz', limit: 50, cursor }, tracks), '/api/v1/library/tracks?sort=title&genre=Jazz'])
    cases.push(['artists', (cursor) => libraryArtistsQuery(user.id, { limit: 50, cursor }, albums), '/api/v1/library/artists'])
    // All: every kind in one list. The query reads the playlists first, so it is built ahead.
    for (const sort of ['played', 'recent', 'title', 'artist', 'year'] as const) {
      const url = `/api/v1/library/items?sort=${sort}`
      // Deep enough under `played` to be past the 600 played items, into the never-played part.
      const deep = await deepCursor(url, sort === 'played' ? 4 : 3)
      const built = { first: await libraryItemsQuery(user.id, { sort, limit: 50 }), deep: await libraryItemsQuery(user.id, { sort, limit: 50, cursor: deep }) }
      cases.push([`items ${sort}`, (cursor) => (cursor ? built.deep : built.first), url])
    }
    // With the most pins a user may have, every branch reads that many rows more and the merge leaves the pins out.
    const pinnedDeep = await deepCursor('/api/v1/library/items?sort=played', 4)
    const pinned = {
      first: await libraryItemsQuery(user.id, { sort: 'played', limit: 50 }, LIBRARY_PIN_LIMIT),
      deep: await libraryItemsQuery(user.id, { sort: 'played', limit: 50, cursor: pinnedDeep }, LIBRARY_PIN_LIMIT),
    }
    cases.push(['items played with pins', (cursor) => (cursor ? pinned.deep : pinned.first), '/api/v1/library/items?sort=played'])
    // The server's music: the same lists over the collection alone.
    const server = { albums: await libraryShape(null, 'albums'), tracks: await libraryShape(null, 'tracks') }
    for (const sort of ['recent', 'title', 'artist', 'year'] as const) {
      cases.push([`server albums ${sort}`, (cursor) => libraryAlbumsQuery(null, { sort, limit: 50, cursor }, server.albums), `/api/v1/collection/albums?sort=${sort}`])
    }
    for (const sort of ['recent', 'title', 'artist'] as const) {
      cases.push([`server tracks ${sort}`, (cursor) => libraryTracksQuery(null, { sort, limit: 50, cursor }, server.tracks), `/api/v1/collection/tracks?sort=${sort}`])
    }
    cases.push(['server artists', (cursor) => libraryArtistsQuery(null, { limit: 50, cursor }, server.albums), '/api/v1/collection/artists'])

    for (const [name, query, url] of cases) {
      const first = await explain(query())
      const cursor = await deepCursor(url, url.includes('items?sort=played') ? 4 : 3)
      const deep = await explain(query(cursor))
      report.push(`query ${name}: first page ${first.toFixed(2)} ms, after 600 rows ${deep.toFixed(2)} ms`)
      expect(first, name).toBeLessThan(50)
      expect(deep, name).toBeLessThan(50)
      const separator = url.includes('?') ? '&' : '?'
      await route(`${url}${separator}limit=50`)
      await route(`${url}${separator}limit=50&cursor=${cursor}`)
    }
    report.push(`query genres: ${(await explain(libraryGenresQuery(user.id, { limit: 50 }, albums))).toFixed(2)} ms`)
    // Tracks by year sort the library's files, so they are timed but have no index to keep.
    report.push(`query tracks year: ${(await explain(libraryTracksQuery(user.id, { sort: 'year', limit: 50 }, tracks))).toFixed(2)} ms`)
  }, 300_000)

  it('keeps a library of saves alone on its indexes', async () => {
    // The default: the collection does not count, so the library is the saves (2,000 likes
    // and the 500 albums and 500 songs saved above) in a catalog of 10,000 albums.
    const saver = await signIn()
    await db.execute(sql`insert into likes (user_id, entity_type, entity_id, created_at)
      select ${saver.id}, entity_type, entity_id, created_at from likes where user_id = ${user.id}`)
    await db.execute(sql`analyze likes`)
    const shapes = { albums: await libraryShape(saver.id, 'albums'), tracks: await libraryShape(saver.id, 'tracks') }
    const cases: [string, SQL][] = []
    for (const sort of ['recent', 'title', 'artist', 'year'] as const) cases.push([`saves albums ${sort}`, libraryAlbumsQuery(saver.id, { sort, limit: 50 }, shapes.albums)])
    for (const sort of ['recent', 'title', 'artist'] as const) cases.push([`saves tracks ${sort}`, libraryTracksQuery(saver.id, { sort, limit: 50 }, shapes.tracks)])
    cases.push(['saves artists', libraryArtistsQuery(saver.id, { limit: 50 }, shapes.albums)])
    for (const sort of ['played', 'recent', 'title'] as const) cases.push([`saves items ${sort}`, await libraryItemsQuery(saver.id, { sort, limit: 50 })])
    for (const [name, query] of cases) {
      const time = await explain(query)
      report.push(`query ${name} (${name.includes('tracks') ? shapes.tracks : shapes.albums}): ${time.toFixed(2)} ms`)
      expect(time, name).toBeLessThan(50)
    }
    for (const url of ['/api/v1/library/albums?limit=50', '/api/v1/library/tracks?limit=50', '/api/v1/library/items?limit=50', '/api/v1/home']) {
      const started = performance.now()
      expect((await app.inject({ url, headers: saver.headers })).statusCode).toBe(200)
      report.push(`route ${url} (saves): ${(performance.now() - started).toFixed(1)} ms`)
    }
  }, 300_000)

  it('serves pages and home quickly', async () => {
    const [album] = await db.execute<{ id: string }>(sql`select id from albums order by id limit 1`)
    const [artist] = await db.execute<{ id: string }>(sql`select primary_artist_id as id from albums group by 1 order by count(*) desc limit 1`)
    const tracks = await db.execute<{ id: string }>(sql`select id from recordings order by id limit 500`)
    await route(`/api/v1/albums/${album!.id}`)
    await route(`/api/v1/artists/${artist!.id}`)
    await route(`/api/v1/tracks/${tracks[0]!.id}`)
    await route('/api/v1/tracks/summaries', { method: 'POST', payload: { tracks: tracks.map((track) => ({ id: track.id })) } })
    await route('/api/v1/home')
    await route('/api/v1/me/history?limit=50')
    await route('/api/v1/me/likes/track?limit=50')
    await route('/api/v1/me/wants?limit=50')
    await route('/api/v1/playlists?limit=50')
    await route('/api/v1/library/genres')
  }, 300_000)
})
