import { MixDetail, type TrackSummary } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { resetConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { albums, artists, blockedArtists, blockedTracks, likes, ratings, recordings, similarMixes, sonicAnalyses } from '../../database/schema.js'
import { drainJobs, enqueue, jobs, startJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { clearReadCache } from '../../lib/read-cache.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import * as enrichment from '../enrichment/detail.js'
import { VECTOR_LENGTH } from '../sonic/dsp/analyzer.js'
import * as sonic from '../sonic/index.js'
import { resetSonicIndex } from '../sonic/vectors.js'
import { guestSimilarMix, radioModule } from './index.js'
import { seededRandom } from './mix-shared.js'
import { mixSummaries } from './mixes.js'
import * as ranking from './ranking.js'
import { suggest } from './ranking.js'
import { balanceMix, drainSimilarMixRefreshes, songKey } from './similar-mixes.js'
import * as similar from './similar.js'

const onDemand = vi.hoisted(() => new Set<string>())
vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => onDemand.has(id)))),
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
  afterEach(async () => {
    await drainSimilarMixRefreshes()
  })
  afterAll(async () => {
    await drainSimilarMixRefreshes()
    await app.close()
  })
  beforeEach(() => onDemand.clear())

  it('makes ephemeral guest mixes from shared tracks without consulting or changing the account’s mix and taste', async () => {
    const host = await signIn()
    const band = rock[0]!
    const first = band.tracks[0]!
    const favourite = band.tracks[2]!
    await db.update(recordings).set({ popularity: 90 }).where(eq(recordings.id, first.recordingId))
    // A participant UUID is only a shuffle salt, even if it happens to equal the host's.
    const visit = () => guestSimilarMix(host.id, 'album', first.albumId)
    const before = await visit()
    await createPlay({ userId: host.id, ...favourite, minutesAgo: 10 })
    const mine = await open(host, 'album', first.albumId)
    expect(mine.tracks[0]!.id).toBe(favourite.recordingId)
    await db.insert(likes).values([
      { userId: host.id, entityType: 'mix', entityId: mine.id },
      { userId: host.id, entityType: 'recording', entityId: first.recordingId },
    ])
    await db.insert(ratings).values({ userId: host.id, entityType: 'recording', entityId: first.recordingId, rating: 5 })
    const stored = () => db.select().from(similarMixes).orderBy(similarMixes.id)
    const saved = () => db.select().from(likes).orderBy(likes.entityId)
    const [rows, hearts] = await Promise.all([stored(), saved()])
    const analyze = vi.spyOn(sonic, 'analyzeSoon').mockResolvedValue(undefined)
    const radio = vi.spyOn(enrichment, 'artistRadioTracks').mockResolvedValue([])
    const artists = vi.spyOn(similar, 'similarArtists').mockResolvedValue([])
    onTestFinished(() => { vi.restoreAllMocks() })

    const album = MixDetail.parse(await visit())
    expect(album).toMatchObject({ name: 'Similar to Rock A 1', seed: { type: 'album', id: first.albumId }, liked: false, custom: false })
    expect(album.id).not.toBe(mine.id)
    expect(album.id).not.toBe(before.id)
    expect(ids(album)).toEqual(ids(before))
    expect(album.tracks[0]).toMatchObject({ id: first.recordingId, liked: false, rating: null })
    expect(album.tracks.slice(1).some((track) => track.album?.id === first.albumId)).toBe(false)
    const guestId = newId()
    const artist = MixDetail.parse(await guestSimilarMix(guestId, 'artist', band.artist.id))
    expect(artist.tracks[0]!.id).toBe(first.recordingId)
    const song = MixDetail.parse(await guestSimilarMix(guestId, 'track', favourite.recordingId))
    expect(song.tracks[0]!.id).toBe(favourite.recordingId)
    for (const mix of [album, artist, song]) {
      expect(mix.trackCount).toBeGreaterThan(20)
      expect(mix.trackCount).toBe(new Set(ids(mix)).size)
      expect(mix.artworks).toHaveLength(4)
      expect(mix.tracks.every((track) => track.availability === 'server' && !track.liked && track.rating === null)).toBe(true)
    }
    expect(await stored()).toEqual(rows)
    expect(await saved()).toEqual(hearts)
    expect(analyze).not.toHaveBeenCalled()
    expect(radio).not.toHaveBeenCalled()
    expect(artists).not.toHaveBeenCalled()
  })

  it('draws a guest mix’s description, artwork and totals only from tracks the room presents', async () => {
    const band = rock[0]!
    const seed = band.tracks[0]!.recordingId
    const present = vi.fn(async (tracks: TrackSummary[]) => [tracks.find((track) => track.artists[0]!.id !== band.artist.id)!])
    const mix = await guestSimilarMix(newId(), 'track', seed, present)
    expect(present).toHaveBeenCalledOnce()
    expect(mix.tracks).toHaveLength(1)
    const [only] = mix.tracks
    expect(mix).toMatchObject({ description: only!.artistCredit, artworks: [only!.album!.artwork], trackCount: 1, durationMs: only!.durationMs })
    await expect(guestSimilarMix(newId(), 'track', seed, async () => [])).rejects.toMatchObject({ status: 409, code: 'not_playable' })
  })

  it('rejects unknown and on-demand-only guest seeds and finds a held song below an artist’s unowned hits', async () => {
    const guestId = newId()
    const missing = await createAlbum({ owned: false, tracks: Array.from({ length: 50 }, (_, i) => ({ title: `Unavailable ${i}` })) })
    for (const track of missing.tracks) onDemand.add(track.recordingId)
    for (const [type, id] of [['track', missing.tracks[0]!.recordingId], ['album', missing.albumId], ['artist', missing.artist.id]] as const) {
      await expect(guestSimilarMix(guestId, type, newId())).rejects.toMatchObject({ status: 404, code: 'not_found' })
      await expect(guestSimilarMix(guestId, type, id)).rejects.toMatchObject({ status: 409, code: 'not_playable' })
    }
    const held = await createAlbum({ artist: missing.artist, owned: true, tracks: [{ title: 'Available' }] })
    const mix = await guestSimilarMix(guestId, 'artist', missing.artist.id)
    expect(mix.tracks[0]!.id).toBe(held.tracks[0]!.recordingId)
    expect(mix.tracks.some((track) => onDemand.has(track.id))).toBe(false)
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

    // Made yesterday: serves stale tracks immediately and refreshes in the background, keeping its id.
    // Home's read (`mixSummaries`) does not remake it.
    const yesterday = async () => db.update(similarMixes)
      .set({ generatedAt: sql`now() - interval '1 day'`, tracks: [{ id: seed.recordingId, albumId: seed.albumId, durationMs: 1000 }] })
      .where(eq(similarMixes.id, mix.id))
    await yesterday()
    const [stale] = await mixSummaries(user.id, [mix.id])
    expect(stale).toMatchObject({ id: mix.id, trackCount: 1, seed: { type: 'track', id: seed.recordingId } })
    const immediate = await open(user, 'track', seed.recordingId)
    expect(immediate.id).toBe(mix.id)
    expect(immediate.tracks.map((t) => t.id)).toEqual([seed.recordingId])
    expect(immediate.generatedAt).toBe(stale!.generatedAt)
    await drainSimilarMixRefreshes()
    const remade = await open(user, 'track', seed.recordingId)
    expect(remade.id).toBe(mix.id)
    expect(remade.tracks.length).toBeGreaterThan(20)
    expect(remade.tracks[0]!.id).toBe(seed.recordingId)
    expect(remade.generatedAt > stale!.generatedAt).toBe(true)

    // And on `GET /mixes/:id`, as Jump back in opens it.
    await yesterday()
    const staleById = body(await app.inject({ url: `/api/v1/mixes/${mix.id}`, headers: user.headers }), MixDetail)
    expect(staleById).toMatchObject({ id: mix.id, name: 'Similar to Rock A 1.1', seed: { type: 'track', id: seed.recordingId } })
    expect(staleById.tracks.map((t) => t.id)).toEqual([seed.recordingId])
    await drainSimilarMixRefreshes()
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

    // Unblock and open the stale mix by id -> re-keys on the canonical seedId immediately and refreshes in the background.
    await db.delete(blockedArtists).where(eq(blockedArtists.userId, user.id))
    await db.delete(blockedTracks).where(eq(blockedTracks.userId, user.id))
    const reopened = body(await app.inject({ url: `/api/v1/mixes/${mixId}`, headers: user.headers }), MixDetail)
    expect(reopened.seed).toEqual({ type: 'track', id: winnerAlbum.tracks[0]!.recordingId })
    await drainSimilarMixRefreshes()
    const [stored] = await db.select().from(similarMixes).where(eq(similarMixes.id, mixId))
    expect(stored!.seedId).toBe(winnerAlbum.tracks[0]!.recordingId)
  })

  it('deduplicates background stale-while-revalidate refreshes, enforces playability on stale opens, and regenerates empty rows synchronously', async () => {
    const user = await signIn()
    const seed = rock[5]!.tracks[0]!
    const initial = await open(user, 'track', seed.recordingId)
    const staleDate = new Date(Date.now() - 2 * 86_400_000)
    const staleTracks = [{ id: seed.recordingId, albumId: seed.albumId, durationMs: 1000 }]
    await db.update(similarMixes)
      .set({ generatedAt: staleDate, tracks: staleTracks })
      .where(eq(similarMixes.id, initial.id))

    let release!: () => void
    let markStarted!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const realSuggest = ranking.suggest
    const suggestSpy = vi.spyOn(ranking, 'suggest').mockImplementation(async (...args) => {
      markStarted()
      await gate
      return realSuggest(...args)
    })
    onTestFinished(() => {
      release()
      vi.restoreAllMocks()
    })

    // Two concurrent stale opens both return immediately with stale tracks before background suggest resolves.
    const [first, second] = await Promise.all([
      open(user, 'track', seed.recordingId),
      open(user, 'track', seed.recordingId),
    ])
    expect(ids(first)).toEqual([seed.recordingId])
    expect(ids(second)).toEqual([seed.recordingId])
    await started
    expect(suggestSpy).toHaveBeenCalledTimes(1)

    release()
    await drainSimilarMixRefreshes()
    expect(suggestSpy).toHaveBeenCalledTimes(1)
    suggestSpy.mockRestore()

    const refreshed = await open(user, 'track', seed.recordingId)
    expect(refreshed.id).toBe(initial.id)
    expect(refreshed.tracks.length).toBeGreaterThan(20)
    expect(refreshed.generatedAt > staleDate.toISOString()).toBe(true)

    // With read cache enabled, GET /mixes/:id drops its cached stale entry once background refresh finishes.
    process.env.SQUIRMY_READ_CACHE_MB = '16'
    resetConfig()
    clearReadCache()
    try {
      await db.update(similarMixes)
        .set({ generatedAt: staleDate, tracks: staleTracks })
        .where(eq(similarMixes.id, initial.id))
      const staleById = body(await app.inject({ url: `/api/v1/mixes/${initial.id}`, headers: user.headers }), MixDetail)
      expect(ids(staleById)).toEqual([seed.recordingId])
      await drainSimilarMixRefreshes()
      const freshById = body(await app.inject({ url: `/api/v1/mixes/${initial.id}`, headers: user.headers }), MixDetail)
      expect(freshById.tracks.length).toBeGreaterThan(20)
    } finally {
      delete process.env.SQUIRMY_READ_CACHE_MB
      resetConfig()
      clearReadCache()
    }

    // Background refresh failure is handled cleanly without leaking unhandled rejections or corrupting the stale row.
    await db.update(similarMixes)
      .set({ generatedAt: staleDate, tracks: staleTracks })
      .where(eq(similarMixes.id, initial.id))
    const failingSpy = vi.spyOn(ranking, 'suggest').mockRejectedValue(new Error('transient failure'))
    const resilient = await open(user, 'track', seed.recordingId)
    expect(ids(resilient)).toEqual([seed.recordingId])
    await drainSimilarMixRefreshes()
    failingSpy.mockRestore()
    const [afterFailure] = await db.select().from(similarMixes).where(eq(similarMixes.id, initial.id))
    expect(afterFailure!.tracks).toHaveLength(1)

    // An empty stale row regenerates synchronously instead of serving zero tracks.
    await db.update(similarMixes)
      .set({ generatedAt: staleDate, tracks: [] })
      .where(eq(similarMixes.id, initial.id))
    const synced = await open(user, 'track', seed.recordingId)
    expect(synced.tracks.length).toBeGreaterThan(20)
    expect(synced.generatedAt > staleDate.toISOString()).toBe(true)

    // A stale mix whose seed is now blocked still rejects synchronously with 409 and does not start a background refresh.
    await db.update(similarMixes)
      .set({ generatedAt: staleDate, tracks: staleTracks })
      .where(eq(similarMixes.id, initial.id))
    await db.insert(blockedTracks).values({ userId: user.id, recordingId: seed.recordingId })
    const blockedSpy = vi.spyOn(ranking, 'suggest')
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/track/${seed.recordingId}`, headers: user.headers }), 409)).toBe('not_playable')
    await drainSimilarMixRefreshes()
    expect(blockedSpy).not.toHaveBeenCalled()
    blockedSpy.mockRestore()
  })

  it('deduplicates remixes/versions of a song and balances ~70% discovery with ~30% familiar anchors', () => {
    const mk = (id: string, artistId: string, title: string, liked = false) => ({
      id,
      title,
      liked,
      artistCredit: artistId,
      artists: [{ id: artistId, name: artistId }],
    }) as TrackSummary

    // Remix and remaster tags collapse to the same key; numbered parts stay distinct.
    expect(songKey(mk('1', 'a', 'if you wanna party, come over to my house (Eli Escobar remix)'))).toBe(
      songKey(mk('2', 'a', 'if you wanna party, come over to my house')),
    )
    expect(songKey(mk('3', 'a', 'Track Name - 2024 Remaster'))).toBe(songKey(mk('4', 'a', 'Track Name')))
    expect(songKey(mk('5', 'a', 'Beatback (Part 2)'))).not.toBe(songKey(mk('6', 'a', 'Beatback')))

    const opener = mk('seed-1', 'seed-artist', 'Beatback', true)
    const candidates: TrackSummary[] = [
      // Remix of opener should be dropped.
      mk('seed-1-remix', 'seed-artist', 'Beatback (Club Remix)'),
      // Many seed-artist tracks (should be capped at 2 extra).
      ...Array.from({ length: 6 }, (_, i) => mk(`seed-extra-${i}`, 'seed-artist', `Seed Song ${i}`, true)),
      // Duplicate original + remix by another artist (only one should survive).
      mk('dup-orig', 'art-dup', 'Come Over'),
      mk('dup-remix', 'art-dup', 'Come Over (Eli Escobar Remix)'),
      // 20 liked/played familiar tracks from various artists.
      ...Array.from({ length: 20 }, (_, i) => mk(`fam-${i}`, `fam-art-${i % 10}`, `Familiar ${i}`, true)),
      // 45 unplayed discovery tracks from 25 fresh artists.
      ...Array.from({ length: 45 }, (_, i) => mk(`disc-${i}`, `disc-art-${i % 25}`, `Discovery ${i}`, false)),
    ]
    const played = new Set(['seed-1', ...Array.from({ length: 20 }, (_, i) => `fam-${i}`)])
    const { tracks, anchors } = balanceMix(opener, candidates, new Set(['seed-artist']), played, 50)

    expect(tracks).toHaveLength(50)
    expect(tracks[0]!.id).toBe('seed-1')
    expect(tracks.some((t) => t.id === 'seed-1-remix')).toBe(false)
    expect(tracks.filter((t) => t.id === 'dup-orig' || t.id === 'dup-remix')).toHaveLength(1)

    // Seed artist capped at opener + 2 extra = 3 total.
    expect(tracks.filter((t) => t.artists[0]!.id === 'seed-artist')).toHaveLength(3)
    // Every other artist capped at 2 tracks across the whole 50-track mix.
    const counts = new Map<string, number>()
    for (const t of tracks.slice(1)) counts.set(t.artists[0]!.id, (counts.get(t.artists[0]!.id) ?? 0) + 1)
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(2)

    // ~70% discovery (34) / ~30% familiar (15) across the 49 non-opener slots.
    const nonOpener = tracks.slice(1)
    const familiarCount = nonOpener.filter((t) => anchors.has(t.id)).length
    const discoveryCount = nonOpener.length - familiarCount
    expect(familiarCount).toBe(15)
    expect(discoveryCount).toBe(34)
    // Discovery leads right after the opener.
    expect(anchors.has(tracks[1]!.id)).toBe(false)
  })

  it('surfaces unplayed library cuts and unanalyzed on-demand tracks alongside analyzed owned tracks', async () => {
    const user = await signIn({ canAcquire: true })
    const seedArtist = await createArtist({ name: 'Synth Seed' })
    const vector = (offset: number) => Array.from({ length: VECTOR_LENGTH }, (_, d) => (d % 3) + offset * (d % 2 ? 1 : -1))
    const makeAnalyzed = async (artistName: string, genre: string, offset: number, trackTitles: string[]) => {
      const artist = await createArtist({ name: artistName })
      const album = await createAlbum({ artist, owned: true, title: `${artistName} LP`, tracks: trackTitles.map((title) => ({ title })) })
      await db.update(albums).set({ genres: [genre] }).where(eq(albums.id, album.albumId))
      for (const track of album.tracks) {
        await db.insert(sonicAnalyses).values({
          fileId: track.fileId!, version: 1, bpm: 126, bpmConfidence: 0.9, key: 0, mode: 'major', keyStrength: 0.8, energy: 0.8,
          vector: vector(offset),
        })
      }
      return { artist, album }
    }

    const seedAlbum = await createAlbum({
      artist: seedArtist,
      owned: true,
      title: 'Synth Seed LP',
      tracks: [
        { title: 'Pulse' },
        { title: 'Pulse (Club Remix)' },
        { title: 'Seed Cut 2' },
        { title: 'Seed Cut 3' },
        { title: 'Seed Cut 4' },
        { title: 'Seed Cut 5' },
      ],
    })
    await db.update(albums).set({ genres: ['synthpop'] }).where(eq(albums.id, seedAlbum.albumId))
    for (const [index, track] of seedAlbum.tracks.entries()) {
      await db.insert(sonicAnalyses).values({
        fileId: track.fileId!, version: 1, bpm: 126, bpmConfidence: 0.9, key: 0, mode: 'major', keyStrength: 0.8, energy: 0.8,
        vector: vector(index === 0 ? 0 : 0.08 + index * 0.02),
      })
    }

    // Familiar played & liked synthpop artists + unplayed owned synthpop artists + unanalyzed on-demand synthpop artists.
    const familiarIds = new Set<string>()
    for (let i = 0; i < 6; i++) {
      const { album } = await makeAnalyzed(`Familiar Synth ${i}`, 'synthpop', 0.1 + i * 0.02, [`Fam ${i}.1`, `Fam ${i}.2`])
      for (const t of album.tracks) {
        familiarIds.add(t.recordingId)
        await db.insert(likes).values({ userId: user.id, entityType: 'recording', entityId: t.recordingId })
        await createPlay({ userId: user.id, recordingId: t.recordingId, albumId: album.albumId, minutesAgo: 60 * 24 })
      }
    }
    const unplayedOwnedIds = new Set<string>()
    for (let i = 0; i < 8; i++) {
      const { album } = await makeAnalyzed(`Fresh Synth ${i}`, 'synthpop', 0.12 + i * 0.02, [`Fresh ${i}.1`, `Fresh ${i}.2`])
      for (const t of album.tracks) unplayedOwnedIds.add(t.recordingId)
    }
    const onDemandIds = new Set<string>()
    for (let i = 0; i < 6; i++) {
      const artist = await createArtist({ name: `Remote Synth ${i}` })
      const album = await createAlbum({ artist, owned: false, title: `Remote Synth ${i} LP`, tracks: [{ title: `Remote ${i}.1` }, { title: `Remote ${i}.2` }] })
      await db.update(albums).set({ genres: ['synthpop'] }).where(eq(albums.id, album.albumId))
      for (const t of album.tracks) {
        onDemand.add(t.recordingId)
        onDemandIds.add(t.recordingId)
      }
    }
    // A track with a completely different genre that sounds nearly identical to the seed: rescued by sonic onTopic.
    const sonicTwin = await makeAnalyzed('Cross Genre Twin', 'experimental', 0.01, ['Twin Sound'])
    resetSonicIndex()

    const mix = await open(user, 'track', seedAlbum.tracks[0]!.recordingId)
    const rest = mix.tracks.slice(1)
    expect(mix.tracks[0]!.id).toBe(seedAlbum.tracks[0]!.recordingId)
    // Opener remix is excluded, and seed artist is capped at 2 extra tracks.
    expect(rest.some((t) => t.id === seedAlbum.tracks[1]!.recordingId)).toBe(false)
    expect(rest.filter((t) => t.artists[0]!.id === seedArtist.id).length).toBeLessThanOrEqual(2)
    // Both unplayed owned cuts AND unanalyzed on-demand tracks appear, outnumbering familiar tracks.
    const foundOwnedDiscovery = rest.filter((t) => unplayedOwnedIds.has(t.id)).length
    const foundOnDemand = rest.filter((t) => onDemandIds.has(t.id)).length
    const foundFamiliar = rest.filter((t) => familiarIds.has(t.id)).length
    expect(foundOwnedDiscovery).toBeGreaterThan(0)
    expect(foundOnDemand).toBeGreaterThan(0)
    expect(foundOwnedDiscovery + foundOnDemand).toBeGreaterThan(foundFamiliar)
    // Strong sonic match passes onTopic even though its genre tag ('experimental') doesn't match 'synthpop'.
    expect(rest.some((t) => t.id === sonicTwin.album.tracks[0]!.recordingId)).toBe(true)
  })
})
