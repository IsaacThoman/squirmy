import { HomeResponse, LibraryItemPage, MixDetail, type HomeItem, type HomeSection, type LibraryItem, type PlaybackContext } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albums, blockedArtists, collectionPlays, homePicks, likes, plays, playlistCollaborators, playlistItems, playlists, sonicHints } from '../../database/schema.js'
import { drainJobs, jobs, startJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, signIn } from '../../test/api.js'
import { createAsset } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { listMixes, saveMixes } from '../radio/index.js'
import { recordCollectionPlay } from '../sessions/collection-plays.js'
import { byTimeOfDay, daypartFit, daypartHours, fitOf } from './home.js'
import { homePicksDue } from './home-picks.js'
import { catalogModule } from './index.js'

const covered = vi.hoisted(() => new Set<string>())
const similar = vi.hoisted(() => ({ artists: [] as { artistId: string; name: string; score: number }[] }))
vi.mock('../radio/similar.js', () => ({ similarArtists: vi.fn(async () => similar.artists) }))
vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async (ids: readonly string[]) => new Set(ids.filter(id => covered.has(id)))),
  requestRecording: vi.fn(async () => {}),
}))
vi.mock('../../jobs/index.js', async (importOriginal) => ({ ...(await importOriginal<object>()), schedule: vi.fn(async () => {}) }))

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

type Play = { userId: string; recordingId: string; albumId: string | null; at: number; context?: [string, string | null]; completed?: boolean; skipped?: boolean }
async function play({ userId, recordingId, albumId, at, context, completed = true, skipped = false }: Play) {
  await db.insert(plays).values({
    id: newId(), userId, recordingId, albumId, startedAt: new Date(Date.now() - at), msPlayed: skipped ? 2000 : 120_000,
    completed: completed && !skipped, skipped, contextType: context?.[0] ?? null, contextId: context?.[1] ?? null,
  })
}

/** An Etc zone whose local hour is `hour` now. Etc zones have no daylight saving time. */
function zoneAt(hour: number) {
  let offset = hour - new Date().getUTCHours()
  if (offset > 14) offset -= 24
  if (offset < -12) offset += 24
  // Etc/GMT signs are inverted: Etc/GMT-2 is two hours ahead of UTC.
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`
}

const ids = (sections: HomeSection[]) => sections.map((section) => section.id)
const section = <K extends HomeSection['kind']>(sections: HomeSection[], id: string, kind: K) => {
  const found = sections.find((one) => one.id === id)
  expect(found?.kind, id).toBe(kind)
  return found as Extract<HomeSection, { kind: K }>
}

describe('time of day', () => {
  it('tells the part of the day where the user is', () => {
    const at = new Date('2026-11-28T13:30:00Z')
    expect(daypartHours('UTC', at)).toContain(13)
    expect(daypartHours('Asia/Tokyo', at)).toContain(22)
    expect(daypartHours('America/New_York', at)).toContain(8)
    expect(daypartHours('Not/A_Zone', at)).toBeNull()
  })

  it('tells how much of each artist’s listening is at this part of the day where the user is', () => {
    const hours = (plays: Record<number, number>) => Array.from({ length: 24 }, (_, hour) => plays[hour] ?? 0)
    // 13:30 UTC is 08:30 in New York: morning there is 10:00 to 16:59 UTC.
    const hourly = { morning: hours({ 10: 8, 16: 12 }), mixed: hours({ 12: 6, 2: 6 }), night: hours({ 2: 30 }), rare: hours({ 11: 2 }) }
    const at = new Date('2026-11-28T13:30:00Z')
    expect(daypartFit(hourly, 'America/New_York', at)).toEqual(new Map([['morning', 1], ['mixed', 0.5], ['night', 0]]))
    // Late night in Tokyo (22:30) is 13:00 to 19:59 UTC.
    expect(daypartFit(hourly, 'Asia/Tokyo', at)?.get('morning')).toBe(0.6)
    // Too few plays at this part of the day to go by.
    expect(daypartFit({ night: hours({ 2: 30, 12: 2 }) }, 'America/New_York', at)).toBeNull()
  })

  it('fits a rail by the mean of its cards, leaving out what it cannot tell', () => {
    const fit = new Map([['a', 1], ['b', 0], ['c', 0.5]])
    expect(fitOf(fit, [['a'], ['b']])).toBe(0.5)
    expect(fitOf(fit, [['a', 'c'], ['unknown']])).toBe(0.75)
    expect(fitOf(fit, [['unknown']])).toBe(0)
  })

  it('moves items only by a clear difference, keeping their order otherwise', () => {
    const shares: Record<string, number> = { a: 0.1, b: 0.05, c: 0.6, d: 0.2 }
    expect(byTimeOfDay(['a', 'b', 'c', 'd'], (item) => shares[item]!)).toEqual(['c', 'd', 'a', 'b'])
    expect(byTimeOfDay(['a', 'b'], () => 0)).toEqual(['a', 'b'])
  })
})

describe('personal home', () => {
  useTestDatabase()
  let app: FastifyInstance

  async function shelf(name: string, genre: string) {
    const artist = await createArtist({ name })
    const album = await createAlbum({ artist, owned: true, title: `${name} LP`, tracks: Array.from({ length: 6 }, (_, n) => ({ title: `${name} ${n + 1}` })) })
    await db.update(albums).set({ genres: [genre], artworkAssetId: (await createAsset()).id }).where(eq(albums.id, album.albumId))
    return { artist, albumId: album.albumId, tracks: album.tracks.map((track) => ({ recordingId: track.recordingId, albumId: album.albumId })) }
  }

  const homeOf = async (user: { headers: Record<string, string> }, query = '') =>
    body(await app.inject({ url: `/api/v1/home?${query}`, headers: user.headers }), HomeResponse).sections

  beforeAll(async () => {
    await updateServerSettings({ deezerEnabled: false })
    app = await buildApp()
    await catalogModule.jobs!(jobs)
    await startJobs({ work: true })
  })
  afterAll(async () => {
    await app.close()
  })

  it('shows a new listener the server’s music', async () => {
    const fresh = await signIn()
    expect(await homeOf(fresh)).toEqual([])
    await shelf('Opening Act', 'pop')
    expect(ids(await homeOf(fresh))).toEqual(['stations', 'recently-added'])
    // Nothing played: no run is due, so none is queued.
    expect(await homePicksDue(fresh.id, undefined, 0)).toBe(false)
  })

  it('shows an on-demand station only when its song is covered and the listener may fetch it', async () => {
    const album = await createAlbum({ year: 1986, owned: false, tracks: [{ title: 'Open air' }] })
    const [track] = album.tracks
    await db.insert(sonicHints).values({ recordingId: track!.recordingId, deezerBpm: 90 })
    const requester = await signIn({ role: 'member', canAcquire: true })
    const listener = await signIn({ role: 'member', canAcquire: false })
    const cards = async (user: typeof listener, tz = '') => section(await homeOf(user, `tz=${encodeURIComponent(tz)}`), 'stations', 'stations').stations
    expect((await cards(requester)).map(station => station.id)).toEqual(['preset:deep-cuts', 'preset:decade:2020'])
    covered.add(track!.recordingId)
    try {
      expect((await cards(listener)).map(station => station.id)).toEqual(['preset:deep-cuts', 'preset:decade:2020'])
      const stations = await cards(requester)
      expect(stations.find(station => station.id === 'preset:mood:focus')).toMatchObject({ startTrackId: track!.recordingId, artwork: null })
      expect(stations.map(station => station.id)).toEqual(['preset:mood:focus', 'preset:mood:late_night', 'preset:deep-cuts', 'preset:decade:2020'])
      const evening = await cards(requester, zoneAt(20))
      expect(evening.slice(0, 2).map(station => station.id)).toEqual(['preset:mood:late_night', 'preset:mood:focus'])
    } finally {
      covered.delete(track!.recordingId)
    }
  })

  /** Starts playback from `context` `minutes` ago, as a `playTracks` command does. */
  const startFrom = (userId: string, context: Omit<PlaybackContext, 'title'>, minutes: number) =>
    recordCollectionPlay(userId, { title: null, ...context }, Date.now() - minutes * 60_000)

  const describeItem = (item: HomeItem) => {
    switch (item.kind) {
      case 'album': return `album ${item.album.title}`
      case 'artist': return `artist ${item.artist.name}`
      case 'playlist': return `playlist ${item.playlist.name}`
      case 'liked': return 'liked'
      case 'mix': return `mix ${item.mix.name}`
      case 'radio': return `radio ${item.radio.seed} ${item.radio.title}`
      case 'station': return `station ${item.station.id}`
    }
  }
  const describeLibraryItem = (item: LibraryItem) => {
    switch (item.kind) {
      case 'album': return `album ${item.album.title}`
      case 'artist': return `artist ${item.artist.name}`
      case 'playlist': return `playlist ${item.playlist.name}`
      case 'liked': return 'liked'
    }
  }

  it('jumps back into where playback last started, in the Library’s Recently played order, saved or not', async () => {
    const user = await signIn()
    const other = await signIn()
    const u = user.id
    const [a, b, c, d, blocked] = [
      await shelf('Place A', 'rock'), await shelf('Place B', 'rock'), await shelf('Place C', 'rock'), await shelf('Place D', 'rock'), await shelf('Blocked', 'rock'),
    ]
    const stub = await createAlbum({ owned: false, title: 'Nothing To Play', tracks: [{ title: 'Unheard' }] })
    const [mine, theirs, shared, gone] = [newId(), newId(), newId(), newId()]
    await db.insert(playlists).values([
      { id: mine, ownerId: u, name: 'Mine' },
      { id: theirs, ownerId: other.id, name: 'Private' },
      { id: shared, ownerId: other.id, name: 'Shared' },
      { id: gone, ownerId: u, name: 'Gone' },
    ])
    await db.insert(playlistCollaborators).values({ playlistId: shared, userId: u, canEdit: false })
    await db.insert(playlistItems).values({ id: newId(), playlistId: mine, position: 0, ...b.tracks[0]! })
    await saveMixes(u, [{ label: 'Rock', artistIds: [a.artist.id], tracks: a.tracks.map((track) => ({ id: track.recordingId, albumId: track.albumId, durationMs: 1000 })) }])
    const [mix] = await listMixes(u)
    await db.insert(blockedArtists).values({ userId: u, artistId: blocked.artist.id })

    await startFrom(u, { type: 'album', id: a.albumId }, 60)
    await startFrom(u, { type: 'playlist', id: mine }, 55)
    await startFrom(u, { type: 'playlist', id: gone }, 52)
    await startFrom(u, { type: 'playlist', id: theirs }, 50)
    await startFrom(u, { type: 'playlist', id: shared }, 45)
    await startFrom(u, { type: 'radio', id: `artist:${c.artist.id}` }, 40)
    await startFrom(u, { type: 'radio', id: `track:${d.tracks[0]!.recordingId}` }, 38)
    await startFrom(u, { type: 'mix', id: mix!.mix.id }, 30)
    await startFrom(u, { type: 'album', id: blocked.albumId }, 28)
    await startFrom(u, { type: 'artist', id: blocked.artist.id }, 27)
    await startFrom(u, { type: 'radio', id: `track:${blocked.tracks[0]!.recordingId}` }, 26)
    await startFrom(u, { type: 'album', id: stub.albumId }, 25)
    await startFrom(u, { type: 'liked', id: null }, 20)
    await startFrom(u, { type: 'artist', id: b.artist.id }, 15)
    // Songs started from Search or a song row on Home name no place, whatever album they are on.
    await startFrom(u, { type: 'search', id: null }, 12)
    await play({ userId: u, ...d.tracks[1]!, at: 12 * 60_000, context: ['search', null] })
    await play({ userId: u, ...d.tracks[2]!, at: 11 * 60_000, context: ['other', 'most-played'] })
    // Saving an album counts as playing it, as in the Library.
    await db.insert(likes).values({ userId: u, entityType: 'album', entityId: c.albumId })
    await db.insert(collectionPlays).values({ userId: u, entityType: 'album', entityId: c.albumId, playedAt: new Date(Date.now() - 10 * 60_000) })
    await db.delete(playlists).where(eq(playlists.id, gone))

    const jump = section(await homeOf(user), 'jump-back-in', 'items')
    expect(jump.title).toBe('Jump back in')
    expect(jump.items.map(describeItem)).toEqual([
      'album Place C LP', 'artist Place B', 'liked', 'mix Mix 1 · Rock', 'radio track Place D 1', 'radio artist Place C',
      'playlist Shared', 'playlist Mine', 'album Place A LP',
    ])
    // A Home mix has no seed.
    expect(jump.items.find((item) => item.kind === 'mix')).toMatchObject({ mix: { seed: null } })
    // The Library's Recently played is the same order over what the library holds.
    const library = body(await app.inject({ url: '/api/v1/library/items?sort=played&limit=50', headers: user.headers }), LibraryItemPage)
    const libraryPlayed = library.items.filter((item) => item.playedAt).map(describeLibraryItem)
    expect(libraryPlayed).toEqual(['album Place C LP', 'liked', 'playlist Shared', 'playlist Mine'])
    expect(jump.items.map(describeItem).filter((one) => libraryPlayed.includes(one))).toEqual(libraryPlayed)

    // Starting playback from a place again brings it to the front.
    await startFrom(u, { type: 'playlist', id: mine }, 0)
    expect(section(await homeOf(user), 'jump-back-in', 'items').items.map(describeItem).slice(0, 2)).toEqual(['playlist Mine', 'album Place C LP'])
  })

  it('jumps back into a Similar songs mix played from', async () => {
    const user = await signIn()
    const seed = (await shelf('Similar A', 'rock')).tracks[0]!
    await shelf('Similar B', 'rock')
    const mix = body(await app.inject({ url: `/api/v1/mixes/track/${seed.recordingId}`, headers: user.headers }), MixDetail)
    await startFrom(user.id, { type: 'mix', id: mix.id }, 5)
    const jump = section(await homeOf(user), 'jump-back-in', 'items')
    expect(jump.items[0]).toMatchObject({ kind: 'mix', mix: { id: mix.id, name: 'Similar to Similar A 1', seed: { type: 'track', id: seed.recordingId }, trackCount: mix.trackCount } })
  })

  it('makes the day’s picks in the background, then shows them', async () => {
    const user = await signIn()
    const folk = [await shelf('Folk One', 'folk'), await shelf('Folk Two', 'folk')]
    const techno = [await shelf('Techno One', 'techno'), await shelf('Techno Two', 'techno')]
    const like = [await shelf('Like One', 'folk'), await shelf('Like Two', 'folk'), await shelf('Like Three', 'folk')]
    similar.artists = [...like.map((one, index) => ({ artistId: one.artist.id, name: one.artist.name, score: 1 - index / 10 })), { artistId: newId(), name: 'Gone', score: 0.1 }]
    const u = user.id
    // Folk an hour before this time of day, techno an hour after it. Where it is 11:00 now,
    // folk is the morning's listening (10:00) and techno the afternoon's (12:00); where it is
    // 05:00, folk is the night's (04:00) and techno the morning's (06:00). Techno is played more.
    const folkHour = zoneAt(11)
    const technoHour = zoneAt(5)
    for (let day = 1; day <= 6; day++) {
      for (const one of folk) await play({ userId: u, ...one.tracks[day % 6]!, at: day * DAY + HOUR })
      for (const one of techno) for (const track of one.tracks.slice(0, 2)) await play({ userId: u, ...track, at: day * DAY - HOUR })
    }
    // Played a lot eight months ago and not since: rediscovered. Played since, or too long ago: not.
    const forgotten = await shelf('Forgotten', 'jazz')
    for (let n = 0; n < 3; n++) {
      await play({ userId: u, ...forgotten.tracks[0]!, at: 240 * DAY + n * HOUR })
      await play({ userId: u, ...forgotten.tracks[1]!, at: 240 * DAY + n * HOUR })
      await play({ userId: u, ...forgotten.tracks[2]!, at: 900 * DAY + n * HOUR })
    }
    await play({ userId: u, ...forgotten.tracks[1]!, at: 3 * DAY })
    await startFrom(u, { type: 'album', id: folk[0]!.albumId }, 60)

    // The first Home has no picks yet and queues their run.
    const first = await homeOf(user, `tz=${encodeURIComponent(folkHour)}`)
    expect(ids(first)).not.toContain('made-for-you')
    await drainJobs()
    const [picks] = await db.select().from(homePicks).where(eq(homePicks.userId, u))
    expect(picks).toBeDefined()
    expect(await homePicksDue(u, picks, 2)).toBe(false)

    const folkTime = await homeOf(user, `tz=${encodeURIComponent(folkHour)}`)
    const made = section(folkTime, 'made-for-you', 'items')
    expect(made.items.map((item) => item.kind === 'mix' && item.mix.name)).toEqual(['Mix 2 · Folk', 'Mix 1 · Techno'])
    expect(made.items.map((item) => item.kind === 'mix' && item.mix.seed)).toEqual([null, null])
    expect(section(folkTime, 'because-you-listened', 'artists')).toMatchObject({
      title: expect.stringMatching(/^Because you listened to (Folk|Techno) (One|Two)$/),
      artists: like.map((one) => ({ id: one.artist.id })),
    })
    // This month's: Forgotten's song played three days ago counts too.
    expect(section(folkTime, 'top-artists', 'artists').artists.map((artist) => artist.name)).toHaveLength(5)
    expect(section(folkTime, 'rediscover', 'tracks').tracks.map((track) => track.id)).toEqual([forgotten.tracks[0]!.recordingId])
    // Rails go by how well they fit this part of the day; Jump back in stays on top. Most played
    // is mostly folk, so it leads where folk is this hour's music and follows the mixes where
    // techno is.
    expect(ids(folkTime)[0]).toBe('jump-back-in')
    expect(ids(folkTime).indexOf('most-played')).toBeLessThan(ids(folkTime).indexOf('made-for-you'))

    const technoTime = await homeOf(user, `tz=${encodeURIComponent(technoHour)}`)
    expect(section(technoTime, 'made-for-you', 'items').items.map((item) => item.kind === 'mix' && item.mix.name)).toEqual(['Mix 1 · Techno', 'Mix 2 · Folk'])
    expect(ids(technoTime).indexOf('made-for-you')).toBeLessThan(ids(technoTime).indexOf('most-played'))
    // Without a time zone the mixes keep their slots' order.
    expect(section(await homeOf(user), 'made-for-you', 'items').items.map((item) => item.kind === 'mix' && item.mix.name)).toEqual(['Mix 1 · Techno', 'Mix 2 · Folk'])
  })
})
