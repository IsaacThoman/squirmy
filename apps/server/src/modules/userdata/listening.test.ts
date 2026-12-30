import { Listening } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { historyImportedPlays, plays, recordingArtists } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { body, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { getListening, listeningStatement } from './listening.js'

const minute = 60_000
const day = 24 * 60 * minute

describe('GET /me/listening', () => {
  useTestDatabase()
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>
  let other: Awaited<ReturnType<typeof signIn>>

  const play = (userId: string, recordingId: string, startedAt: Date, extra: Partial<typeof plays.$inferInsert> = {}) =>
    db.insert(plays).values({ id: newId(), userId, recordingId, startedAt, msPlayed: 3 * minute, completed: true, ...extra })
  const imported = (startedAt: Date, extra: Partial<typeof historyImportedPlays.$inferInsert> = {}) => db.insert(historyImportedPlays).values({
    id: newId(), userId: user.id, source: 'lastfm', fingerprint: newId(), startedAt,
    title: 'Lost Song', artist: 'Lost Band', album: 'Lost Album', trackKey: 'lost band|lost song', artistKey: 'lost band', albumKey: 'lost band|lost album', ...extra,
  })
  const get = async (query: string, as = user) => body(await app.inject({ url: `/api/v1/me/listening?${query}`, headers: as.headers }), Listening)
  const nonzero = (stats: Listening) => stats.timeline.filter(slot => slot.plays > 0)

  beforeAll(async () => {
    app = await buildApp()
    user = await signIn()
    other = await signIn()
  })
  beforeEach(async () => {
    await db.delete(plays)
    await db.delete(historyImportedPlays)
  })
  afterAll(async () => { await app.close() })

  it('ranks only the user’s own plays, without skips, and counts a duet for both artists once in the totals', async () => {
    const first = await createAlbum({ title: 'First', owned: true })
    const second = await createAlbum({ title: 'Second', owned: true })
    const guest = await createArtist({ name: 'Guest' })
    const [a, b] = [first.tracks[0]!.recordingId, second.tracks[0]!.recordingId]
    await db.insert(recordingArtists).values({ recordingId: a, artistId: guest.id, position: 9, creditedName: 'Guest' })
    const at = (n: number) => new Date(Date.now() - n * minute)
    for (const n of [10, 20, 30]) await play(user.id, a, at(n), { albumId: first.albumId })
    await play(user.id, b, at(40), { albumId: second.albumId })
    await play(user.id, b, at(50), { albumId: second.albumId, skipped: true, msPlayed: 1000 })
    for (const n of [1, 2, 3, 4]) await play(other.id, b, at(n), { albumId: second.albumId })

    const stats = await get('period=week')
    expect(stats).toMatchObject({ plays: 4, msPlayed: 12 * minute, unit: 'day' })
    expect(stats.timeline).toHaveLength(7)
    expect(stats.tracks.map(({ track, plays }) => [track?.id, plays])).toEqual([[a, 3], [b, 1]])
    expect(stats.albums.map(({ album, plays }) => [album?.id, plays])).toEqual([[first.albumId, 3], [second.albumId, 1]])
    expect(stats.artists.find(({ name }) => name === 'Guest')).toMatchObject({ plays: 3, artist: { id: guest.id } })
    expect((await get('period=week', other)).plays).toBe(4)
    expect((await app.inject({ url: '/api/v1/me/listening' })).statusCode).toBe(401)
  })

  it('starts days at midnight in the time zone asked for, across a clock change', async () => {
    const { tracks: [track] } = await createAlbum({ owned: true })
    const id = track!.recordingId
    // 23:30 on Oct 31 and 00:30 on Nov 1 in New York; the clocks go back at 2:00 on Nov 1, 2026.
    await play(user.id, id, new Date('2026-11-01T03:30:00Z'))
    await play(user.id, id, new Date('2026-11-01T04:30:00Z'))
    // 23:30 on Nov 1, now five hours behind.
    await play(user.id, id, new Date('2026-11-02T04:30:00Z'))
    await play(user.id, id, new Date('2026-11-02T05:30:00Z'))
    const dates = async (tz: string) => {
      const [row] = await db.execute<{ timeline: { date: string; plays: number }[] }>(listeningStatement(user.id, tz, { start: '2026-10-31', end: '2026-11-02', unit: 'day' }))
      return row!.timeline.map(({ date, plays }) => [date, plays])
    }
    expect(await dates('America/New_York')).toEqual([['2026-10-31', 1], ['2026-11-01', 2], ['2026-11-02', 1]])
    expect(await dates('UTC')).toEqual([['2026-10-31', 0], ['2026-11-01', 2], ['2026-11-02', 2]])
    expect((await app.inject({ url: '/api/v1/me/listening?tz=Mars/Base', headers: user.headers })).statusCode).toBe(400)
  })

  it('covers each period from its first day, with quiet ones as zeros', async () => {
    const { tracks: [track] } = await createAlbum({ owned: true })
    const id = track!.recordingId
    const now = Date.now()
    for (const ago of [0.001, 8, 40, 400]) await play(user.id, id, new Date(now - ago * day))
    expect(await get('period=week')).toMatchObject({ plays: 1 })
    const month = await get('period=month')
    expect([month.plays, month.timeline.length]).toEqual([2, 30])
    const year = await get('period=year')
    expect([year.plays, year.timeline.length, year.unit]).toEqual([3, 12, 'month'])
    const all = await get('period=all')
    expect([all.plays, all.unit]).toEqual([4, 'month'])
    expect(all.timeline[0]!.plays).toBe(1)

    await play(user.id, id, new Date(now - 5 * 366 * day))
    const years = await get('period=all')
    expect([years.unit, years.plays]).toEqual(['year', 5])
    expect(nonzero(years).length).toBeLessThan(years.timeline.length)
  })

  it('counts imported listens for music the server does not know, by name', async () => {
    await imported(new Date(Date.now() - minute))
    await imported(new Date(Date.now() - 2 * minute), { msPlayed: minute })
    await imported(new Date(Date.now() - 3 * minute), { skipped: true })
    const stats = await get('period=all')
    expect(stats).toMatchObject({ plays: 2, msPlayed: minute })
    expect(stats.tracks).toEqual([{ key: 'text:lost band|lost song', name: 'Lost Song', credit: 'Lost Band', plays: 2, track: null }])
    expect(stats.artists).toMatchObject([{ name: 'Lost Band', plays: 2, artist: null }])
    expect(stats.albums).toMatchObject([{ name: 'Lost Album', plays: 2, album: null }])

    const known = await createArtist({ name: 'Lost Band' })
    expect((await getListening(user.id, { period: 'all', tz: 'UTC' })).artists).toMatchObject([{ plays: 2, artist: { id: known.id } }])
    await db.delete(historyImportedPlays).where(eq(historyImportedPlays.userId, user.id))
    expect(await getListening(user.id, { period: 'all', tz: 'UTC' })).toMatchObject({ plays: 0, timeline: [] })
  })
})
