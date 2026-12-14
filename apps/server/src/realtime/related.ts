/**
 * What an invalidation of albums makes stale in the read cache (`lib/read-cache.ts`)
 * beyond the reads that show them. The cache drops an entity key's reads by id: the reads
 * whose body names the album, and its own page. Two kinds of read can change without
 * naming it yet:
 * - pages that list it: its artists' pages (their discography, Appears on, composed or
 *   produced), and the pages of the editions of its release group (their other versions);
 * - lists filtered by what enrichment writes (genre, year, type), and Home: for an album in
 *   someone's library, those lists and Home are dropped by root, as before.
 * Clients are told only the keys; this is for the server's own cache.
 */
import { sql } from 'drizzle-orm'
import { db } from '../database/client.js'

export type RelatedReads = {
  /** Artists and albums whose own pages are dropped. */
  ids: string[]
  /** Key roots dropped as a whole, for every target. */
  roots: string[]
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** More pages than this, and the roots of artist and album pages are dropped instead. */
const maxIds = 120

/** The albums named by entity keys (`['album', id]`), unless a key drops all albums anyway. */
function albumIds(keys: readonly (readonly unknown[])[]): string[] {
  if (keys.some((key) => key[0] === 'album' && key.length === 1)) return []
  return [...new Set(keys.flatMap((key) => key[0] === 'album' && typeof key[1] === 'string' && uuid.test(key[1]) ? [key[1]] : []))]
}

/** What else these keys make stale; null when nothing. Throws on a database error. */
export async function relatedReads(keys: readonly (readonly unknown[])[]): Promise<RelatedReads | null> {
  const albums = albumIds(keys)
  if (albums.length === 0) return null
  const ids = sql`array[${sql.join(albums.map((id) => sql`${id}`), sql`, `)}]::uuid[]`
  const [row] = await db.execute<{ ids: string[] | null; held: boolean }>(sql`
    with changed as (select a.id, a.edition_of_id, a.primary_artist_id from albums a where a.id = any(${ids}))
    select array(
      select distinct id from (
        select aa.artist_id as id from album_artists aa where aa.album_id = any(${ids})
        union select primary_artist_id from changed
        union select ra.artist_id from releases rl
          join release_tracks rt on rt.release_id = rl.id
          join recording_artists ra on ra.recording_id = rt.recording_id
          where rl.album_id = any(${ids})
        union select rc.artist_id from releases rl
          join release_tracks rt on rt.release_id = rl.id
          join recording_credits rc on rc.recording_id = rt.recording_id
          where rl.album_id = any(${ids})
        union select edition_of_id from changed
        union select e.id from albums e
          where e.merged_into_id is null
            and (e.edition_of_id = any(${ids}) or e.edition_of_id in (select edition_of_id from changed))
      ) pages where id is not null
    )::text[] as ids,
    exists (select 1 from media_files f where f.album_id = any(${ids}) and (f.missing_since is null or f.remote))
      or exists (select 1 from likes l where l.entity_type = 'album' and l.entity_id = any(${ids})) as held`)
  const pages = (row?.ids ?? []).filter((id) => !albums.includes(id))
  const roots = row?.held ? ['library', 'home'] : []
  if (pages.length > maxIds) return { ids: [], roots: [...roots, 'artist', 'album'] }
  return pages.length + roots.length > 0 ? { ids: pages, roots } : null
}
