import { Lyrics, queryKeys } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { httpCache, lyrics, recordings } from '../../database/schema.js'
import { startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { useHttpFixtures } from '../../test/http.js'
import { listenRealtime } from '../../test/realtime.js'
import { lyricsRun } from './detail.js'
import { resetDetailBudget, setDetailBudget } from './runner.js'

/** Holds every provider request until `open` is called. */
function holdRequests() {
  const fixtures = globalThis.fetch
  let open: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    await gate
    return fixtures(...args)
  })
  return open
}

/** Waits until the realtime channel has carried `key`. */
async function sent(keys: unknown[][], key: readonly unknown[]) {
  await vi.waitFor(() => expect(keys).toContainEqual([...key]))
}

describe('lyrics lookups', () => {
  useTestDatabase()
  useHttpFixtures('lrclib')
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>

  beforeAll(async () => {
    await startJobs({ work: false })
    app = await buildApp()
    user = await signIn()
  })
  beforeEach(async () => {
    setDetailBudget(60_000)
    // Each test's lookup reaches LRCLIB, where its held requests wait.
    await db.delete(httpCache)
  })
  afterAll(async () => {
    resetDetailBudget()
    await app.close()
    await stopJobs()
  })

  const lyricsOf = (id: string) => app.inject({ url: `/api/v1/tracks/${id}/lyrics`, headers: user.headers })

  async function toneRecording() {
    const artistId = (await createArtist({ name: 'Squirmy Fixture Band' })).id
    const id = newId()
    await db.insert(recordings).values({
      id, title: 'Quiet Test Tone', artistCredit: 'Squirmy Fixture Band', primaryArtistId: artistId, durationMs: 2000,
      titleKey: matchKey('Quiet Test Tone'), matchKey: creditKey('Squirmy Fixture Band', 'Quiet Test Tone'),
    })
    return id
  }

  it('says a lookup that outlasts the budget is pending, not that there are none, then serves what it found', async () => {
    const artist = await createArtist({ name: 'Radiohead' })
    const album = await createAlbum({ title: 'OK Computer', artist, owned: true, tracks: [{ title: 'Karma Police', durationMs: 264_000 }] })
    const karma = album.tracks[0]!.recordingId
    const realtime = await listenRealtime()
    try {
      const open = holdRequests()
      setDetailBudget(300)

      const started = Date.now()
      const pending = body(await lyricsOf(karma), Lyrics)
      expect(Date.now() - started).toBeLessThan(2000)
      expect(pending).toEqual({ trackId: karma, synced: null, plain: null, instrumental: false, source: 'lrclib', lines: [], pending: true })
      // Asked again while the lookup runs, it answers at once, still pending.
      const again = Date.now()
      expect(body(await lyricsOf(karma), Lyrics).pending).toBe(true)
      expect(Date.now() - again).toBeLessThan(500)

      open()
      await lyricsRun(karma)
      await sent(realtime.keys, queryKeys.lyrics(karma))
      const found = body(await lyricsOf(karma), Lyrics)
      expect(found.pending).toBeUndefined()
      expect(found.lines.length).toBeGreaterThan(0)
    } finally {
      await realtime.stop()
    }
  })

  it('holds a request asked with wait on the lookup, and answers when it ends', async () => {
    const tone = await toneRecording()
    const open = holdRequests()
    setDetailBudget(300)
    expect(body(await lyricsOf(tone), Lyrics).pending).toBe(true)

    const started = Date.now()
    const waiting = app.inject({ url: `/api/v1/tracks/${tone}/lyrics?wait=10000`, headers: user.headers })
    setTimeout(open, 500)
    expect(errorCode(await waiting, 404)).toBe('lyrics_not_found')
    expect(Date.now() - started).toBeGreaterThanOrEqual(400)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('answers a wait with pending still when the lookup outlasts it', async () => {
    const tone = await toneRecording()
    const open = holdRequests()
    setDetailBudget(300)
    try {
      const started = Date.now()
      expect(body(await app.inject({ url: `/api/v1/tracks/${tone}/lyrics?wait=800`, headers: user.headers }), Lyrics).pending).toBe(true)
      expect(Date.now() - started).toBeGreaterThanOrEqual(700)
    } finally {
      open()
      await lyricsRun(tone)
    }
  })

  it('tells clients waiting on a lookup that found nothing, without touching the track', async () => {
    const tone = await toneRecording()
    const realtime = await listenRealtime()
    try {
      const open = holdRequests()
      setDetailBudget(300)
      expect(body(await lyricsOf(tone), Lyrics).pending).toBe(true)

      open()
      await lyricsRun(tone)
      await sent(realtime.keys, queryKeys.lyrics(tone))
      expect(realtime.keys).not.toContainEqual([...queryKeys.track(tone)])
      expect(errorCode(await lyricsOf(tone), 404)).toBe('lyrics_not_found')
    } finally {
      await realtime.stop()
    }
  })

  it('answers none at once with an old miss being checked again, and says nothing when it misses again', async () => {
    const tone = await toneRecording()
    await db.insert(lyrics).values({ recordingId: tone, source: 'none', fetchedAt: new Date(Date.now() - 31 * 86_400_000) })
    const realtime = await listenRealtime()
    try {
      const open = holdRequests()
      setDetailBudget(300)
      // The marker stands until the new lookup says otherwise.
      expect(errorCode(await lyricsOf(tone), 404)).toBe('lyrics_not_found')

      open()
      await lyricsRun(tone)
      expect(realtime.keys).not.toContainEqual([...queryKeys.lyrics(tone)])
      const [marker] = await db.select().from(lyrics).where(eq(lyrics.recordingId, tone))
      expect(marker!.fetchedAt.getTime()).toBeGreaterThan(Date.now() - 60_000)
    } finally {
      await realtime.stop()
    }
  })
})
