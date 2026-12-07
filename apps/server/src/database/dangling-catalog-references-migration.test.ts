import { readMigrationFiles } from 'drizzle-orm/migrator'
import { eq, sql } from 'drizzle-orm'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { newId } from '../lib/ids.js'
import { useTestDatabase } from '../test/database.js'
import { createAlbum, createArtist, createUser } from '../test/factories.js'
import { db } from './client.js'
import { runMigrations } from './migrate.js'
import { albums, artists, collectionPlays, externalIds, playlists, recordings, releases } from './schema.js'

describe('migration 0060_dangling_catalog_references', () => {
  useTestDatabase()

  it('removes dangling external_ids and collection_plays and repairs broken redirects and canonical releases', async () => {
    const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url))
    const cleanupMigration = readMigrationFiles({ migrationsFolder })[60]!
    await db.execute(sql`delete from drizzle.__drizzle_migrations where created_at >= ${cleanupMigration.folderMillis}`)

    const user = await createUser()
    const liveArtist = await createArtist({ name: 'Live Artist' })
    const liveAlbum = await createAlbum({ title: 'Live Album', artist: liveArtist })
    const liveTrackId = liveAlbum.tracks[0]!.recordingId
    const livePlaylistId = newId()
    await db.insert(playlists).values({ id: livePlaylistId, ownerId: user.id, name: 'Live Playlist' })

    const missingArtistId = newId()
    const missingAlbumId = newId()
    const missingRecordingId = newId()
    const missingReleaseId = newId()

    // Dangling external_ids alongside live ones.
    await db.insert(externalIds).values([
      { provider: 'deezer', entityType: 'artist', externalId: 'dead-artist', entityId: missingArtistId },
      { provider: 'deezer', entityType: 'album', externalId: 'dead-album', entityId: missingAlbumId },
      { provider: 'deezer', entityType: 'release', externalId: 'dead-release', entityId: missingReleaseId },
      { provider: 'deezer', entityType: 'recording', externalId: 'dead-recording', entityId: missingRecordingId },
      { provider: 'deezer', entityType: 'artist', externalId: 'live-artist', entityId: liveArtist.id },
      { provider: 'deezer', entityType: 'album', externalId: 'live-album', entityId: liveAlbum.albumId },
      { provider: 'deezer', entityType: 'release', externalId: 'live-release', entityId: liveAlbum.releaseId },
      { provider: 'deezer', entityType: 'recording', externalId: 'live-recording', entityId: liveTrackId },
    ])

    // Broken redirects alongside a valid redirect.
    const brokenRedirectArtist = await createArtist({ name: 'Broken Redirect Artist' })
    const validRedirectArtist = await createArtist({ name: 'Valid Redirect Artist' })
    await db.update(artists).set({ mergedIntoId: missingArtistId }).where(eq(artists.id, brokenRedirectArtist.id))
    await db.update(artists).set({ mergedIntoId: liveArtist.id }).where(eq(artists.id, validRedirectArtist.id))

    const brokenRedirectAlbum = await createAlbum({ title: 'Broken Redirect Album', artist: liveArtist })
    const validRedirectAlbum = await createAlbum({ title: 'Valid Redirect Album', artist: liveArtist })
    await db.update(albums).set({ mergedIntoId: missingAlbumId }).where(eq(albums.id, brokenRedirectAlbum.albumId))
    await db.update(albums).set({ mergedIntoId: liveAlbum.albumId }).where(eq(albums.id, validRedirectAlbum.albumId))

    const brokenRedirectRecordingId = brokenRedirectAlbum.tracks[0]!.recordingId
    const validRedirectRecordingId = validRedirectAlbum.tracks[0]!.recordingId
    await db.update(recordings).set({ mergedIntoId: missingRecordingId }).where(eq(recordings.id, brokenRedirectRecordingId))
    await db.update(recordings).set({ mergedIntoId: liveTrackId }).where(eq(recordings.id, validRedirectRecordingId))

    // Broken canonical_release_id: one album with a remaining release, one with none.
    const albumWithRelease = await createAlbum({ title: 'Has Release', artist: liveArtist })
    await db.update(albums).set({ canonicalReleaseId: missingReleaseId }).where(eq(albums.id, albumWithRelease.albumId))
    const albumWithoutRelease = await createAlbum({ title: 'No Release', artist: liveArtist })
    await db.delete(releases).where(eq(releases.albumId, albumWithoutRelease.albumId))
    await db.update(albums).set({ canonicalReleaseId: missingReleaseId }).where(eq(albums.id, albumWithoutRelease.albumId))

    // Dangling collection_plays alongside valid ones (including a playlist).
    await db.insert(collectionPlays).values([
      { userId: user.id, entityType: 'artist', entityId: missingArtistId },
      { userId: user.id, entityType: 'album', entityId: missingAlbumId },
      { userId: user.id, entityType: 'artist', entityId: liveArtist.id },
      { userId: user.id, entityType: 'album', entityId: liveAlbum.albumId },
      { userId: user.id, entityType: 'playlist', entityId: livePlaylistId },
    ])

    await runMigrations()

    const keptExternal = (await db.select({ externalId: externalIds.externalId }).from(externalIds))
      .map((row) => row.externalId).sort()
    expect(keptExternal).toEqual(['live-album', 'live-artist', 'live-recording', 'live-release'])

    expect((await db.select({ mergedIntoId: artists.mergedIntoId }).from(artists).where(eq(artists.id, brokenRedirectArtist.id)))[0]!.mergedIntoId).toBeNull()
    expect((await db.select({ mergedIntoId: artists.mergedIntoId }).from(artists).where(eq(artists.id, validRedirectArtist.id)))[0]!.mergedIntoId).toBe(liveArtist.id)

    expect((await db.select({ mergedIntoId: albums.mergedIntoId }).from(albums).where(eq(albums.id, brokenRedirectAlbum.albumId)))[0]!.mergedIntoId).toBeNull()
    expect((await db.select({ mergedIntoId: albums.mergedIntoId }).from(albums).where(eq(albums.id, validRedirectAlbum.albumId)))[0]!.mergedIntoId).toBe(liveAlbum.albumId)

    expect((await db.select({ mergedIntoId: recordings.mergedIntoId }).from(recordings).where(eq(recordings.id, brokenRedirectRecordingId)))[0]!.mergedIntoId).toBeNull()
    expect((await db.select({ mergedIntoId: recordings.mergedIntoId }).from(recordings).where(eq(recordings.id, validRedirectRecordingId)))[0]!.mergedIntoId).toBe(liveTrackId)

    expect((await db.select({ canonicalReleaseId: albums.canonicalReleaseId }).from(albums).where(eq(albums.id, albumWithRelease.albumId)))[0]!.canonicalReleaseId)
      .toBe(albumWithRelease.releaseId)
    expect((await db.select({ canonicalReleaseId: albums.canonicalReleaseId }).from(albums).where(eq(albums.id, albumWithoutRelease.albumId)))[0]!.canonicalReleaseId)
      .toBeNull()

    const keptPlays = (await db.select({ entityType: collectionPlays.entityType, entityId: collectionPlays.entityId }).from(collectionPlays))
      .map((row) => `${row.entityType}:${row.entityId}`).sort()
    expect(keptPlays).toEqual([
      `album:${liveAlbum.albumId}`,
      `artist:${liveArtist.id}`,
      `playlist:${livePlaylistId}`,
    ].sort())
  })
})
