import type { Listening, ListeningQuery } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { badRequest } from '../../lib/errors.js'
import { albumSummaries, alignedTrackSummaries, artistSummaries } from '../catalog/summaries.js'

type Rank = { key: string; id: string | null; name: string; credit: string | null; plays: number }
type Stats = Pick<Listening, 'plays' | 'msPlayed' | 'timeline'> & { artists: Rank[]; albums: Rank[]; tracks: (Rank & { albumId: string | null })[] }
type Window = { start: string; end: string; unit: Listening['unit'] }

const TOP = 10

/** The first local day of the period and today, as wall-clock dates in the zone; null when the user has played nothing. */
async function periodWindow(userId: string, { period, tz }: ListeningQuery): Promise<Window | null> {
  const today = sql`(now() at time zone ${tz})::date`
  if (period !== 'all') {
    const unit = period === 'year' ? 'month' : 'day'
    const start = period === 'week' ? sql`${today} - 6` : period === 'month' ? sql`${today} - 29` : sql`(date_trunc('month', ${today}) - interval '11 months')::date`
    const [row] = await db.execute<{ start: string; end: string }>(sql`select (${start})::text as start, (${today})::text as end`)
    return { ...row!, unit }
  }
  const [row] = await db.execute<{ start: string | null; end: string; long: boolean }>(sql`
    select first::text as start, (${today})::text as end, first < ${today} - interval '3 years' as long
    from (select (least(
      (select started_at from plays where user_id = ${userId} and not skipped order by started_at limit 1),
      (select started_at from history_imported_plays where user_id = ${userId} and play_id is null and not skipped order by started_at limit 1)
    ) at time zone ${tz})::date as first) f`)
  return row?.start ? { start: row.start, end: row.end, unit: row.long ? 'year' : 'month' } : null
}

/**
 * Plays are grouped by song, album and day, month or year first, so credits are joined to the few
 * thousand groups and never to each play. Days start at the zone's midnight, whatever the
 * offset was then. Exported for EXPLAIN in tests.
 */
export function listeningStatement(userId: string, tz: string, { start, end, unit }: Window): SQL {
  const inWindow = (at: SQL) => sql`${at} >= (${start}::date::timestamp at time zone ${tz}) and ${at} < now()`
  const bucket = (at: SQL) => sql`date_trunc(${unit}, ${at} at time zone ${tz})::date`
  return sql`
    with grouped as materialized (
      select p.recording_id, p.album_id, null::text as track_key, null::text as artist_key, null::text as album_key,
        null::text as title, null::text as artist, null::text as album,
        ${bucket(sql`p.started_at`)} as bucket, count(*)::int as plays, sum(p.ms_played)::float8 as ms
      from plays p
      where p.user_id = ${userId} and not p.skipped and ${inWindow(sql`p.started_at`)}
      group by p.recording_id, p.album_id, 9
      union all
      select null, null, i.track_key, i.artist_key, i.album_key, min(i.title), min(i.artist), min(i.album),
        ${bucket(sql`i.started_at`)}, count(*)::int, coalesce(sum(i.ms_played), 0)::float8
      from history_imported_plays i
      where i.user_id = ${userId} and i.play_id is null and not i.skipped and ${inWindow(sql`i.started_at`)}
      group by i.track_key, i.artist_key, i.album_key, 9
    ),
    timeline as (
      select slot::date::text as date, coalesce(sum(g.plays), 0)::int as plays, coalesce(sum(g.ms), 0)::float8 as "msPlayed"
      from generate_series(date_trunc(${unit}, ${start}::date::timestamp), ${end}::date::timestamp, ('1 ' || ${unit}::text)::interval) slot
      left join grouped g on g.bucket = slot::date
      group by slot order by slot
    ),
    songs as (
      select recording_id, artist_key, min(artist) as artist, sum(plays) as plays, sum(ms) as ms from grouped group by recording_id, artist_key
    ),
    -- An imported name is the catalog's artist only when exactly one has it.
    named as (
      select k.artist_key, (array_agg(a.id))[1] as id from (select distinct artist_key from songs where artist_key is not null) k
      join artists a on a.name_key = k.artist_key and a.merged_into_id is null
      group by k.artist_key having count(*) = 1
    ),
    credited as (
      select coalesce(a.id::text, 'text:' || coalesce(s.artist_key, split_part(r.match_key, '|', 1))) as key, a.id,
        coalesce(a.name, r.artist_credit, s.artist) as name, s.plays, s.ms
      from songs s
      left join recordings r on r.id = s.recording_id
      left join named n on n.artist_key = s.artist_key
      left join lateral (select distinct artist_id from recording_artists where recording_id = s.recording_id) credit on true
      left join artists a on a.id = coalesce(credit.artist_id, r.primary_artist_id, n.id)
    ),
    top_artists as (
      select key, id, min(name) as name, null::text as credit, sum(plays)::int as plays
      from credited group by key, id order by plays desc, sum(ms) desc, key limit ${TOP}
    ),
    album_plays as (
      select album_id, album_key, min(album) as name, min(artist) as credit, sum(plays)::int as plays, sum(ms) as ms
      from grouped where album_id is not null or album_key is not null
      group by album_id, album_key order by plays desc, ms desc, album_id, album_key limit ${TOP}
    ),
    track_plays as (
      select recording_id, track_key, (array_agg(album_id order by plays desc, album_id))[1] as album_id,
        min(title) as name, min(artist) as credit, sum(plays)::int as plays, sum(ms) as ms
      from grouped group by recording_id, track_key order by plays desc, ms desc, recording_id, track_key limit ${TOP}
    )
    select
      (select coalesce(sum(plays), 0)::int from timeline) as plays,
      (select coalesce(sum("msPlayed"), 0)::float8 from timeline) as "msPlayed",
      (select coalesce(json_agg(t), '[]') from timeline t) as timeline,
      (select coalesce(json_agg(t), '[]') from top_artists t) as artists,
      (select coalesce(json_agg(json_build_object('key', coalesce(t.album_id::text, 'text:' || t.album_key), 'id', t.album_id,
        'name', coalesce(a.title, t.name), 'credit', coalesce(a.artist_credit, t.credit), 'plays', t.plays) order by t.plays desc, t.ms desc, t.album_id, t.album_key), '[]')
        from album_plays t left join albums a on a.id = t.album_id) as albums,
      (select coalesce(json_agg(json_build_object('key', coalesce(t.recording_id::text, 'text:' || t.track_key), 'id', t.recording_id,
        'albumId', t.album_id, 'name', coalesce(r.title, t.name), 'credit', coalesce(r.artist_credit, t.credit), 'plays', t.plays) order by t.plays desc, t.ms desc, t.recording_id, t.track_key), '[]')
        from track_plays t left join recordings r on r.id = t.recording_id) as tracks`
}

/** `22023`: Postgres does not know the time zone. */
const unknownZone = (error: unknown): boolean => {
  const { code, cause } = (error ?? {}) as { code?: string; cause?: unknown }
  return code === '22023' || (cause !== undefined && unknownZone(cause))
}

/** What the user played in a period: totals, a timeline and their top artists, albums and songs. */
export async function getListening(userId: string, query: ListeningQuery): Promise<Listening> {
  const window = await periodWindow(userId, query).catch((error: unknown) => {
    throw unknownZone(error) ? badRequest('This server does not know that time zone', 'invalid_time_zone') : error
  })
  if (!window) return { plays: 0, msPlayed: 0, unit: 'month', timeline: [], artists: [], albums: [], tracks: [] }
  const [stats] = await db.execute<Stats>(listeningStatement(userId, query.tz, window))
  const { artists, albums, tracks, ...totals } = stats!
  const [artistRows, albumRows, trackRows] = await Promise.all([
    artistSummaries(artists.flatMap(({ id }) => id ?? []), userId),
    albumSummaries(albums.flatMap(({ id }) => id ?? [])),
    alignedTrackSummaries(userId, tracks.flatMap(({ id, albumId }) => (id ? [{ id, albumId }] : []))),
  ])
  const artistById = new Map(artistRows.map(artist => [artist.id, artist]))
  const albumById = new Map(albumRows.map(album => [album.id, album]))
  let next = 0
  return {
    ...totals,
    unit: window.unit,
    artists: artists.map(({ key, id, name, plays }) => ({ key, name, plays, artist: (id && artistById.get(id)) || null })),
    albums: albums.map(({ key, id, name, credit, plays }) => ({ key, name, credit, plays, album: (id && albumById.get(id)) || null })),
    tracks: tracks.map(({ key, id, name, credit, plays }) => ({ key, name, credit, plays, track: (id && trackRows[next++]) || null })),
  }
}
