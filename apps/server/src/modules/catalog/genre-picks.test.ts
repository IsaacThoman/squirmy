import { GenreRecommendations } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albumArtists, albums, artists, blockedArtists, likes } from '../../database/schema.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, signIn } from '../../test/api.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { genreCandidatesQuery, spreadArtists } from './genre-picks.js'

const covered = vi.hoisted(() => new Set<string>())
const similar = vi.hoisted(() => ({ artists: [] as { artistId: string; name: string; score: number }[] }))
vi.mock('../radio/similar.js', () => ({ similarArtists: vi.fn(async () => similar.artists) }))
vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async (ids: readonly string[]) => new Set(ids.filter(id => covered.has(id)))),
  albumCoveredWithoutTracks: vi.fn(async () => false),
  requestRecording: vi.fn(async () => {}),
}))

describe('spreading artists', () => {
  it('puts each artist’s best album first, then their next ones, up to two each', () => {
    const ranked = ['a1', 'a2', 'b1', 'a3', 'c1', 'b2'].map(id => ({ id, artistId: id[0]! }))
    expect(spreadArtists(ranked).map(one => one.id)).toEqual(['a1', 'b1', 'c1', 'a2', 'b2'])
    expect(spreadArtists(ranked, 4).map(one => one.id)).toEqual(['a1', 'b1', 'c1', 'a2'])
  })
})

describe('genre recommendations', () => {
  useTestDatabase()
  let app: FastifyInstance

  beforeAll(async () => {
    await updateServerSettings({ deezerEnabled: false })
    app = await buildApp()
  })
  afterAll(async () => {
    await app.close()
  })

  type Shelf = { artist?: { id: string; name: string }; title: string; genres?: string[]; owned?: boolean; type?: string; cover?: boolean; year?: number }
  async function shelf({ artist, title, genres = [], owned = true, type, cover = true, year }: Shelf) {
    const album = await createAlbum({ artist, title, owned, type, year, tracks: [{ title: `${title} 1` }, { title: `${title} 2` }] })
    await db.update(albums).set({ genres, artworkAssetId: cover ? (await createAsset()).id : null }).where(eq(albums.id, album.albumId))
    return album
  }

  const picks = async (user: { headers: Record<string, string> }, genre: string) =>
    body(await app.inject({ url: `/api/v1/genres/recommended?${new URLSearchParams({ genre })}`, headers: user.headers }), GenreRecommendations).albums

  it('recommends albums of the genre the user can play, closest to their artists first', async () => {
    const listener = await signIn({ role: 'member', canAcquire: false })
    const requester = await signIn({ role: 'member', canAcquire: true })
    const seed = await createArtist({ name: 'Seed Band' })
    const like = await createArtist({ name: 'Like Band' })
    const stranger = await createArtist({ name: 'Stranger' })
    const blocked = await createArtist({ name: 'Blocked Band' })

    // The users' own album of the genre, played: it makes Seed Band a seed and is not recommended.
    const mine = await shelf({ artist: seed, title: 'Seed Debut', genres: ['Dream Pop'] })
    for (const user of [listener, requester]) {
      await db.insert(likes).values({ userId: user.id, entityType: 'album', entityId: mine.albumId })
      for (const track of mine.tracks) await createPlay({ userId: user.id, recordingId: track.recordingId, albumId: mine.albumId, minutesAgo: 60 })
    }
    // More by the seed: three albums of which two show, and a single and a coverless album that never do.
    await shelf({ artist: seed, title: 'Seed Second', genres: ['dream pop', 'shoegaze'] })
    await shelf({ artist: seed, title: 'Seed Third' })
    await shelf({ artist: seed, title: 'Seed Fourth', genres: ['dream pop'], year: 2001 })
    await shelf({ artist: seed, title: 'Seed Single', genres: ['dream pop'], type: 'single' })
    await shelf({ artist: seed, title: 'Seed Bare', genres: ['dream pop'], cover: false })
    // A similar artist's album with no genres counts; one tagged with another genre does not.
    similar.artists = [{ artistId: like.id, name: like.name, score: 1 }]
    await shelf({ artist: like, title: 'Like Untagged' })
    await shelf({ artist: like, title: 'Like Metal', genres: ['metal'] })
    // Anyone's album of the genre counts, below the user's artists; a blocked artist's never does.
    await shelf({ artist: stranger, title: 'Stranger Dreams', genres: ['dream pop'] })
    await shelf({ artist: blocked, title: 'Blocked Dreams', genres: ['dream pop'] })
    await db.insert(blockedArtists).values([listener, requester].map(user => ({ userId: user.id, artistId: blocked.id })))
    // On demand: for the requester only, and only when a provider covers it.
    await db.update(artists).set({ genres: ['dream pop'] }).where(eq(artists.id, stranger.id))
    const onDemand = await shelf({ artist: stranger, title: 'Stranger Fetched', owned: false })
    await shelf({ artist: stranger, title: 'Stranger Nowhere', owned: false })
    covered.add(onDemand.tracks[0]!.recordingId)

    const listened = await picks(listener, 'DREAM POP')
    const titles = listened.map(album => album.title)
    expect(titles).toHaveLength(4)
    // Each artist's best first: finds by an artist new to the user lead, then the seed's
    // other albums, then anyone's; then the seed's second.
    expect(titles[0]).toBe('Like Untagged')
    expect(titles[1]).toMatch(/^Seed (Second|Fourth)$/)
    expect(titles[2]).toBe('Stranger Dreams')
    expect(titles[3]).toMatch(/^Seed (Second|Third|Fourth)$/)
    expect(titles[3]).not.toBe(titles[1])
    expect(listened.every(album => album.availability === 'full')).toBe(true)

    const fetched = (await picks(requester, 'dream pop')).map(album => album.title)
    expect(fetched).toContain('Stranger Fetched')
    expect(fetched).not.toContain('Stranger Nowhere')
    // Two of the stranger's albums: the one here and the one a provider fetches.
    expect(fetched.filter(title => title.startsWith('Stranger'))).toHaveLength(2)
  })

  it('leaves out what the user has heard, puts other takes last, and answers an unknown genre with nothing', async () => {
    similar.artists = []
    const user = await signIn()
    const artist = await createArtist({ name: 'Heavy Rotation' })
    const played = await shelf({ artist, title: 'On Repeat', genres: ['trip hop'] })
    await shelf({ artist, title: 'Hall Recordings (Live)', genres: ['trip hop'] })
    await shelf({ artist, title: 'Not Yet', genres: ['trip hop'] })
    // One song played through is enough, and another copy of that album is heard too.
    await createPlay({ userId: user.id, recordingId: played.tracks[0]!.recordingId, albumId: played.albumId, minutesAgo: 30 })
    await shelf({ artist, title: 'On Repeat', genres: ['trip hop'], owned: false })
    expect((await picks(user, 'trip hop')).map(album => album.title)).toEqual(['Not Yet', 'Hall Recordings (Live)'])
    expect(await picks(user, 'polka')).toEqual([])
    expect((await app.inject({ url: '/api/v1/genres/recommended?genre=', headers: user.headers })).statusCode).toBe(400)
  })

  it('excludes blocked primary artists even when album_artists rows are absent', async () => {
    similar.artists = []
    const user = await signIn()
    const blocked = await createArtist({ name: 'Blocked Primary Only' })
    const allowed = await createArtist({ name: 'Allowed Genre Act' })
    const blockedAlbum = await shelf({ artist: blocked, title: 'Blocked Primary LP', genres: ['synthwave'] })
    await shelf({ artist: allowed, title: 'Allowed Synth LP', genres: ['synthwave'] })
    // Remove album_artists rows so only albums.primary_artist_id links to the blocked artist.
    await db.delete(albumArtists).where(eq(albumArtists.albumId, blockedAlbum.albumId))
    await db.insert(blockedArtists).values({ userId: user.id, artistId: blocked.id })
    expect((await picks(user, 'synthwave')).map((album) => album.title)).toEqual(['Allowed Synth LP'])
  })

  it('uses artist genres as seeds when a play has no album context', async () => {
    similar.artists = []
    const user = await signIn()
    const artist = await createArtist({ name: 'Loose Seed Act' })
    await db.update(artists).set({ genres: ['Post-Punk'] }).where(eq(artists.id, artist.id))
    const played = await shelf({ artist, title: 'Played Without Album Context' })
    await shelf({ artist, title: 'Next Post-Punk LP' })
    await createPlay({ userId: user.id, recordingId: played.tracks[0]!.recordingId, albumId: null, minutesAgo: 30 })
    const recommended = (await picks(user, 'post-punk')).map((album) => album.title)
    expect(recommended).toContain('Next Post-Punk LP')

    const selective = await db.execute<{ id: string; artistId: string }>(genreCandidatesQuery(user.id, 'post-punk', [{ id: artist.id, weight: 1 }], [], '2026-12-27', true))
    const broad = await db.execute<{ id: string; artistId: string }>(genreCandidatesQuery(user.id, 'post-punk', [{ id: artist.id, weight: 1 }], [], '2026-12-27', false))
    expect([...selective]).toEqual([...broad])
  })

  it('filters out all-explicit albums when allowsExplicit is false while keeping clean and mixed albums', async () => {
    similar.artists = []
    const allowedUser = await signIn({ role: 'member', canAcquire: false })
    const restrictedListener = await signIn({ role: 'member', canAcquire: false, explicitRestricted: true })
    const restrictedRequester = await signIn({ role: 'member', canAcquire: true, explicitRestricted: true })
    const asset = await createAsset()

    const allExplicit = await createAlbum({
      title: 'Explicit Only LP', owned: true,
      tracks: [{ title: 'E1', explicit: true }, { title: 'E2', explicit: true }],
    })
    const mixedOwned = await createAlbum({
      title: 'Mixed Clean Explicit LP', owned: true,
      tracks: [{ title: 'E3', explicit: true }, { title: 'C1', explicit: false }],
    })
    const onDemandExplicit = await createAlbum({
      title: 'OnDemand Explicit LP', owned: false,
      tracks: [{ title: 'OE1', explicit: true }],
    })
    const onDemandClean = await createAlbum({
      title: 'OnDemand Clean LP', owned: false,
      tracks: [{ title: 'OC1', explicit: false }],
    })
    covered.add(onDemandExplicit.tracks[0]!.recordingId)
    covered.add(onDemandClean.tracks[0]!.recordingId)
    for (const albumId of [allExplicit.albumId, mixedOwned.albumId, onDemandExplicit.albumId, onDemandClean.albumId]) {
      await db.update(albums).set({ genres: ['ExplicitGenreTest'], artworkAssetId: asset.id }).where(eq(albums.id, albumId))
    }

    const allowedTitles = (await picks(allowedUser, 'ExplicitGenreTest')).map(a => a.title)
    expect(allowedTitles).toEqual(expect.arrayContaining(['Explicit Only LP', 'Mixed Clean Explicit LP']))

    const listenerTitles = (await picks(restrictedListener, 'ExplicitGenreTest')).map(a => a.title)
    expect(listenerTitles).toEqual(['Mixed Clean Explicit LP'])

    const requesterTitles = (await picks(restrictedRequester, 'ExplicitGenreTest')).map(a => a.title)
    expect(requesterTitles).toContain('Mixed Clean Explicit LP')
    expect(requesterTitles).toContain('OnDemand Clean LP')
    expect(requesterTitles).not.toContain('Explicit Only LP')
    expect(requesterTitles).not.toContain('OnDemand Explicit LP')
  })
})
