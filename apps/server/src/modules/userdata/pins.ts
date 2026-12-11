/**
 * Which cached files users still hold on to, for the acquisition module's cache eviction
 * (docs/architecture.md, "Acquisition"). A provider-delivered file is always pinned, never
 * evicted, while any user:
 * - has it in a stored playback queue (the current entry, manual queue, up next or autoplay), or
 * - played it in the last 24 hours.
 *
 * While `keepSavedMusic` is on (the default), a file is also pinned while any user:
 * - has saved (hearted) its recording or its album, or an album whose track list has its
 *   recording, or
 * - has its recording in a playlist.
 *
 * While `cachePinsEnabled` is on, a file is also pinned while any user has an explicit cache
 * pin (`cache_pins`) on its recording, its album (or an album whose track list has its
 * recording), or a playlist containing its recording.
 *
 * Likes, cache pins, playlist items and plays follow merges (`matching/merge.ts` repoints
 * them), so they are compared with the file's own links. Queue entries keep the ids they were
 * added with, so those are resolved through merge redirects first.
 *
 * The stored queues belong to the sessions module; they are only read here.
 */
import { Id } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { resolveMerged } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'

/** A play this recent pins the file it played. */
export const RECENT_PLAY_PIN_MS = 24 * 60 * 60_000

/** Policy flags that decide what holds cached files from eviction. */
export type PinPolicy = {
  keepSavedMusic: boolean
  cachePinsEnabled: boolean
}

const defaultPinPolicy: PinPolicy = { keepSavedMusic: true, cachePinsEnabled: false }

const storedSessions = sql`(select state from playback_sessions union all select state from detached_sessions)`

/** Recordings in any user's stored queue (shared or detached), as stored and as they resolve after merges. */
export async function queuedRecordings(): Promise<string[]> {
  const rows = await db.execute<{ id: string | null }>(sql`
    select distinct entry.id from ${storedSessions} s
    cross join lateral (
      select s.state->'state'->'current'->>'trackId' as id
      union all select item->>'trackId' from jsonb_array_elements(case when jsonb_typeof(s.state->'queue'->'manual') = 'array' then s.state->'queue'->'manual' else '[]'::jsonb end) item
      union all select item->>'trackId' from jsonb_array_elements(case when jsonb_typeof(s.state->'queue'->'queue') = 'array' then s.state->'queue'->'queue' else '[]'::jsonb end) item
      union all select item->>'trackId' from jsonb_array_elements(case when jsonb_typeof(s.state->'queue'->'autoplayQueue') = 'array' then s.state->'queue'->'autoplayQueue' else '[]'::jsonb end) item
    ) entry`)
  const ids = rows.flatMap((row) => row.id && Id.safeParse(row.id).success ? [row.id] : [])
  if (ids.length === 0) return []
  const resolved = await resolveMerged('recordings', ids)
  return [...new Set([...ids, ...resolved.values()])]
}

/** Recordings actively playing in any user's stored session (shared or detached), as stored and after merges. */
export async function playingRecordings(): Promise<string[]> {
  const rows = await db.execute<{ id: string | null }>(sql`
    select distinct s.state->'state'->'current'->>'trackId' as id
    from ${storedSessions} s
    where s.state->'state'->>'playing' = 'true'
      and s.state->'state'->'current'->>'trackId' is not null`)
  const ids = rows.flatMap((row) => row.id && Id.safeParse(row.id).success ? [row.id] : [])
  if (ids.length === 0) return []
  const resolved = await resolveMerged('recordings', ids)
  return [...new Set([...ids, ...resolved.values()])]
}

/** Albums held by the current policy: their whole track list is held, wherever its files sit. */
function keptAlbumsSql(policy: PinPolicy): SQL | null {
  const sources: SQL[] = []
  if (policy.keepSavedMusic) sources.push(sql`select entity_id from likes where entity_type = 'album'`)
  if (policy.cachePinsEnabled) sources.push(sql`select entity_id from cache_pins where entity_type = 'album'`)
  if (sources.length === 0) return null
  return sql`(${sql.join(sources, sql.raw(' union all '))})`
}

/**
 * SQL that is true when a file with these links is pinned, for queries over many files.
 * `queued` comes from `queuedRecordings()`. A file with neither link has nothing to hold
 * it. A recording on the track list of a kept album is held too: placement can file it on
 * another album (a single, a compilation) than the one kept.
 */
export function pinnedFile(file: { recordingId: SQL; albumId: SQL }, queued: readonly string[], policy: PinPolicy = defaultPinPolicy): SQL {
  const since = new Date(Date.now() - RECENT_PLAY_PIN_MS).toISOString()
  const keptAlbums = keptAlbumsSql(policy)
  const recordingSources: SQL[] = [
    sql`select recording_id from plays where not skipped and started_at > ${since}::timestamptz`,
    sql`select unnest(${uuidArray(queued)})`,
  ]
  if (policy.keepSavedMusic) {
    recordingSources.push(
      sql`select entity_id from likes where entity_type = 'recording'`,
      sql`select recording_id from playlist_items`,
    )
  }
  if (policy.cachePinsEnabled) {
    recordingSources.push(
      sql`select entity_id from cache_pins where entity_type = 'recording'`,
      sql`select pi.recording_id from playlist_items pi join cache_pins cp on cp.entity_type = 'playlist' and cp.entity_id = pi.playlist_id`,
    )
  }
  if (keptAlbums) {
    recordingSources.push(sql`select rt.recording_id from release_tracks rt join releases r on r.id = rt.release_id where r.album_id in ${keptAlbums}`)
  }
  // `in (union …)` lets Postgres build each set once per query rather than look it up per
  // file: the playlist table has no index by entity.
  const recordingCheck = sql`(${file.recordingId} is not null and ${file.recordingId} in (${sql.join(recordingSources, sql.raw(' union all '))}))`
  if (!keptAlbums) return recordingCheck
  return sql`(${recordingCheck} or (${file.albumId} is not null and ${file.albumId} in ${keptAlbums}))`
}

/**
 * Whether one file's links are pinned right now, with the stored queues read again: the
 * check made just before a file is deleted, so a track queued or started since a long
 * eviction began is spared. Each lookup is by the given ids.
 */
export async function isPinned(file: { recordingId: string | null; albumId: string | null }, policy: PinPolicy = defaultPinPolicy): Promise<boolean> {
  const { recordingId, albumId } = file
  if (recordingId && (await queuedRecordings()).includes(recordingId)) return true
  const since = new Date(Date.now() - RECENT_PLAY_PIN_MS).toISOString()
  const none = sql`null::uuid`
  const recording = recordingId ? sql`${recordingId}::uuid` : none
  const album = albumId ? sql`${albumId}::uuid` : none
  const keptAlbums = keptAlbumsSql(policy)
  const checks: SQL[] = [
    sql`exists (select 1 from plays where recording_id = ${recording} and not skipped and started_at > ${since}::timestamptz)`,
  ]
  if (policy.keepSavedMusic) {
    checks.push(
      sql`exists (select 1 from likes where entity_type = 'recording' and entity_id = ${recording})`,
      sql`exists (select 1 from playlist_items where recording_id = ${recording})`,
    )
  }
  if (policy.cachePinsEnabled) {
    checks.push(
      sql`exists (select 1 from cache_pins where entity_type = 'recording' and entity_id = ${recording})`,
      sql`exists (select 1 from playlist_items pi join cache_pins cp on cp.entity_type = 'playlist' and cp.entity_id = pi.playlist_id where pi.recording_id = ${recording})`,
    )
  }
  if (keptAlbums) {
    checks.push(
      sql`exists (select 1 from ${keptAlbums} kept where kept.entity_id = ${album})`,
      sql`exists (select 1 from release_tracks rt join releases r on r.id = rt.release_id where rt.recording_id = ${recording} and r.album_id in ${keptAlbums})`,
    )
  }
  const [row] = await db.execute<{ pinned: boolean }>(sql`select (${sql.join(checks, sql.raw(' or '))}) as pinned`)
  return Boolean(row?.pinned)
}
