import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from '../../database/client.js'
import { albums, externalIds, likes, mediaFiles, recordings } from '../../database/schema.js'
import { startJobs, stopJobs } from '../../jobs/index.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createUser } from '../../test/factories.js'
import { useHttpFixtures } from '../../test/http.js'
import { albumRow, albumStub, artistStub } from '../../test/enrichment-stubs.js'
import { albumDetail } from '../catalog/pages.js'
import { mergeAlbum } from '../matching/merge.js'
import { hydrateAlbum } from './album.js'
import { mergeDuplicateEditions, restoreStandardEditions, splitMergedEditions } from './editions.js'
import { resetDetailBudget, setDetailBudget } from './runner.js'

/** Deezer's albums of SZA's SOS, as the test instance had them on 2026-11-22. */
const sos = { standard: 383703577, deluxe: 686640951 }

async function trackCount(albumId: string) {
  const album = await albumRow(albumId)
  const [row] = await db.execute<{ count: number }>(sql`
    select count(*)::int as count from release_tracks where release_id = ${album.canonicalReleaseId}`)
  return row!.count
}

async function deezerIdsOf(albumId: string) {
  return (await db.select({ id: externalIds.externalId }).from(externalIds)
    .where(and(eq(externalIds.provider, 'deezer'), eq(externalIds.entityType, 'album'), eq(externalIds.entityId, albumId)))).map((row) => row.id)
}

describe('store editions of one release group', () => {
  useTestDatabase()
  useHttpFixtures('enrichment', 'musicbrainz', 'deezer', 'coverart')
  let userId = ''
  beforeAll(async () => {
    await startJobs({ work: false })
    userId = (await createUser()).id
  })
  afterAll(stopJobs)
  beforeEach(() => setDetailBudget(60_000))
  afterAll(() => resetDetailBudget())

  it('keeps the deluxe edition a page was opened for, and folds the standard one into the group', async () => {
    const sza = await artistStub({ name: 'SZA', deezerId: 4380 })
    const { albumId: deluxe } = await albumStub({ title: 'SOS Deluxe: LANA', artist: 'SZA', artistId: sza, deezerId: sos.deluxe })
    const { albumId: standard } = await albumStub({ title: 'SOS', artist: 'SZA', artistId: sza, deezerId: sos.standard })

    // The deluxe page: it stays its own row with its own songs, an edition of SOS.
    expect(await hydrateAlbum(deluxe)).toBe(deluxe)
    const opened = await albumRow(deluxe)
    expect(opened).toMatchObject({ title: 'SOS Deluxe: LANA', mbid: null, mergedIntoId: null })
    expect(opened.editionOfId).not.toBeNull()
    expect(await trackCount(deluxe)).toBeGreaterThan(30)
    const group = await albumRow(opened.editionOfId!)
    expect(group).toMatchObject({ title: 'SOS', type: 'album' })
    expect(group.mbid).not.toBeNull()
    // Asked again a while later, it still is.
    expect((await albumDetail(userId, deluxe)).discs.flatMap((disc) => disc.tracks).length).toBeGreaterThan(30)

    // The standard album from the store is the group's own edition: merged into its row.
    const merged = await hydrateAlbum(standard)
    expect(merged).toBe(group.id)
    expect(await trackCount(group.id)).toBe(23)
    expect(await deezerIdsOf(group.id)).toContain(String(sos.standard))
    expect((await albumRow(deluxe)).mergedIntoId).toBeNull()
  })

  it('splits off an edition that was merged into the group before editions were kept apart', async () => {
    const [deluxe] = await db.select().from(albums).where(eq(albums.title, 'SOS Deluxe: LANA'))
    const group = await albumRow(deluxe!.editionOfId!)
    // As the old code left it: the deluxe row merged into the group's row with its Deezer
    // id and a like.
    const user = await createUser()
    await db.insert(likes).values({ userId: user.id, entityType: 'album', entityId: deluxe!.id })
    await db.update(albums).set({ editionOfId: null }).where(eq(albums.id, deluxe!.id))
    await mergeAlbum(deluxe!.id, group.id)
    expect(await deezerIdsOf(group.id)).toContain(String(sos.deluxe))
    const old = deluxe!.id

    expect(await splitMergedEditions()).toBe(1)
    const split = await albumRow(old)
    expect(split).toMatchObject({ mergedIntoId: null, editionOfId: group.id })
    expect(await deezerIdsOf(old)).toEqual([String(sos.deluxe)])
    expect(await deezerIdsOf(group.id)).toEqual([String(sos.standard)])
    // The like stays where the merge moved it.
    expect(await db.select({ entityId: likes.entityId }).from(likes).where(eq(likes.userId, user.id))).toEqual([{ entityId: group.id }])
    // Opened again, the edition fetches its own track list.
    expect(await hydrateAlbum(old)).toBe(old)
    expect(await trackCount(old)).toBeGreaterThan(30)
    // Idempotent.
    expect(await splitMergedEditions()).toBe(0)
  })
})

describe('an owned album a store files under a larger edition', () => {
  useTestDatabase()
  useHttpFixtures('enrichment', 'musicbrainz', 'deezer', 'coverart')
  let userId = ''
  beforeAll(async () => {
    await startJobs({ work: false })
    userId = (await createUser()).id
  })
  afterAll(stopJobs)
  beforeEach(async () => {
    setDetailBudget(60_000)
    await db.execute(sql`truncate albums, artists, recordings, media_files, external_ids cascade`)
  })
  afterAll(() => resetDetailBudget())

  const seconds: Record<string, number> = { 'Kill Bill': 153, 'Seek & Destroy': 203, Low: 181, 'Love Language': 183, Blind: 150, Snooze: 201, BMF: 180 }
  const standardSongs = ['Kill Bill', 'Seek & Destroy', 'Low', 'Love Language', 'Blind', 'Snooze']
  /** Files tagged "SOS", linked to the store's 38-song deluxe page by one of its songs. */
  async function owned(titles: string[], tags: Record<string, unknown> = {}) {
    const artist = await createArtist({ name: 'SZA' })
    const album = await createAlbum({ artist, title: 'SOS', owned: true, tracks: titles.map((title) => ({ title, durationMs: seconds[title]! * 1000 })) })
    await db.update(albums).set({ detailLevel: 1 }).where(eq(albums.id, album.albumId))
    await db.update(mediaFiles).set({ tags })
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'album', externalId: String(sos.deluxe), entityId: album.albumId })
    return album.albumId
  }

  it('is the standard edition when its files all fit that', async () => {
    const id = await owned(standardSongs)
    const shown = (await hydrateAlbum(id))!
    expect(await albumRow(shown)).toMatchObject({ title: 'SOS', editionOfId: null, mbid: expect.any(String) })
    expect(await albumDetail(userId, shown)).toMatchObject({ trackCount: 23, ownedTrackCount: 6, availability: 'partial' })
    // The deluxe page belongs to the deluxe edition, found again by search.
    expect(await deezerIdsOf(shown)).toEqual([])
  })

  it('is the larger edition when a file is a song only that has', async () => {
    const id = await owned([...standardSongs, 'BMF'])
    expect(await hydrateAlbum(id)).toBe(id)
    expect((await albumRow(id)).editionOfId).not.toBeNull()
    expect(await trackCount(id)).toBe(38)
  })

  it('is the larger edition when the tags carry its barcode', async () => {
    const id = await owned(standardSongs, { barcode: '196872555141' })
    await hydrateAlbum(id)
    expect((await albumRow(id)).editionOfId).not.toBeNull()
  })

  it('is put right by the repair when it was shown as the larger edition before', async () => {
    // As older code left it: a barcode keeps it on the deluxe, then the tag goes.
    const id = await owned(standardSongs, { barcode: '196872555141' })
    await hydrateAlbum(id)
    expect(await restoreStandardEditions()).toBe(0)
    await db.update(mediaFiles).set({ tags: {} })
    expect(await restoreStandardEditions()).toBe(1)
    const page = await albumDetail(userId, id)
    expect(page).toMatchObject({ title: 'SOS', trackCount: 23, ownedTrackCount: 6 })
    expect(await restoreStandardEditions()).toBe(0)
  })

  it('counts distinct recordings when multiple file formats exist and leaves legitimate deluxe editions untouched on repair', async () => {
    // 6 standard tracks with 4 copies each = 24 media_files (> 23 standard track count) still fit standard.
    const id = await owned(standardSongs)
    const files = await db.select().from(mediaFiles).where(eq(mediaFiles.albumId, id))
    for (let copy = 1; copy <= 3; copy++) {
      for (const file of files) {
        await db.insert(mediaFiles).values({
          ...file,
          id: crypto.randomUUID(),
          relPath: `${file.relPath}.copy${copy}.mp3`,
          lossless: false,
          codec: 'mp3',
        })
      }
    }
    const shown = (await hydrateAlbum(id))!
    expect(await albumRow(shown)).toMatchObject({ title: 'SOS', editionOfId: null, mbid: expect.any(String) })
    expect(await albumDetail(userId, shown)).toMatchObject({ trackCount: 23, ownedTrackCount: 6 })

    // A legitimate deluxe edition (with bonus track BMF) is NOT re-written by restoreStandardEditions.
    const deluxeId = await owned([...standardSongs, 'BMF'])
    await hydrateAlbum(deluxeId)
    const before = (await albumRow(deluxeId)).updatedAt
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(await restoreStandardEditions()).toBe(0)
    expect((await albumRow(deluxeId)).updatedAt.getTime()).toBe(before.getTime())
  })
})

describe('duplicate store editions', () => {
  useTestDatabase()

  it('merges edition rows that are one edition, and keeps the explicit and the clean apart', async () => {
    const sza = await createArtist({ name: 'SZA' })
    const sos = await createAlbum({ artist: sza, title: 'SOS', mbid: crypto.randomUUID(), tracks: [{ title: 'Kill Bill' }] })
    // Three Deezer copies of "SOS Deluxe: LANA": two with the same songs, one clean.
    const edition = async (isrcs: string[]) => {
      const row = await createAlbum({ artist: sza, title: 'SOS Deluxe: LANA', tracks: isrcs.map((_, index) => ({ title: `Track ${index + 1}` })) })
      for (const [index, track] of row.tracks.entries()) await db.update(recordings).set({ isrcs: [isrcs[index]!] }).where(eq(recordings.id, track.recordingId))
      await db.update(albums).set({ editionOfId: sos.albumId }).where(eq(albums.id, row.albumId))
      return row.albumId
    }
    const first = await edition(['USRC12400001', 'USRC12400002'])
    const copy = await edition(['USRC12400001', 'USRC12400002'])
    const clean = await edition(['USRC12400091', 'USRC12400092'])

    expect(await mergeDuplicateEditions()).toBe(1)
    const row = async (id: string) => (await db.select({ mergedIntoId: albums.mergedIntoId }).from(albums).where(eq(albums.id, id)))[0]!.mergedIntoId
    expect([await row(first), await row(copy), await row(clean)]).toEqual([null, first, null])
    expect(await mergeDuplicateEditions()).toBe(0)
  })
})
