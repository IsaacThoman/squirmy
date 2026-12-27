import { playlistVisibleTo } from '../userdata/playlist-access.js'
import type { CreditSearchResult, PlaylistSummary, SearchFacets, TrackCredit } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { recordingHeld } from '../catalog/availability.js'
import { recordingIsMember } from '../catalog/library.js'
import { trackSummaries } from '../catalog/summaries.js'
import { playlistSummaries } from '../userdata/playlists.js'
import { searchFacetConditions } from './facets.js'
import { searchIndexValidity } from './indexes.js'
import { hasUnicode, prefixEnd } from './keys.js'
import { fuzzyName, nameSimilarity, seqScanOff } from './library.js'

export async function searchPlaylists(userId: string, key: string, limit: number, offset: number): Promise<PlaylistSummary[]> {
  // Each user's playlists are bounded; visibility is checked before scoring or paging.
  const similarity = hasUnicode(key)
    ? sql`search_unicode_score(search_unicode_bigrams(${key}), search_unicode_bigrams(name_key))`
    : sql`word_similarity(${key}, name_key)`
  const rows = await db.execute<{ id: string }>(sql`
    with visible as materialized (
      select id, search_name_key(name) as name_key
      from playlists p where ${playlistVisibleTo(userId)}
    )
    select id from visible
    where starts_with(name_key, ${key}) or strpos(' ' || name_key, ${` ${key}`}) > 0
      or (${[...key].length}::int >= 3 and ${similarity} >= 0.55)
    order by (name_key = ${key}) desc, starts_with(name_key, ${key}) desc, ${similarity} desc, name_key, id
    limit ${limit} offset ${offset}`)
  return playlistSummaries(rows.map(({ id }) => id), userId)
}

export async function searchCredits(
  userId: string, key: string, limit: number, offset: number, scope: 'library' | 'server', facets: SearchFacets,
): Promise<CreditSearchResult[]> {
  const unicodeIndexed = !hasUnicode(key) || (await searchIndexValidity(['artists_name_key_unicode'])).get('artists_name_key_unicode')
  const hasFuzzy = Boolean(unicodeIndexed) && (hasUnicode(key) || key.length >= 3)
  const fuzzy = hasFuzzy ? fuzzyName(key, sql`a.name_key`) : sql`false`
  const similarity = nameSimilarity(key, sql`a.name_key`)
  const eligible = scope === 'server' ? recordingHeld('t.id') : recordingIsMember('t.id', userId)
  const end = prefixEnd(key)
  // Keep candidate artists bounded so broad queries ("artist") do not join tens of thousands
  // of credit rows and build jsonb_agg objects for every recording before taking one page.
  const artistLimit = Math.min(500, Math.max(50, limit + offset))
  const poolLimit = Math.min(500, Math.max(50, (limit + offset) * 2))
  // A larger fuzzy limit keeps Postgres on the trigram GIN index instead of scanning artists_pkey.
  const fuzzyLimit = Math.min(500, Math.max(200, (limit + offset) * 2))
  // Every prefix match strictly outranks every non-prefix fuzzy match (1 + sim > sim), so
  // skip the fuzzy branch whenever the prefix branch already fills `artistLimit`.
  const fuzzyBranch = hasFuzzy
    ? sql`union all
      (select a.id, a.name, a.name_key from artists a
       where (select count(*) from prefix_artists) < ${artistLimit}
         and a.merged_into_id is null and ${fuzzy}
         and not (a.name_key collate "C" >= ${key} and a.name_key collate "C" < ${end})
         and exists (select 1 from recording_credits c where c.artist_id = a.id and c.role in ('composer', 'producer'))
       limit ${fuzzyLimit})`
    : sql``
  const rows = await db.transaction(async (tx) => {
    await tx.execute(seqScanOff)
    return tx.execute<{ id: string; matched: TrackCredit[] }>(sql`
      with prefix_artists as materialized (
        select a.id, a.name, a.name_key from artists a
        where a.merged_into_id is null
          and a.name_key collate "C" >= ${key} and a.name_key collate "C" < ${end}
          and exists (select 1 from recording_credits c where c.artist_id = a.id and c.role in ('composer', 'producer'))
        order by a.name_key collate "C"
        limit ${poolLimit}
      ),
      artist_pool as (
        select id, name, name_key from prefix_artists
        ${fuzzyBranch}
      ),
      matched_artists as materialized (
        select a.id, a.name, a.name_key,
          (case when a.name_key = ${key} then 2 when starts_with(a.name_key, ${key}) then 1 else 0 end) + ${similarity} as score
        from artist_pool a
        order by score desc, a.name_key, a.id
        limit ${artistLimit}
      ),
      matches as materialized (
        select distinct coalesce(c.recording_id, f.recording_id) as recording_id,
          a.id as artist_id, a.name, c.role, a.score
        from matched_artists a join recording_credits c on c.artist_id = a.id and c.role in ('composer', 'producer')
        left join media_files f on f.id = c.file_id and (f.missing_since is null or f.remote)
        where c.recording_id is not null or f.recording_id is not null
      ),
      top_recs as materialized (
        select t.id, t.title_key, max(m.score) as max_score
        from matches m join recordings t on t.id = m.recording_id
        where t.merged_into_id is null and ${eligible} and ${searchFacetConditions('track', 't', userId, facets)}
        group by t.id, t.title_key
        order by max_score desc, t.title_key, t.id
        limit ${limit} offset ${offset}
      )
      select tr.id, jsonb_agg(jsonb_build_object('artist', jsonb_build_object('id', m.artist_id, 'name', m.name), 'role', m.role)
        order by m.score desc, m.name, m.role, m.artist_id) as matched
      from top_recs tr join matches m on m.recording_id = tr.id
      group by tr.id, tr.max_score, tr.title_key
      order by tr.max_score desc, tr.title_key, tr.id`)
  })
  const tracks = await trackSummaries(userId, rows.map(({ id }) => ({ id })))
  const byId = new Map(tracks.map((track) => [track.id, track]))
  return rows.flatMap(({ id, matched }) => {
    const track = byId.get(id)
    return track ? [{ track, matched }] : []
  })
}
