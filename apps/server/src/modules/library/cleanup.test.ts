import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { db } from '../../database/client.js'
import { albums, artists, externalIds, recordings, releases, shares } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { useTestDatabase } from '../../test/database.js'
import { createUser } from '../../test/factories.js'
import { removeOrphans } from './cleanup.js'

describe('library orphan cleanup', () => {
  useTestDatabase()

  async function insertArtist(name: string, extra: Partial<typeof artists.$inferInsert> = {}) {
    const id = newId()
    await db.insert(artists).values({
      id,
      name,
      sortName: name,
      nameKey: matchKey(name),
      detailLevel: 1,
      ...extra,
    })
    return id
  }

  async function insertAlbum(title: string, artistId: string, artistName: string, extra: Partial<typeof albums.$inferInsert> = {}) {
    const id = newId()
    await db.insert(albums).values({
      id,
      title,
      artistCredit: artistName,
      primaryArtistId: artistId,
      type: 'album',
      titleKey: matchKey(title),
      matchKey: creditKey(artistName, title),
      detailLevel: 1,
      ...extra,
    })
    return id
  }

  it('keeps catalog albums without an MBID that have external ids, sourced releases, redirects, or recording hints', async () => {
    const artistId = await insertArtist('Deezer Only Artist')
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'artist', externalId: `art-${artistId}`, entityId: artistId })

    // 1. Deezer-enriched album (detail_level > 0, no mbid, has external_ids row).
    const externalAlbumId = await insertAlbum('Enriched Without MBID', artistId, 'Deezer Only Artist')
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'album', externalId: `alb-${externalAlbumId}`, entityId: externalAlbumId })

    // 2. Album with a fetched/sourced release (no mbid on album).
    const sourcedAlbumId = await insertAlbum('Sourced Release Album', artistId, 'Deezer Only Artist')
    await db.insert(releases).values({
      id: newId(),
      albumId: sourcedAlbumId,
      title: 'Sourced Release Album',
      fetchedAt: new Date(),
    })

    // 3. Album that is a merge redirect target.
    const mergeTargetId = await insertAlbum('Merge Target Album', artistId, 'Deezer Only Artist')
    await insertAlbum('Merged Alias', artistId, 'Deezer Only Artist', { mergedIntoId: mergeTargetId, primaryArtistId: null })

    // 4. Album hinted by a recording.
    const hintedAlbumId = await insertAlbum('Hinted Album', artistId, 'Deezer Only Artist')
    const hintedRecId = newId()
    await db.insert(recordings).values({
      id: hintedRecId,
      title: 'Hinted Track',
      artistCredit: 'Deezer Only Artist',
      primaryArtistId: artistId,
      titleKey: matchKey('Hinted Track'),
      matchKey: creditKey('Deezer Only Artist', 'Hinted Track'),
      albumHintId: hintedAlbumId,
    })
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'recording', externalId: `rec-${hintedRecId}`, entityId: hintedRecId })

    // 5. Truly local-only orphan album (no external id, no sourced release, no redirect, no hint, no files).
    const orphanArtistId = await insertArtist('Ephemeral Local Artist')
    const orphanAlbumId = await insertAlbum('Ephemeral Local Album', orphanArtistId, 'Ephemeral Local Artist')

    await db.transaction(async (tx) => {
      await removeOrphans(tx)
    })

    for (const keptId of [externalAlbumId, sourcedAlbumId, mergeTargetId, hintedAlbumId]) {
      const [row] = await db.select().from(albums).where(eq(albums.id, keptId))
      expect(row, `expected album ${keptId} to survive orphan cleanup`).toBeDefined()
    }
    const [keptArtist] = await db.select().from(artists).where(eq(artists.id, artistId))
    expect(keptArtist).toBeDefined()

    const [deletedAlbum] = await db.select().from(albums).where(eq(albums.id, orphanAlbumId))
    expect(deletedAlbum).toBeUndefined()
    const [deletedArtist] = await db.select().from(artists).where(eq(artists.id, orphanArtistId))
    expect(deletedArtist).toBeUndefined()
  })

  it('keeps local-only albums and recordings referenced by public share links', async () => {
    const user = await createUser()
    const artistId = await insertArtist('Shared Local Artist')
    const sharedAlbumId = await insertAlbum('Shared Local Album', artistId, 'Shared Local Artist')
    const contextAlbumId = await insertAlbum('Track Context Album', artistId, 'Shared Local Artist')
    const sharedRecId = newId()
    await db.insert(recordings).values({
      id: sharedRecId,
      title: 'Shared Local Track',
      artistCredit: 'Shared Local Artist',
      primaryArtistId: artistId,
      titleKey: matchKey('Shared Local Track'),
      matchKey: creditKey('Shared Local Artist', 'Shared Local Track'),
    })

    const albumShareId = newId()
    const trackShareId = newId()
    await db.insert(shares).values([
      { id: albumShareId, tokenHash: `local-album-${albumShareId}`, userId: user.id, kind: 'album', albumId: sharedAlbumId },
      { id: trackShareId, tokenHash: `local-track-${trackShareId}`, userId: user.id, kind: 'track', recordingId: sharedRecId, albumId: contextAlbumId },
    ])

    await db.transaction(async (tx) => {
      await removeOrphans(tx)
    })

    expect((await db.select().from(albums).where(eq(albums.id, sharedAlbumId)))).toHaveLength(1)
    expect((await db.select().from(albums).where(eq(albums.id, contextAlbumId)))).toHaveLength(1)
    expect((await db.select().from(recordings).where(eq(recordings.id, sharedRecId)))).toHaveLength(1)
    expect((await db.select().from(artists).where(eq(artists.id, artistId)))).toHaveLength(1)
    expect((await db.select().from(shares).where(eq(shares.id, albumShareId)))).toHaveLength(1)
    expect((await db.select().from(shares).where(eq(shares.id, trackShareId)))).toHaveLength(1)

    // Once the shares are revoked, orphan cleanup removes the unreferenced local rows.
    await db.delete(shares).where(eq(shares.userId, user.id))
    await db.transaction(async (tx) => {
      await removeOrphans(tx)
    })

    expect((await db.select().from(albums).where(eq(albums.id, sharedAlbumId)))).toHaveLength(0)
    expect((await db.select().from(albums).where(eq(albums.id, contextAlbumId)))).toHaveLength(0)
    expect((await db.select().from(recordings).where(eq(recordings.id, sharedRecId)))).toHaveLength(0)
    expect((await db.select().from(artists).where(eq(artists.id, artistId)))).toHaveLength(0)
  })
})
