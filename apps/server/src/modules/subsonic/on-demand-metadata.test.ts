import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, acquisitionOffers, acquisitionProviders, albums, blockedArtists, blockedTracks, lyrics, releaseTracks } from '../../database/schema.js'
import { startJobs } from '../../jobs/index.js'
import { encrypt } from '../../lib/crypto.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createUser } from '../../test/factories.js'
import { createAsset } from '../../test/catalog.js'
import { subsonicClient, type SubsonicClient } from '../../test/subsonic-client.js'
import { recordMisses } from '../acquisition/misses.js'
import { updateAcquisitionPolicy } from '../acquisition/policy.js'
import { invalidateProviders } from '../acquisition/providers.js'
import { resetResolveQueue } from '../acquisition/resolve.js'
import { createAppPassword } from '../auth/service.js'

describe('on-demand Subsonic metadata', () => {
  useTestDatabase()
  let app: FastifyInstance
  let client: SubsonicClient
  let userId = ''
  let album: Awaited<ReturnType<typeof createAlbum>>
  const provider = newId()

  beforeAll(async () => {
    await startJobs({ work: false })
    await updateServerSettings({ musicBrainzEnabled: false, deezerEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false })
    await updateAcquisitionPolicy({ subsonicOnDemand: true })
    await db.insert(acquisitionProviders).values({
      id: provider, name: 'Test', baseUrl: 'http://provider.invalid', secretEncrypted: encrypt('acquisition-provider-secret', 'test-secret'),
      coverage: 'assume_available', capabilities: { protocol: 1, name: 'Test', coverage: 'assume_available', kinds: ['recording'], formats: ['flac'] },
    })
    invalidateProviders()
    app = await buildApp()
    const user = await createUser({ canAcquire: true, explicitRestricted: true })
    userId = user.id
    const { secret } = await createAppPassword(user.id, 'metadata client')
    client = subsonicClient(app, { username: user.username, secret: secret! })
    album = await createAlbum({
      title: 'Night Shift', owned: [0], tracks: [
        { title: 'Local', durationMs: 12_000 }, { title: 'Remote', durationMs: 18_000 },
        { title: 'Hidden', durationMs: 22_000, explicit: true }, { title: 'Missing', durationMs: 40_000 },
      ],
    })
    await db.insert(acquisitionOffers).values({
      providerId: provider, recordingId: album.tracks[1]!.recordingId,
      offers: [{ offerId: 'remote', format: 'mp3', lossless: false, bitrate: 192_000, bytes: 405123 }],
    })
    await recordMisses(db, provider, 'recording', [album.tracks[3]!.recordingId], 'Unavailable')
  })
  afterAll(async () => {
    resetResolveQueue()
    await app.close()
  })

  it('counts and lists the same playable tracks on an artist, album and directory', async () => {
    const id = `al-${album.albumId}`
    const artist = (await client.call('getArtist', { id: `ar-${album.artist.id}` })).artist
    expect(artist.albumCount).toBe(1)
    expect(artist.album).toMatchObject([{ id, songCount: 2, duration: 30 }])
    const list = (await client.call('getAlbum', { id })).album
    expect(list).toMatchObject({ songCount: 2, duration: 30, song: [{ title: 'Local' }, { title: 'Remote' }] })
    expect((await client.call('getMusicDirectory', { id })).directory.child).toEqual(list.song)
    expect(await client.error('getSong', { id: `tr-${album.tracks[2]!.recordingId}` })).toBe(70)
    expect(await client.error('getSong', { id: `tr-${album.tracks[3]!.recordingId}` })).toBe(70)
  })

  it('uses the canonical album and a current offer in direct song metadata', async () => {
    const compilation = await createAlbum({ title: 'Sampler', type: 'compilation', tracks: [{ title: 'Remote' }] })
    await db.update(releaseTracks).set({ recordingId: album.tracks[1]!.recordingId }).where(eq(releaseTracks.releaseId, compilation.releaseId))
    await db.update(albums).set({ description: 'The original release' }).where(eq(albums.id, album.albumId))
    const id = `tr-${album.tracks[1]!.recordingId}`
    expect((await client.call('getSong', { id })).song).toMatchObject({
      id, albumId: `al-${album.albumId}`, album: 'Night Shift', track: 2, discNumber: 1,
      size: 405123, bitRate: 192, suffix: 'mp3', contentType: 'audio/mpeg', duration: 18,
      path: `${album.artist.name}/Night Shift/2 - Remote.mp3`, replayGain: {},
    })
    expect((await client.call('getAlbumInfo2', { id })).albumInfo).toMatchObject({ notes: 'The original release' })
  })

  it('excludes blocked recordings and artists from playableAlbumStats, on-demand streaming, cover art, and lyrics', async () => {
    const remoteTrackId = album.tracks[1]!.recordingId
    const cover = (await createAsset()).id
    await db.update(albums).set({ artworkAssetId: cover }).where(eq(albums.id, album.albumId))
    await db.insert(lyrics).values({ recordingId: remoteTrackId, plain: 'Secret remote words', source: 'lrclib' })

    await db.insert(blockedTracks).values({ userId, recordingId: remoteTrackId })
    try {
      // playableAlbumStats excludes the blocked remote track so songCount drops from 2 to 1 (12s only).
      const artist = (await client.call('getArtist', { id: `ar-${album.artist.id}` })).artist
      expect(artist.album).toMatchObject([{ id: `al-${album.albumId}`, songCount: 1, duration: 12 }])

      // On-demand stream refuses blocked track with 50 without creating any acquisition job!
      expect(await client.error('stream', { id: `tr-${remoteTrackId}` })).toBe(50)
      expect(await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.recordingId, remoteTrackId))).toEqual([])

      // On-demand lyrics and cover art refuse the blocked track.
      expect(await client.error('getLyricsBySongId', { id: `tr-${remoteTrackId}` })).toBe(50)
      expect(await client.error('getCoverArt', { id: `tr-${remoteTrackId}` })).toBe(70)

      // Blocking the artist hides the album from playableAlbumStats and cover art too.
      await db.insert(blockedArtists).values({ userId, artistId: album.artist.id })
      const artistAfterBlock = (await client.call('getArtist', { id: `ar-${album.artist.id}` })).artist
      expect(artistAfterBlock.albumCount).toBe(0)
      expect(await client.error('getCoverArt', { id: `al-${album.albumId}` })).toBe(70)
    } finally {
      await db.delete(blockedArtists).where(eq(blockedArtists.userId, userId))
      await db.delete(blockedTracks).where(eq(blockedTracks.userId, userId))
    }
  })
})
