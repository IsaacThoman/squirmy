/**
 * The release repair: brings rows written by older code in line with what the writers do
 * now. Idempotent, so it runs at worker start and daily.
 *
 * 1. Store editions merged into their release group's row are split off again (`editions.ts`).
 *    Edition rows of one group that are one edition (the same name, track count and ISRCs)
 *    are merged (`mergeDuplicateEditions`). Owned albums shown as a store's larger edition
 *    than their files need become the standard one (`restoreStandardEditions`).
 * 2. Artists bridged by name to the wrong MusicBrainz artist (a Deezer namesake hint it
 *    does not fit, a tribute act) are unlinked to be bridged again (`unlinkContradictedBridges`).
 *    Deezer-only artist rows that are a second Deezer page of another row of their name are
 *    merged into it (`foldArtistCopies`); namesakes stay apart.
 * 3. Every artist's duplicate album rows are merged (`reconcileAllArtists`), and artist rows
 *    built from a delivery's tags that only merged rows still credit are folded into the
 *    catalog artist of their name, or removed (`foldTagBuiltArtists`).
 * 4. Names and titles stored with HTML entities ("Will Taylor &amp; Strings Attached") are
 *    decoded, and their keys recomputed.
 * 5. Albums with a date but no year get the year.
 * 6. Recordings MusicBrainz's track list replaced without Deezer's explicit flag get it,
 *    from the album's Deezer track list, a bounded number of albums per run.
 * 7. Popular tracks stored from Deezer without their album (so without artwork) get it by
 *    running the artist's top tracks again, a bounded number of artists per run.
 * 8. Artists fetched before their popular tracks were stored as a ranked list get one the
 *    same way, so the page lists their hits rather than the tracks played here.
 * 9. Artist pictures chosen before pages were told apart from namesakes, or kept through
 *    a merge, are chosen again from the MusicBrainz profile, a bounded number per run.
 * 9. Albums that list a song twice (the canonical track and a row of another of the album's
 *    track lists) have the two rows merged, and read their Deezer track list again
 *    (`album-tracks.ts`), a bounded number per run.
 * 10. Albums only Deezer knows, typed an album, of artists with soundtracks, are read from
 *    Deezer once: one it files under Films/Games is a soundtrack (`retypeDeezerSoundtracks`),
 *    a bounded number per run. Titles that say so were retyped by migration 0023.
 * 11. Unlocked albums whose stored cover came from a physical pressing on the Cover Art
 *    Archive (often a user photo or scan of a CD jewel case) are replaced in place with a
 *    clean digital release, release-group, or Deezer cover when one exists
 *    (`repairPhysicalCovers`), a bounded number per run.
 */
import { and, eq, isNull, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { albums, assets } from '../../database/schema.js'
import { getServerSettings } from '../../lib/settings.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { canonicalRelease } from '../catalog/availability.js'
import { deezer } from '../metadata/index.js'
import { decodeEntities } from '../metadata/deezer.js'
import { repairAlbumTracks } from './album-tracks.js'
import { refreshTopTracks, repickArtistImage } from './artist.js'
import { foldArtistCopies } from './artist-copies.js'
import { linkDeezerAlbum } from './deezer-rows.js'
import { mergeDuplicateEditions, restoreStandardEditions, splitMergedEditions } from './editions.js'
import { unlinkContradictedBridges } from './namesakes.js'
import { replacePhysicalCover } from './owned.js'
import { foldTagBuiltArtists, queueAllSuspectedBridges, reconcileAllArtists, reconcileArtistAlbums } from './reconcile.js'
import { attempt } from './rows.js'

/** Artists whose top tracks are fetched again per run: one or two Deezer requests each. */
const topTrackBatch = 200
/** Albums whose Deezer track list is read again per run for explicit flags: two Deezer requests each. */
const explicitBatch = 200

/** Artists whose picture is chosen again per run: a MusicBrainz request (a second) and a Deezer one or two each. */
const imageBatch = 100
/** Deezer-only albums read per run to tell a soundtrack by its genre. */
const soundtrackBatch = 100
/** Albums whose stored cover came from a physical CAA release, checked per run. */
const coverRepairBatch = 100

export type RepairReport = {
  editions: number; standardEditions: number; duplicateEditions: number; unlinked: number; artistCopies: number; merged: number; bridgedStubs: number; tagArtists: number; decoded: number; years: number; explicitAlbums: number
  topTrackArtists: number; rankedArtists: number; imageArtists: number
  /** Deezer-only albums read for their genre, and those that turned out to be soundtracks. */
  soundtrackChecks: number; soundtracks: number
  /** Albums that listed a song twice, and the rows merged on them. */
  twinAlbums: number; twinsMerged: number
  /** Albums with a stored cover from a physical CAA release checked, and how many got a cleaner cover. */
  coverChecks: number; coversReplaced: number
}

export async function repairReleases(): Promise<RepairReport> {
  const settings = await getServerSettings()
  const deezerEnabled = settings.deezerEnabled
  const editions = deezerEnabled ? await splitMergedEditions() : 0
  const standardEditions = settings.musicBrainzEnabled && deezerEnabled ? await restoreStandardEditions() : 0
  const duplicateEditions = await mergeDuplicateEditions()
  // Wrong bridges first, so the second-page merges below do not build on them.
  const unlinked = settings.musicBrainzEnabled && deezerEnabled ? await unlinkContradictedBridges() : 0
  // Second Deezer pages first: the albums they bring then fold into the artist's below.
  const artistCopies = await foldArtistCopies()
  const merged = await reconcileAllArtists()
  const bridgedStubs = settings.musicBrainzEnabled && deezerEnabled ? await queueAllSuspectedBridges() : 0
  const tagArtists = await foldTagBuiltArtists()
  const decoded = await decodeStoredEntities()
  const years = await backfillYears()
  const twins = await repairAlbumTracks({ deezerEnabled })
  const twinCounts = { twinAlbums: twins.albums, twinsMerged: twins.merged }
  const imageArtists = settings.musicBrainzEnabled ? await repairImages() : 0
  const coverCounts = await repairPhysicalCovers()
  if (!deezerEnabled) return { editions, standardEditions, duplicateEditions, unlinked, artistCopies, merged, bridgedStubs, tagArtists, decoded, years, explicitAlbums: 0, topTrackArtists: 0, rankedArtists: 0, imageArtists, soundtrackChecks: 0, soundtracks: 0, ...twinCounts, ...coverCounts }
  const explicitAlbums = await backfillExplicit()
  const soundtrackCounts = await retypeDeezerSoundtracks()
  // Popular Deezer tracks on no release and without an album: the artist page showed them with no artwork.
  const artists = await db.execute<{ id: string }>(sql`
    select r.primary_artist_id as id from recordings r
    where r.popularity is not null and r.merged_into_id is null and r.album_hint_id is null and r.primary_artist_id is not null
      and not exists (select 1 from release_tracks rt where rt.recording_id = r.id)
      and exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'recording' and e.entity_id = r.id)
      and exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'artist' and e.entity_id = r.primary_artist_id)
    group by r.primary_artist_id
    -- A daily order keeps artists whose refresh does not help from holding the batch.
    order by md5(r.primary_artist_id::text || current_date::text) limit ${topTrackBatch}`)
  for (const artist of artists) {
    if (await refreshTopTracks(artist.id)) await reconcileArtistAlbums(artist.id)
  }
  // Fetched artists with a Deezer page and no ranked list yet.
  const unranked = await db.execute<{ id: string }>(sql`
    select a.id from artists a
    where a.merged_into_id is null and a.detail_level >= 1
      and not exists (select 1 from artist_top_tracks t where t.artist_id = a.id)
      and exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'artist' and e.entity_id = a.id)
    order by md5(a.id::text || current_date::text) limit ${topTrackBatch}`)
  for (const artist of unranked) await refreshTopTracks(artist.id)
  return { editions, standardEditions, duplicateEditions, unlinked, artistCopies, merged, bridgedStubs, tagArtists, decoded, years, explicitAlbums, topTrackArtists: artists.length, rankedArtists: unranked.length, imageArtists, ...soundtrackCounts, ...twinCounts, ...coverCounts }
}

/**
 * Step 10: Deezer has no soundtrack type, and its list of an artist's albums gave only a
 * genre id, which older code did not read: a film composer's Deezer-only albums (Gladiator's
 * 20th anniversary edition, The Dark Knight's) sat under Albums. Reads each such album once,
 * stores Deezer's genres (so it is not read again), and types it a soundtrack when Deezer files
 * it as one (`deezer.deezerSoundtrack`). Only rows without a MusicBrainz id, whose type is
 * Deezer's own, and only of artists that lead a soundtrack, so the reads stay few.
 */
export async function retypeDeezerSoundtracks(): Promise<{ soundtrackChecks: number; soundtracks: number }> {
  const rows = await db.execute<{ albumId: string; deezerId: string }>(sql`
    select a.id as "albumId", (select min(e.external_id) from external_ids e
      where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id) as "deezerId"
    from albums a
    where a.merged_into_id is null and a.mbid is null and a.type = 'album' and cardinality(a.genres) = 0
      and exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id)
      and exists (select 1 from albums s where s.primary_artist_id = a.primary_artist_id and s.merged_into_id is null and s.type = 'soundtrack')
    order by md5(a.id::text || current_date::text) limit ${soundtrackBatch}`)
  let soundtracks = 0
  for (const row of rows) {
    await attempt('soundtrack type', async () => {
      const album = await deezer.getAlbum(Number(row.deezerId))
      if (!album) return
      const soundtrack = album.type === 'soundtrack'
      if (soundtrack) soundtracks += 1
      // Its genres mark it read (an album Deezer files under no genre is read again later).
      await db.update(albums).set({ genres: album.genres, updatedAt: new Date() })
        .where(and(eq(albums.id, row.albumId), sql`cardinality(${albums.genres}) = 0`))
      if (soundtrack) {
        await db.update(albums).set({ type: 'soundtrack', updatedAt: new Date() })
          .where(and(eq(albums.id, row.albumId), isNull(albums.mbid), eq(albums.type, 'album')))
      }
    })
  }
  return { soundtrackChecks: rows.length, soundtracks }
}

const encoded = `'&(#x?[0-9a-f]+|amp|quot|lt|gt|apos|nbsp);'`

/** Decodes HTML entities Deezer's text came with, recomputing the keys built from it. Returns how many rows changed. */
export async function decodeStoredEntities(): Promise<number> {
  let changed = 0
  const like = sql.raw(encoded)
  const artistRows = await db.execute<{ id: string; name: string; sortName: string }>(sql`
    select id, name, sort_name as "sortName" from artists where name ~* ${like} or sort_name ~* ${like}`)
  for (const row of artistRows) {
    const name = decodeEntities(row.name)
    await db.execute(sql`update artists set name = ${name}, sort_name = ${decodeEntities(row.sortName)}, name_key = ${matchKey(name)}, updated_at = now() where id = ${row.id}`)
    changed++
  }
  for (const table of ['albums', 'recordings'] as const) {
    const rows = await db.execute<{ id: string; title: string; artistCredit: string }>(sql`
      select id, title, artist_credit as "artistCredit" from ${sql.identifier(table)} where title ~* ${like} or artist_credit ~* ${like}`)
    for (const row of rows) {
      const title = decodeEntities(row.title)
      const artistCredit = decodeEntities(row.artistCredit)
      await db.execute(sql`
        update ${sql.identifier(table)} set title = ${title}, artist_credit = ${artistCredit}, title_key = ${matchKey(title)},
          match_key = ${creditKey(artistCredit, title)}, updated_at = now()
        where id = ${row.id}`)
      changed++
    }
  }
  for (const [table, column] of [['album_artists', 'credited_name'], ['recording_artists', 'credited_name'], ['releases', 'title'], ['release_tracks', 'title'], ['release_tracks', 'artist_credit']] as const) {
    const rows = await db.execute<{ id: string; value: string }>(sql`
      select ctid::text as id, ${sql.identifier(column)} as value from ${sql.identifier(table)} where ${sql.identifier(column)} ~* ${like}`)
    for (const row of rows) {
      await db.execute(sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${decodeEntities(row.value)} where ctid = ${row.id}::tid`)
      changed++
    }
  }
  return changed
}

/** Gives albums with a known date (their own, or their track list's) the year. Returns how many. */
export async function backfillYears(): Promise<number> {
  const rows = await db.execute<{ id: string }>(sql`
    update albums a set year = substring(coalesce(a.release_date, rl.release_date) from 1 for 4)::int,
      release_date = coalesce(a.release_date, rl.release_date), updated_at = now()
    from albums self left join releases rl on rl.id = self.canonical_release_id
    where self.id = a.id and a.year is null and a.merged_into_id is null
      and coalesce(a.release_date, rl.release_date) ~ '^[0-9]{4}'
    returning a.id`)
  return rows.length
}

/**
 * Reads the Deezer track list again for albums whose MusicBrainz track list has recordings
 * with a Deezer id but no explicit flag, and copies the flag (by ISRC, `linkDeezerAlbum`).
 * Returns how many albums were read.
 */
export async function backfillExplicit(): Promise<number> {
  const rows = await db.execute<{ albumId: string; deezerId: string }>(sql`
    select a.id as "albumId", (select min(e.external_id) from external_ids e
      where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id) as "deezerId"
    from albums a join releases rl on rl.id = a.canonical_release_id and rl.mbid is not null
    where a.merged_into_id is null
      and exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id)
      and exists (select 1 from release_tracks rt join recordings r on r.id = rt.recording_id
        where rt.release_id = rl.id and r.explicit is null
          and exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'recording' and e.entity_id = r.id))
    order by md5(a.id::text || current_date::text) limit ${explicitBatch}`)
  for (const row of rows) {
    await attempt('explicit flags', async () => {
      const album = await deezer.getAlbum(Number(row.deezerId))
      if (album) await linkDeezerAlbum(row.albumId, album)
    })
  }
  return rows.length
}

/** Step 9: pictures not chosen from the artist's MusicBrainz profile. */
async function repairImages(): Promise<number> {
  const rows = await db.execute<{ id: string }>(sql`
    select a.id from artists a left join assets s on s.id = a.image_asset_id
    where a.merged_into_id is null and a.mbid is not null and a.detail_level >= 1 and a.image_picked_at is null
      -- A picture from the user's folders stays whatever MusicBrainz says.
      and (a.image_asset_id is null or s.source ~* '^https?://')
    order by md5(a.id::text || current_date::text) limit ${imageBatch}`)
  for (const row of rows) await repickArtistImage(row.id)
  return rows.length
}

/**
 * Step 11: unlocked albums whose stored cover came from a physical pressing on the Cover
 * Art Archive (before `ownedCover` put digital and release-group art ahead of physical
 * releases, or before migration 0054 switched the album's edition to Digital Media).
 * Replaces the cover in place when a clean digital release, release-group, or Deezer
 * cover exists, and stamps `assets.checked_at` when none does so it is left alone for
 * 30 days.
 */
export async function repairPhysicalCovers(): Promise<{ coverChecks: number; coversReplaced: number }> {
  const settings = await getServerSettings()
  if (!settings.coverArtArchiveEnabled && !settings.deezerEnabled) return { coverChecks: 0, coversReplaced: 0 }
  const rows = await db.execute<{
    albumId: string
    assetId: string
    groupMbid: string | null
    releaseMbid: string | null
    releaseFormat: string | null
    deezerId: string | null
  }>(sql`
    select a.id as "albumId", a.artwork_asset_id as "assetId", a.mbid as "groupMbid",
      rl.mbid as "releaseMbid", rl.format as "releaseFormat",
      (select min(e.external_id) from external_ids e
        where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id) as "deezerId"
    from albums a
    join assets s on s.id = a.artwork_asset_id
    left join releases rl on rl.id = ${canonicalRelease('a')}
    where a.merged_into_id is null
      and not a.artwork_locked
      and s.kind = 'cover'
      and s.status = 'ready'
      and (s.checked_at is null or s.checked_at < now() - interval '30 days')
      and exists (
        select 1 from releases src
        where src.album_id = a.id
          and src.mbid is not null
          and (src.format is null or src.format !~* '^([0-9]+×)?digital media$')
          and (lower(s.source) like 'https://coverartarchive.org/release/' || src.mbid::text || '/%'
            or lower(s.source) like 'http://coverartarchive.org/release/' || src.mbid::text || '/%')
      )
      and (a.mbid is not null
        or exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'album' and e.entity_id = a.id))
    order by md5(a.id::text || current_date::text)
    limit ${coverRepairBatch}`)
  let coversReplaced = 0
  for (const row of rows) {
    let replaced = false
    const ok = await attempt('physical cover repair', async () => {
      const dz = row.deezerId && settings.deezerEnabled ? await deezer.getAlbum(Number(row.deezerId)) : null
      replaced = await replacePhysicalCover(row.albumId, row.assetId, {
        releaseMbid: row.releaseMbid,
        releaseFormat: row.releaseFormat,
        groupMbid: row.groupMbid,
        deezerCover: dz?.coverUrl ?? null,
      })
    })
    if (replaced) {
      coversReplaced += 1
    } else if (ok) {
      await db.update(assets).set({ checkedAt: new Date() }).where(eq(assets.id, row.assetId))
    }
  }
  return { coverChecks: rows.length, coversReplaced }
}
