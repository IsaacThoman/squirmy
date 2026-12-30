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
 * The artist's top tracks: its stored list in rank order (rows merged since followed to
 * the row they became, a title listed twice shown once), else its tracks ranked by
 * completed plays on this server, then popularity.
 */
export async function topTrackIds(artistId: string): Promise<string[]> {
  const listed = await db.execute<{ id: string; titleKey: string }>(sql`
    select coalesce(r.merged_into_id, r.id) as id, r.title_key as "titleKey" from artist_top_tracks t
    join recordings r on r.id = t.recording_id
    -- A list stored under a row merged into this one counts until the artist is fetched again.
    where t.artist_id in (select ${artistId}::uuid union select id from artists where merged_into_id = ${artistId})
    order by t.artist_id = ${artistId} desc, t.position`)
  if (listed.length > 0) {
    const seen = new Set<string>()
    const ids: string[] = []
    for (const row of listed) {
      if (seen.has(row.id) || seen.has(`title:${row.titleKey}`)) continue
      seen.add(row.id)
      seen.add(`title:${row.titleKey}`)
      ids.push(row.id)
      if (ids.length === TOP_TRACKS) break
    }
    return ids
  }
  const rows = await db.execute<{ id: string }>(sql`
    select r.id from recordings r
    where r.merged_into_id is null
      and r.id in (${artistRecordings(artistId)})
    order by (select count(*) from plays p where p.recording_id = r.id and p.completed) desc,
      r.popularity desc nulls last, r.title_key, r.id
    limit ${TOP_TRACKS}`)
  return rows.map((row) => row.id)
}

/** Include featured performances as well as lead credits, once per recording. */
function artistRecordings(artistId: string) {
  return sql`select ra.recording_id from recording_artists ra where ra.artist_id = ${artistId}
    union select led.id from recordings led where led.primary_artist_id = ${artistId}`
}

export async function artistSongIds(userId: string, artistId: string, kind: ArtistSongsQuery['kind']): Promise<string[]> {
  if (kind === 'top') return topTrackIds(artistId)
  const personal = kind === 'liked'
    ? sql`select l.entity_id as id, l.created_at as recent, 1 as plays from likes l
        where l.user_id = ${userId} and l.entity_type = 'recording'
          and l.entity_id in (${artistRecordings(artistId)})`
    : sql`select p.recording_id as id, max(p.started_at) as recent, count(*) as plays from plays p
        where p.user_id = ${userId} and ${completedPlay('p')}
          and p.recording_id in (${artistRecordings(artistId)})
        group by p.recording_id`
  const rows = await db.execute<{ id: string }>(sql`
    select r.id from (${personal}) songs join recordings r on r.id = songs.id
    where r.merged_into_id is null
    order by songs.plays desc, songs.recent desc, r.id desc`)
  return rows.map(row => row.id)
}

/**
 * Mix-sync batch variant of `topTrackIds` across multiple artists: normalizes input UUIDs
 * before dedup/lookup, runs one query for stored `artist_top_tracks` lists (preserving
 * merged-artist priority, `title_key`/id dedup and `TOP_TRACKS`), and at most one fallback
 * query across artists lacking a stored list.
 */
export async function topTrackIdsByArtist(artistIds: readonly string[], executor: Executor = db): Promise<Map<string, string[]>> {
  const normalized = [...new Set(artistIds.map((id) => id.toLowerCase()))]
  const byLower = new Map<string, string[]>()
  if (normalized.length === 0) return new Map()

  const idArray = uuidArray(normalized)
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
    const key = row.artistId.toLowerCase()
    let ids = byLower.get(key)
    let seen = seenByArtist.get(key)
    if (!ids) {
      ids = []
      seen = new Set()
      byLower.set(key, ids)
      seenByArtist.set(key, seen)
    }
    if (ids.length >= TOP_TRACKS) continue
    if (seen!.has(row.id) || seen!.has(`title:${row.titleKey}`)) continue
    seen!.add(row.id)
    seen!.add(`title:${row.titleKey}`)
    ids.push(row.id)
  }

  const missing = normalized.filter((id) => !byLower.has(id))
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
      const key = row.artistId.toLowerCase()
      const ids = byLower.get(key)
      if (ids) ids.push(row.id)
      else byLower.set(key, [row.id])
    }
  }

  const result = new Map<string, string[]>()
  for (const id of artistIds) result.set(id, [...(byLower.get(id.toLowerCase()) ?? [])])
  return result
}

/**
 * Mix-sync batch variant of `artistSongIds(..., 'most-listened')`: drives from the requested
 * artists' unmerged recordings before joining `plays`, avoiding scanning the user's full
 * listening history across unrelated artists.
 */
export async function mostListenedTrackIdsByArtist(
  userId: string,
  artistIds: readonly string[],
  executor: Executor = db,
): Promise<Map<string, string[]>> {
  const normalized = [...new Set(artistIds.map((id) => id.toLowerCase()))]
  const byLower = new Map<string, string[]>(normalized.map((id) => [id, []]))
  if (normalized.length === 0) return new Map()

  const idArray = uuidArray(normalized)
  const rows = await executor.execute<{ artistId: string; id: string }>(sql`
    with candidates as materialized (
      select distinct a.artist_id, r.id as recording_id
      from (
        select ra.artist_id, ra.recording_id
        from recording_artists ra
        where ra.artist_id = any(${idArray})
        union all
        select led.primary_artist_id as artist_id, led.id as recording_id
        from recordings led
        where led.primary_artist_id = any(${idArray})
      ) a
      join recordings r on r.id = a.recording_id
      where r.merged_into_id is null
    ),
    distinct_recs as (
      select distinct recording_id from candidates
    ),
    played as (
      select p.recording_id, max(p.started_at) as recent, count(*)::int as plays
      from distinct_recs d
      join plays p on p.user_id = ${userId} and p.recording_id = d.recording_id and ${completedPlay('p')}
      group by p.recording_id
    )
    select c.artist_id as "artistId", c.recording_id as id
    from candidates c
    join played s on s.recording_id = c.recording_id
    order by c.artist_id, s.plays desc, s.recent desc, c.recording_id desc`)
  for (const row of rows) byLower.get(row.artistId.toLowerCase())?.push(row.id)

  const result = new Map<string, string[]>()
  for (const id of artistIds) result.set(id, [...(byLower.get(id.toLowerCase()) ?? [])])
  return result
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
