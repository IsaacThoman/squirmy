/**
 * Builds Subsonic songs (`Child` objects) in batches with a fixed number of queries.
 *
 * Subsonic describes files, so each song is shown through one present file of its
 * recording, or where holdings are shown one a provider keeps, chosen as the stream
 * endpoint chooses (`selectFile`) with no codec list: the file in the user's pick for the
 * song, then the one on the requested album, then a present file over a holding, then one
 * in the user's pick for its album, then lossless, higher bitrate and newest. The album,
 * disc and track number are that file's, so a song listed on an album is described as on
 * that album even when the file on disk is on another. Covered recordings can also carry provisional metadata before delivery.
 */
import path from 'node:path'
import type { ProviderOffer } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { albumForTrack, servable } from '../catalog/summaries.js'
import { chooseOffer } from '../acquisition/jobs.js'
import { cachedOffers, FRESH_OFFER_MS } from '../acquisition/resolve.js'
import { activeProviders } from '../acquisition/providers.js'
import { getAcquisitionPolicy } from '../acquisition/policy.js'
import { onDemandRecordings } from '../acquisition/coverage.js'
import { sanitizeComponent, sanitizeExtension } from '../organize/template.js'
import { trackCredits, trackExplicit, trackWorks } from '../catalog/credits.js'
import { blockedRecordingsFor } from '../catalog/blocked.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { isoTime, uuidArray } from '../catalog/sql.js'
import { resolveMerged } from '../catalog/redirects.js'
import { pickedBy } from '../catalog/versions.js'
import { normalizationValues } from '../loudness/normalization.js'
import { sonicPoints } from '../sonic/index.js'
import { mimeFor } from '../streaming/index.js'
import { albumId, artistId, coverArtId, trackId } from './ids.js'
import type { Payload } from './protocol.js'
import { presentFiles, seconds, showsHoldings } from './sql.js'

/** Ranking order used to choose the single preferred file of a recording in Subsonic. */
export function fileOrderForSong(userId: string, recording: SQL, album: SQL, hasPicks = true): SQL {
  const songPick = hasPicks ? sql`${pickedBy(userId, 'recording', 'candidate', recording)} desc, ` : sql``
  const albumPick = hasPicks ? sql`${pickedBy(userId, 'album', 'candidate')} desc, ` : sql``
  return sql`${songPick}(candidate.album_id = ${album}) is true desc,
    ${showsHoldings() ? sql`(candidate.missing_since is null) desc, ` : sql``}${albumPick}candidate.lossless desc, candidate.bitrate desc nulls last,
    candidate.added_at desc, candidate.id`
}

/** The same file supplies metadata, duration and explicit status wherever a Subsonic song appears. */
export function fileForSong(userId: string, recording: SQL, album: SQL, hasPicks = true): SQL {
  return sql`select * from media_files candidate
    where candidate.recording_id = ${recording} and ${presentFiles('candidate')}
    order by ${fileOrderForSong(userId, recording, album, hasPicks)}
    limit 1`
}

export type SongRef = { id: string; albumId?: string | null }
export type ArtistCredit = { id: string; name: string }

type SongRow = {
  requestId: string
  requestAlbumId: string | null
  id: string
  mbid: string | null
  title: string
  artistCredit: string
  primaryArtistId: string | null
  isrcs: string[]
  explicit: boolean | null
  comment: string | null
  recordingDurationMs: number | null
  relPath: string | null
  size: number
  lossless: boolean
  bitrate: number | null
  sampleRate: number | null
  bitDepth: number | null
  channels: number | null
  durationMs: number
  created: string
  tagTrack: unknown
  tagDisc: unknown
  loudnessLufs: number | null
  truePeakDb: number | null
  tagTrackGainDb: number | null
  tagTrackPeak: number | null
  tagAlbumGainDb: number | null
  tagAlbumPeak: number | null
  albumLufs: number | null
  albumPeakDb: number | null
  albumId: string | null
  albumTitle: string | null
  albumCredit: string | null
  albumArtistId: string | null
  year: number | null
  genres: string[] | null
  artworkId: string | null
  disc: number | null
  position: number | null
  starred: string | null
  rating: number | null
}

/** A provisional file description for legacy clients. HTTP byte ranges always use the delivered file. */
async function virtualFormats(ids: string[]) {
  const formats = new Map<string, { suffix: string; bitrate: number; bytes?: number | null }>()
  if (!ids.length) return formats
  const [covered, providers, policy] = await Promise.all([onDemandRecordings(ids), activeProviders(), getAcquisitionPolicy()])
  if (!covered.size) return formats
  const offers = await cachedOffers(providers.map((provider) => provider.id), [...covered], FRESH_OFFER_MS)
  const byRecording = new Map<string, ProviderOffer[]>()
  for (const row of offers) {
    const list = byRecording.get(row.recordingId) ?? []
    list.push(...row.offers)
    byRecording.set(row.recordingId, list)
  }
  const advertised = providers.flatMap((provider) => provider.capabilities.formats.map(sanitizeExtension)).filter(Boolean)
  const lossless = (format: string) => ['flac', 'alac', 'wav', 'aiff'].includes(format)
  const fallback = advertised.find((format) => lossless(format) === policy.preferLossless) ?? advertised[0] ?? (policy.preferLossless ? 'flac' : 'mp3')
  for (const id of covered) {
    const offer = chooseOffer(byRecording.get(id) ?? [], policy.preferLossless)
    const suffix = sanitizeExtension(offer?.format ?? '') || fallback
    formats.set(id, { suffix, bitrate: integer(offer?.bitrate) ?? ((offer?.lossless ?? lossless(suffix)) ? 1_000_000 : 320_000), bytes: integer(offer?.bytes) })
  }
  return formats
}

/** Credited artists in credit order, keyed by the owning row. */
export async function credits(table: 'recording_artists' | 'album_artists', ids: readonly string[]): Promise<Map<string, ArtistCredit[]>> {
  if (ids.length === 0) return new Map()
  const owner = table === 'recording_artists' ? 'recording_id' : 'album_id'
  const rows = await db.execute<{ ownerId: string; id: string; name: string }>(sql`
    select ${sql.raw(owner)} as "ownerId", artist_id as id, credited_name as name
    from ${sql.raw(table)} where ${sql.raw(owner)} = any(${uuidArray([...new Set(ids)])})
    order by ${sql.raw(owner)}, position`)
  const result = new Map<string, ArtistCredit[]>()
  for (const row of rows) {
    const list = result.get(row.ownerId) ?? []
    list.push({ id: row.id, name: row.name })
    result.set(row.ownerId, list)
  }
  return result
}

const toArtists = (list: ArtistCredit[]) => list.map((artist) => ({ id: artistId(artist.id), name: artist.name }))
const integer = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined

/** OpenSubsonic `replayGain`: always present, with only the values that are known. */
function replayGain(row: SongRow): Payload {
  const values = normalizationValues(row, row.albumLufs === null ? null : { loudnessLufs: row.albumLufs, truePeakDb: row.albumPeakDb! })
  return {
    trackGain: values?.trackGainDb ?? undefined,
    albumGain: values?.albumGainDb ?? undefined,
    trackPeak: values?.trackPeak ?? undefined,
    albumPeak: values?.albumPeak ?? undefined,
  }
}

/**
 * Songs for `refs`, in their order and with duplicates kept, together with their summed
 * duration in milliseconds. Ids follow merge redirects; ids that do not exist or have no
 * present file are left out, and so are explicit songs (by the file's advisory, else the
 * catalog's) for a user who has explicit content off.
 */
export async function songsWithDuration(
  userId: string,
  refs: readonly SongRef[],
  includeOnDemand = false,
): Promise<{ entries: Payload[]; durationMs: number }> {
  if (refs.length === 0) return { entries: [], durationMs: 0 }
  const [recordingIds, albumIds, allowsExplicit, hasPicks] = await Promise.all([
    resolveMerged('recordings', refs.map((ref) => ref.id)),
    resolveMerged('albums', refs.flatMap((ref) => ref.albumId ? [ref.albumId] : [])),
    explicitAllowed(userId),
    db.execute<{ any: boolean }>(sql`select exists (select 1 from version_picks where user_id = ${userId}) as any`).then(([row]) => Boolean(row?.any)),
  ])
  const resolved = refs.flatMap((ref) => {
    const id = recordingIds.get(ref.id)
    return id ? [{ id, albumId: ref.albumId ? albumIds.get(ref.albumId) ?? null : null }] : []
  })
  const pairs = [...new Map(resolved.map((ref) => [`${ref.id}|${ref.albumId ?? ''}`, ref])).values()]
  if (pairs.length === 0) return { entries: [], durationMs: 0 }

  const pairIds = [...new Set(pairs.map((pair) => pair.id))]
  const pairIdArray = uuidArray(pairIds)
  // Large batches (e.g. a 10k-track playlist or 500-song page) read `media_files` once in a
  // set-based CTE rather than probing `fileForSong` in a per-row lateral loop.
  const bulk = pairs.length >= 200
  const songQuery = bulk
    ? sql`
      with req as materialized (
        select id, album_id, idx from unnest(${uuidArray(pairs.map((pair) => pair.id))}, ${uuidArray(pairs.map((pair) => pair.albumId))}) with ordinality as t(id, album_id, idx)
      ),
      held_files as materialized (
        select * from media_files candidate
        where candidate.recording_id = any(${pairIdArray})
          and (${presentFiles('candidate')} or candidate.remote)
      ),
      best_file as (
        select distinct on (req.idx) req.idx as req_idx, candidate.*
        from req
        join held_files candidate on candidate.recording_id = req.id and ${presentFiles('candidate')}
        order by req.idx, ${fileOrderForSong(userId, sql`req.id`, sql`req.album_id`, hasPicks)}
      ),
      explicit_files as (
        select distinct recording_id from held_files where tags ? 'explicit'
      )
      select req.id as "requestId", req.album_id as "requestAlbumId",
        r.id, r.mbid, r.title, r.artist_credit as "artistCredit", r.primary_artist_id as "primaryArtistId", r.isrcs,
        coalesce(
          (f.tags ->> 'explicit')::boolean,
          case when ef.recording_id is not null then ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`al.id`)} else r.explicit end
        ) as explicit,
        f.tags ->> 'comment' as comment,
        coalesce(r.duration_ms, rt.duration_ms) as "recordingDurationMs",
        f.rel_path as "relPath", f.size, f.lossless, f.bitrate, f.sample_rate as "sampleRate", f.bit_depth as "bitDepth",
        f.channels, f.duration_ms as "durationMs", ${isoTime('coalesce(f.added_at, r.created_at)')} as created,
        f.tags -> 'track' as "tagTrack", f.tags -> 'disc' as "tagDisc",
        f.loudness_lufs as "loudnessLufs", f.true_peak_db as "truePeakDb",
        f.tag_track_gain_db as "tagTrackGainDb", f.tag_track_peak as "tagTrackPeak",
        f.tag_album_gain_db as "tagAlbumGainDb", f.tag_album_peak as "tagAlbumPeak",
        rl.loudness_lufs as "albumLufs", rl.true_peak_db as "albumPeakDb",
        al.id as "albumId", al.title as "albumTitle", al.artist_credit as "albumCredit", al.primary_artist_id as "albumArtistId",
        al.year, al.genres, coalesce(al_art.id, emb_art.id) as "artworkId",
        rt.disc, rt.position,
        ${isoTime('lk.created_at')} as starred, rating.rating
      from req
      join recordings r on r.id = req.id
      ${includeOnDemand ? sql`left join` : sql`join`} best_file f on f.req_idx = req.idx
      ${includeOnDemand ? sql`left join lateral (${albumForTrack}) catalog on f.id is null` : sql``}
      left join albums al on al.id = ${includeOnDemand ? sql`coalesce(f.album_id, catalog.album_id)` : sql`f.album_id`}
      left join assets al_art on al_art.id = al.artwork_asset_id and ${servable('al_art')}
      left join assets emb_art on emb_art.id = f.embedded_art_asset_id and ${servable('emb_art')}
      left join explicit_files ef on ef.recording_id = r.id
      left join release_tracks rt on rt.id = ${includeOnDemand ? sql`coalesce(f.release_track_id, (
        select place.id from release_tracks place join releases edition on edition.id = place.release_id
        where f.id is null and place.recording_id = r.id and edition.album_id = al.id
        order by (edition.id = al.canonical_release_id) is true desc, place.disc, place.position, place.id limit 1
      ))` : sql`f.release_track_id`}
      left join release_loudness rl on rl.release_id = f.release_id
      left join likes lk on lk.user_id = ${userId} and lk.entity_type = 'recording' and lk.entity_id = r.id
      left join ratings rating on rating.user_id = ${userId} and rating.entity_type = 'recording' and rating.entity_id = r.id
      where r.id = any(${pairIdArray})`
    : sql`
      select req.id as "requestId", req.album_id as "requestAlbumId",
        r.id, r.mbid, r.title, r.artist_credit as "artistCredit", r.primary_artist_id as "primaryArtistId", r.isrcs,
        coalesce((f.tags ->> 'explicit')::boolean, ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`al.id`)}) as explicit,
        f.tags ->> 'comment' as comment,
        coalesce(r.duration_ms, rt.duration_ms) as "recordingDurationMs",
        f.rel_path as "relPath", f.size, f.lossless, f.bitrate, f.sample_rate as "sampleRate", f.bit_depth as "bitDepth",
        f.channels, f.duration_ms as "durationMs", ${isoTime('coalesce(f.added_at, r.created_at)')} as created,
        f.tags -> 'track' as "tagTrack", f.tags -> 'disc' as "tagDisc",
        f.loudness_lufs as "loudnessLufs", f.true_peak_db as "truePeakDb",
        f.tag_track_gain_db as "tagTrackGainDb", f.tag_track_peak as "tagTrackPeak",
        f.tag_album_gain_db as "tagAlbumGainDb", f.tag_album_peak as "tagAlbumPeak",
        rl.loudness_lufs as "albumLufs", rl.true_peak_db as "albumPeakDb",
        al.id as "albumId", al.title as "albumTitle", al.artist_credit as "albumCredit", al.primary_artist_id as "albumArtistId",
        al.year, al.genres, coalesce(al_art.id, emb_art.id) as "artworkId",
        rt.disc, rt.position,
        ${isoTime('lk.created_at')} as starred, rating.rating
      from unnest(${uuidArray(pairs.map((pair) => pair.id))}, ${uuidArray(pairs.map((pair) => pair.albumId))}) as req(id, album_id)
      join recordings r on r.id = req.id
      ${includeOnDemand ? sql`left join` : sql`join`} lateral (${fileForSong(userId, sql`r.id`, sql`req.album_id`, hasPicks)}) f on true
      ${includeOnDemand ? sql`left join lateral (${albumForTrack}) catalog on f.id is null` : sql``}
      left join albums al on al.id = ${includeOnDemand ? sql`coalesce(f.album_id, catalog.album_id)` : sql`f.album_id`}
      left join assets al_art on al_art.id = al.artwork_asset_id and ${servable('al_art')}
      left join assets emb_art on emb_art.id = f.embedded_art_asset_id and ${servable('emb_art')}
      left join release_tracks rt on rt.id = ${includeOnDemand ? sql`coalesce(f.release_track_id, (
        select place.id from release_tracks place join releases edition on edition.id = place.release_id
        where f.id is null and place.recording_id = r.id and edition.album_id = al.id
        order by (edition.id = al.canonical_release_id) is true desc, place.disc, place.position, place.id limit 1
      ))` : sql`f.release_track_id`}
      left join release_loudness rl on rl.release_id = f.release_id
      left join likes lk on lk.user_id = ${userId} and lk.entity_type = 'recording' and lk.entity_id = r.id
      left join ratings rating on rating.user_id = ${userId} and rating.entity_type = 'recording' and rating.entity_id = r.id
      where r.id = any(${pairIdArray})`
  const [rows, blocked, playStats] = await Promise.all([
    db.execute<SongRow>(songQuery),
    blockedRecordingsFor(userId, pairIds),
    db.execute<{ id: string; count: number; last: string | null }>(sql`
      select p.recording_id as id, count(*)::int as count, ${isoTime('max(p.started_at)')} as last
      from plays p
      where p.user_id = ${userId} and p.recording_id = any(${pairIdArray}) and not p.skipped
      group by p.recording_id`),
  ])
  const playsByRecording = new Map(playStats.map((row) => [row.id, row]))
  const allowed = rows.filter((row) => (allowsExplicit || row.explicit !== true) && !blocked.has(row.id))
  const missing = allowed.filter((row) => !row.relPath).map((row) => row.id)
  const virtual = await virtualFormats(missing)
  const visible = allowed.filter((row) => row.relPath || virtual.has(row.id))
  const ids = [...new Set(visible.map((row) => row.id))]
  const [trackArtists, albumArtists, contributors, works, sonic] = await Promise.all([
    credits('recording_artists', ids),
    credits('album_artists', visible.flatMap((row) => row.albumId ? [row.albumId] : [])),
    trackCredits(ids),
    trackWorks(ids),
    sonicPoints(ids),
  ])
  const byPair = new Map(visible.map((row) => [`${row.requestId}|${row.requestAlbumId ?? ''}`, row]))
  let durationMs = 0
  const entries = resolved.flatMap((ref) => {
    const row = byPair.get(`${ref.id}|${ref.albumId ?? ''}`)
    if (!row) return []
    const songDurationMs = row.durationMs || row.recordingDurationMs || 0
    durationMs += songDurationMs
    const format = virtual.get(row.id)
    const relPath = row.relPath ?? [
      sanitizeComponent(row.artistCredit), sanitizeComponent(row.albumTitle ?? 'Singles'),
      sanitizeComponent([row.position, row.title].filter(Boolean).join(' - ')) + '.' + format!.suffix,
    ].join('/')
    const bitrate = row.bitrate ?? format?.bitrate
    const artists = trackArtists.get(row.id) ?? (row.primaryArtistId ? [{ id: row.primaryArtistId, name: row.artistCredit }] : [])
    const albumCredits = row.albumId
      ? albumArtists.get(row.albumId) ?? (row.albumArtistId ? [{ id: row.albumArtistId, name: row.albumCredit! }] : [])
      : []
    const genres = row.genres ?? []
    const credits = contributors.get(row.id) ?? []
    const compositions = works.get(row.id) ?? []
    const sound = sonic.get(row.id)
    const stats = playsByRecording.get(row.id)
    return [{
      id: trackId(row.id),
      parent: row.albumId ? albumId(row.albumId) : undefined,
      isDir: false,
      title: row.title,
      album: row.albumTitle ?? undefined,
      artist: row.artistCredit,
      track: row.position ?? integer(row.tagTrack),
      year: row.year ?? undefined,
      genre: genres[0],
      coverArt: row.artworkId ? coverArtId(row.artworkId) : undefined,
      size: format ? format.bytes ?? Math.max(1, Math.round((row.recordingDurationMs || 180_000) * format.bitrate / 8000)) : Number(row.size),
      contentType: mimeFor({ relPath }),
      suffix: path.extname(relPath).slice(1).toLowerCase() || undefined,
      duration: seconds(songDurationMs),
      bitRate: bitrate ? Math.round(bitrate / 1000) : undefined,
      bitDepth: row.bitDepth ?? undefined,
      samplingRate: row.sampleRate ?? undefined,
      channelCount: row.channels ?? undefined,
      path: relPath,
      isVideo: false,
      userRating: row.rating ?? undefined,
      playCount: stats?.count ?? 0,
      discNumber: row.disc ?? integer(row.tagDisc),
      created: row.created,
      starred: row.starred ?? undefined,
      albumId: row.albumId ? albumId(row.albumId) : undefined,
      artistId: artists[0] ? artistId(artists[0].id) : undefined,
      type: 'music',
      mediaType: 'song',
      played: stats?.last ?? undefined,
      musicBrainzId: row.mbid ?? '',
      bpm: Math.round(sound?.bpm ?? 0),
      moods: sound?.moods ?? [],
      isrc: row.isrcs,
      genres: genres.map((name) => ({ name })),
      artists: toArtists(artists),
      displayArtist: row.artistCredit,
      albumArtists: toArtists(albumCredits),
      displayAlbumArtist: row.albumCredit ?? undefined,
      contributors: credits.map(({ role, artist, instrument }) => ({
        role: role === 'ensemble' ? 'performer' : role,
        subRole: role === 'ensemble' ? 'ensemble' : instrument,
        artist: { id: artistId(artist.id), name: artist.name },
      })),
      displayComposer: [...new Set(credits.filter((credit) => credit.role === 'composer').map((credit) => credit.artist.name))].join(', '),
      works: compositions.map((work) => ({ name: work.title, musicBrainzId: work.mbid ?? undefined })),
      movements: compositions.flatMap((work) => work.movementName || work.movementNumber || work.movementTotal
        ? [{ name: work.movementName ?? row.title, number: work.movementNumber, count: work.movementTotal }] : []),
      comment: row.comment ?? '',
      replayGain: row.relPath ? replayGain(row) : {},
      explicitStatus: row.explicit === true ? 'explicit' : row.explicit === false ? 'clean' : '',
    }]
  })
  return { entries, durationMs }
}

/**
 * Songs for `refs`, in their order and with duplicates kept. Ids follow merge
 * redirects; ids that do not exist or have no present file are left out, and so are
 * explicit songs (by the file's advisory, else the catalog's) for a user who has explicit
 * content off.
 */
export async function songs(userId: string, refs: readonly SongRef[], includeOnDemand = false): Promise<Payload[]> {
  return (await songsWithDuration(userId, refs, includeOnDemand)).entries
}
