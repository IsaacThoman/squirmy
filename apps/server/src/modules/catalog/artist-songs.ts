import type { ArtistSongsQuery, PageQuery, TrackPage } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db, type Executor } from '../../database/client.js'
import { notFound } from '../../lib/errors.js'
import { after, cursorKeys, orderBy, toPage, type Ordering } from './pagination.js'
import { resolveOne } from './redirects.js'
import { completedPlay, uuidArray } from './sql.js'
import { trackSummaries } from './summaries.js'

const TOP_TRACKS = 10

/**
 * Each artist's top tracks in rank order, batched across `artistIds`: one query for stored
 * `artist_top_tracks` lists (following merged artist rows and deduplicating by recording id
 * and `title_key`, capped at `TOP_TRACKS`), plus at most one fallback query across artists
 * lacking a stored list (ranked by completed plays, popularity, `title_key`, id).
 */
export async function topTrackIdsByArtist(artistIds: readonly string[], executor: Executor = db): Promise<Map<string, string[]>> {
  const uniqueIds = [...new Set(artistIds)]
  const result = new Map<string, string[]>()
  if (uniqueIds.length === 0) return result

  const idArray = uuidArray(uniqueIds)
  const listed = await executor.execute<{ artistId: string; id: string; titleKey: string }>(sql`
    with targets as (
      select a.id as target_id, a.id as source_id, 0 as priority
      from unnest(${idArray}) a(id)
      union all
      select a.merged_into_id as target_id, a.id as source_id, 1 as priority
      from artists a
      where a.merged_into_id = any(${idArray})
    )
    select tg.target_id as "artistId", coalesce(r.merged_into_id, r.id) as id, r.title_key as "titleKey"
    from targets tg
    join artist_top_tracks t on t.artist_id = tg.source_id
    join recordings r on r.id = t.recording_id
    order by tg.target_id, tg.priority, t.position`)

  const seenByArtist = new Map<string, Set<string>>()
  for (const row of listed) {
    let ids = result.get(row.artistId)
    let seen = seenByArtist.get(row.artistId)
    if (!ids) {
      ids = []
      seen = new Set()
      result.set(row.artistId, ids)
      seenByArtist.set(row.artistId, seen)
    }
    if (ids.length >= TOP_TRACKS) continue
    if (seen!.has(row.id) || seen!.has(`title:${row.titleKey}`)) continue
    seen!.add(row.id)
    seen!.add(`title:${row.titleKey}`)
    ids.push(row.id)
  }

  const missing = uniqueIds.filter((id) => !result.has(id))
  if (missing.length > 0) {
    const missingArray = uuidArray(missing)
    const fallback = await executor.execute<{ artistId: string; id: string }>(sql`
      with candidates as materialized (
        select distinct a.artist_id, r.id, r.popularity, r.title_key
        from (
          select ra.artist_id, ra.recording_id
          from recording_artists ra
          where ra.artist_id = any(${missingArray})
          union all
          select led.primary_artist_id as artist_id, led.id as recording_id
          from recordings led
          where led.primary_artist_id = any(${missingArray})
        ) a
        join recordings r on r.id = a.recording_id
        where r.merged_into_id is null
      ),
      play_counts as (
        select p.recording_id, count(*)::int as plays
        from plays p
        where p.completed and p.recording_id in (select distinct id from candidates)
        group by p.recording_id
      ),
      ranked as (
        select c.artist_id as "artistId", c.id,
          row_number() over (
            partition by c.artist_id
            order by coalesce(pc.plays, 0) desc, c.popularity desc nulls last, c.title_key, c.id
          ) as rn
        from candidates c
        left join play_counts pc on pc.recording_id = c.id
      )
      select "artistId", id from ranked where rn <= ${TOP_TRACKS} order by "artistId", rn`)
    for (const row of fallback) {
      const ids = result.get(row.artistId)
      if (ids) ids.push(row.id)
      else result.set(row.artistId, [row.id])
    }
  }

  for (const id of uniqueIds) if (!result.has(id)) result.set(id, [])
  return result
}

/**
 * The artist's top tracks: its stored list in rank order (rows merged since followed to
 * the row they became, a title listed twice shown once), else its tracks ranked by
 * completed plays on this server, then popularity.
 */
export async function topTrackIds(artistId: string, executor: Executor = db): Promise<string[]> {
  return (await topTrackIdsByArtist([artistId], executor)).get(artistId) ?? []
}

/** Include featured performances as well as lead credits, once per recording. */
function artistRecordings(artistId: string) {
  return sql`select ra.recording_id from recording_artists ra where ra.artist_id = ${artistId}
    union select led.id from recordings led where led.primary_artist_id = ${artistId}`
}

/**
 * Batched `most-listened` track lists for `userId` across `artistIds`, ordered per artist by
 * completed play count, most recent play, and recording id (matching `artistSongIds`).
 */
export async function mostListenedTrackIdsByArtist(
  userId: string,
  artistIds: readonly string[],
  executor: Executor = db,
): Promise<Map<string, string[]>> {
  const uniqueIds = [...new Set(artistIds)]
  const result = new Map<string, string[]>(uniqueIds.map((id) => [id, []]))
  if (uniqueIds.length === 0) return result

  const idArray = uuidArray(uniqueIds)
  const rows = await executor.execute<{ artistId: string; id: string }>(sql`
    with played as materialized (
      select p.recording_id as id, max(p.started_at) as recent, count(*) as plays
      from plays p
      where p.user_id = ${userId} and ${completedPlay('p')}
      group by p.recording_id
    ),
    matched as (
      select distinct a.artist_id, r.id, s.plays, s.recent
      from played s
      join recordings r on r.id = s.id
      cross join lateral (
        select r.primary_artist_id as artist_id where r.primary_artist_id = any(${idArray})
        union all
        select ra.artist_id from recording_artists ra
        where ra.recording_id = r.id and ra.artist_id = any(${idArray})
      ) a
      where r.merged_into_id is null
    )
    select artist_id as "artistId", id
    from matched
    order by artist_id, plays desc, recent desc, id desc`)
  for (const row of rows) result.get(row.artistId)?.push(row.id)
  return result
}

/**
 * Batched `liked` track lists for `userId` across `artistIds`, ordered per artist newest-liked
 * first (matching `artistSongIds`).
 */
export async function likedTrackIdsByArtist(
  userId: string,
  artistIds: readonly string[],
  executor: Executor = db,
): Promise<Map<string, string[]>> {
  const uniqueIds = [...new Set(artistIds)]
  const result = new Map<string, string[]>(uniqueIds.map((id) => [id, []]))
  if (uniqueIds.length === 0) return result

  const idArray = uuidArray(uniqueIds)
  const rows = await executor.execute<{ artistId: string; id: string }>(sql`
    with liked as materialized (
      select l.entity_id as id, l.created_at as recent
      from likes l
      where l.user_id = ${userId} and l.entity_type = 'recording'
    ),
    matched as (
      select distinct a.artist_id, r.id, s.recent
      from liked s
      join recordings r on r.id = s.id
      cross join lateral (
        select r.primary_artist_id as artist_id where r.primary_artist_id = any(${idArray})
        union all
        select ra.artist_id from recording_artists ra
        where ra.recording_id = r.id and ra.artist_id = any(${idArray})
      ) a
      where r.merged_into_id is null
    )
    select artist_id as "artistId", id
    from matched
    order by artist_id, recent desc, id desc`)
  for (const row of rows) result.get(row.artistId)?.push(row.id)
  return result
}

export async function artistSongIds(userId: string, artistId: string, kind: ArtistSongsQuery['kind'], executor: Executor = db): Promise<string[]> {
  if (kind === 'top') return topTrackIds(artistId, executor)
  if (kind === 'liked') return (await likedTrackIdsByArtist(userId, [artistId], executor)).get(artistId) ?? []
  return (await mostListenedTrackIdsByArtist(userId, [artistId], executor)).get(artistId) ?? []
}

const artistLikedOrdering = (artistId: string): Ordering => ({
  name: `artist:liked:${artistId}`,
  keys: [
    { expression: sql.raw('l.created_at'), type: 'timestamptz', descending: true },
    { expression: sql.raw('r.id'), type: 'uuid', descending: true },
  ],
})

/**
 * One page of `userId`'s liked tracks by `id`, newest first. Follows artist merge redirects
 * and uses keyset pagination so unliking a previous page's boundary item still pages smoothly.
 */
export async function listArtistLikedTracks(userId: string, id: string, query: PageQuery): Promise<TrackPage> {
  const artistId = await resolveOne('artists', id)
  if (!artistId) throw notFound('No such artist', 'artist_not_found')
  const ordering = artistLikedOrdering(artistId)
  const rows = await db.execute<{ id: string; cursorKeys: string[] }>(sql`
    select r.id, ${cursorKeys(ordering)} from likes l
    join recordings r on r.id = l.entity_id
    where l.user_id = ${userId} and l.entity_type = 'recording'
      and r.merged_into_id is null
      and l.entity_id in (${artistRecordings(artistId)})
      and ${after(ordering, query.cursor)}
    order by ${orderBy(ordering)} limit ${query.limit + 1}`)
  const ids = rows.slice(0, query.limit).map((row) => row.id)
  const items = await trackSummaries(userId, ids.map((trackId) => ({ id: trackId })))
  return toPage(ordering, rows, query.limit, items)
}
