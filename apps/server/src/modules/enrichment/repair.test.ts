import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { db } from '../../database/client.js'
import { albums, artists, assets, recordings, releases } from '../../database/schema.js'
import { newId, newPublicId } from '../../lib/ids.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { useHttpFixtures } from '../../test/http.js'
import { backfillYears, decodeStoredEntities, repairPhysicalCovers } from './repair.js'

const okComputerGroup = 'b1392450-e666-3926-a536-22c65f834433'
const okComputerCd = '52709206-8816-3c12-9ff6-f957f2f1eecf'
const missingGroup = '11111111-2222-4333-8444-555555555555'
const missingCd = '11111111-2222-4333-8444-666666666666'

async function coverAsset(source: string) {
  const [row] = await db.insert(assets).values({
    id: newPublicId(), kind: 'cover', source, status: 'ready', sha256: newId(), mime: 'image/jpeg',
    width: 700, height: 700, bytes: 1, color: '#000000', thumbhash: 'AAAA', storagePath: 'test',
  }).returning()
  return row!
}

describe('release repair', () => {
  useTestDatabase()
  useHttpFixtures('enrichment', 'coverart')

  it('decodes names and titles stored with HTML entities, and their keys', async () => {
    // As the test instance had it: Deezer's "Will Taylor &amp; Strings Attached".
    const band = await createArtist({ name: 'Will Taylor &amp; Strings Attached' })
    const album = await createAlbum({ title: 'Plays the Beatles White Album', artist: band, tracks: [{ title: 'Rock &amp;amp; Roll' }] })
    await db.update(albums).set({ artistCredit: band.name }).where(eq(albums.id, album.albumId))
    await db.update(recordings).set({ artistCredit: band.name }).where(eq(recordings.id, album.tracks[0]!.recordingId))

    expect(await decodeStoredEntities()).toBeGreaterThanOrEqual(4)
    const [artist] = await db.select({ name: artists.name, nameKey: artists.nameKey }).from(artists).where(eq(artists.id, band.id))
    expect(artist).toEqual({ name: 'Will Taylor & Strings Attached', nameKey: 'will taylor and strings attached' })
    const [song] = await db.select({ title: recordings.title, artistCredit: recordings.artistCredit, titleKey: recordings.titleKey }).from(recordings)
      .where(eq(recordings.id, album.tracks[0]!.recordingId))
    expect(song).toEqual({ title: 'Rock & Roll', artistCredit: 'Will Taylor & Strings Attached', titleKey: 'rock and roll' })
    expect(await decodeStoredEntities()).toBe(0)
  })

  it('gives albums with a date the year', async () => {
    const own = await createAlbum({ title: 'Donda', year: 2021 })
    await db.update(albums).set({ year: null, releaseDate: '2021-08-29' }).where(eq(albums.id, own.albumId))
    // Only the track list knows the date.
    const built = await createAlbum({ title: 'Marraine', year: 2022 })
    await db.update(albums).set({ year: null, releaseDate: null }).where(eq(albums.id, built.albumId))
    expect(await backfillYears()).toBe(2)
    const rows = await db.select({ id: albums.id, year: albums.year, releaseDate: albums.releaseDate }).from(albums).orderBy(albums.title)
    expect(rows.find((row) => row.id === own.albumId)).toMatchObject({ year: 2021, releaseDate: '2021-08-29' })
    expect(rows.find((row) => row.id === built.albumId)).toMatchObject({ year: 2022, releaseDate: '2022' })
    expect(await backfillYears()).toBe(0)
  })

  it('replaces unlocked physical CAA release covers with release-group art and skips locked, digital and unreplaceable ones', async () => {
    const band = await createArtist({ name: 'Radiohead' })
    // 1. Unlocked CD album holding a CAA cover from its CD pressing -> replaced with release-group cover
    // without fetching the CD pressing's own Cover Art Archive listing.
    const cdAlbum = await createAlbum({ title: 'OK Computer', artist: band, mbid: okComputerGroup })
    const cdMbid = '11111111-2222-4333-8444-777777777777'
    await db.update(releases).set({ mbid: cdMbid, format: 'CD' }).where(eq(releases.id, cdAlbum.releaseId))
    const cdPhoto = await coverAsset(`https://coverartarchive.org/release/${cdMbid}/6496048047-1200.jpg`)
    await db.update(albums).set({ artworkAssetId: cdPhoto.id }).where(eq(albums.id, cdAlbum.albumId))

    // 2. Locked album holding a CD cover -> untouched.
    const lockedAlbum = await createAlbum({ title: 'Locked CD', artist: band })
    const lockedMbid = '22222222-3333-4444-8555-666666666666'
    await db.update(releases).set({ mbid: lockedMbid, format: 'CD' }).where(eq(releases.id, lockedAlbum.releaseId))
    const lockedPhoto = await coverAsset(`https://coverartarchive.org/release/${lockedMbid}/1-1200.jpg`)
    await db.update(albums).set({ artworkAssetId: lockedPhoto.id, artworkLocked: true, mbid: '22222222-3333-4444-8555-777777777777' }).where(eq(albums.id, lockedAlbum.albumId))

    // 3. Digital Media album holding its own digital CAA cover -> untouched.
    const digitalAlbum = await createAlbum({ title: 'Digital Album', artist: band })
    const digitalMbid = '33333333-4444-4555-8666-777777777777'
    await db.update(releases).set({ mbid: digitalMbid, format: 'Digital Media' }).where(eq(releases.id, digitalAlbum.releaseId))
    const digitalPhoto = await coverAsset(`https://coverartarchive.org/release/${digitalMbid}/1-1200.jpg`)
    await db.update(albums).set({ artworkAssetId: digitalPhoto.id, mbid: '33333333-4444-4555-8666-888888888888' }).where(eq(albums.id, digitalAlbum.albumId))

    // 4. CD album whose release group has 404 on CAA -> keeps existing cover and stamps checkedAt so it is not retried.
    const fallbackOnly = await createAlbum({ title: 'No Group Cover', artist: band, mbid: missingGroup })
    await db.update(releases).set({ mbid: missingCd, format: 'CD' }).where(eq(releases.id, fallbackOnly.releaseId))
    const fallbackPhoto = await coverAsset(`https://coverartarchive.org/release/${missingCd}/1-1200.jpg`)
    await db.update(albums).set({ artworkAssetId: fallbackPhoto.id }).where(eq(albums.id, fallbackOnly.albumId))

    // 5. Album whose canonical release moved to Digital Media while its cover still came from the old CD pressing -> replaced with the digital release's cover.
    const migrated = await createAlbum({ title: 'Migrated To Digital', artist: band, mbid: '44444444-5555-4666-8777-999999999999' })
    await db.update(releases).set({ mbid: okComputerCd, format: 'Digital Media' }).where(eq(releases.id, migrated.releaseId))
    const oldCdMbid = '44444444-5555-4666-8777-888888888888'
    await db.insert(releases).values({
      id: newId(), albumId: migrated.albumId, mbid: oldCdMbid, title: 'Migrated To Digital', format: 'CD',
      status: 'official', trackCount: 1, discCount: 1, detailLevel: 2,
    })
    const oldCdPhoto = await coverAsset(`https://coverartarchive.org/release/${oldCdMbid}/999-1200.jpg`)
    await db.update(albums).set({ artworkAssetId: oldCdPhoto.id }).where(eq(albums.id, migrated.albumId))

    expect(await repairPhysicalCovers()).toEqual({ coverChecks: 3, coversReplaced: 2 })

    const [repaired] = await db.select({ artworkAssetId: albums.artworkAssetId }).from(albums).where(eq(albums.id, cdAlbum.albumId))
    const [newAsset] = await db.select().from(assets).where(eq(assets.id, repaired!.artworkAssetId!))
    expect(newAsset!.source).toMatch(/^https:\/\/coverartarchive\.org\/release\/30702389/)

    const [migratedRepaired] = await db.select({ artworkAssetId: albums.artworkAssetId }).from(albums).where(eq(albums.id, migrated.albumId))
    const [migratedAsset] = await db.select().from(assets).where(eq(assets.id, migratedRepaired!.artworkAssetId!))
    expect(migratedAsset!.source).toMatch(/^https:\/\/coverartarchive\.org\/release\/52709206/)

    const [stillLocked] = await db.select({ artworkAssetId: albums.artworkAssetId }).from(albums).where(eq(albums.id, lockedAlbum.albumId))
    expect(stillLocked!.artworkAssetId).toBe(lockedPhoto.id)

    const [stillDigital] = await db.select({ artworkAssetId: albums.artworkAssetId }).from(albums).where(eq(albums.id, digitalAlbum.albumId))
    expect(stillDigital!.artworkAssetId).toBe(digitalPhoto.id)

    const [stillFallback] = await db.select({ artworkAssetId: albums.artworkAssetId }).from(albums).where(eq(albums.id, fallbackOnly.albumId))
    expect(stillFallback!.artworkAssetId).toBe(fallbackPhoto.id)
    const [stamped] = await db.select({ checkedAt: assets.checkedAt }).from(assets).where(eq(assets.id, fallbackPhoto.id))
    expect(stamped!.checkedAt).not.toBeNull()

    // Running again skips everything already repaired or recently checked.
    expect(await repairPhysicalCovers()).toEqual({ coverChecks: 0, coversReplaced: 0 })
  })
})
