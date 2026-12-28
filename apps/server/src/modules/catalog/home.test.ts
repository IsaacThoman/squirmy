import { HomeResponse, LibraryItemPage, MixDetail, type HomeItem, type HomeSection, type LibraryItem, type PlaybackContext } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albums, blockedArtists, blockedTracks, collectionPlays, homePicks, likes, plays, playlistCollaborators, playlistItems, playlists, wants } from '../../database/schema.js'
import { drainJobs, jobs, startJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, signIn } from '../../test/api.js'
import { createAsset } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { listMixes, saveMixes } from '../radio/index.js'
import { recordCollectionPlay } from '../sessions/collection-plays.js'
import { byTimeOfDay, daypartFit, daypartHours, fitOf, mixDaypartFit } from './home.js'
import { homePicksDue } from './home-picks.js'
import { catalogModule } from './index.js'

const covered = vi.hoisted(() => new Set<string>())
const similar = vi.hoisted(() => ({ artists: [] as { artistId: string; name: string; score: number }[] }))
const refreshWantsHook = vi.hoisted(() => ({ override: null as ((userId?: string) => Promise<number>) | null }))
vi.mock('../radio/similar.js', () => ({ similarArtists: vi.fn(async () => similar.artists) }))
vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async (ids: readonly string[]) => new Set(ids.filter(id => covered.has(id)))),
  requestRecording: vi.fn(async () => {}),
}))
vi.mock('../userdata/wants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../userdata/wants.js')>()
  return {
    ...actual,
    refreshWants: vi.fn((userId?: string, options?: { announce?: boolean }) =>
      refreshWantsHook.override ? refreshWantsHook.override(userId) : actual.refreshWants(userId, options)),
  }
})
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

  it('uses preset daypart hints only when none of a mix’s artists have listening data', () => {
    const fit = new Map([['morning', 1], ['night', 0]])
    expect(mixDaypartFit(fit, 'morning', ['night'], ['morning'])).toBe(0)
    expect(mixDaypartFit(fit, 'morning', ['morning'], ['night'])).toBe(1)
    expect(mixDaypartFit(fit, 'morning', ['unknown'], ['morning'])).toBe(0.6)
    expect(mixDaypartFit(fit, 'morning', ['unknown'], ['night'])).toBe(0.15)
    expect(mixDaypartFit(null, 'morning', ['night'], ['morning'])).toBe(0.6)
    expect(mixDaypartFit(null, null, ['unknown'], ['morning'])).toBe(0)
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
    expect(ids(await homeOf(fresh))).toEqual(['recently-added'])
    // Nothing played: no run is due, so none is queued.
    expect(await homePicksDue(fresh.id, undefined, 0)).toBe(false)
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
    await startFrom(u, { type: 'mix', id: mix!.mix.id }, 30)
    await startFrom(u, { type: 'album', id: blocked.albumId }, 28)
    await startFrom(u, { type: 'artist', id: blocked.artist.id }, 27)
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
      'album Place C LP', 'artist Place B', 'liked', 'mix Mix 1 · Rock',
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
    // Folk three hours before this time of day, techno three hours after it. Where it is 09:00 now,
    // folk is the morning's listening (06:00) and techno the afternoon's (12:00); where it is
    // 06:00, folk is the night's (03:00) and techno the morning's (09:00). Both stay clear of
    // daypart edges even if the clock ticks past an hour boundary mid-test. Techno is played more.
    const folkHour = zoneAt(9)
    const technoHour = zoneAt(6)
    for (let day = 1; day <= 6; day++) {
      for (const one of folk) await play({ userId: u, ...one.tracks[day % 6]!, at: day * DAY + 3 * HOUR })
      for (const one of techno) for (const track of one.tracks.slice(0, 2)) await play({ userId: u, ...track, at: day * DAY - 3 * HOUR })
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
    const madeNames = (res: HomeSection[]) =>
      section(res, 'made-for-you', 'items').items.flatMap((item) => (item.kind === 'mix' ? [item.mix.name] : []))
    const folkOrder = madeNames(folkTime)
    expect(folkOrder).toContain('Folk Mix')
    expect(folkOrder).toContain('Techno Mix')
    expect(folkOrder.indexOf('Folk Mix')).toBeLessThan(folkOrder.indexOf('Techno Mix'))
    expect(made.items.every((item) => item.kind === 'mix' && item.mix.seed === null && Boolean(item.mix.presetSlug))).toBe(true)
    expect(section(folkTime, 'because-you-listened', 'artists')).toMatchObject({
      title: expect.stringMatching(/^Similar to (Folk|Techno) (One|Two)$/),
      artists: like.map((one) => ({ id: one.artist.id })),
    })
    // This month's: Forgotten's song played three days ago counts too.
    expect(section(folkTime, 'top-artists', 'artists').artists.map((artist) => artist.name)).toHaveLength(5)
    expect(section(folkTime, 'rediscover', 'tracks').tracks.map((track) => track.id)).toEqual([forgotten.tracks[0]!.recordingId])
    // Rails go by how well they fit this part of the day; Jump back in stays on top. Most played
    // is mostly folk (12 folk vs 4 techno tracks) while Your top artists is split evenly (2 each),
    // so Most played rises ahead of Your top artists where folk is this hour's music and falls
    // back behind Your top artists (and Made for you) where techno is.
    expect(ids(folkTime)[0]).toBe('jump-back-in')
    expect(ids(folkTime).indexOf('most-played')).toBeLessThan(ids(folkTime).indexOf('top-artists'))

    const technoTime = await homeOf(user, `tz=${encodeURIComponent(technoHour)}`)
    const technoOrder = madeNames(technoTime)
    expect(technoOrder.indexOf('Techno Mix')).toBeLessThan(technoOrder.indexOf('Folk Mix'))
    expect(ids(technoTime)[0]).toBe('jump-back-in')
    expect(ids(technoTime).indexOf('top-artists')).toBeLessThan(ids(technoTime).indexOf('most-played'))
    expect(ids(technoTime).indexOf('made-for-you')).toBeLessThan(ids(technoTime).indexOf('most-played'))
    // Without a time zone rails and mixes keep their default order (most-played genre first).
    const defaultHome = await homeOf(user)
    expect(ids(defaultHome).indexOf('top-artists')).toBeLessThan(ids(defaultHome).indexOf('most-played'))
    const defaultOrder = madeNames(defaultHome)
    expect(defaultOrder.indexOf('Techno Mix')).toBeLessThan(defaultOrder.indexOf('Folk Mix'))
  })

  it('excludes blocked artists and tracks from Home rails, cached picks, and new releases', async () => {
    const user = await signIn()
    const seedArtist = await createArtist({ name: 'Seed Act' })
    const blockedSim = await createArtist({ name: 'Blocked Sim' })
    const keptSim1 = await createArtist({ name: 'Kept Sim 1' })
    const keptSim2 = await createArtist({ name: 'Kept Sim 2' })
    const keptSim3 = await createArtist({ name: 'Kept Sim 3' })
    const blockedTop = await createArtist({ name: 'Blocked Top' })

    const seedAlbum = await createAlbum({ artist: seedArtist, title: 'Seed LP', owned: true, tracks: [{ title: 'Seed Song' }] })
    const blockedTopAlbum = await createAlbum({ artist: blockedTop, title: 'Top LP', owned: true, tracks: [{ title: 'Top Song' }, { title: 'Blocked Track' }] })
    const simAlbums = await Promise.all([blockedSim, keptSim1, keptSim2, keptSim3].map((artist) =>
      createAlbum({ artist, title: `${artist.name} LP`, owned: true, tracks: [{ title: `${artist.name} Song` }] })))

    // Create a recent new release by the blocked artist (saved artist in user's likes).
    const recentDate = new Date(Date.now() - 5 * DAY).toISOString().slice(0, 10)
    const blockedRelease = await createAlbum({ artist: blockedTop, title: 'Fresh Blocked LP', owned: false, tracks: [{ title: 'Fresh Track' }] })
    await db.update(albums).set({ releaseDate: recentDate }).where(eq(albums.id, blockedRelease.albumId))
    await db.insert(likes).values({ userId: user.id, entityType: 'artist', entityId: blockedTop.id })

    // Create a kept new release by seedArtist.
    const keptRelease = await createAlbum({ artist: seedArtist, title: 'Fresh Kept LP', owned: false, tracks: [{ title: 'Fresh Kept' }] })
    await db.update(albums).set({ releaseDate: recentDate }).where(eq(albums.id, keptRelease.albumId))
    await db.insert(likes).values({ userId: user.id, entityType: 'artist', entityId: seedArtist.id })

    // Plays for most-played and rediscover.
    const rediscoverKept = await createAlbum({ artist: keptSim1, title: 'Old Kept', owned: true, tracks: [{ title: 'Kept Old' }] })
    const rediscoverBlockedTrack = await createAlbum({ artist: keptSim2, title: 'Old Blocked Track', owned: true, tracks: [{ title: 'Blocked Old' }] })
    for (let n = 0; n < 4; n++) {
      await play({ userId: user.id, recordingId: rediscoverKept.tracks[0]!.recordingId, albumId: rediscoverKept.albumId, at: (240 + n) * DAY })
      await play({ userId: user.id, recordingId: rediscoverBlockedTrack.tracks[0]!.recordingId, albumId: rediscoverBlockedTrack.albumId, at: (240 + n) * DAY })
      await play({ userId: user.id, recordingId: blockedTopAlbum.tracks[0]!.recordingId, albumId: blockedTopAlbum.albumId, at: (2 + n) * HOUR })
      await play({ userId: user.id, recordingId: seedAlbum.tracks[0]!.recordingId, albumId: seedAlbum.albumId, at: (10 + n) * HOUR })
    }
    // Pre-populate cached homePicks BEFORE blocking so we also verify read-time filtering.
    await db.insert(homePicks).values({
      userId: user.id,
      generatedAt: new Date(),
      becauseArtistId: seedArtist.id,
      becauseArtistIds: [blockedSim.id, keptSim1.id, keptSim2.id, keptSim3.id],
      topArtistIds: [blockedTop.id, seedArtist.id, keptSim1.id, keptSim2.id],
      rediscover: [
        { id: rediscoverBlockedTrack.tracks[0]!.recordingId, albumId: rediscoverBlockedTrack.albumId },
        { id: rediscoverKept.tracks[0]!.recordingId, albumId: rediscoverKept.albumId },
      ],
      hourly: {},
    })

    // Block blockedTop, blockedSim, and rediscoverBlockedTrack's song.
    await db.insert(blockedArtists).values([
      { userId: user.id, artistId: blockedTop.id },
      { userId: user.id, artistId: blockedSim.id },
    ])
    await db.insert(blockedTracks).values({ userId: user.id, recordingId: rediscoverBlockedTrack.tracks[0]!.recordingId })
    void simAlbums

    const sections = await homeOf(user)
    expect(section(sections, 'because-you-listened', 'artists').artists.map((a) => a.id)).toEqual([keptSim1.id, keptSim2.id, keptSim3.id])
    expect(section(sections, 'top-artists', 'artists').artists.map((a) => a.id)).toEqual([seedArtist.id, keptSim1.id, keptSim2.id])
    expect(section(sections, 'rediscover', 'tracks').tracks.map((t) => t.id)).toEqual([rediscoverKept.tracks[0]!.recordingId])
    expect(section(sections, 'most-played', 'tracks').tracks.map((t) => t.id)).toEqual([seedAlbum.tracks[0]!.recordingId])
    expect(section(sections, 'new-releases', 'albums').albums.map((a) => a.id)).toEqual([keptRelease.albumId])

    // Blocking the `because` seed artist itself hides the entire `because-you-listened` section.
    await db.insert(blockedArtists).values({ userId: user.id, artistId: seedArtist.id })
    const afterSeedBlocked = await homeOf(user)
    expect(ids(afterSeedBlocked)).not.toContain('because-you-listened')
  })

  it('does not block GET /home on refreshWants and filters full wanted albums immediately', async () => {
    const user = await signIn()
    const open = await createAlbum({ title: 'Still Wanted', owned: false })
    const owned = await createAlbum({ title: 'Already Owned Want', owned: true })
    await db.insert(wants).values([
      { userId: user.id, entityType: 'album', entityId: open.albumId },
      { userId: user.id, entityType: 'album', entityId: owned.albumId },
    ])
    await updateServerSettings({ wantlistEnabled: true })

    let releaseRefresh!: () => void
    let started = false
    refreshWantsHook.override = () => {
      started = true
      return new Promise<number>((resolve) => {
        releaseRefresh = () => resolve(1)
      })
    }
    try {
      const sections = await homeOf(user)
      expect(started).toBe(true)
      expect(section(sections, 'wantlist', 'albums').albums.map((album) => album.id)).toEqual([open.albumId])
      releaseRefresh()
      await new Promise((resolve) => setTimeout(resolve, 10))

      // A failing background refresh must not fail GET /home.
      refreshWantsHook.override = () => Promise.reject(new Error('transient refresh failure'))
      const afterError = await homeOf(user)
      expect(section(afterError, 'wantlist', 'albums').albums.map((album) => album.id)).toEqual([open.albumId])
    } finally {
      refreshWantsHook.override = null
      await updateServerSettings({ wantlistEnabled: false })
    }
  })
})
