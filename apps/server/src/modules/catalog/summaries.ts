import { trackCredits, trackExplicit, trackWorks } from './credits.js'
/**
 * Batch builders for the summaries every list and page is made of. Search, sessions,
 * Subsonic and userdata build their responses with these too.
 *
 * Each builder runs a fixed number of queries however many ids it gets, follows
 * `merged_into_id` redirects (so ids stored by clients keep working), silently drops ids
 * that do not exist, and returns summaries in the order of its input.
 */
import type { AlbumSummary, ArtistRef, ArtistSummary, Artwork, TrackSummary } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { getServerSettings } from '../../lib/settings.js'
import { retryFailedAfterMs } from '../artwork/index.js'
import { albumAvailability, collectionCounts, collectionFile, trackAvailability } from './availability.js'
import { resolveMerged } from './redirects.js'
import { placeholderArtist, remoteAsset, uuidArray } from './sql.js'

/** A track to summarize, optionally in the context of one album. */
export type TrackRef = { id: string; albumId?: string | null }

type ArtworkColumns = { artworkId: string | null; artworkColor: string | null; artworkThumbhash: string | null }

/**
 * Join condition: the art route can serve the asset (alias given). A missing asset and a
 * failed download it will not try again yet answer 404, so handing out their ids only
 * gets a broken image requested on every render.
 */
export function servable(asset: string): SQL {
  return sql.raw(`${asset}.status <> 'missing' and not (${asset}.status = 'failed' and ${asset}.checked_at > now() - interval '${retryFailedAfterMs} milliseconds')`)
}

function artwork(row: ArtworkColumns): Artwork | null {
  return row.artworkId ? { id: row.artworkId, color: row.artworkColor, thumbhash: row.artworkThumbhash } : null
}

/** Credited artists in credit order, keyed by the owning row's id. */
async function credits(table: 'recording_artists' | 'album_artists', ids: string[]): Promise<Map<string, ArtistRef[]>> {
  const owner = table === 'recording_artists' ? 'recording_id' : 'album_id'
  const rows = await db.execute<{ ownerId: string; id: string; name: string }>(sql`
    select ${sql.raw(owner)} as "ownerId", artist_id as id, credited_name as name
    from ${sql.raw(table)} where ${sql.raw(owner)} = any(${uuidArray(ids)})
    order by ${sql.raw(owner)}, position`)
  const result = new Map<string, ArtistRef[]>()
  for (const row of rows) {
    const list = result.get(row.ownerId) ?? []
    list.push({ id: row.id, name: row.name })
    result.set(row.ownerId, list)
  }
  return result
}

/** Rows without credit rows fall back to their primary artist under the display credit. */
function artistsOf(credited: Map<string, ArtistRef[]>, id: string, primaryArtistId: string | null, artistCredit: string): ArtistRef[] {
  return credited.get(id) ?? (primaryArtistId ? [{ id: primaryArtistId, name: artistCredit }] : [])
}

type TrackRow = ArtworkColumns & {
  id: string
  albumContext: string | null
  mbid: string | null
  title: string
  artistCredit: string
  primaryArtistId: string | null
  durationMs: number
  explicit: boolean | null
  hasLyrics: boolean
  /** A lyrics row exists: the file had lyrics, or a lookup ran (`none` when it found none). */
  lyricsKnown: boolean
  liked: boolean
  rating: number | null
  blocked: boolean
  albumId: string | null
  albumTitle: string | null
  disc: number | null
  position: number | null
}

/**
 * Summaries of tracks (recordings) as `userId` sees them, in input order, leaving out ids
 * that do not exist. Duplicates are kept, so this hydrates queues and playlists as they are.
 *
 * A track's `album` is the album passed with it; else the album of one of its collection
 * files (preferring the artist's standard album if owned on several); else the album of a
 * release it is on or a cached file, preferring the artist's own standard release group
 * (studio album before mixtape, EP, single, soundtrack, live album and compilation, canonical
 * edition, standard group over `edition_of_id` edition rows, MusicBrainz over stubs, earliest
 * release); else its `album_hint_id` (a stub from a catalog search or a popular track).
 * `disc` and `position` are its place on that album, preferring the canonical release. Its
 * artwork is that album's cover, else the cover of another album it could be shown on, so a
 * row is never blank while any of them has one.
 */
export async function trackSummaries(userId: string, refs: readonly TrackRef[]): Promise<TrackSummary[]> {
  return (await alignedTrackSummaries(userId, refs)).filter((summary) => summary !== null)
}

/** A title naming a reissue or regional edition in brackets: "(Deluxe Edition)", "(Japan Edition)". */
const reissueTitle = String.raw`[(\[][^)\]]*\m(deluxe|edition|anniversary|remaster(ed)?|expanded|bonus|special|limited|japan(ese)?)\M`

/**
 * Standard-album preference columns for an album row (`alias`, lateral to `recordings r`).
 * Keeps autoplay, mixes, play history and track summaries aligned with the standard version
 * that appears on the artist page rather than compilations or alternative edition rows.
 */
function albumRankColumns(alias: string, onCanonicalRelease: SQL): SQL {
  const a = sql.raw(alias)
  return sql`
    case
      when ${a}.primary_artist_id = r.primary_artist_id then 0
      when r.primary_artist_id is not null and exists (
        select 1 from album_artists aa where aa.album_id = ${a}.id and aa.artist_id = r.primary_artist_id
      ) then 1
      else 2
    end as own,
    case
      when ${a}.type = 'album' and cardinality(${a}.secondary_types) = 0 then 0
      when ${a}.type = 'album' then 1
      when ${a}.type = 'ep' then 2
      when ${a}.type = 'single' then 3
      when ${a}.type = 'soundtrack' then 4
      when ${a}.type = 'live' then 5
      when ${a}.type = 'compilation' then 6
      else 7
    end as kind,
    case when ${onCanonicalRelease} then 0 else 1 end as edition,
    case when ${a}.edition_of_id is null then 0 else 1 end as standard,
    case
      when ${a}.mbid is not null and not ${a}.type_guessed then 0
      when ${a}.mbid is not null then 1
      when not ${a}.type_guessed then 2
      else 3
    end as authority,
    case when ${a}.title ~* ${reissueTitle} then 1 else 0 end as reissue,
    coalesce(${a}.year, 9999) as year,
    case
      when length(${a}.release_date) = 10 then ${a}.release_date
      when length(${a}.release_date) = 7 then ${a}.release_date || '-99'
      else '9999-99-99'
    end as release_date`
}

/**
 * The albums a track could be shown on, for `alignedTrackSummaries` and `radio` (a lateral
 * over `recordings r`): collection files first, then catalog releases and cached provider
 * files ranked together by `albumRankColumns` (so a cached fetch from a compilation or
 * alternative edition never pins future plays or autoplay to that release when the standard
 * album is known), then its search hint.
 */
const albumCandidatesNoContext = sql`(
  select f.album_id,
    case when f.collected then 1 else 2 end as rank,
    ${albumRankColumns('fa', sql`fa.canonical_release_id is not null and (f.release_id is null or f.release_id = fa.canonical_release_id)`)},
    0 as source,
    f.id as tiebreak
  from media_files f
  join albums fa on fa.id = f.album_id and fa.merged_into_id is null
  where f.recording_id = r.id and (f.missing_since is null or f.remote) and f.album_id is not null
  union all
  select rl.album_id,
    2 as rank,
    ${albumRankColumns('ra', sql`rl.id = ra.canonical_release_id`)},
    1 as source,
    rt.id as tiebreak
  from release_tracks rt
  join releases rl on rl.id = rt.release_id
  join albums ra on ra.id = rl.album_id and ra.merged_into_id is null
  where rt.recording_id = r.id
  union all
  -- Merges do not rewrite hints. A merge points every row that redirected to the
  -- loser straight at the winner, so one hop reaches the current album.
  select coalesce(hint.merged_into_id, hint.id), 3, 0, 0, 0, 0, 0, 0, 0, '', 2, null::uuid
  from albums hint where hint.id = r.album_hint_id
) candidate`
const albumCandidates = sql`(
  select context.id as album_id, 0 as rank, 0 as own, 0 as kind, 0 as edition, 0 as standard, 0 as authority, 0 as reissue, 0 as year, '' as release_date, 0 as source, null::uuid as tiebreak
  from albums context where context.id = req.album_id
  union all
  select * from ${albumCandidatesNoContext}
) candidate`
const candidateOrder = sql`candidate.rank, candidate.own, candidate.kind, candidate.edition, candidate.standard, candidate.authority, candidate.reissue, candidate.year, candidate.release_date, candidate.source, candidate.tiebreak`

/** The native album choice for a requested recording (lateral to `req` and `r`). */
export const albumForTrack = sql`select candidate.album_id from ${albumCandidates} order by ${candidateOrder} limit 1`
export const albumForTrackNoContext = sql`select candidate.album_id from ${albumCandidatesNoContext} order by ${candidateOrder} limit 1`
/** Same as `albumForTrackNoContext`, gated inside the lateral so Postgres skips the union when `condition` is false. */
export const albumForTrackWhen = (condition: SQL) =>
  sql`select candidate.album_id from ${albumCandidatesNoContext} where ${condition} order by ${candidateOrder} limit 1`

/** `trackSummaries`, but with null in place of each id that does not exist, so results line up with `refs`. */
export async function alignedTrackSummaries(userId: string, refs: readonly TrackRef[]): Promise<(TrackSummary | null)[]> {
  if (refs.length === 0) return []
  const [recordingIds, albumIds] = await Promise.all([
    resolveMerged('recordings', refs.map((ref) => ref.id)),
    resolveMerged('albums', refs.flatMap((ref) => ref.albumId ? [ref.albumId] : [])),
  ])
  const resolved = refs.map((ref) => {
    const id = recordingIds.get(ref.id)
    return id ? { id, albumId: ref.albumId ? albumIds.get(ref.albumId) ?? null : null } : null
  })
  const known = resolved.filter((ref) => ref !== null)
  if (known.length === 0) return resolved.map(() => null)

  const pairs = [...new Map(known.map((ref) => [`${ref.id}|${ref.albumId ?? ''}`, ref])).values()]
  const ids = [...new Set(pairs.map((pair) => pair.id))]
  const idArray = uuidArray(ids)
  const [rows, artists, availability, inLibrary, contributors, works, lookups] = await Promise.all([
    db.execute<TrackRow>(sql`
      select req.id, req.album_id as "albumContext", r.mbid, r.title, r.artist_credit as "artistCredit",
        r.primary_artist_id as "primaryArtistId", coalesce(r.duration_ms, place.duration_ms, 0) as "durationMs",
        ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`al.id`)} as explicit,
        exists (select 1 from lyrics l where l.recording_id = r.id and (l.synced is not null or l.plain is not null)) as "hasLyrics",
        exists (select 1 from lyrics l where l.recording_id = r.id) as "lyricsKnown",
        (lk.entity_id is not null) as liked,
        rt_user.rating as rating,
        (bt.recording_id is not null) as blocked,
        al.id as "albumId", al.title as "albumTitle", place.disc, place.position,
        coalesce(own.id, other.id) as "artworkId", coalesce(own.color, other.color) as "artworkColor",
        coalesce(own.thumbhash, other.thumbhash) as "artworkThumbhash"
      from unnest(${uuidArray(pairs.map((pair) => pair.id))}, ${uuidArray(pairs.map((pair) => pair.albumId))}) as req(id, album_id)
      join recordings r on r.id = req.id
      left join likes lk on lk.user_id = ${userId} and lk.entity_type = 'recording' and lk.entity_id = r.id
      left join ratings rt_user on rt_user.user_id = ${userId} and rt_user.entity_type = 'recording' and rt_user.entity_id = r.id
      left join blocked_tracks bt on bt.user_id = ${userId} and bt.recording_id = r.id
      left join albums context on context.id = req.album_id
      left join lateral (${albumForTrackWhen(sql`context.id is null`)}) chosen on true
      left join albums al on al.id = coalesce(context.id, chosen.album_id)
      left join assets own on own.id = al.artwork_asset_id and ${servable('own')}
      -- A track whose album has no cover shows another album it is on that has one.
      left join lateral (
        select fallback.id, fallback.color, fallback.thumbhash from ${albumCandidatesNoContext}
        join albums ca on ca.id = candidate.album_id
        join assets fallback on fallback.id = ca.artwork_asset_id and ${servable('fallback')}
        where own.id is null
        order by ${candidateOrder} limit 1
      ) other on true
      left join lateral (
        select rt.disc, rt.position, rt.duration_ms from release_tracks rt join releases rl on rl.id = rt.release_id
        where rt.recording_id = r.id and rl.album_id = al.id
        order by (rl.id = al.canonical_release_id) is true desc, rt.id limit 1
      ) place on true
      where r.id = any(${idArray})`),
    credits('recording_artists', ids),
    trackAvailability(ids),
    // Set-based union over the requested ids so Postgres probes each membership index
    // instead of planning an OR of EXISTS as a hashed subplan over every media file.
    db.execute<{ id: string }>(sql`
      select f.recording_id as id from media_files f
      where f.recording_id = any(${idArray}) and ${collectionFile('f')} and ${collectionCounts(userId)}
      union
      select s.entity_id as id from likes s
      where s.user_id = ${userId} and s.entity_type = 'recording' and s.entity_id = any(${idArray})
      union
      select p.recording_id as id from media_files p
      join likes s on s.user_id = ${userId} and s.entity_type = 'album' and s.entity_id = p.album_id
      where p.recording_id = any(${idArray}) and (p.missing_since is null or p.remote)`),
    trackCredits(ids),
    trackWorks(ids),
    getServerSettings().then((settings) => settings.lrclibEnabled),
  ])

  const inLibraryIds = new Set(inLibrary.map((row) => row.id))
  const byPair = new Map(rows.map((row) => [`${row.id}|${row.albumContext ?? ''}`, row]))
  return resolved.map((ref): TrackSummary | null => {
    const row = ref && byPair.get(`${ref.id}|${ref.albumId ?? ''}`)
    if (!row) return null
    return {
      id: row.id,
      mbid: row.mbid,
      title: row.title,
      artistCredit: row.artistCredit,
      artists: artistsOf(artists, row.id, row.primaryArtistId, row.artistCredit),
      durationMs: row.durationMs,
      album: row.albumId ? { id: row.albumId, title: row.albumTitle!, artwork: artwork(row) } : null,
      disc: row.disc,
      position: row.position,
      availability: availability.get(row.id) ?? 'none',
      liked: row.liked,
      inLibrary: inLibraryIds.has(row.id),
      explicit: row.explicit,
      credits: contributors.get(row.id),
      works: works.get(row.id),
      // Not looked up yet: the lyrics route looks, unless lookups are off.
      hasLyrics: row.hasLyrics || (row.lyricsKnown || !lookups ? false : null),
      rating: row.rating ?? null,
      blocked: row.blocked,
    }
  })
}

type AlbumRow = ArtworkColumns & {
  id: string
  mbid: string | null
  title: string
  artistCredit: string
  primaryArtistId: string | null
  year: number | null
  type: AlbumSummary['type']
}

const albumTypes = new Set<string>(['album', 'ep', 'single', 'compilation', 'live', 'soundtrack', 'other'])

/** Summaries of albums (release groups), in input order, with availability and track counts. */
export async function albumSummaries(albumIds: readonly string[]): Promise<AlbumSummary[]> {
  const resolved = await resolveMerged('albums', albumIds)
  const ids = [...new Set(resolved.values())]
  if (ids.length === 0) return []
  const [rows, artists, availability] = await Promise.all([
    db.execute<AlbumRow>(sql`
      select a.id, a.mbid, a.title, a.artist_credit as "artistCredit", a.primary_artist_id as "primaryArtistId",
        a.year, a.type, art.id as "artworkId", art.color as "artworkColor", art.thumbhash as "artworkThumbhash"
      from albums a left join assets art on art.id = a.artwork_asset_id and ${servable('art')}
      where a.id = any(${uuidArray(ids)})`),
    credits('album_artists', ids),
    albumAvailability(ids),
  ])
  const byId = new Map(rows.map((row) => [row.id, row]))
  return albumIds.flatMap((input) => {
    const row = byId.get(resolved.get(input) ?? '')
    if (!row) return []
    const counts = availability.get(row.id) ?? { availability: 'none' as const, trackCount: 0, ownedTrackCount: 0 }
    return [{
      id: row.id,
      mbid: row.mbid,
      title: row.title,
      artistCredit: row.artistCredit,
      artists: artistsOf(artists, row.id, row.primaryArtistId, row.artistCredit),
      year: row.year,
      type: albumTypes.has(row.type) ? row.type : 'other',
      artwork: artwork(row),
      ...counts,
    }]
  })
}

/**
 * Summaries of artists keyed by each requested input id (following merge redirects).
 */
export async function artistSummaryMap(artistIds: readonly string[], userId: string | null = null): Promise<Map<string, ArtistSummary>> {
  const resolved = await resolveMerged('artists', artistIds)
  const ids = [...new Set(resolved.values())]
  if (ids.length === 0) return new Map()
  const idArray = uuidArray(ids)
  const [rows, memberRows] = await Promise.all([
    db.execute<ArtworkColumns & { id: string; mbid: string | null; name: string; blocked: boolean }>(sql`
      select a.id, a.mbid, a.name,
        art.id as "artworkId", art.color as "artworkColor", art.thumbhash as "artworkThumbhash",
        ${userId ? sql`exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = a.id)` : sql`false`} as blocked
      from artists a left join assets art on art.id = a.image_asset_id and ${servable('art')}
        -- A placeholder (Various Artists) is no one: a picture a store or search gave it
        -- (Deezer's is a photo of two people) is not shown. One from the user's folders is.
        and not (${placeholderArtist('a')} and ${remoteAsset('art')})
      where a.id = any(${idArray})`),
    db.execute<{ id: string }>(sql`
      select aa.artist_id as id from album_artists aa
      where aa.artist_id = any(${idArray}) and ${collectionCounts(userId)}
        and exists (select 1 from media_files f where f.album_id = aa.album_id and ${collectionFile('f')})
      ${userId ? sql`union
      select s.entity_id as id from likes s
      where s.user_id = ${userId} and s.entity_type = 'artist' and s.entity_id = any(${idArray})` : sql``}`),
  ])
  const inLibraryIds = new Set(memberRows.map((row) => row.id))
  const byId = new Map(rows.map((row) => [row.id, row]))
  const result = new Map<string, ArtistSummary>()
  for (const input of artistIds) {
    const row = byId.get(resolved.get(input) ?? '')
    if (row) {
      result.set(input, {
        id: row.id, mbid: row.mbid, name: row.name, image: artwork(row), inLibrary: inLibraryIds.has(row.id), blocked: row.blocked,
      })
    }
  }
  return result
}

/**
 * Summaries of artists, in input order. `inLibrary` is true when `userId` hearted the artist,
 * or the collection counts for them and credits it (`inLibraryArtist`; without a user, credited
 * on a collection album). A saved album or liked song does not bring its artists in.
 */
export async function artistSummaries(artistIds: readonly string[], userId: string | null = null): Promise<ArtistSummary[]> {
  const byInput = await artistSummaryMap(artistIds, userId)
  return artistIds.flatMap((input) => byInput.get(input) ?? [])
}
