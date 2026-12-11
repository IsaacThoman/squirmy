/**
 * Builds Subsonic albums (`AlbumID3`, and the folder form as a `Child`) in batches with
 * a fixed number of queries. Library views describe local files. On-demand views count
 * playable songs on the album's display release, including its bonus tracks.
 */
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { albumCoveredWithoutTracks, onDemandRecordings } from '../acquisition/coverage.js'
import { albumByBlockedArtist, recordingBlocked, recordingNotBlocked } from '../catalog/blocked.js'
import { albumTrackListQuery } from '../catalog/pages.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { trackExplicit } from '../catalog/credits.js'
import { canonicalRelease } from '../catalog/availability.js'
import { albumIsMember } from '../catalog/library.js'
import { isoTime, uuidArray } from '../catalog/sql.js'
import { albumId, artistId, coverArtId } from './ids.js'
import type { Payload } from './protocol.js'
import { credits, fileForSong } from './songs.js'
import { libraryFile, seconds, servableArt, type Reach } from './sql.js'

type AlbumRow = {
  id: string
  mbid: string | null
  title: string
  artistCredit: string
  primaryArtistId: string | null
  year: number | null
  releaseDate: string | null
  genres: string[]
  type: string
  secondaryTypes: string[]
  artworkId: string | null
  label: string | null
  songCount: number
  durationMs: number | string
  created: string
  starred: string | null
  rating: number | null
}

const typeNames: Record<string, string> = { ep: 'EP' }
const typeName = (type: string) => typeNames[type] ?? type.charAt(0).toUpperCase() + type.slice(1)

/** `YYYY`, `YYYY-MM` or `YYYY-MM-DD` as an OpenSubsonic ItemDate. */
function itemDate(value: string | null): Payload | undefined {
  const match = value ? /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(value) : null
  if (!match) return undefined
  return { year: Number(match[1]), month: match[2] ? Number(match[2]) : undefined, day: match[3] ? Number(match[3]) : undefined }
}

type AlbumStats = { songCount: number; duration: number }

/** Counts playable tracks in catalog listings, including repeat appearances of the same recording. */
export async function playableAlbumStats(userId: string, ids: readonly string[], editionId?: string | null): Promise<Map<string, AlbumStats>> {
  const stats = new Map<string, AlbumStats>()
  if (!ids.length) return stats
  const allowed = await explicitAllowed(userId)
  const rows = await db.execute<{ album: string; track: string | null; owned: boolean; durationMs: number; explicit: boolean; blocked: boolean; expected: number }>(sql`
    select catalog_album.id as album, r.id as track, f.id is not null as owned, rel.track_count as expected,
      coalesce(nullif(f.duration_ms, 0), r.duration_ms, 0) as "durationMs",
      ${allowed ? sql`false` : sql`coalesce((f.tags ->> 'explicit')::boolean, ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`catalog_album.id`)}, false)`} as explicit,
      case when r.id is not null then ${recordingBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}
        else ${albumByBlockedArtist(sql`catalog_album.id`, sql`catalog_album.primary_artist_id`, userId)} end as blocked
    from albums catalog_album left join releases rel on rel.id = coalesce(${editionId ?? null}::uuid, ${canonicalRelease('catalog_album')})
    left join lateral (${albumTrackListQuery(sql`catalog_album.id`, editionId)}) listed on true
    left join recordings r on r.id = listed."recordingId"
    left join lateral (${fileForSong(userId, sql`r.id`, sql`catalog_album.id`)}) f on true
    where catalog_album.id = any(${uuidArray([...new Set(ids)])})`)
  const [covered, coversStubs] = await Promise.all([
    onDemandRecordings(rows.flatMap((row) => row.track && !row.owned && !row.explicit && !row.blocked ? [row.track] : [])),
    rows.some((row) => !row.track && !row.blocked) && albumCoveredWithoutTracks(),
  ])
  for (const row of rows) {
    if (row.blocked) continue
    if (!row.track) {
      if (coversStubs) stats.set(row.album, { songCount: row.expected ?? 0, duration: 0 })
    } else if (!row.explicit && (row.owned || covered.has(row.track))) {
      const entry = stats.get(row.album) ?? { songCount: 0, duration: 0 }
      entry.songCount++
      entry.duration += seconds(row.durationMs)
      stats.set(row.album, entry)
    }
  }
  return stats
}

export type AlbumOptions = {
  includeOnDemand?: boolean
  /** Selected edition for a single album detail request. Lists use the canonical edition. */
  editionId?: string | null
  rootId?: string | null
  /** `server` also takes the server's collection albums: lookups by id and searches with a query. */
  reach?: Reach
}

/**
 * AlbumID3 objects for `ids`, in their order. Albums outside the user's library (and,
 * with the `server` reach, the server's collection), albums with no such file (in the
 * music folder, when one is given) and ids that do not exist are left out.
 */
export async function albums(userId: string, ids: readonly string[], options: AlbumOptions = {}): Promise<Payload[]> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return []
  const membership = options.reach === 'server'
    ? sql`exists (
        select 1 from media_files collected where collected.album_id = a.id and collected.missing_since is null and not collected.cached
        union all
        select 1 from likes saved where saved.user_id = ${userId} and saved.entity_type = 'album' and saved.entity_id = a.id
      )`
    : albumIsMember('a.id', userId)
  const [rows, playStats, artists, playable] = await Promise.all([
    db.execute<AlbumRow>(sql`
      select a.id, a.mbid, a.title, a.artist_credit as "artistCredit", a.primary_artist_id as "primaryArtistId", a.year,
        a.release_date as "releaseDate", a.genres, a.type, a.secondary_types as "secondaryTypes",
        ${servableArt('a.artwork_asset_id')} as "artworkId", rel.label,
        stats."songCount", stats."durationMs", ${isoTime('coalesce(stats.created, a.created_at)')} as created,
        ${isoTime('lk.created_at')} as starred, rating.rating
      from albums a
      cross join lateral (
        select count(*)::int as "songCount", coalesce(sum(song.duration_ms), 0)::int8 as "durationMs", min(song.added_at) as created
        from (
          select distinct on (f.recording_id) f.duration_ms, f.added_at from media_files f
          join recordings r on r.id = f.recording_id
          where f.album_id = a.id and f.recording_id is not null and ${libraryFile('f', userId, options.rootId, options.reach)}
            and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}
          order by f.recording_id, f.added_at
        ) song
      ) stats
      left join releases rel on rel.id = ${canonicalRelease('a')}
      left join likes lk on lk.user_id = ${userId} and lk.entity_type = 'album' and lk.entity_id = a.id
      left join ratings rating on rating.user_id = ${userId} and rating.entity_type = 'album' and rating.entity_id = a.id
      where a.id = any(${uuidArray(unique)}) ${options.includeOnDemand ? sql`` : sql`and stats."songCount" > 0 and ${membership}`}`),
    db.execute<{ id: string; count: number; last: string }>(sql`
      select album_id as id, count(*)::int as count, ${isoTime('max(started_at)')} as last
      from plays where user_id = ${userId} and not skipped and album_id = any(${uuidArray(unique)})
      group by album_id`),
    credits('album_artists', unique),
    options.includeOnDemand ? playableAlbumStats(userId, unique, options.editionId) : undefined,
  ])
  const plays = new Map(playStats.map((row) => [row.id, row]))
  const byId = new Map(rows.map((row) => [row.id, row]))
  return ids.flatMap((id) => {
    const row = byId.get(id)
    const stats = playable?.get(id)
    if (!row || (playable && !stats)) return []
    const albumArtists = artists.get(row.id) ?? (row.primaryArtistId ? [{ id: row.primaryArtistId, name: row.artistCredit }] : [])
    const played = plays.get(row.id)
    const types = [row.type, ...row.secondaryTypes]
    return [{
      id: albumId(row.id),
      name: row.title,
      artist: row.artistCredit,
      artistId: albumArtists[0] ? artistId(albumArtists[0].id) : undefined,
      coverArt: row.artworkId ? coverArtId(row.artworkId) : undefined,
      songCount: stats?.songCount ?? row.songCount,
      duration: stats?.duration ?? seconds(Number(row.durationMs)),
      playCount: played?.count ?? 0,
      created: row.created,
      starred: row.starred ?? undefined,
      year: row.year ?? undefined,
      genre: row.genres[0],
      played: played?.last,
      userRating: row.rating ?? undefined,
      recordLabels: row.label ? [{ name: row.label }] : [],
      musicBrainzId: row.mbid ?? undefined,
      genres: row.genres.map((name) => ({ name })),
      artists: albumArtists.map((artist) => ({ id: artistId(artist.id), name: artist.name })),
      displayArtist: row.artistCredit,
      releaseTypes: [...new Set(types.map(typeName))],
      originalReleaseDate: itemDate(row.releaseDate),
      isCompilation: types.includes('compilation'),
    }]
  })
}

/** The folder form of an album, for getMusicDirectory, getAlbumList and search2. */
export function albumAsChild(album: Payload): Payload {
  const parent = (album.artists as { id: string }[])[0]?.id
  return {
    id: album.id,
    parent,
    isDir: true,
    title: album.name,
    name: album.name,
    album: album.name,
    artist: album.artist,
    year: album.year,
    genre: album.genre,
    coverArt: album.coverArt,
    songCount: album.songCount,
    duration: album.duration,
    playCount: album.playCount,
    created: album.created,
    starred: album.starred,
    userRating: album.userRating,
    albumId: album.id,
    artistId: album.artistId,
    mediaType: 'album',
    played: album.played,
    musicBrainzId: album.musicBrainzId,
    genres: album.genres,
    artists: album.artists,
    displayArtist: album.displayArtist,
  }
}
