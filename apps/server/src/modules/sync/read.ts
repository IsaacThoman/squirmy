import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { collectionCounts } from '../catalog/availability.js'
import { albumIsMember, artistIsMember, recordingIsMember } from '../catalog/library.js'
import { uuidArray } from '../catalog/sql.js'
import { savedSyncMixTrackIds } from '../radio/index.js'
import { playlistVisibleTo } from '../userdata/playlist-access.js'
import type { SyncEntry } from './log.js'

// Apart from log.ts, which realtime imports: these helpers reach most of the catalog, and
// realtime must not import them (modules that announce changes import realtime).

export const changeLimit = 2_000
type LoggedEntry = { entity: SyncEntry['entity']; id: string | null; userTargeted: boolean; seq: string; earliest: string }

export async function readLog(userId: string, since: string) {
  return db.transaction(async (tx) => {
    const [state] = await tx.execute<{ seq: string; pruned: string }>(sql`
      select current_seq::text as seq, pruned_through::text as pruned from sync_log_state where id = 1`)
    const seq = state?.seq ?? '0'
    if (BigInt(since) < BigInt(state?.pruned ?? '0') || BigInt(since) > BigInt(seq)) return { seq, entries: null }
    if (BigInt(since) === BigInt(seq)) return { seq, entries: [] }
    const [globalTracks] = await tx.execute<{ found: boolean }>(sql`
      select exists (
        select 1 from sync_changes where seq > ${BigInt(since)} and user_id is null and entity = 'track'
      ) as found`)
    const hasGlobalTracks = Boolean(globalTracks?.found)
    const pendingGlobalTracks = sql`
      select distinct entity_id as id
      from sync_changes
      where seq > ${BigInt(since)} and user_id is null and entity = 'track' and entity_id is not null`
    const mixTrackIds = hasGlobalTracks
      ? await savedSyncMixTrackIds(userId, tx, pendingGlobalTracks)
      : []
    if (mixTrackIds.length > changeLimit) return { seq, entries: null }
    const savedMixTracksCte = mixTrackIds.length > 0
      ? sql`,
      saved_mix_tracks as (
        select distinct recording_id from unnest(${uuidArray(mixTrackIds)}) as t(recording_id)
      )`
      : sql``
    const savedMixTracksJoin = mixTrackIds.length > 0
      ? sql`left join saved_mix_tracks smt on g.entity = 'track' and smt.recording_id = g.entity_id`
      : sql``
    const savedMixTrackPredicate = mixTrackIds.length > 0
      ? sql`smt.recording_id is not null or `
      : sql``
    // Rows for everyone count only where they touch this user's library (or name what is
    // gone, which any library may hold): a busy server's changes elsewhere must neither fill
    // the limit nor be read again on every pull.
    const entries = await tx.execute<LoggedEntry>(sql`
      with grouped as (
        select entity, entity_id, bool_or(user_id is not null) as user_targeted, max(seq) as seq, min(created_at) as earliest
        from sync_changes
        where seq > ${BigInt(since)} and (user_id = ${userId} or user_id is null)
        group by entity, entity_id
      )${savedMixTracksCte}
      select g.entity, g.entity_id as id, g.user_targeted as "userTargeted", g.seq::text as seq, g.earliest::text as earliest
      from grouped g
      ${savedMixTracksJoin}
      -- A playlist sent to everyone is a public one, which every library lists, or one that
      -- stopped being public, which every library must drop.
      where g.user_targeted or g.entity in ('resync', 'likes', 'playlists', 'playlist')
        or (g.entity = 'library' and ${collectionCounts(userId)})
        or (g.entity = 'album' and (${albumIsMember('g.entity_id', userId)}
          or not exists (select 1 from albums live where live.id = g.entity_id and live.merged_into_id is null)))
        or (g.entity = 'artist' and (${artistIsMember('g.entity_id', userId)}
          or not exists (select 1 from artists live where live.id = g.entity_id and live.merged_into_id is null)))
        or (g.entity = 'track' and (${savedMixTrackPredicate}${recordingIsMember('g.entity_id', userId)}
          or exists (select 1 from playlist_items i join playlists p on p.id = i.playlist_id
            where i.recording_id = g.entity_id and ${playlistVisibleTo(userId)})))
      order by g.seq
      limit ${changeLimit + 5}`)
    if (entries.some((entry) => entry.entity === 'resync') || entries.filter((entry) => entry.id !== null).length > changeLimit) {
      return { seq, entries: null }
    }
    // Writers commit in seq order (`recordSync`'s lock), so every row up to `seq` is in this
    // snapshot: the next read starts there, past rows that touch nothing of this user's.
    return { seq, entries }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}
