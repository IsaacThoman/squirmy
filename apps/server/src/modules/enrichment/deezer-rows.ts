/**
 * A Deezer-only row Deezer typed an album that Deezer now says is a soundtrack (its genre or
 * title, `deezer.deezerSoundtrack`). Only Deezer's own album type gives way: a row with a
 * MusicBrainz id keeps MusicBrainz's type.
 */
const becomesSoundtrack = (type: string) => sql`(${albums.mbid} is null and ${albums.type} = 'album' and ${type} = 'soundtrack')`

/** The type a row takes from Deezer: Deezer's for a guessed one, and soundtrack for an album Deezer now says is one. */
const retyped = (guessed: SQL, type: string) => sql`case when ${guessed} then ${type} when ${becomesSoundtrack(type)} then ${type} else ${albums.type} end`

/**
 * Catalog rows built from Deezer for music MusicBrainz does not know (yet), and the
 * Deezer ids of rows it does. Provider-only rows have no MBID; each carries its Deezer id
 * in `external_ids`, so a later bridge or a search result finds the same row.
 */
import { and, asc, eq, isNull, not, notInArray, sql, type SQL } from 'drizzle-orm'
import { db, type Transaction } from '../../database/client.js'
import { albumArtists, albums, artists, externalIds, recordingArtists, recordings, releases, releaseTracks } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { remoteImage } from '../artwork/index.js'
import { canonicalRelease } from '../catalog/availability.js'
import { placeholderArtist, uuidArray } from '../catalog/sql.js'
import { lockUpserts } from '../matching/apply.js'
import { editionFreeKey, guessAlbumType, labelFreeKey, releaseKey, textArray } from '../search/keys.js'
import { resolveMerged } from '../matching/merge.js'
import { deezer } from '../metadata/index.js'
import type { DeezerAlbum, DeezerArtist, DeezerTrack } from '../metadata/deezer.js'
import { fitStrayRecordings } from './fit.js'
import { linkExternalId } from './rows.js'
import { identifyTrack, type TrackRef } from './track-identity.js'

type DeezerArtistRef = { id: number; name: string }

async function linked(tx: Transaction, type: 'artist' | 'album' | 'recording', id: number): Promise<string | null> {
  const [row] = await tx.select({ id: externalIds.entityId }).from(externalIds)
    .where(and(eq(externalIds.provider, 'deezer'), eq(externalIds.entityType, type), eq(externalIds.externalId, String(id))))
  if (!row) return null
  const table = type === 'artist' ? artists : type === 'album' ? albums : recordings
  return resolveMerged(tx, table, row.id)
}

/**
 * The artist row for a Deezer artist: the one carrying its id, else the only artist of that
 * name when it has no Deezer id yet (as search decides, materialize.ts), else a new stub. A
 * featured artist on a top track used to become a second row beside the MusicBrainz row
 * the discography had just credited.
 */
async function deezerArtistRow(tx: Transaction, artist: DeezerArtistRef): Promise<string> {
  const existing = await linked(tx, 'artist', artist.id)
  if (existing) return existing
  const named = await tx.execute<{ id: string; hasDeezerId: boolean }>(sql`
    select a.id, exists (select 1 from external_ids e where e.provider = 'deezer' and e.entity_type = 'artist' and e.entity_id = a.id) as "hasDeezerId"
    from artists a where a.name_key = ${matchKey(artist.name)} and a.merged_into_id is null
    limit 2`)
  if (named.length === 1 && !named[0]!.hasDeezerId) {
    await tx.insert(externalIds).values({ provider: 'deezer', entityType: 'artist', externalId: String(artist.id), entityId: named[0]!.id }).onConflictDoNothing()
    return named[0]!.id
  }
  const id = newId()
  await tx.insert(artists).values({ id, name: artist.name, sortName: artist.name, nameKey: matchKey(artist.name), detailLevel: 0 })
  await tx.insert(externalIds).values({ provider: 'deezer', entityType: 'artist', externalId: String(artist.id), entityId: id })
  return id
}

/**
 * The artist rows for Deezer artists, made as search makes them when missing (the row
 * carrying the id, else the only one of the name, else a stub with the picture), keyed by
 * Deezer id. For suggestions the catalog does not have yet, such as similar artists: a
 * rail of only the artists someone happened to search was empty for Drake.
 */
export async function deezerArtistRows(found: readonly DeezerArtist[]): Promise<Map<number, string>> {
  if (found.length === 0) return new Map()
  // Registered before the transaction, like search does: no network while holding the lock.
  const pictures = new Map<number, string>()
  for (const artist of found) if (artist.imageUrl) pictures.set(artist.id, (await remoteImage(artist.imageUrl, { kind: 'artist' })).id)
  return db.transaction(async (tx) => {
    await lockUpserts(tx)
    const rows = new Map<number, string>()
    for (const artist of found) {
      const id = await deezerArtistRow(tx, artist)
      const picture = pictures.get(artist.id)
      // Not on a placeholder: Deezer's Various Artists picture is a stock photo.
      if (picture) await tx.update(artists).set({ imageAssetId: picture }).where(and(eq(artists.id, id), isNull(artists.imageAssetId), not(placeholderArtist('artists'))))
      rows.set(artist.id, id)
    }
    return rows
  })
}

/**
 * The recording row for a Deezer track: the one carrying its id, else the one recording
 * with its ISRC (the same sound on another edition, or MusicBrainz's row), else a new
 * provider-only row with its credits. A deluxe edition's track list then shares the
 * standard songs' rows instead of listing each song twice. A known row learns Deezer's
 * explicit flag when it has none.
 */
async function deezerRecordingRow(tx: Transaction, track: DeezerTrack, artistRow: (artist: DeezerArtistRef) => Promise<string>): Promise<string> {
  const isrc = track.isrc?.toUpperCase()
  let existing = await linked(tx, 'recording', track.id)
  if (!existing && isrc) {
    const same = await tx.execute<{ id: string }>(sql`
      select r.id from recordings r where r.isrcs @> array[${isrc}]::text[] and r.merged_into_id is null
      order by exists (select 1 from media_files f where f.recording_id = r.id and (f.missing_since is null or f.remote)) desc, r.mbid is not null desc, r.id
      limit 2`)
    // Two rows with one ISRC are already a muddle (a re-release counted as a new
    // recording); a third would not help, but neither would guessing between them.
    if (same.length === 1) {
      existing = same[0]!.id
      await tx.insert(externalIds).values({ provider: 'deezer', entityType: 'recording', externalId: String(track.id), entityId: existing }).onConflictDoNothing()
    }
  }
  if (existing) {
    await tx.update(recordings).set({ explicit: track.explicit }).where(and(eq(recordings.id, existing), isNull(recordings.explicit)))
    return existing
  }
  const credited = track.artists.length > 0 ? track.artists : [track.artist]
  const artistCredit = credited.map((artist) => artist.name).join(', ')
  const id = newId()
  await tx.insert(recordings).values({
    id,
    title: track.title,
    artistCredit,
    primaryArtistId: await artistRow(track.artist),
    durationMs: track.durationMs || null,
    isrcs: track.isrc ? [track.isrc.toUpperCase()] : [],
    titleKey: matchKey(track.title),
    matchKey: creditKey(artistCredit, track.title),
    explicit: track.explicit,
  })
  for (const [position, artist] of credited.entries()) {
    await tx.insert(recordingArtists).values({
      recordingId: id, position, artistId: await artistRow(artist), creditedName: artist.name, joinPhrase: position < credited.length - 1 ? ', ' : '',
    })
  }
  await tx.insert(externalIds).values({ provider: 'deezer', entityType: 'recording', externalId: String(track.id), entityId: id })
  return id
}

/**
 * Gives an album without a MusicBrainz match a track list from Deezer: one provider-only
 * release (reused on later runs) with a provider-only recording per track, carrying
 * Deezer's ISRCs. It becomes the canonical release unless the album has another one, and
 * the album's other rows of the same songs are folded into one (`fit.ts`).
 * The album stays at `detail_level` 1, so a later run tries the MusicBrainz bridge again.
 */
export async function buildFromDeezer(albumId: string, album: DeezerAlbum, { markFetched = true }: { markFetched?: boolean } = {}): Promise<void> {
  await db.transaction(async (tx) => {
    await lockUpserts(tx)
    const [row] = await tx.select({ primaryArtistId: albums.primaryArtistId, genres: albums.genres, mbid: albums.mbid, title: albums.title })
      .from(albums).where(eq(albums.id, albumId))
    if (!row) return
    const artistIds = new Map<number, string>()
    if (row.primaryArtistId) artistIds.set(album.artist.id, row.primaryArtistId)
    const artistRow = async (artist: DeezerArtistRef) => {
      let id = artistIds.get(artist.id)
      if (!id) {
        id = await deezerArtistRow(tx, artist)
        artistIds.set(artist.id, id)
      }
      return id
    }

    const now = new Date()
    const values = {
      albumId,
      title: album.title,
      releaseDate: album.releaseDate,
      label: album.label,
      barcode: album.upc,
      format: 'Digital Media',
      trackCount: album.tracks.length,
      discCount: Math.max(1, ...album.tracks.map((track) => track.discNumber ?? 1)),
      detailLevel: 1,
      fetchedAt: now,
      updatedAt: now,
    }
    const [existing] = await tx.select({ id: releases.id }).from(releases)
      .where(and(eq(releases.albumId, albumId), isNull(releases.mbid))).orderBy(asc(releases.createdAt)).limit(1)
    const releaseId = existing?.id ?? newId()
    if (existing) await tx.update(releases).set(values).where(eq(releases.id, releaseId))
    else await tx.insert(releases).values({ id: releaseId, ...values })

    const kept: string[] = []
    for (const [index, track] of album.tracks.entries()) {
      const recordingId = await deezerRecordingRow(tx, track, artistRow)
      const trackValues = { recordingId, title: track.title, artistCredit: track.artists.map((artist) => artist.name).join(', ') || track.artist.name, durationMs: track.durationMs || null }
      const [written] = await tx.insert(releaseTracks)
        .values({ id: newId(), releaseId, disc: track.discNumber ?? 1, position: track.trackNumber ?? index + 1, ...trackValues })
        .onConflictDoUpdate({ target: [releaseTracks.releaseId, releaseTracks.disc, releaseTracks.position], set: trackValues })
        .returning({ id: releaseTracks.id })
      kept.push(written!.id)
    }
    if (kept.length > 0) await tx.delete(releaseTracks).where(and(eq(releaseTracks.releaseId, releaseId), notInArray(releaseTracks.id, kept)))

    // A collaboration ("Watch the Throne") credits every main artist Deezer lists, not only
    // the one search saw. MusicBrainz's credits stand once the album has its id.
    if (!row.mbid && album.artists.length > 1) {
      const credited = []
      for (const artist of album.artists) credited.push({ artist, id: await artistRow(artist) })
      const artistCredit = album.artists.map((artist) => artist.name).join(', ')
      await tx.delete(albumArtists).where(eq(albumArtists.albumId, albumId))
      await tx.insert(albumArtists).values(credited.map((one, position) => ({
        albumId, position, artistId: one.id, creditedName: one.artist.name, joinPhrase: position < credited.length - 1 ? ', ' : '',
      })))
      await tx.update(albums).set({ artistCredit, matchKey: creditKey(artistCredit, row.title) }).where(eq(albums.id, albumId))
    }

    // A row known only from a track's album reference takes the type and date Deezer states.
    const guessed = sql`(${albums.typeGuessed} and ${albums.mbid} is null)`
    await tx.update(albums).set({
      canonicalReleaseId: sql`coalesce(${albums.canonicalReleaseId}, ${releaseId}::uuid)`,
      type: retyped(guessed, album.type),
      typeGuessed: sql`${albums.typeGuessed} and not ${guessed}`,
      releaseDate: sql`coalesce(${albums.releaseDate}, ${album.releaseDate}::text)`,
      year: sql`coalesce(${albums.year}, ${album.releaseDate ? Number(album.releaseDate.slice(0, 4)) : null}::int)`,
      genres: row.genres.length > 0 ? row.genres : album.genres,
      detailLevel: sql`greatest(${albums.detailLevel}, 1)`,
      ...(markFetched ? { fetchedAt: now } : {}),
      updatedAt: now,
    }).where(eq(albums.id, albumId))
    // A track list built from a delivery's tags may already list these songs under rows of
    // its own (tags without ISRCs): one row per song.
    await fitStrayRecordings(tx, albumId)
  })
}

/**
 * Credits the featured artists of a Deezer-built track list. Deezer's album track list
 * names only each track's main artist ("Hurricane" without The Weeknd and Lil Baby), so
 * each track is looked up on its own. Only recordings without an MBID change: MusicBrainz
 * credits stand. Returns how many recordings gained artists.
 */
export async function creditDeezerTracks(album: DeezerAlbum): Promise<number> {
  let credited = 0
  for (const listed of album.tracks) {
    const recordingId = await db.transaction((tx) => linked(tx, 'recording', listed.id))
    if (!recordingId) continue
    const [row] = await db.execute<{ mbid: string | null; title: string; credits: number }>(sql`
      select r.mbid, r.title, (select count(*)::int from recording_artists ra where ra.recording_id = r.id) as credits
      from recordings r where r.id = ${recordingId}`)
    if (!row || row.mbid) continue
    const track = await deezer.getTrack(listed.id)
    if (!track || track.artists.length <= row.credits) continue
    await db.transaction(async (tx) => {
      await lockUpserts(tx)
      const ids: string[] = []
      for (const artist of track.artists) ids.push(await deezerArtistRow(tx, artist))
      const artistCredit = track.artists.map((artist) => artist.name).join(', ')
      await tx.delete(recordingArtists).where(eq(recordingArtists.recordingId, recordingId))
      await tx.insert(recordingArtists).values(track.artists.map((artist, position) => ({
        recordingId, position, artistId: ids[position]!, creditedName: artist.name, joinPhrase: position < track.artists.length - 1 ? ', ' : '',
      })))
      await tx.update(recordings).set({ artistCredit, matchKey: creditKey(artistCredit, row.title), updatedAt: new Date() }).where(eq(recordings.id, recordingId))
      await tx.update(releaseTracks).set({ artistCredit }).where(and(eq(releaseTracks.recordingId, recordingId), eq(releaseTracks.title, row.title)))
    })
    credited++
  }
  return credited
}

/**
 * Records the Deezer ids of an album and of the recordings on its canonical release, and
 * what Deezer's track list says about each recording it matches (`track-identity.ts`: by
 * ISRC, else by title, else by place and length):
 *
 * - the Deezer track id;
 * - Deezer's ISRC, when the recording carries other codes and the track is not a clean
 *   edit (Deezer says it is not, or the album is the explicit version). It is the store's
 *   code for the song as this album has it, so a delivered file carrying it is the track
 *   that was asked for, and the song's single, which carries the same code, is the same
 *   row (the canonical release may be a pressing with codes of its own, or the label's);
 * - Deezer's explicit flag, on recordings that have none, when matched by ISRC or the album
 *   is Deezer's explicit version: a clean edit at that place is another recording.
 *
 * A search stub that already carries one of those ids is merged into the catalog row, and
 * once an ISRC was learned the rows that stood in for the tracks are folded in (`fit.ts`).
 * Returns how many rows that merged.
 */
export async function linkDeezerAlbum(albumId: string, album: DeezerAlbum): Promise<number> {
  await linkExternalId('deezer', 'album', String(album.id), albumId)
  const tracks = await db.execute<TrackRef>(sql`
    select r.id, r.title, r.duration_ms as "durationMs", r.isrcs, rt.disc, rt.position
    from albums a join release_tracks rt on rt.release_id = ${canonicalRelease('a')} join recordings r on r.id = rt.recording_id
    where a.id = ${albumId}`)
  const incoming: TrackRef[] = album.tracks.map((track, index) => ({
    id: `deezer:${track.id}`,
    title: track.title,
    isrcs: track.isrc ? [track.isrc.toUpperCase()] : [],
    durationMs: track.durationMs || null,
    disc: track.discNumber ?? 1,
    position: track.trackNumber ?? index + 1,
  }))
  const titles = new Set(incoming.map((track) => editionFreeKey(track.title)))
  let learned = false
  for (const [index, track] of album.tracks.entries()) {
    const ref = incoming[index]!
    const match = identifyTrack(ref, tracks, { isrcAlone: true, titles })
    if (!match) continue
    const byIsrc = ref.isrcs.some((isrc) => match.isrcs.some((known) => known.toUpperCase() === isrc))
    await linkExternalId('deezer', 'recording', String(track.id), match.id)
    if (byIsrc || album.explicit) {
      await db.update(recordings).set({ explicit: track.explicit }).where(and(eq(recordings.id, match.id), isNull(recordings.explicit)))
    }
    // Only against codes of its own: a recording MusicBrainz knows no code for is found by
    // place and title as it always was.
    if (!byIsrc && ref.isrcs.length > 0 && match.isrcs.length > 0 && (album.explicit || track.edited === false)) {
      const added = await db.execute<{ id: string }>(sql`
        update recordings set isrcs = isrcs || ${textArray(ref.isrcs)}, updated_at = now()
        where id = ${match.id} and not (isrcs @> ${textArray(ref.isrcs)}) returning id`)
      if (added.length > 0) learned = true
    }
  }
  if (!learned) return 0
  return db.transaction(async (tx) => {
    await lockUpserts(tx)
    return fitStrayRecordings(tx, albumId)
  })
}

/**
 * Album stubs for a Deezer artist's albums, EPs and singles that no row carries yet, each
 * with its cover as a lazy remote image, and the release date (and stated type, for a row
 * that only guessed one) of rows that carry one but lack it: search names neither, so a
 * page built from search stubs was yearless and alphabetical. The quick first answer of
 * an artist page (`hydrateArtist`), and the whole discography of an artist MusicBrainz
 * cannot name. At most `max` albums, newest first as Deezer lists them. Returns the ids
 * of the rows it created and how many albums Deezer listed (none when it is off).
 */
export async function deezerDiscography(artistId: string, deezerArtistId: string, { max }: { max?: number } = {}): Promise<{ created: string[]; listed: number }> {
  const [artist] = await db.select({ name: artists.name }).from(artists).where(eq(artists.id, artistId))
  if (!artist) return { created: [], listed: 0 }
  const created: string[] = []
  const listed = await deezer.getArtistAlbums(Number(deezerArtistId), { max })
  for (const album of listed) {
    const artwork = album.coverUrl ? await remoteImage(album.coverUrl, { kind: 'cover' }) : null
    const year = album.releaseDate ? Number(album.releaseDate.slice(0, 4)) : null
    await db.transaction(async (tx) => {
      await lockUpserts(tx)
      const existing = await linked(tx, 'album', album.id)
      if (existing) {
        const guessed = sql`(${albums.typeGuessed} and ${albums.mbid} is null)`
        await tx.update(albums).set({
          releaseDate: sql`coalesce(${albums.releaseDate}, ${album.releaseDate}::text)`,
          year: sql`coalesce(${albums.year}, ${year}::int)`,
          type: retyped(guessed, album.type),
          typeGuessed: sql`${albums.typeGuessed} and not ${guessed}`,
          artworkAssetId: sql`coalesce(${albums.artworkAssetId}, ${artwork?.id ?? null}::uuid)`,
          updatedAt: new Date(),
        }).where(and(eq(albums.id, existing), sql`(${albums.releaseDate} is null or ${guessed} or ${albums.artworkAssetId} is null or ${becomesSoundtrack(album.type)})`))
        return
      }
      const credit = album.artist.name || artist.name
      const id = newId()
      await tx.insert(albums).values({
        id,
        title: album.title,
        artistCredit: credit,
        primaryArtistId: artistId,
        type: album.type,
        releaseDate: album.releaseDate,
        year,
        titleKey: matchKey(album.title),
        matchKey: creditKey(credit, album.title),
        artworkAssetId: artwork?.id ?? null,
        detailLevel: 0,
      })
      await tx.insert(albumArtists).values({ albumId: id, position: 0, artistId, creditedName: credit })
      await tx.insert(externalIds).values({ provider: 'deezer', entityType: 'album', externalId: String(album.id), entityId: id })
      created.push(id)
    })
  }
  return { created, listed: listed.length }
}

/**
 * Moves a Deezer artist page off an artist it was linked to by name alone, once MusicBrainz
 * lists other Deezer pages for the artist: it is a namesake's (search links a page to the
 * only artist of its name). Its page id goes to a stub of its own, with the album stubs
 * `created` from it, which are its albums and not this artist's.
 */
export async function detachDeezerArtist(artistId: string, deezerArtistId: string, created: readonly string[]): Promise<void> {
  const page = await deezer.getArtist(Number(deezerArtistId))
  await db.transaction(async (tx) => {
    await lockUpserts(tx)
    const [artist] = await tx.select({ name: artists.name }).from(artists).where(eq(artists.id, artistId))
    const name = page?.name || artist?.name
    if (!name) return
    const id = newId()
    await tx.insert(artists).values({ id, name, sortName: name, nameKey: matchKey(name), detailLevel: 0 })
    await tx.update(externalIds).set({ entityId: id })
      .where(and(eq(externalIds.provider, 'deezer'), eq(externalIds.entityType, 'artist'), eq(externalIds.externalId, deezerArtistId), eq(externalIds.entityId, artistId)))
    if (created.length === 0) return
    await tx.execute(sql`update albums set primary_artist_id = ${id} where primary_artist_id = ${artistId} and id = any(${uuidArray(created)})`)
    await tx.execute(sql`update album_artists set artist_id = ${id} where artist_id = ${artistId} and album_id = any(${uuidArray(created)})`)
  })
  if (page?.imageUrl) {
    const asset = await remoteImage(page.imageUrl, { kind: 'artist' })
    await db.execute(sql`
      update artists a set image_asset_id = ${asset.id} from external_ids e
      where e.provider = 'deezer' and e.entity_type = 'artist' and e.external_id = ${deezerArtistId} and a.id = e.entity_id and a.image_asset_id is null
        and not ${placeholderArtist('a')}`)
  }
}

/**
 * The album row for the album a Deezer track names (no type, no date): the row carrying its
 * Deezer id, else the album artist's row of the same release (`releaseKey`), owned and
 * MusicBrainz-backed first, else a stub with the track's cover and a guessed type. Without
 * it a popular track that MusicBrainz has no release for showed no artwork.
 */
async function deezerTrackAlbumRow(tx: Transaction, albumArtistId: string, credit: string, track: DeezerTrack, coverId: string | null): Promise<string | null> {
  const album = track.album
  if (!album) return null
  const existing = await linked(tx, 'album', album.id)
  if (existing) return existing
  const key = releaseKey(album.title)
  const type = guessAlbumType(album.title, [track.title])
  const owned = sql`exists (select 1 from media_files f where f.album_id = a.id and (f.missing_since is null or f.remote))`
  const rows = await tx.execute<{ id: string; title: string; type: string; owned: boolean }>(sql`
    select a.id, a.title, a.type, ${owned} as owned from albums a
    where a.primary_artist_id = ${albumArtistId} and a.merged_into_id is null
    order by ${owned} desc, a.mbid is not null desc, (a.type = ${type}) desc, a.detail_level desc, a.id`)
  const same = rows.find((row) => releaseKey(row.title) === key)
  const id = same?.id ?? newId()
  if (!same) {
    await tx.insert(albums).values({
      id,
      title: album.title,
      artistCredit: credit,
      primaryArtistId: albumArtistId,
      type,
      typeGuessed: true,
      titleKey: matchKey(album.title),
      matchKey: creditKey(credit, album.title),
      artworkAssetId: coverId,
      detailLevel: 0,
    })
    await tx.insert(albumArtists).values({ albumId: id, position: 0, artistId: albumArtistId, creditedName: credit })
  } else if (coverId && !(same.owned && labelFreeKey(same.title) !== labelFreeKey(album.title))) {
    // Not the cover of another edition on an album with files ("Nevermind" with the deluxe's).
    await tx.update(albums).set({ artworkAssetId: coverId }).where(and(eq(albums.id, id), isNull(albums.artworkAssetId)))
  }
  await tx.insert(externalIds).values({ provider: 'deezer', entityType: 'album', externalId: String(album.id), entityId: id }).onConflictDoNothing()
  return id
}

/**
 * Finds or creates the row for one of an artist's popular Deezer tracks, with the album
 * Deezer names for it as its album hint (when it is on no release yet), so it has artwork.
 * `deezerArtistId` is the page artist's Deezer id: a top track may be another artist's with
 * this one featured, and only this artist's own credit is `artistId`.
 */
export async function deezerTopTrackRow(artistId: string, deezerArtistId: string, track: DeezerTrack): Promise<string> {
  // Registered before the transaction, like search does: no network while holding the lock.
  const cover = track.album?.coverUrl ? await remoteImage(track.album.coverUrl, { kind: 'cover' }) : null
  return db.transaction(async (tx) => {
    await lockUpserts(tx)
    const artistRow = async (artist: DeezerArtistRef) => (String(artist.id) === deezerArtistId ? artistId : deezerArtistRow(tx, artist))
    const recordingId = await topTrackRecording(tx, artistId, track, artistRow)
    const albumId = await deezerTrackAlbumRow(tx, await artistRow(track.artist), track.artist.name, track, cover?.id ?? null)
    if (albumId) {
      await tx.execute(sql`
        update recordings r set album_hint_id = ${albumId}
        where r.id = ${recordingId} and r.album_hint_id is null
          and not exists (select 1 from release_tracks rt where rt.recording_id = r.id)`)
    }
    return recordingId
  })
}

/**
 * Finds or creates the row for a track of an artist's Deezer radio, which is mostly other
 * artists' tracks: the row of its own artist (as `deezerArtistRow` decides), then the track
 * as one of that artist's popular tracks, so the same Deezer track maps to the same row
 * whichever page or radio wrote it first.
 */
export async function deezerRadioTrackRow(track: DeezerTrack): Promise<string> {
  const cover = track.album?.coverUrl ? await remoteImage(track.album.coverUrl, { kind: 'cover' }) : null
  const deezerArtistId = String(track.artist.id)
  return db.transaction(async (tx) => {
    await lockUpserts(tx)
    const artistId = await deezerArtistRow(tx, track.artist)
    const artistRow = async (artist: DeezerArtistRef) => (String(artist.id) === deezerArtistId ? artistId : deezerArtistRow(tx, artist))
    const recordingId = await topTrackRecording(tx, artistId, track, artistRow)
    const albumId = await deezerTrackAlbumRow(tx, artistId, track.artist.name, track, cover?.id ?? null)
    if (albumId) {
      await tx.execute(sql`
        update recordings r set album_hint_id = ${albumId}
        where r.id = ${recordingId} and r.album_hint_id is null
          and not exists (select 1 from release_tracks rt where rt.recording_id = r.id)`)
    }
    return recordingId
  })
}

/**
 * Puts right the credits of a recording made from a Deezer track (no MBID) where a credit
 * names one artist and points at another: rows written before featured-on top tracks were
 * credited to their own main artist kept the page artist on every credit (live: "Yeat" on
 * Face The Flamë linked to Grimes's page). A credit whose artist's name matches stays.
 */
async function repairDeezerCredits(tx: Transaction, recordingId: string, track: DeezerTrack, artistRow: (artist: DeezerArtistRef) => Promise<string>) {
  const [recording] = await tx.select({ mbid: recordings.mbid, primaryArtistId: recordings.primaryArtistId }).from(recordings).where(eq(recordings.id, recordingId))
  if (!recording || recording.mbid) return
  const credited = track.artists.length > 0 ? track.artists : [track.artist]
  const rows = await tx.execute<{ position: number; artistId: string; nameKey: string }>(sql`
    select ra.position, ra.artist_id as "artistId", a.name_key as "nameKey"
    from recording_artists ra join artists a on a.id = ra.artist_id where ra.recording_id = ${recordingId}`)
  for (const row of rows) {
    const artist = credited[row.position]
    if (!artist || row.nameKey === matchKey(artist.name)) continue
    const right = await artistRow(artist)
    if (right === row.artistId) continue
    await tx.update(recordingArtists).set({ artistId: right })
      .where(and(eq(recordingArtists.recordingId, recordingId), eq(recordingArtists.position, row.position)))
    if (row.position === 0 && recording.primaryArtistId === row.artistId) {
      await tx.update(recordings).set({ primaryArtistId: right }).where(eq(recordings.id, recordingId))
    }
  }
}

async function topTrackRecording(tx: Transaction, artistId: string, track: DeezerTrack, artistRow: (artist: DeezerArtistRef) => Promise<string>): Promise<string> {
  const existing = await linked(tx, 'recording', track.id)
  if (existing) {
    await repairDeezerCredits(tx, existing, track, artistRow)
    return existing
  }
  const isrc = track.isrc?.toUpperCase()
  // A catalog recording with the ISRC, else one of the artist's with the same credit and
  // title: owned first, then MusicBrainz-backed, so the copy the page shows gets ranked.
  const hasIsrc = isrc ? sql`r.isrcs @> array[${isrc}]::text[]` : null
  const [known] = await tx.execute<{ id: string }>(sql`
    select r.id from recordings r
    where r.merged_into_id is null
      and (${hasIsrc ?? sql`false`} or (r.primary_artist_id = ${artistId} and r.match_key = ${creditKey(track.artist.name, track.title)}))
    order by ${hasIsrc ? sql`${hasIsrc} desc,` : sql``}
      exists (select 1 from media_files f where f.recording_id = r.id and (f.missing_since is null or f.remote)) desc,
      r.mbid is not null desc, r.id
    limit 1`)
  if (known) {
    await tx.insert(externalIds).values({ provider: 'deezer', entityType: 'recording', externalId: String(track.id), entityId: known.id }).onConflictDoNothing()
    return known.id
  }
  return deezerRecordingRow(tx, track, artistRow)
}
