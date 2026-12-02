/**
 * Timings of library search on a large synthetic library (10,000 albums, 150,000
 * tracks). Slow to seed, so it only runs with SQUIRMY_PERF=1:
 *
 *   SQUIRMY_PERF=1 npx vitest run src/modules/search/performance.test.ts --reporter=verbose
 *
 * It prints EXPLAIN ANALYZE planning plus execution time per kind and query (warm), and
 * the wall time of the route, and fails if a query takes over 30 ms of database time.
 *
 * Lyric search gets 20,000 generated lyrics (words drawn so a few are very common, as in
 * real lyrics) and must use the lyric index, ranking a planted line first.
 */
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { seedLargeLibrary } from '../../test/library-seed.js'
import { matchKey } from '../../lib/text.js'
import { libraryQuery, seqScanOff, type LibraryKind } from './library.js'
import { lyricCandidates, lyricMatches } from './lyrics.js'

describe.skipIf(!process.env.SQUIRMY_PERF)('library search performance', () => {
  useTestDatabase()
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>

  beforeAll(async () => {
    app = await buildApp()
    user = await signIn({ settings: { libraryIncludesServerMusic: true } })
    await seedLargeLibrary({ albums: 10_000, tracksPerAlbum: 15, artists: 2_000, unownedEvery: 10, userId: user.id, plays: 50_000, likes: 2_000 })
  }, 300_000)
  afterAll(async () => {
    await app.close()
  })

  it('answers every kind of query within 30 ms of database time', async () => {
    const [sample] = await db.execute<{ artist: string; album: string; track: string }>(sql`
      select ar.name as artist, al.title as album, r.title as track
      from albums al join artists ar on ar.id = al.primary_artist_id join recordings r on r.primary_artist_id = ar.id
      where exists (select 1 from media_files f where f.album_id = al.id) limit 1`)
    const { artist, album, track } = sample!
    const typo = (text: string) => text.slice(0, -4) + text.slice(-3) // drops one character
    const queries = [
      'ar', 'artist', 'track', 'the', 'zzzzqq',
      album.slice(0, 10), track, typo(track), typo(artist),
      `${artist} ${track.slice(0, 12)}`, `${track} ${artist}`,
    ]
    const report: string[] = []
    let worst = 0
    for (const query of queries) {
      const key = matchKey(query)
      const times: string[] = []
      for (const kind of ['artist', 'album', 'track'] as LibraryKind[]) {
        const [row] = await db.transaction(async (tx) => {
          await tx.execute(seqScanOff)
          for (let run = 0; run < 2; run++) await tx.execute(libraryQuery(kind, user.id, key, 10))
          return tx.execute<{ 'QUERY PLAN': [{ 'Planning Time': number; 'Execution Time': number }] }>(sql`explain (analyze, format json) ${libraryQuery(kind, user.id, key, 10)}`)
        })
        const plan = row!['QUERY PLAN'][0]
        const ms = plan['Planning Time'] + plan['Execution Time']
        worst = Math.max(worst, ms)
        times.push(`${kind} ${ms.toFixed(1)}`)
      }
      const started = performance.now()
      const response = await app.inject({ url: `/api/v1/search?catalog=false&q=${encodeURIComponent(query)}`, headers: user.headers })
      expect(response.statusCode).toBe(200)
      report.push(`${JSON.stringify(query).padEnd(48)} ${times.join(' ms, ')} ms; route ${(performance.now() - started).toFixed(1)} ms`)
    }
    console.log(report.join('\n'))
    expect(worst).toBeLessThan(30)
  }, 120_000)

  it('ranks lyric matches through the lyric index', async () => {
    // Lines of six to ten words: the first twelve words common (like, the, that, you...), the
    // rest from a long tail, so stop-like words are in most lyrics as they are in real ones.
    await db.execute(sql`
      with vocab as (
        select array['like','the','that','you','i','and','me','my','it','oh','a','to'] ||
          array(select 'w' || md5(i::text)::varchar(6) from generate_series(1, 4000) i) as words
      ), chosen as (
        select r.id from recordings r where exists (select 1 from media_files f where f.recording_id = r.id) limit 20000
      )
      insert into lyrics (recording_id, plain, source)
      select c.id, (
        select string_agg((
          select string_agg(v.words[w.n * 0 + case when random() < 0.45 then 1 + floor(random() * 12)::int else 13 + floor(power(random(), 3) * 4000)::int end], ' ')
          from generate_series(1, 6 + (l.n + length(c.id::text)) % 5) w(n)), E'\n')
        from generate_series(1, 30) l(n)
      ), 'embedded'
      from chosen c, vocab v`)
    const [planted] = await db.execute<{ id: string }>(sql`select recording_id as id from lyrics order by recording_id limit 1`)
    // Words from the far end of the tail: in a few dozen lyrics each.
    await db.execute(sql`update lyrics set plain = plain || E'\nlike the w' || md5('3907')::varchar(6) || ' that you''ve w' || md5('3911')::varchar(6) || E'\n' where recording_id = ${planted!.id}`)
    await db.execute(sql`analyze lyrics`)
    const rare = (i: number) => `w${createHash('md5').update(String(i)).digest('hex').slice(0, 6)}`
    const queries = ['the you', 'like the that you', `like the ${rare(3907)} that you ${rare(3911)}`, `${rare(3000)} ${rare(3500)} ${rare(3999)}`, `${rare(1)} ${rare(2)}`, 'zzzzqq qqzz zzq']
    const unindexed: string[] = []
    const report: string[] = []
    for (const query of queries) {
      const [row] = await db.transaction(async (tx) => {
        await tx.execute(lyricCandidates(user.id, query, { scope: 'server', facets: {} }))
        return tx.execute<{ 'QUERY PLAN': [{ 'Planning Time': number; 'Execution Time': number; Plan: unknown }] }>(sql`explain (analyze, format json) ${lyricCandidates(user.id, query, { scope: 'server', facets: {} })}`)
      })
      const plan = row!['QUERY PLAN'][0]
      // Words in nearly every lyric are cheaper read in order than through the index; the planner knows (the column has statistics).
      const indexed = JSON.stringify(plan.Plan).includes('"Index Name":"lyrics_search"')
      if (!indexed) unindexed.push(query)
      const started = performance.now()
      const matches = await lyricMatches(user.id, query, { limit: 10, offset: 0, scope: 'server', facets: {} })
      const scored = performance.now() - started
      const route = performance.now()
      const response = await app.inject({ url: `/api/v1/search?catalog=false&q=${encodeURIComponent(query)}&scope=server`, headers: user.headers })
      expect(response.statusCode).toBe(200)
      report.push(`${JSON.stringify(query).padEnd(40)} candidates ${(plan['Planning Time'] + plan['Execution Time']).toFixed(1)} ms; Lyrics filter ${scored.toFixed(1)} ms; global search route ${(performance.now() - route).toFixed(1)} ms; ${indexed ? 'index' : 'no index'}; first ${matches[0]?.strength.toFixed(2) ?? '-'}`)
      if (query.includes(rare(3907))) expect(matches[0]?.id).toBe(planted!.id)
    }
    console.log(report.join('\n'))
    // Words in most lyrics are cheaper read in order than through the index, and the planner knows (the column has statistics).
    expect(unindexed.every((query) => query === 'the you' || query === 'like the that you' || query === `${rare(1)} ${rare(2)}`)).toBe(true)
  }, 300_000)
})
