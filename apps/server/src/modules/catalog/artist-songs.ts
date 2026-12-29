import type { ArtistSongsQuery, PageQuery, TrackPage } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db, type Executor } from '../../database/client.js'
import { notFound } from '../../lib/errors.js'
import { after, cursorKeys, orderBy, toPage, type Ordering } from './pagination.js'
import { resolveOne } from './redirects.js'
import { completedPlay } from './sql.js'
import { trackSummaries } from './summaries.js'

const TOP_TRACKS = 10

/**
 * The artist's top tracks: its stored list in rank order (rows merged since followed to
 * the row they became, a title listed twice shown once), else its tracks ranked by
 * completed plays on this server, then popularity.
 */
export async function topTrackIds(artistId: string, executor: Executor = db): Promise<string[]> {
  const listed = await executor.execute<{ id: string; titleKey: string }>(sql`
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
  const rows = await executor.execute<{ id: string }>(sql`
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

export async function artistSongIds(userId: string, artistId: string, kind: ArtistSongsQuery['kind'], executor: Executor = db): Promise<string[]> {
  if (kind === 'top') return topTrackIds(artistId, executor)
  const personal = kind === 'liked'
    ? sql`select l.entity_id as id, l.created_at as recent, 1 as plays from likes l
        where l.user_id = ${userId} and l.entity_type = 'recording'
          and l.entity_id in (${artistRecordings(artistId)})`
    : sql`select p.recording_id as id, max(p.started_at) as recent, count(*) as plays from plays p
        where p.user_id = ${userId} and ${completedPlay('p')}
          and p.recording_id in (${artistRecordings(artistId)})
        group by p.recording_id`
  const rows = await executor.execute<{ id: string }>(sql`
    select r.id from (${personal}) songs join recordings r on r.id = songs.id
    where r.merged_into_id is null
    order by songs.plays desc, songs.recent desc, r.id desc`)
  return rows.map(row => row.id)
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
