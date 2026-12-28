import { readFileSync } from 'node:fs'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../../database/client.js'
import { albumArtists, albums, artists, externalIds, likes, mediaFiles, playlistItems, playlists, plays, recordings, releases, releaseTracks } from '../../database/schema.js'
import { startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { createFile } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createLibraryRoot, createUser } from '../../test/factories.js'
import { mergeAlbum, mergeRecording } from '../matching/merge.js'
import {
  foldTagBuiltArtists, planRecordingReconciliations, planReleaseMerges, queueSuspectedBridges,
  reconcileAlbumByRecordings, reconcileAllArtists, reconcileArtistAlbums, suspectedDuplicateStubs,
  type OverlapRow, type ReleaseRow, type TrackedReleaseRow,
} from './reconcile.js'

type Recorded = ReleaseRow & { deezerIds: string | null }

/** Album rows of an artist as the test instance had them (`test/releases/*.json`). */
function recorded(name: string): Recorded[] {
  const file = new URL(`../../test/releases/${name}.json`, import.meta.url)
  return (JSON.parse(readFileSync(file, 'utf8')) as { albums: Recorded[] }).albums
}

/** The planned merges as "loser title (year) -> winner title (year)" lines, sorted. */
function described(rows: readonly Recorded[]) {
  const label = (row: ReleaseRow) => `${row.title} (${row.year ?? '-'}, ${row.type}${row.mbid ? ', mb' : ''})`
  return planReleaseMerges(rows).map(([from, into]) => `${label(from)} -> ${label(into)}`).sort()
}

describe('release reconciliation plan, on recorded discographies', () => {
  it('folds the Grimes stubs into their release groups and leaves distinct releases and editions alone', () => {
    expect(described(recorded('grimes'))).toEqual([
      // Search stubs written under a second Grimes row, merged into the MusicBrainz artist after its discography ran.
      'Art Angels (-, album) -> Art Angels (2015, album, mb)',
      // Deezer calls it an EP; the MusicBrainz group of that type wins over the compilation of the same name.
      'Darkbloom (-, ep) -> Darkbloom (2011, ep, mb)',
      'Entropy (-, single) -> Entropy (2015, single, mb)',
      'Halfaxa (-, album) -> Halfaxa (2010, album, mb)',
      // MusicBrainz has two "Violence" singles; the stub joins the one the page shows.
      'Violence (-, single) -> Violence (2019, single, mb)',
      '爱 (-, single) -> 爱 (2026, single, mb)',
    ])
  })

  it('folds the Tate McRae song-titled "albums" into the singles and soundtrack they are', () => {
    expect(described(recorded('tate-mcrae'))).toEqual([
      // Album references of popular tracks: no type, so they were stored as albums titled like the song.
      'It\'s ok I\'m ok (-, album) -> It’s ok I’m ok (2024, single, mb)',
      'Just Keep Watching (From F1® The Movie) (-, album) -> Just Keep Watching (2025, soundtrack, mb)',
      'Sports car (-, album) -> Sports car (2025, single, mb)',
      // A stub whose Deezer id search moved to the owned single, left behind beside it.
      'TIT FOR TAT (-, album) -> TIT FOR TAT (2025, single, mb)',
      'exes (-, album) -> exes (2023, single, mb)',
      // Built from a delivered file's tags (type defaulted to album) and kept by a play after the file moved.
      'you broke me first (2020, album) -> you broke me first (2020, single, mb)',
    ])
  })

  it('keeps a single and an album of one title apart when both types are stated', () => {
    const row = (id: string, type: string, extra: Partial<ReleaseRow> = {}): ReleaseRow => ({
      id, title: 'Bottomless Pit', type, typeGuessed: false, mbid: null, year: null, detailLevel: 0, hasFiles: false, hasArtwork: true, ...extra,
    })
    expect(planReleaseMerges([row('a', 'album', { mbid: 'x', year: 2016 }), row('b', 'single')])).toEqual([])
    // Guessed, it joins the release group.
    expect(planReleaseMerges([row('a', 'album', { mbid: 'x', year: 2016 }), row('b', 'single', { typeGuessed: true })]).map(([from]) => from.id)).toEqual(['b'])
    // Years far apart are different releases (a re-recording, a reissue under the old title).
    expect(planReleaseMerges([row('a', 'album', { mbid: 'x', year: 2001 }), row('b', 'album', { year: 2016 })])).toEqual([])
  })

  it('never merges another edition, or an edition row', () => {
    const row = (id: string, title: string, extra: Partial<ReleaseRow> = {}): ReleaseRow => ({
      id, title, type: 'album', typeGuessed: false, mbid: null, year: null, detailLevel: 0, hasFiles: false, hasArtwork: true, ...extra,
    })
    const rows = [
      row('sos', 'SOS', { mbid: 'x', year: 2022 }),
      row('lana', 'SOS Deluxe: LANA'),
      row('3am', 'Midnights (3am Edition)'),
      row('midnights', 'Midnights', { mbid: 'y', year: 2022 }),
      // A store copy under the group's own title kept as an edition (its track count differed).
      row('copy', 'Midnights', { isEdition: true }),
      // The same edition, labelled the store's way.
      row('f1', 'Just Keep Watching (From F1® The Movie)', { typeGuessed: true }),
      row('jkw', 'Just Keep Watching', { type: 'soundtrack', mbid: 'z', year: 2025 }),
    ]
    expect(planReleaseMerges(rows).map(([from, into]) => [from.id, into.id])).toEqual([['f1', 'jkw']])
  })

  it('merges stubs of one release that no MusicBrainz row stands for into the best of them', () => {
    const rows: ReleaseRow[] = [
      { id: 'a', title: 'exes', type: 'album', typeGuessed: true, mbid: null, year: null, detailLevel: 0, hasFiles: false, hasArtwork: true },
      { id: 'b', title: 'exes', type: 'single', typeGuessed: false, mbid: null, year: 2023, detailLevel: 0, hasFiles: false, hasArtwork: true },
    ]
    expect(planReleaseMerges(rows).map(([from, into]) => [from.id, into.id])).toEqual([['a', 'b']])
  })

  it('folds a loose feature stub into a credited appears_on MB anchor when no led anchor fits', () => {
    const rows: ReleaseRow[] = [
      { id: 'mb-feature', title: 'Talk Ya Shit', type: 'single', typeGuessed: false, mbid: 'm1', year: 2024, detailLevel: 1, hasFiles: false, hasArtwork: true, led: false },
      { id: 'dz-stub', title: 'Talk Ya Shit', type: 'single', typeGuessed: false, mbid: null, year: 2024, detailLevel: 0, hasFiles: false, hasArtwork: true, led: true },
    ]
    expect(planReleaseMerges(rows).map(([from, into]) => [from.id, into.id])).toEqual([['dz-stub', 'mb-feature']])
  })

  it('reconciles hydrated stubs by shared recordings: exact matches merge, strict supersets attach as editions', () => {
    const row = (id: string, title: string, recordingIds: string[], extra: Partial<TrackedReleaseRow> = {}): TrackedReleaseRow => ({
      id, title, type: 'ep', typeGuessed: false, mbid: null, year: 2021, detailLevel: 1, hasFiles: false, hasArtwork: true,
      trackCount: recordingIds.length, recordingIds, ...extra,
    })
    const plan = planRecordingReconciliations([
      row('mb-ep', 'Shadowlands', ['r1', 'r2', 'r3', 'r4'], { mbid: 'g1' }),
      // Different subtitle that keys couldn't strip, identical recordings -> merge.
      row('dz-same', 'Shadowlands: Outlaw Ocean', ['r1', 'r2', 'r3', 'r4']),
      // Single sharing 1 track of the EP -> subset, never merges or attaches.
      row('dz-single', 'Thunder', ['r2'], { type: 'single' }),
      // Studio album + deluxe superset with bonus tracks -> attaches edition_of_id.
      row('mb-lp', 'SOS', ['a1', 'a2', 'a3'], { type: 'album', mbid: 'g2', year: 2022 }),
      row('dz-lana', 'SOS Deluxe: LANA', ['a1', 'a2', 'a3', 'a4', 'a5'], { type: 'album', year: 2024 }),
      // Compilation containing an album's tracks -> never attaches as an edition.
      row('dz-comp', 'Greatest Hits', ['a1', 'a2', 'a3', 'a4'], { type: 'compilation', year: 2023 }),
    ])
    expect(plan.merges.map(([from, into]) => [from.id, into.id])).toEqual([['dz-same', 'mb-ep']])
    expect(plan.editions.map(([edition, parent]) => [edition.id, parent.id])).toEqual([['dz-lana', 'mb-lp']])
  })

  it('selects only suspected duplicate or edition Deezer stubs for background bridging', () => {
    const row = (id: string, title: string, extra: Partial<OverlapRow> = {}): OverlapRow => ({
      id, title, type: 'album', typeGuessed: false, mbid: null, year: 2024, releaseDate: null,
      hasFiles: false, hasDeezerId: true, isEdition: false, recentlyChecked: false, ...extra,
    })
    const rows: OverlapRow[] = [
      row('mb-sos', 'SOS', { mbid: 'g1', year: 2022, releaseDate: '2022-12-09' }),
      row('dz-lana', 'SOS Deluxe: LANA', { year: 2024, releaseDate: '2024-12-20' }),
      row('mb-ttpd', 'The Tortured Poets Department', { mbid: 'g2', year: 2024, releaseDate: '2024-04-19' }),
      row('dz-anthology', 'The Tortured Poets Department: The Anthology', { year: 2024, releaseDate: '2024-04-19' }),
      row('mb-guts', 'GUTS', { mbid: 'g3', year: 2023, releaseDate: '2023-09-08' }),
      row('dz-spilled', 'GUTS (spilled)', { year: 2024, releaseDate: '2024-03-22' }),
      row('mb-inc', 'Inception', { mbid: 'g4', type: 'soundtrack', year: 2010 }),
      row('dz-inc-dx', 'Inception (Deluxe Edition)', { type: 'album', year: 2010 }),
      // Already checked, different family, or unrelated: skipped.
      row('dz-checked', 'GUTS (alt)', { recentlyChecked: true }),
      row('dz-single', 'SOS', { type: 'single', year: 2022 }),
      row('dz-other', 'Brand New Record', { year: 2025 }),
    ]
    expect(suspectedDuplicateStubs(rows)).toEqual(['dz-lana', 'dz-anthology', 'dz-spilled', 'dz-inc-dx'])
  })
})

describe('reconcileArtistAlbums', () => {
  useTestDatabase()

  async function album(artist: { id: string; name: string }, title: string, values: Partial<typeof albums.$inferInsert> = {}) {
    const id = newId()
    await db.insert(albums).values({
      id, title, artistCredit: artist.name, primaryArtistId: artist.id, titleKey: matchKey(title), matchKey: creditKey(artist.name, title), ...values,
    })
    await db.insert(albumArtists).values({ albumId: id, position: 0, artistId: artist.id, creditedName: artist.name })
    return id
  }

  async function recording(artist: { id: string; name: string }, title: string, albumHintId: string | null = null) {
    const id = newId()
    await db.insert(recordings).values({ id, title, artistCredit: artist.name, primaryArtistId: artist.id, titleKey: matchKey(title), matchKey: creditKey(artist.name, title), albumHintId })
    return id
  }

  it('merges stubs into the release group and keeps what users pointed at them', async () => {
    const tate = await createArtist({ name: 'Tate McRae', mbid: 'f9133869-f87c-459c-9aa7-2f176cda7e06' })
    const single = await album(tate, 'Sports car', { mbid: 'b1d42e45-c3d0-4f98-a8ce-ac9007067349', type: 'single', year: 2025, detailLevel: 1 })
    const owned = await album(tate, 'TIT FOR TAT', { mbid: '632c472b-bc2d-466f-b008-a24e1a197545', type: 'single', year: 2025, detailLevel: 2 })
    const stub = await album(tate, 'Sports car', { type: 'album', typeGuessed: true })
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'album', externalId: '701157501', entityId: stub })
    const orphan = await album(tate, 'TIT FOR TAT', { type: 'album', typeGuessed: true })
    const album2023 = await album(tate, 'THINK LATER', { mbid: '6e924cee-9945-4a1b-b4c6-3445f846c01f', year: 2023, detailLevel: 2 })
    const song = await recording(tate, 'Sports car', stub)
    const owner = await createUser()
    const root = await createLibraryRoot()
    await createFile({ rootId: root.id, recordingId: await recording(tate, 'TIT FOR TAT'), albumId: owned })
    // Two saves (the heart), each of a row that gives way.
    await db.insert(likes).values({ userId: owner.id, entityType: 'album', entityId: stub })
    await db.insert(likes).values({ userId: owner.id, entityType: 'album', entityId: orphan })
    const [playlist] = await db.insert(playlists).values({ id: newId(), ownerId: owner.id, name: 'Mix' }).returning()
    await db.insert(playlistItems).values({ id: newId(), playlistId: playlist!.id, position: 0, recordingId: song, albumId: stub })
    await db.insert(plays).values({ id: newId(), userId: owner.id, recordingId: song, albumId: stub })

    expect((await reconcileArtistAlbums(tate.id)).sort()).toEqual([orphan, stub].sort())

    const row = async (id: string) => (await db.select().from(albums).where(eq(albums.id, id)))[0]!
    expect((await row(stub)).mergedIntoId).toBe(single)
    expect((await row(orphan)).mergedIntoId).toBe(owned)
    expect((await row(album2023)).mergedIntoId).toBeNull()
    expect((await db.select({ entityId: likes.entityId }).from(likes)).map((row) => row.entityId).sort()).toEqual([single, owned].sort())
    expect(await db.select({ albumId: playlistItems.albumId }).from(playlistItems)).toEqual([{ albumId: single }])
    expect(await db.select({ albumId: plays.albumId }).from(plays)).toEqual([{ albumId: single }])
    expect((await db.select({ hint: recordings.albumHintId }).from(recordings).where(eq(recordings.id, song)))[0]!.hint).toBe(single)
    expect(await db.select({ entityId: externalIds.entityId }).from(externalIds).where(eq(externalIds.externalId, '701157501'))).toEqual([{ entityId: single }])
    expect(await db.select({ albumId: mediaFiles.albumId }).from(mediaFiles)).toEqual([{ albumId: owned }])

    // Idempotent.
    expect(await reconcileArtistAlbums(tate.id)).toEqual([])
  })

  it('repairs every artist with a loose row, and only those', async () => {
    const grimes = await createArtist({ name: 'Grimes', mbid: '7e5a2a59-6d9f-4a17-b7c2-e1eedb7bd222' })
    const halfaxa = await album(grimes, 'Halfaxa', { mbid: 'a5c4a9f0-0000-4000-8000-000000000001', year: 2010, detailLevel: 1 })
    const stub = await album(grimes, 'Halfaxa', { type: 'album', typeGuessed: true })
    const before = await reconcileAllArtists()
    expect(before).toBeGreaterThanOrEqual(1)
    expect((await db.select({ into: albums.mergedIntoId }).from(albums).where(eq(albums.id, stub)))[0]!.into).toBe(halfaxa)
    expect(await reconcileAllArtists()).toBe(0)
    const [left] = await db.execute<{ count: number }>(sql`
      select count(*)::int as count from albums where primary_artist_id = ${grimes.id} and merged_into_id is null`)
    expect(left!.count).toBe(1)
  })

  it('merges exact recording matches and attaches superset editions in Postgres without external calls', async () => {
    const artist = await createArtist({ name: 'Pegboard Nerds', mbid: newId() })
    const mbEp = await createAlbum({
      artist, title: 'Shadowlands', type: 'ep', year: 2021, mbid: newId(),
      tracks: [{ title: 'Shadowlands' }, { title: 'Thunder' }, { title: 'Voids' }, { title: 'Insignificant' }],
    })
    const dzCopy = await album(artist, 'Shadowlands: Outlaw Ocean', { type: 'ep', year: 2021, detailLevel: 1 })
    const copyRel = newId()
    await db.insert(releases).values({ id: copyRel, albumId: dzCopy, title: 'Shadowlands: Outlaw Ocean', trackCount: 4, discCount: 1, detailLevel: 1 })
    await db.update(albums).set({ canonicalReleaseId: copyRel }).where(eq(albums.id, dzCopy))
    for (const [index, track] of mbEp.tracks.entries()) {
      await db.insert(releaseTracks).values({ id: newId(), releaseId: copyRel, recordingId: track.recordingId, disc: 1, position: index + 1, title: track.title, artistCredit: artist.name })
    }

    expect(await reconcileAlbumByRecordings(dzCopy)).toEqual({ albumId: mbEp.albumId, merged: true, attachedEdition: false })
    expect((await db.select({ into: albums.mergedIntoId }).from(albums).where(eq(albums.id, dzCopy)))[0]!.into).toBe(mbEp.albumId)

    // Superset deluxe edition sharing all tracks of an MB album plus a bonus track attaches `edition_of_id`.
    const bonus = await recording(artist, 'Bonus Track')
    const deluxe = await album(artist, 'Shadowlands Deluxe: Extra', { type: 'ep', year: 2022, detailLevel: 1 })
    const deluxeRel = newId()
    await db.insert(releases).values({ id: deluxeRel, albumId: deluxe, title: 'Shadowlands Deluxe: Extra', trackCount: 5, discCount: 1, detailLevel: 1 })
    await db.update(albums).set({ canonicalReleaseId: deluxeRel }).where(eq(albums.id, deluxe))
    for (const [index, track] of mbEp.tracks.entries()) {
      await db.insert(releaseTracks).values({ id: newId(), releaseId: deluxeRel, recordingId: track.recordingId, disc: 1, position: index + 1, title: track.title, artistCredit: artist.name })
    }
    await db.insert(releaseTracks).values({ id: newId(), releaseId: deluxeRel, recordingId: bonus, disc: 1, position: 5, title: 'Bonus Track', artistCredit: artist.name })

    expect(await reconcileArtistAlbums(artist.id)).toEqual([])
    const [attached] = await db.select({ editionOfId: albums.editionOfId, mergedIntoId: albums.mergedIntoId }).from(albums).where(eq(albums.id, deluxe))
    expect(attached).toEqual({ editionOfId: mbEp.albumId, mergedIntoId: null })
  })
})

describe('queueSuspectedBridges', () => {
  useTestDatabase()
  beforeAll(async () => { await startJobs({ work: false }) })
  afterAll(stopJobs)

  it('queues enrichment.album jobs for suspected overlapping Deezer stubs only', async () => {
    const artist = await createArtist({ name: 'SZA', mbid: newId() })
    await createAlbum({ artist, title: 'SOS', type: 'album', year: 2022, mbid: newId() })
    const lana = await createAlbum({ artist, title: 'SOS Deluxe: LANA', type: 'album', year: 2024 })
    const unrelated = await createAlbum({ artist, title: 'Ctrl', type: 'album', year: 2017 })
    await db.insert(externalIds).values([
      { provider: 'deezer', entityType: 'album', externalId: '686640951', entityId: lana.albumId },
      { provider: 'deezer', entityType: 'album', externalId: '42913221', entityId: unrelated.albumId },
    ])

    expect(await queueSuspectedBridges(artist.id)).toBe(1)
    const queued = await db.execute<{ albumId: string }>(sql`select data->>'albumId' as "albumId" from pgboss.job where name = 'enrichment.album'`)
    expect(queued).toEqual([{ albumId: lana.albumId }])
  })
})

describe('foldTagBuiltArtists', () => {
  useTestDatabase()

  it('folds artists built from delivery tags that only merged rows credit, and leaves real ones', async () => {
    const mira = await createArtist({ name: 'Mira Vale' })
    const harbor = await createAlbum({ artist: mira, title: 'Glass Harbor', tracks: [{ title: 'Low Tide' }] })
    // What ingest built from two deliveries' tags, then placement merged into the catalog rows.
    const copy = await createArtist({ name: 'Mira Vale' })
    const built = await createAlbum({ artist: copy, title: 'Glass Harbor', tracks: [{ title: 'Low Tide' }] })
    const joined = await createArtist({ name: 'Grimes, VADAKIN' })
    const joinedAlbum = await createAlbum({ artist: joined, title: 'ACCELERANDO', tracks: [{ title: 'ACCELERANDO' }] })
    const grimes = await createArtist({ name: 'Grimes' })
    const accelerando = await createAlbum({ artist: grimes, title: 'ACCELERANDO', tracks: [{ title: 'ACCELERANDO' }] })
    const user = await createUser()
    await db.insert(likes).values({ userId: user.id, entityType: 'artist', entityId: copy.id })
    await mergeAlbum(built.albumId, harbor.albumId)
    await mergeRecording(built.tracks[0]!.recordingId, harbor.tracks[0]!.recordingId)
    await mergeAlbum(joinedAlbum.albumId, accelerando.albumId)
    await mergeRecording(joinedAlbum.tracks[0]!.recordingId, accelerando.tracks[0]!.recordingId)
    // A local artist of the user's own files, with no MBID either.
    const local = await createArtist({ name: 'Bedroom Project' })
    await createAlbum({ artist: local, title: 'Demos', owned: true })

    expect(await foldTagBuiltArtists()).toBe(2)
    const row = async (id: string) => (await db.select({ id: artists.id, mergedIntoId: artists.mergedIntoId }).from(artists).where(eq(artists.id, id)))[0]
    expect(await row(copy.id)).toEqual({ id: copy.id, mergedIntoId: mira.id })
    expect(await row(joined.id)).toBeUndefined()
    expect(await row(local.id)).toMatchObject({ mergedIntoId: null })
    // The like moved with the merge.
    expect(await db.select({ entityId: likes.entityId }).from(likes).where(eq(likes.userId, user.id))).toEqual([{ entityId: mira.id }])
    expect(await foldTagBuiltArtists()).toBe(0)
  })
})
