import { MixDetail } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albums, artists, blockedArtists, blockedTracks, likes, recordings, similarMixes } from '../../database/schema.js'
import { drainJobs, enqueue, jobs, startJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { radioModule } from './index.js'
import { seededRandom } from './mix-shared.js'
import { mixSummaries } from './mixes.js'
import { suggest } from './ranking.js'

vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async () => new Set<string>()),
  requestRecording: vi.fn(async () => {}),
}))
vi.mock('../../jobs/index.js', async (importOriginal) => ({ ...(await importOriginal<object>()), schedule: vi.fn(async () => {}) }))

type Shelf = { artist: { id: string; name: string }; albumIds: string[]; tracks: { recordingId: string; albumId: string; title: string }[] }

describe('similar songs', () => {
  useTestDatabase()
  let app: FastifyInstance
  let rock: Shelf[]
  let jazz: Shelf
  let polka: Shelf

  /** An artist of the genre with two owned albums of four songs. */
  async function shelf(name: string, genre: string): Promise<Shelf> {
    const artist = await createArtist({ name })
    const made: Shelf = { artist, albumIds: [], tracks: [] }
    for (const index of [1, 2]) {
      const album = await createAlbum({ artist, owned: true, title: `${name} ${index}`, tracks: Array.from({ length: 4 }, (_, n) => ({ title: `${name} ${index}.${n + 1}` })) })
      await db.update(albums).set({ genres: [genre], artworkAssetId: (await createAsset()).id }).where(eq(albums.id, album.albumId))
      made.albumIds.push(album.albumId)
      made.tracks.push(...album.tracks.map((one) => ({ recordingId: one.recordingId, albumId: album.albumId, title: one.title })))
    }
    return made
  }

  const open = async (user: { headers: Record<string, string> }, type: 'track' | 'album' | 'artist', id: string) =>
    body(await app.inject({ url: `/api/v1/mixes/${type}/${id}`, headers: user.headers }), MixDetail)
  const ids = (mix: MixDetail) => mix.tracks.map((track) => track.id)

  beforeAll(async () => {
    // No outside similar-artist data: suggestions come from genres, sound and listening alone.
    await updateServerSettings({ deezerEnabled: false })
    rock = []
    for (const name of ['Rock A', 'Rock B', 'Rock C', 'Rock D', 'Rock E', 'Rock F', 'Rock G', 'Rock H']) rock.push(await shelf(name, 'rock'))
    jazz = await shelf('Jazz A', 'jazz')
    polka = await shelf('Polka A', 'polka')
    app = await buildApp()
    await radioModule.jobs!(jobs)
    await startJobs({ work: true })
  })
  afterAll(async () => {
    await app.close()
  })

  it('opens a song’s mix on the song, the same all day, and remakes it the next day with the same id', async () => {
    const user = await signIn()
    const seed = rock[0]!.tracks[0]!
    const mix = await open(user, 'track', seed.recordingId)
    expect(mix).toMatchObject({ name: 'Similar to Rock A 1.1', seed: { type: 'track', id: seed.recordingId }, description: expect.stringMatching(/^Rock A, /) })
    expect(mix.tracks[0]!.id).toBe(seed.recordingId)
    expect(mix.tracks.length).toBeGreaterThan(20)
    expect(mix.tracks.length).toBeLessThanOrEqual(50)
    expect(new Set(ids(mix)).size).toBe(mix.tracks.length)
    expect(mix.artworks).toHaveLength(4)

    // Played from, then opened again the same day: the same mix, though the plays would change the suggestions.
    for (const track of mix.tracks.slice(1, 6)) await createPlay({ userId: user.id, recordingId: track.id, albumId: track.album?.id ?? null, minutesAgo: 2 })
    const again = await open(user, 'track', seed.recordingId)
    expect(again.id).toBe(mix.id)
    expect(ids(again)).toEqual(ids(mix))
    expect(await db.select().from(similarMixes).where(eq(similarMixes.userId, user.id))).toHaveLength(1)

    // Made yesterday: made again on open, keeping its id. Home's read (`mixSummaries`) does not remake it.
    const yesterday = async () => db.update(similarMixes)
      .set({ generatedAt: sql`now() - interval '1 day'`, tracks: [{ id: seed.recordingId, albumId: seed.albumId, durationMs: 1000 }] })
      .where(eq(similarMixes.id, mix.id))
    await yesterday()
    const [stale] = await mixSummaries(user.id, [mix.id])
    expect(stale).toMatchObject({ id: mix.id, trackCount: 1, seed: { type: 'track', id: seed.recordingId } })
    const remade = await open(user, 'track', seed.recordingId)
    expect(remade.id).toBe(mix.id)
    expect(remade.tracks.length).toBeGreaterThan(20)
    expect(remade.tracks[0]!.id).toBe(seed.recordingId)
    expect(remade.generatedAt > stale!.generatedAt).toBe(true)

    // And on `GET /mixes/:id`, as Jump back in opens it.
    await yesterday()
    const byId = body(await app.inject({ url: `/api/v1/mixes/${mix.id}`, headers: user.headers }), MixDetail)
    expect(byId).toMatchObject({ id: mix.id, name: 'Similar to Rock A 1.1', seed: { type: 'track', id: seed.recordingId } })
    expect(byId.tracks.length).toBeGreaterThan(20)
    expect(await db.select().from(similarMixes).where(eq(similarMixes.userId, user.id))).toHaveLength(1)
  })

  it('makes a mix once when it is opened twice at once', async () => {
    const user = await signIn()
    const seed = rock[1]!.tracks[2]!
    const [a, b] = await Promise.all([open(user, 'track', seed.recordingId), open(user, 'track', seed.recordingId)])
    expect(a.id).toBe(b.id)
    expect(ids(a)).toEqual(ids(b))
    expect(await db.select().from(similarMixes).where(eq(similarMixes.userId, user.id))).toHaveLength(1)
  })

  it('opens an album’s mix on its best-known song, with none of its other songs', async () => {
    const band = await shelf('Album Band', 'rock')
    const [albumId, plainId] = band.albumIds as [string, string]
    const own = band.tracks.filter((track) => track.albumId === albumId)
    // The user's most played first.
    const listener = await signIn()
    for (let play = 0; play < 3; play++) await createPlay({ userId: listener.id, recordingId: own[2]!.recordingId, albumId, minutesAgo: 10 + play })
    await createPlay({ userId: listener.id, recordingId: own[0]!.recordingId, albumId, minutesAgo: 5 })
    const mix = await open(listener, 'album', albumId)
    expect(mix).toMatchObject({ name: 'Similar to Album Band 1', seed: { type: 'album', id: albumId }, description: expect.stringMatching(/^Album Band/) })
    expect(mix.tracks[0]!.id).toBe(own[2]!.recordingId)
    expect(mix.tracks.length).toBeGreaterThan(20)
    expect(mix.tracks.slice(1).filter((track) => own.some((one) => one.recordingId === track.id) || track.album?.id === albumId)).toEqual([])
    expect(new Set(ids(mix)).size).toBe(mix.tracks.length)

    // Unplayed: the most popular, else the first track.
    await db.update(recordings).set({ popularity: 80 }).where(eq(recordings.id, own[3]!.recordingId))
    const fresh = await signIn()
    expect((await open(fresh, 'album', albumId)).tracks[0]!.id).toBe(own[3]!.recordingId)
    expect((await open(fresh, 'album', plainId)).tracks[0]!.id).toBe(band.tracks.find((track) => track.albumId === plainId)!.recordingId)
  })

  it('keeps to the seed’s genres, and tops up from the others when too few are left', async () => {
    const user = await signIn()
    const seed = rock[2]!.tracks[0]!
    const offGenre = jazz.tracks[0]!
    // Played right after the seed on two days: related to it for the ranking, but jazz, not rock.
    for (const day of [1, 2]) {
      await createPlay({ userId: user.id, ...seed, minutesAgo: day * 1440 + 10 })
      await createPlay({ userId: user.id, ...offGenre, minutesAgo: day * 1440 })
    }
    const suggested = await suggest({ userId: user.id, seeds: [seed.recordingId], exclude: [seed.recordingId], limit: 70, mode: 'sonic' }, { random: seededRandom('test') })
    expect(suggested.map((one) => one.trackId)).toContain(offGenre.recordingId)
    const mix = await open(user, 'track', seed.recordingId)
    expect(ids(mix)).not.toContain(offGenre.recordingId)
    const genreOf = new Map([...rock, jazz, polka].flatMap((one) => one.tracks.map((track) => [track.recordingId, one === jazz ? 'jazz' : one === polka ? 'polka' : 'rock'])))
    expect(mix.tracks.every((track) => genreOf.get(track.id) === 'rock' || !genreOf.has(track.id))).toBe(true)

    // Polka has nothing like it but its own artist: the mix fills up to ten suggestions from songs off its theme.
    const lonely = await open(user, 'track', polka.tracks[0]!.recordingId)
    const others = lonely.tracks.slice(1)
    const offTheme = others.filter((track) => genreOf.get(track.id) !== 'polka')
    expect(offTheme.length).toBeGreaterThan(0)
    expect(others.length).toBeLessThanOrEqual(10)
  })

  it('opens an artist’s mix on their best-known song, mixes in similar artists, and can be saved', async () => {
    const band = await shelf('Artist Band', 'rock')
    const fav = band.tracks[5]!
    const listener = await signIn()
    for (let play = 0; play < 3; play++) await createPlay({ userId: listener.id, recordingId: fav.recordingId, albumId: fav.albumId, minutesAgo: 10 + play })
    const mix = await open(listener, 'artist', band.artist.id)
    expect(mix).toMatchObject({
      name: 'Similar to Artist Band',
      seed: { type: 'artist', id: band.artist.id },
      description: expect.stringMatching(/^Artist Band/),
      liked: false,
    })
    expect(mix.tracks[0]!.id).toBe(fav.recordingId)
    expect(mix.tracks.length).toBeGreaterThan(20)
    expect(mix.tracks.some((track) => track.artists.every((artist) => artist.id !== band.artist.id))).toBe(true)
    expect(new Set(ids(mix)).size).toBe(mix.tracks.length)

    // Saving it marks it liked on subsequent reads and lists it in saved mixes.
    expect((await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${mix.id}`, headers: listener.headers })).statusCode).toBe(200)
    expect((await open(listener, 'artist', band.artist.id)).liked).toBe(true)

    // Unplayed: most popular song opens it.
    await db.update(recordings).set({ popularity: 95 }).where(eq(recordings.id, band.tracks[2]!.recordingId))
    const fresh = await signIn()
    expect((await open(fresh, 'artist', band.artist.id)).tracks[0]!.id).toBe(band.tracks[2]!.recordingId)
  })

  it('answers 404 for an unknown seed or another user’s mix, and 409 for a seed the user cannot start', async () => {
    const user = await signIn()
    const unknown = newId()
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/track/${unknown}`, headers: user.headers }), 404)).toBe('not_found')
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/album/${unknown}`, headers: user.headers }), 404)).toBe('not_found')
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/artist/${unknown}`, headers: user.headers }), 404)).toBe('not_found')
    const mine = await open(user, 'track', rock[3]!.tracks[0]!.recordingId)
    const other = await signIn()
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/${mine.id}`, headers: other.headers }), 404)).toBe('not_found')

    // A blocked artist's song, album or artist mix.
    await db.insert(blockedArtists).values({ userId: other.id, artistId: rock[4]!.artist.id })
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/track/${rock[4]!.tracks[0]!.recordingId}`, headers: other.headers }), 409)).toBe('not_playable')
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/album/${rock[4]!.albumIds[0]}`, headers: other.headers }), 409)).toBe('not_playable')
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/artist/${rock[4]!.artist.id}`, headers: other.headers }), 409)).toBe('not_playable')

    // An explicit song for a user who has explicit content off.
    const rude = await createAlbum({ owned: true, title: 'Rude', tracks: [{ title: 'Rude', explicit: true }] })
    const restricted = await signIn({ explicitRestricted: true })
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/track/${rude.tracks[0]!.recordingId}`, headers: restricted.headers }), 409)).toBe('not_playable')
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/album/${rude.albumId}`, headers: restricted.headers }), 409)).toBe('not_playable')
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/artist/${rude.artist.id}`, headers: restricted.headers }), 409)).toBe('not_playable')
    expect((await open(user, 'track', rude.tracks[0]!.recordingId)).tracks[0]!.id).toBe(rude.tracks[0]!.recordingId)

    // An album or artist with nothing on the server.
    const missing = await createAlbum({ owned: false, title: 'Missing' })
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/album/${missing.albumId}`, headers: user.headers }), 409)).toBe('not_playable')
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/artist/${missing.artist.id}`, headers: user.headers }), 409)).toBe('not_playable')
    expect((await app.inject({ url: `/api/v1/mixes/track/${rock[0]!.tracks[0]!.recordingId}` })).statusCode).toBe(401)
  })

  it('deletes mixes not opened in 30 days, every day, sparing saved ones', async () => {
    const user = await signIn()
    const row = (days: number) => ({
      id: newId(), userId: user.id, seedType: 'track' as const, seedId: newId(), artistIds: [], tracks: [],
      openedAt: new Date(Date.now() - days * 86_400_000),
    })
    const [old, savedOld, recent] = [row(31), row(31), row(29)]
    await db.insert(similarMixes).values([old, savedOld, recent])
    await db.insert(likes).values({ userId: user.id, entityType: 'mix', entityId: savedOld.id })
    await enqueue('radio.similar-mixes-prune', {})
    await drainJobs()
    expect((await db.select().from(similarMixes).where(eq(similarMixes.userId, user.id))).map((one) => one.id).sort()).toEqual([savedOld.id, recent.id].sort())
  })

  it('resolves merged track, album and artist ids in mix summaries and re-keys stale similar_mixes rows on refresh', async () => {
    const user = await signIn()
    const loserArtist = await createArtist({ name: 'Loser Artist' })
    const winnerArtist = await createArtist({ name: 'Winner Artist' })
    const loserAlbum = await createAlbum({ artist: loserArtist, title: 'Loser LP', owned: true, tracks: [{ title: 'Loser Track' }] })
    const winnerAlbum = await createAlbum({ artist: winnerArtist, title: 'Winner LP', owned: true, tracks: [{ title: 'Winner Track' }] })
    const keptArtist = await createArtist({ name: 'Kept Artist' })
    const keptAlbum = await createAlbum({ artist: keptArtist, title: 'Kept LP', owned: true, tracks: [{ title: 'Kept Track' }] })
    const winnerArt = (await createAsset()).id
    const keptArt = (await createAsset()).id
    await db.update(albums).set({ artworkAssetId: winnerArt }).where(eq(albums.id, winnerAlbum.albumId))
    await db.update(albums).set({ artworkAssetId: keptArt }).where(eq(albums.id, keptAlbum.albumId))

    // Simulate a stored similar_mixes row referencing pre-merge ids.
    const mixId = newId()
    await db.insert(similarMixes).values({
      id: mixId,
      userId: user.id,
      seedType: 'track',
      seedId: loserAlbum.tracks[0]!.recordingId,
      artistIds: [loserArtist.id, keptArtist.id],
      tracks: [
        { id: loserAlbum.tracks[0]!.recordingId, albumId: loserAlbum.albumId, durationMs: 2000 },
        { id: keptAlbum.tracks[0]!.recordingId, albumId: keptAlbum.albumId, durationMs: 2000 },
      ],
      generatedAt: new Date(Date.now() - 2 * 86_400_000),
    })

    // Redirect loser rows to winners without rewriting the stored mix JSON.
    await db.update(artists).set({ mergedIntoId: winnerArtist.id }).where(eq(artists.id, loserArtist.id))
    await db.update(albums).set({ mergedIntoId: winnerAlbum.albumId }).where(eq(albums.id, loserAlbum.albumId))
    await db.update(recordings).set({ mergedIntoId: winnerAlbum.tracks[0]!.recordingId }).where(eq(recordings.id, loserAlbum.tracks[0]!.recordingId))

    // Before blocking: summaries resolve winner cover, winner artist name, and canonical seedId.
    const [beforeBlock] = await mixSummaries(user.id, [mixId])
    expect(beforeBlock!.artworks.map((a) => a.id)).toEqual([winnerArt, keptArt])
    expect(beforeBlock!.description).toContain('Winner Artist')
    expect(beforeBlock!.seed).toEqual({ type: 'track', id: winnerAlbum.tracks[0]!.recordingId })

    // After blocking the winner artist and winner track: summaries exclude them even though JSON holds old loser ids!
    await db.insert(blockedArtists).values({ userId: user.id, artistId: winnerArtist.id })
    await db.insert(blockedTracks).values({ userId: user.id, recordingId: winnerAlbum.tracks[0]!.recordingId })
    const [afterBlock] = await mixSummaries(user.id, [mixId])
    expect(afterBlock!.artworks.map((a) => a.id)).toEqual([keptArt])
    expect(afterBlock!.description).toBe('Kept Artist')

    // Unblock and open the stale mix by id -> remake keys on the canonical seedId (not the old loser id).
    await db.delete(blockedArtists).where(eq(blockedArtists.userId, user.id))
    await db.delete(blockedTracks).where(eq(blockedTracks.userId, user.id))
    const reopened = body(await app.inject({ url: `/api/v1/mixes/${mixId}`, headers: user.headers }), MixDetail)
    expect(reopened.seed).toEqual({ type: 'track', id: winnerAlbum.tracks[0]!.recordingId })
    const [stored] = await db.select().from(similarMixes).where(eq(similarMixes.id, mixId))
    expect(stored!.seedId).toBe(winnerAlbum.tracks[0]!.recordingId)
  })
})
