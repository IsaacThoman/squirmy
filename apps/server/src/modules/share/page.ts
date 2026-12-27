import type { Artwork, PublicShare, PublicShareTrack, TrackSummary } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { getServerSettings } from '../../lib/settings.js'
import { trackExplicit } from '../catalog/credits.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { resolveOne } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { albumSummaries, alignedTrackSummaries, servable } from '../catalog/summaries.js'
import { shareNotFound, shareTracks, type ShareRow } from './links.js'

/**
 * A song as the public page shows it: what is printed on a record sleeve, and whether it plays.
 * Built field by field, so nothing a summary gains later (hearts, library state, credits with
 * artist ids) reaches people without an account.
 */
function publicTrack(track: TrackSummary, place: { disc: number | null; position: number | null }, onAlbum: boolean, allowsExplicit: boolean): PublicShareTrack {
  return {
    id: track.id,
    title: track.title,
    artistCredit: track.artistCredit,
    albumTitle: onAlbum ? null : track.album?.title ?? null,
    artwork: onAlbum ? null : track.album?.artwork ?? null,
    durationMs: track.durationMs,
    disc: onAlbum ? place.disc : null,
    position: onAlbum ? place.position : null,
    explicit: track.explicit,
    // Only music the server holds. A song a provider could fetch is not fetched for strangers.
    // An explicit song its creator may not play is gray here too, as it is for them.
    available: track.availability === 'server' && (allowsExplicit || track.explicit !== true),
  }
}

type SlimPlaylistRow = {
  id: string
  rawAlbumId: string | null
  needsFallback: boolean
  title: string
  artistCredit: string
  albumTitle: string | null
  durationMs: number
  explicit: boolean | null
  owned: boolean
  artworkId: string | null
  artworkColor: string | null
  artworkThumbhash: string | null
}

type PlaylistHeaderRow = {
  name: string
  artworkId: string | null
  artworkColor: string | null
  artworkThumbhash: string | null
  fallbackId: string | null
  fallbackColor: string | null
  fallbackThumbhash: string | null
}

function toArtwork(id: string | null, color: string | null, thumbhash: string | null): Artwork | null {
  return id ? { id, color, thumbhash } : null
}

/**
 * Slim read for shared playlists: fetches only the sleeve fields `PublicShareTrack` exposes
 * without likes, ratings, blocks, lyrics, credits, works, library membership or duplicate
 * playlist scans. Rare merged rows and coverless tracks with a cover on another album fall
 * back to `alignedTrackSummaries` for those rows only.
 */
async function publicPlaylistShare(share: ShareRow, settings: Awaited<ReturnType<typeof getServerSettings>>): Promise<PublicShare> {
  const playlistId = share.playlistId!
  const [[header], rows, allowsExplicit] = await Promise.all([
    db.execute<PlaylistHeaderRow>(sql`
      select p.name,
        custom.id as "artworkId", custom.color as "artworkColor", custom.thumbhash as "artworkThumbhash",
        fallback.id as "fallbackId", fallback.color as "fallbackColor", fallback.thumbhash as "fallbackThumbhash"
      from playlists p
      left join assets custom on custom.id = p.artwork_asset_id and ${servable('custom')}
      left join lateral (
        select art.id, art.color, art.thumbhash
        from playlist_items i
        join albums al on al.id = i.album_id
        join assets art on art.id = al.artwork_asset_id and ${servable('art')}
        where custom.id is null and i.playlist_id = p.id and i.album_id is not null
        order by i.position, i.id
        limit 1
      ) fallback on true
      where p.id = ${playlistId}`),
    db.execute<SlimPlaylistRow>(sql`
      with items as materialized (
        select pi.position, pi.id as item_id, pi.recording_id, pi.album_id
        from playlist_items pi
        where pi.playlist_id = ${playlistId}
      ),
      files as (
        select f.recording_id,
          bool_or(f.missing_since is null) as owned,
          bool_or(f.tags ? 'explicit') as has_explicit_tag
        from media_files f
        where f.recording_id in (select distinct recording_id from items)
          and (f.missing_since is null or f.remote)
        group by f.recording_id
      )
      select
        i.recording_id as id,
        i.album_id as "rawAlbumId",
        (r.merged_into_id is not null or al.id is null or al.merged_into_id is not null) as "needsFallback",
        r.title,
        r.artist_credit as "artistCredit",
        al.title as "albumTitle",
        coalesce(r.duration_ms, (
          select rt.duration_ms from release_tracks rt join releases rl on rl.id = rt.release_id
          where r.duration_ms is null and rt.recording_id = r.id and rl.album_id = al.id
          order by (rl.id = al.canonical_release_id) is true desc, rt.id limit 1
        ), 0)::int as "durationMs",
        case
          when coalesce(mf.has_explicit_tag, false) then ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`al.id`)}
          else r.explicit
        end as explicit,
        coalesce(mf.owned, false) as owned,
        own.id as "artworkId",
        own.color as "artworkColor",
        own.thumbhash as "artworkThumbhash"
      from items i
      join recordings r on r.id = i.recording_id
      left join albums al on al.id = i.album_id
      left join assets own on own.id = al.artwork_asset_id and ${servable('own')}
      left join files mf on mf.recording_id = r.id
      order by i.position, i.item_id`),
    explicitAllowed(share.userId),
  ])
  if (!header) throw shareNotFound()

  const fallbackIndices = new Set<number>()
  const coverlessIds = new Set<string>()
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!
    if (row.needsFallback) fallbackIndices.add(index)
    else if (!row.artworkId) coverlessIds.add(row.id)
  }

  // If a coverless track appears on another album that does have a cover, match alignedTrackSummaries' fallback.
  if (coverlessIds.size > 0) {
    const idArr = uuidArray([...coverlessIds])
    const withOtherCover = await db.execute<{ id: string }>(sql`
      select distinct x.recording_id as id from (
        select f.recording_id, f.album_id from media_files f
        where f.recording_id = any(${idArr}) and (f.missing_since is null or f.remote) and f.album_id is not null
        union all
        select rt.recording_id, rl.album_id from release_tracks rt join releases rl on rl.id = rt.release_id
        where rt.recording_id = any(${idArr})
      ) x
      join albums ca on ca.id = x.album_id and ca.merged_into_id is null
      join assets art on art.id = ca.artwork_asset_id and ${servable('art')}`)
    if (withOtherCover.length > 0) {
      const covered = new Set(withOtherCover.map((row) => row.id))
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!
        if (!row.artworkId && covered.has(row.id)) fallbackIndices.add(index)
      }
    }
  }

  let hydrated: Map<number, TrackSummary | null> | undefined
  if (fallbackIndices.size > 0) {
    const indices = [...fallbackIndices]
    const summaries = await alignedTrackSummaries(
      share.userId,
      indices.map((index) => ({ id: rows[index]!.id, albumId: rows[index]!.rawAlbumId })),
    )
    hydrated = new Map(indices.map((index, pos) => [index, summaries[pos] ?? null]))
  }

  const tracks: PublicShareTrack[] = []
  let durationMs = 0
  for (let index = 0; index < rows.length; index++) {
    let track: PublicShareTrack
    if (hydrated?.has(index)) {
      const summary = hydrated.get(index)
      if (!summary) continue
      track = publicTrack(summary, { disc: null, position: null }, false, allowsExplicit)
    } else {
      const row = rows[index]!
      track = {
        id: row.id,
        title: row.title,
        artistCredit: row.artistCredit,
        albumTitle: row.albumTitle,
        artwork: toArtwork(row.artworkId, row.artworkColor, row.artworkThumbhash),
        durationMs: row.durationMs,
        disc: null,
        position: null,
        explicit: row.explicit,
        available: row.owned && (allowsExplicit || row.explicit !== true),
      }
    }
    tracks.push(track)
    durationMs += track.durationMs
  }

  const artwork = toArtwork(header.artworkId, header.artworkColor, header.artworkThumbhash)
    ?? toArtwork(header.fallbackId, header.fallbackColor, header.fallbackThumbhash)
  // The name the owner gave it, and its cover; not who owns it.
  return {
    kind: 'playlist',
    title: header.name,
    artistCredit: null,
    year: null,
    artwork,
    tracks,
    durationMs,
    playback: settings.sharePlayback,
    expiresAt: share.expiresAt?.toISOString() ?? null,
    serverName: settings.serverName,
  }
}

/** `GET /share/:token`: the page for a live link. */
export async function publicShare(share: ShareRow): Promise<PublicShare> {
  const settings = await getServerSettings()
  if (share.kind === 'playlist') return publicPlaylistShare(share, settings)

  const refs = await shareTracks(share)
  // Summaries as the creator sees them; only the fields `publicTrack` copies leave the server.
  const [summaries, allowsExplicit] = await Promise.all([
    alignedTrackSummaries(share.userId, refs),
    explicitAllowed(share.userId),
  ])
  const onAlbum = share.kind === 'album'
  const tracks = refs.flatMap((ref, index) => {
    const summary = summaries[index]
    return summary ? [publicTrack(summary, ref, onAlbum, allowsExplicit)] : []
  })
  const durationMs = tracks.reduce((sum, track) => sum + track.durationMs, 0)
  const common = { tracks, durationMs, playback: settings.sharePlayback, expiresAt: share.expiresAt?.toISOString() ?? null, serverName: settings.serverName }

  if (share.kind === 'album') {
    const albumId = refs[0]?.albumId ?? (await resolveOne('albums', share.albumId!)) ?? share.albumId!
    const [album] = await albumSummaries([albumId])
    if (!album) throw shareNotFound()
    return { kind: 'album', title: album.title, artistCredit: album.artistCredit, year: album.year, artwork: album.artwork, ...common }
  }
  const [track] = summaries
  if (!track) throw shareNotFound()
  const [album] = track.album ? await albumSummaries([track.album.id]) : []
  return { kind: 'track', title: track.title, artistCredit: track.artistCredit, year: album?.year ?? null, artwork: track.album?.artwork ?? null, ...common }
}
