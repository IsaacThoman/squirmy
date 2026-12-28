import { MixDetail } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { artists, artistTopTracks, likes, plays } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { body, signIn } from '../../test/api.js'
import { createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'

describe('artist song mixes caching and ETag stability', () => {
  useTestDatabase()
  let app: FastifyInstance

  beforeAll(async () => {
    app = await buildApp()
  })
  afterAll(async () => {
    await app.close()
  })

  it('produces deterministic generatedAt and 304 responses for empty and populated artist mixes across all kinds', async () => {
    const user = await signIn()
    const artist = await createArtist({ name: 'Steady Echo' })
    const artistTime = new Date('2026-01-10T12:00:00.000Z')
    await db.update(artists).set({ updatedAt: artistTime, fetchedAt: null }).where(eq(artists.id, artist.id))
    const album = await createAlbum({
      artist,
      owned: true,
      title: 'Reflections',
      tracks: [{ title: 'One' }, { title: 'Two' }, { title: 'Three' }],
    })
    const [track1, track2] = album.tracks.map((t) => t.recordingId) as [string, string]

    // Empty liked mix uses the artist's stable timestamp and yields 304 on repeat GET.
    const emptyRes1 = await app.inject({ url: `/api/v1/artists/${artist.id}/songs?kind=liked`, headers: user.headers })
    const emptyBody1 = body(emptyRes1, MixDetail)
    const emptyEtag = emptyRes1.headers.etag as string
    expect(emptyEtag).toBeTruthy()
    expect(emptyBody1.generatedAt).toBe(artistTime.toISOString())
    expect('artistUpdatedAt' in emptyRes1.json()).toBe(false)

    const emptyRes2 = await app.inject({
      url: `/api/v1/artists/${artist.id}/songs?kind=liked`,
      headers: { ...user.headers, 'if-none-match': emptyEtag },
    })
    expect(emptyRes2.statusCode).toBe(304)

    // Liking a track advances generatedAt to the like's createdAt and busts the ETag.
    const likeTime1 = new Date('2026-02-01T08:30:00.000Z')
    await db.insert(likes).values({ userId: user.id, entityType: 'recording', entityId: track1, createdAt: likeTime1 })
    const likedRes1 = await app.inject({
      url: `/api/v1/artists/${artist.id}/songs?kind=liked`,
      headers: { ...user.headers, 'if-none-match': emptyEtag },
    })
    expect(likedRes1.statusCode).toBe(200)
    const likedBody1 = body(likedRes1, MixDetail)
    const likedEtag1 = likedRes1.headers.etag as string
    expect(likedBody1.generatedAt).toBe(likeTime1.toISOString())
    expect(likedEtag1).not.toBe(emptyEtag)

    // Repeat request on both /artists/:id/songs and /mixes/:id gets 304 with unchanged data.
    const likedRepeat = await app.inject({
      url: `/api/v1/artists/${artist.id}/songs?kind=liked`,
      headers: { ...user.headers, 'if-none-match': likedEtag1 },
    })
    expect(likedRepeat.statusCode).toBe(304)

    const byId1 = await app.inject({ url: `/api/v1/mixes/${likedBody1.id}`, headers: user.headers })
    const byIdEtag = byId1.headers.etag as string
    expect(body(byId1, MixDetail).generatedAt).toBe(likeTime1.toISOString())
    const byIdRepeat = await app.inject({
      url: `/api/v1/mixes/${likedBody1.id}`,
      headers: { ...user.headers, 'if-none-match': byIdEtag },
    })
    expect(byIdRepeat.statusCode).toBe(304)

    // Liking a newer track advances generatedAt to the max createdAt.
    const likeTime2 = new Date('2026-02-05T15:45:00.000Z')
    await db.insert(likes).values({ userId: user.id, entityType: 'recording', entityId: track2, createdAt: likeTime2 })
    const likedRes2 = await app.inject({
      url: `/api/v1/artists/${artist.id}/songs?kind=liked`,
      headers: { ...user.headers, 'if-none-match': likedEtag1 },
    })
    expect(likedRes2.statusCode).toBe(200)
    expect(body(likedRes2, MixDetail).generatedAt).toBe(likeTime2.toISOString())

    // Most-listened mix tracks max completed play startedAt (ignoring incomplete plays).
    const playTime = new Date('2026-03-01T10:00:00.000Z')
    await db.insert(plays).values([
      { id: newId(), userId: user.id, recordingId: track1, albumId: album.albumId, startedAt: playTime, msPlayed: 180_000, completed: true, skipped: false },
      { id: newId(), userId: user.id, recordingId: track2, albumId: album.albumId, startedAt: new Date('2026-03-02T10:00:00.000Z'), msPlayed: 10_000, completed: false, skipped: false },
    ])
    const playedRes1 = await app.inject({ url: `/api/v1/artists/${artist.id}/songs?kind=most-listened`, headers: user.headers })
    const playedEtag1 = playedRes1.headers.etag as string
    expect(body(playedRes1, MixDetail).generatedAt).toBe(playTime.toISOString())
    const playedRepeat = await app.inject({
      url: `/api/v1/artists/${artist.id}/songs?kind=most-listened`,
      headers: { ...user.headers, 'if-none-match': playedEtag1 },
    })
    expect(playedRepeat.statusCode).toBe(304)

    // Top songs without artist_top_tracks falls back to completed play timestamp, then switches to fetchedAt once populated.
    const topFallbackRes = await app.inject({ url: `/api/v1/artists/${artist.id}/songs?kind=top`, headers: user.headers })
    const topFallbackEtag = topFallbackRes.headers.etag as string
    expect(body(topFallbackRes, MixDetail).generatedAt).toBe(playTime.toISOString())
    expect((await app.inject({
      url: `/api/v1/artists/${artist.id}/songs?kind=top`,
      headers: { ...user.headers, 'if-none-match': topFallbackEtag },
    })).statusCode).toBe(304)

    const fetchedTime = new Date('2026-04-01T00:00:00.000Z')
    await db.insert(artistTopTracks).values({
      artistId: artist.id,
      position: 0,
      recordingId: track2,
      source: 'deezer',
      fetchedAt: fetchedTime,
    })
    const topFetchedRes = await app.inject({
      url: `/api/v1/artists/${artist.id}/songs?kind=top`,
      headers: { ...user.headers, 'if-none-match': topFallbackEtag },
    })
    expect(topFetchedRes.statusCode).toBe(200)
    const topFetchedEtag = topFetchedRes.headers.etag as string
    expect(body(topFetchedRes, MixDetail).generatedAt).toBe(fetchedTime.toISOString())

    // An unrelated play does not change top songs' fetchedAt or ETag when artist_top_tracks is authoritative.
    await createPlay({ userId: user.id, recordingId: track1, albumId: album.albumId, minutesAgo: 1 })
    const topRepeat = await app.inject({
      url: `/api/v1/artists/${artist.id}/songs?kind=top`,
      headers: { ...user.headers, 'if-none-match': topFetchedEtag },
    })
    expect(topRepeat.statusCode).toBe(304)
  })
})
