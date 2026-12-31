import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { heldFile, trackAvailability } from '../catalog/availability.js'
import { recordingNotBlocked } from '../catalog/blocked.js'
import { trackExplicit } from '../catalog/credits.js'
import { viewerFlags } from '../catalog/explicit.js'
import { uuidArray } from '../catalog/sql.js'
import { isNonSong } from './custom-filter.js'
import { playable } from './ranking.js'

/** As in the final mix filter, an album's release date can supply a missing year. */
export const albumYear = sql`coalesce(al.year, case when al.release_date ~ '^[0-9]{4}' then substring(al.release_date from 1 for 4)::int end)`

/** A discography entry can have artwork and a year long before we know any of its songs. */
export const hasCatalogTracks = sql`(
  coalesce((select true from releases rel join release_tracks rt on rt.release_id = rel.id where rel.album_id = al.id limit 1), false)
  or coalesce((select true from recordings r where r.album_hint_id = al.id and r.merged_into_id is null limit 1), false)
)`

export const hasHeldTrack = sql`coalesce((select true from media_files mf where mf.album_id = al.id
  and (mf.missing_since is null or mf.remote) and mf.recording_id is not null limit 1), false)`

export type DecadeAlbum = { id: string; trackIds: string[] }

/** Listener restrictions must stay outside the shared catalog cache. Check only the sampled
 * songs, including the same two recent skips that exclude a song from a preset on open. */
export async function visibleDecadeAlbums(userId: string, albums: DecadeAlbum[]) {
  if (albums.length === 0) return new Set<string>()
  const { allowsExplicit } = await viewerFlags(userId)
  // Stop at the first eligible song per album on this hot path.
  const values = sql.join(albums.map(a => sql`(${a.id}::uuid, ${uuidArray(a.trackIds)})`), sql`, `)
  const rows = await db.execute<{ id: string }>(sql`
    select a.id from (values ${values}) a(id, tracks)
    where exists (
      select 1 from unnest(a.tracks) s(id)
      join recordings r on r.id = s.id and r.merged_into_id is null
      where ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}
        ${allowsExplicit ? sql`` : sql`and ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`a.id`)} is not true`}
        and not exists (
          select 1 from plays p where p.user_id = ${userId} and p.recording_id = r.id
            and p.skipped and p.started_at > now() - interval '30 days' offset 1
        )
    )`)
  return new Set(rows.map(row => row.id))
}

/** Bounded album samples for the shared discovery cache. Check coverage without scheduling fetches. */
export async function decadeSamples(requester: boolean, sampleSize: number, era = { from: 1950, to: 2029 }) {
  // Start from the server's files for listeners who cannot request music. The catalog can
  // contain many thousands of unowned albums for a small collection.
  const rows = await db.execute<{ decade: number; albumCount: number; sampleAlbumIds: string[] }>(sql`
    with held as materialized (
      select distinct f.album_id as id from media_files f
      where f.album_id is not null and f.recording_id is not null and ${heldFile('f')}
    ), buckets as (
      select (floor(${albumYear} / 10.0) * 10)::int as decade, count(*)::int as "albumCount",
        array_agg(al.id order by (h.id is not null) desc, al.created_at desc, al.id) as ids
      from albums al
      ${requester ? sql`left join` : sql`join`} held h on h.id = al.id
      where al.merged_into_id is null and ${albumYear} between ${era.from} and ${era.to}
      group by 1
    )
    -- Check for track lists in sample order so we can stop as soon as the bucket is full.
    select decade, "albumCount", ${requester ? sql`array(
      select al.id from unnest(ids) al(id)
      where ${hasHeldTrack} or ${hasCatalogTracks}
      limit ${sampleSize}
    )` : sql`ids[1:${sampleSize}]`} as "sampleAlbumIds"
    from buckets order by decade desc`)
  if (!rows.length) return []

  const tracks = await db.execute<{ albumId: string; id: string; title: string; durationMs: number }>(sql`
    select a.id as "albumId", t.id, r.title,
      coalesce(r.duration_ms, (
        select rt.duration_ms from release_tracks rt
        join releases rel on rel.id = rt.release_id
        join albums al on al.id = rel.album_id
        where rt.recording_id = r.id and al.id = a.id
        order by (rel.id = al.canonical_release_id) is true desc, rt.id limit 1
      ), 0) as "durationMs"
    from unnest(${uuidArray(rows.flatMap(row => row.sampleAlbumIds))}) a(id)
    cross join lateral (
      (select distinct f.recording_id as id from media_files f
       where f.album_id = a.id and f.recording_id is not null and ${heldFile('f')}
       limit 12)
      ${requester ? sql`
      union
      (select distinct rt.recording_id as id from releases rel join release_tracks rt on rt.release_id = rel.id
       where rel.album_id = a.id limit 12)
      union
      (select r.id from recordings r where r.album_hint_id = a.id and r.merged_into_id is null limit 12)` : sql``}
    ) t
    join recordings r on r.id = t.id and r.merged_into_id is null`)
  const songs = tracks.filter(t => !isNonSong(t, { durationMaxSec: null }, false))
  const availability = await trackAvailability(songs.map(t => t.id), { schedule: false })
  const byAlbum = new Map<string, string[]>()
  for (const { id, albumId } of songs) {
    if (!playable({ availability: availability.get(id) ?? 'none', explicit: null }, requester, true)) continue
    const ids = byAlbum.get(albumId) ?? []
    ids.push(id)
    byAlbum.set(albumId, ids)
  }
  return rows.map(row => ({
    decade: row.decade,
    albumCount: row.albumCount,
    sampleAlbums: row.sampleAlbumIds.filter(id => byAlbum.has(id)).map(id => ({ id, trackIds: byAlbum.get(id)! })),
  }))
}
