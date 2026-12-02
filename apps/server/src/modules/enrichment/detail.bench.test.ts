/**
 * How long album and artist pages take with slow providers: a benchmark, not a test. It runs
 * only with `SQUIRMY_BENCH_DETAIL=1`:
 *
 *   SQUIRMY_BENCH_DETAIL=1 npx vitest run src/modules/enrichment/detail.bench.test.ts
 *
 * Providers are a fake: the recorded fixtures (`src/test/http/`) behind a latency (`DEEZER_MS`,
 * `MUSICBRAINZ_MS`), answering "not found" for what was never recorded (the albums warming
 * looks up), with MusicBrainz's real one-request-a-second spacing on; nothing reaches the network. Each
 * case is measured cold (no cached provider answers) and again while background work keeps
 * MusicBrainz busy (three job slots, each asking as fast as the rate limit lets it).
 *
 * "Time to songs" is what a person sees: until the page lists songs (an album) or releases
 * (an artist), following the page the way the client does: asking again every 3 s on the
 * code that polls, with `wait` on the code that has it.
 *
 * Written against what both the code before and after `wait` export, so it can measure both.
 */
import { readdir, readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '../../database/client.js'
import { albums, artists } from '../../database/schema.js'
import { rateLimit, setRateLimitsEnabled } from '../../lib/http.js'
import { updateServerSettings } from '../../lib/settings.js'
import { createFile } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createLibraryRoot, createUser } from '../../test/factories.js'
import type { HttpFixture } from '../../test/http.js'
import { albumStub, artistStub } from '../../test/enrichment-stubs.js'
import { albumDetail, artistDetail } from '../catalog/pages.js'
import * as detail from './detail.js'
import * as runner from './runner.js'

const enabled = process.env.SQUIRMY_BENCH_DETAIL === '1'
const reps = Number(process.env.BENCH_REPS ?? 10)
const deezerMs = Number(process.env.DEEZER_MS ?? 150)
const musicBrainzMs = Number(process.env.MUSICBRAINZ_MS ?? 400)
const out = process.env.BENCH_OUT

const radiohead = 'a74b1b7f-71a5-4011-9441-d0b5e4122711'
const okComputer = 'b1392450-e666-3926-a536-22c65f834433'
const okComputerDeezer = 14879699

type Api = {
  album: (userId: string, id: string, wait?: number) => Promise<{ discs: { tracks: unknown[] }[]; detailPending?: true }>
  artist: (userId: string, id: string, wait?: number) => Promise<{ sections: { items: unknown[] }[]; detailPending?: true }>
  hasWait: boolean
}
// Before `wait`, the pages took no options; passing one is harmless there.
const pages: Api = {
  album: (userId, id, wait) => (albumDetail as (u: string, i: string, o?: object) => ReturnType<Api['album']>)(userId, id, wait ? { waitMs: wait } : {}),
  artist: (userId, id, wait) => (artistDetail as (u: string, i: string, o?: object) => ReturnType<Api['artist']>)(userId, id, wait ? { waitMs: wait } : {}),
  hasWait: 'maxDetailWaitMs' in detail,
}

/** Background work in the lane jobs use, where there is one. */
async function inBackground(work: () => Promise<void>) {
  const lane = await import('../../lib/lane.js').catch(() => null)
  return lane ? lane.inLane('background', work) : work()
}

function percentile(values: readonly number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!
}

describe.skipIf(!enabled)('detail page benchmark', () => {
  useTestDatabase()
  let userId = ''
  const results: Record<string, { firstMs: number[]; songsMs: number[] }> = {}
  let busy = false
  let workers: Promise<void>[] = []

  beforeAll(async () => {
    userId = (await createUser()).id
    const fixtures = new Map<string, HttpFixture['response']>()
    for (const provider of ['enrichment', 'musicbrainz', 'deezer', 'wikidata', 'fanart', 'listenbrainz', 'coverart']) {
      const directory = new URL(`../../test/http/${provider}/`, import.meta.url)
      for (const file of await readdir(directory)) {
        if (!file.endsWith('.json')) continue
        const fixture = JSON.parse(await readFile(new URL(file, directory), 'utf8')) as HttpFixture
        fixtures.set(`${fixture.request.method} ${fixture.request.url}`, fixture.response)
      }
    }
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString()
      const deezer = url.includes('deezer.com')
      await sleep(url.includes('musicbrainz.org') ? musicBrainzMs : deezer ? deezerMs : 100)
      const found = fixtures.get(`${(init?.method ?? 'GET').toUpperCase()} ${url}`)
      if (!found) return deezer ? Response.json({ error: { type: 'DataException', message: 'no data', code: 800 } }) : new Response('{}', { status: 404 })
      const body = found.base64 !== undefined ? Buffer.from(found.base64, 'base64') : found.json !== undefined ? JSON.stringify(found.json) : (found.text ?? '')
      return new Response([204, 304].includes(found.status) ? null : body, { status: found.status, headers: found.headers })
    })
    setRateLimitsEnabled(true)
    // Covers and Wikidata are not what a page waits for.
    await updateServerSettings({ coverArtArchiveEnabled: false })
    runner.setDetailBudget(4000)
    if ('resetDetailBudget' in runner) (runner as { resetDetailBudget: () => void }).resetDetailBudget()
    if ('setDetailWarming' in detail) (detail as { setDetailWarming: (on: boolean) => void }).setDetailWarming(true)
  })
  afterAll(async () => {
    busy = false
    await Promise.all(workers)
    const lines = [`| case | n | first answer p50 | p95 | time to songs p50 | p95 |`, `|---|---|---|---|---|---|`]
    for (const [name, { firstMs, songsMs }] of Object.entries(results)) {
      lines.push(`| ${name} | ${firstMs.length} | ${percentile(firstMs, 50)} | ${percentile(firstMs, 95)} | ${percentile(songsMs, 50)} | ${percentile(songsMs, 95)} |`)
    }
    console.info(`\n${lines.join('\n')}\n(Deezer ${deezerMs} ms, MusicBrainz ${musicBrainzMs} ms a request; wait: ${pages.hasWait})`)
    if (out) await import('node:fs/promises').then((fs) => fs.writeFile(out, JSON.stringify({ deezerMs, musicBrainzMs, hasWait: pages.hasWait, results }, null, 2)))
  })

  /** Three job slots asking MusicBrainz as fast as its limit lets them. */
  function keepMusicBrainzBusy(on: boolean) {
    busy = on
    if (!on) return Promise.all(workers).then(() => { workers = [] })
    workers = [0, 1, 2].map(() => inBackground(async () => {
      while (busy) await rateLimit('musicbrainz', 1100)
    }))
    return sleep(1200)
  }

  async function reset() {
    await db.execute(sql`truncate albums, artists, recordings, releases, release_tracks, external_ids, http_cache, media_files cascade`)
  }

  /** Follows the page as the client does until `shows` says it has what the person came for. */
  async function follow<T extends { detailPending?: true }>(open: (wait?: number) => Promise<T>, shows: (page: T) => boolean) {
    const started = Date.now()
    let page = await open()
    const firstMs = Date.now() - started
    while (!shows(page) && page.detailPending && Date.now() - started < 60_000) {
      if (pages.hasWait) page = await open(15_000)
      else {
        await sleep(3000)
        page = await open()
      }
    }
    return { firstMs, songsMs: shows(page) ? Date.now() - started : Infinity }
  }

  const hasSongs = (page: Awaited<ReturnType<Api['album']>>) => page.discs.some((disc) => disc.tracks.length > 0)
  const hasReleases = (page: Awaited<ReturnType<Api['artist']>>) => page.sections.some((section) => section.items.length > 0)

  /** A library album fetched long ago: its files are on the canonical MusicBrainz release. */
  async function staleLibraryAlbum() {
    const { albumId } = await albumStub({ title: 'OK Computer', artist: 'Radiohead', mbid: okComputer })
    await updateServerSettings({ deezerEnabled: false })
    await detail.albumDetailRun(albumId)
    await updateServerSettings({ deezerEnabled: true })
    const root = await createLibraryRoot()
    const tracks = await db.execute<{ id: string }>(sql`
      select rt.recording_id as id from albums a join release_tracks rt on rt.release_id = a.canonical_release_id where a.id = ${albumId}`)
    for (const track of tracks) await createFile({ rootId: root.id, recordingId: track.id, albumId })
    await db.update(albums).set({ fetchedAt: new Date(Date.now() - 31 * 86_400_000) })
    await db.execute(sql`truncate http_cache`)
    return albumId
  }

  /** A release an artist page lists that nobody opened: no track list yet. */
  async function discographyStub() {
    const { albumId } = await albumStub({ title: 'OK Computer', artist: 'Radiohead', mbid: okComputer, deezerId: okComputerDeezer })
    return albumId
  }

  /** A library artist filled in long ago. */
  async function staleLibraryArtist() {
    const artistId = await artistStub({ name: 'Radiohead', mbid: radiohead, deezerId: 399 })
    await detail.artistDetailRun(artistId)
    const [row] = await db.execute<{ id: string }>(sql`select id from albums where primary_artist_id = ${artistId} limit 1`)
    const root = await createLibraryRoot()
    const [recording] = await db.execute<{ id: string }>(sql`select id from recordings limit 1`)
    if (row && recording) await createFile({ rootId: root.id, recordingId: recording.id, albumId: row.id })
    await db.update(artists).set({ fetchedAt: new Date(Date.now() - 31 * 86_400_000) })
    await db.execute(sql`truncate http_cache`)
    return artistId
  }

  type Case = { name: string; setup: () => Promise<string>; open: (id: string) => Promise<{ firstMs: number; songsMs: number }>; finish: (id: string) => Promise<void> }
  const openAlbum = (id: string) => follow((wait) => pages.album(userId, id, wait), hasSongs)
  const cases: Case[] = [
    { name: 'stale library album', setup: staleLibraryAlbum, open: openAlbum, finish: detail.albumDetailRun },
    { name: 'discography stub album', setup: discographyStub, open: openAlbum, finish: detail.albumDetailRun },
    {
      // No Deezer copy (Deezer off here): the songs come from MusicBrainz, where background work queues too.
      name: 'MusicBrainz-only stub album',
      setup: async () => {
        await updateServerSettings({ deezerEnabled: false })
        return (await albumStub({ title: 'Miraculé', artist: 'Niro', mbid: 'a6ccb4c7-5d38-4140-8482-14fc4db43480' })).albumId
      },
      open: openAlbum,
      finish: async (id) => {
        await detail.albumDetailRun(id)
        await updateServerSettings({ deezerEnabled: true })
      },
    },
    {
      name: 'warmed stub album',
      setup: discographyStub,
      open: async (id) => {
        // The artist page that lists it was served (after: warms it; before: nothing did).
        if ('warmAlbums' in detail) await (detail as { warmAlbums: (ids: string[]) => Promise<void> }).warmAlbums([id])
        // The person reads the artist page for a moment, then taps the album.
        await sleep(1500)
        return openAlbum(id)
      },
      finish: detail.albumDetailRun,
    },
    {
      name: 'stale library artist',
      setup: staleLibraryArtist,
      open: (id) => follow((wait) => pages.artist(userId, id, wait), hasReleases),
      finish: detail.artistDetailRun,
    },
  ]

  for (const busyMusicBrainz of [false, true]) {
    for (const one of cases) {
      it(`${one.name}${busyMusicBrainz ? ', MusicBrainz busy' : ''}`, async () => {
        const name = `${one.name}${busyMusicBrainz ? ', MusicBrainz busy with jobs' : ''}`
        results[name] = { firstMs: [], songsMs: [] }
        for (let rep = 0; rep < reps; rep++) {
          await reset()
          const id = await one.setup()
          // The background load runs while the page is opened and followed.
          if (busyMusicBrainz) await keepMusicBrainzBusy(true)
          const { firstMs, songsMs } = await one.open(id)
          if (busyMusicBrainz) await keepMusicBrainzBusy(false)
          await one.finish(id)
          results[name]!.firstMs.push(firstMs)
          results[name]!.songsMs.push(songsMs)
        }
        expect(results[name]!.firstMs).toHaveLength(reps)
      }, 30 * 60_000)
    }
  }
})
