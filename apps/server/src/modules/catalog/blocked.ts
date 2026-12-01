import { desc, eq, sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { blockedArtists } from '../../database/schema.js'
import { forbidden } from '../../lib/errors.js'
import { uuidArray } from './sql.js'

/**
 * Per-user blocked artists (`blocked_artists`) and songs (`blocked_tracks`). A song the user
 * blocked, or one by an artist they blocked, shows grayed out, refuses to play (descriptor,
 * stream and Subsonic return 403 `track_blocked` or `artist_blocked`), and is skipped
 * automatically in queues and autoplay while staying visible there. Blocked artists and
 * songs are also kept out of station and mix artwork.
 */

/** Ids of every artist blocked by `userId`, newest blocked first. */
export async function blockedArtistIds(userId: string | null): Promise<string[]> {
  if (!userId) return []
  const rows = await db
    .select({ artistId: blockedArtists.artistId })
    .from(blockedArtists)
    .where(eq(blockedArtists.userId, userId))
    .orderBy(desc(blockedArtists.createdAt), desc(blockedArtists.artistId))
  return rows.map((row) => row.artistId)
}

/** Whether `userId` has blocked `artistId`. */
export async function isArtistBlockedFor(userId: string, artistId: string): Promise<boolean> {
  const [row] = await db.execute<{ blocked: boolean }>(sql`
    select exists (
      select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = ${artistId}
    ) as blocked`)
  return Boolean(row?.blocked)
}

function recordingBlocks(recordingId: SQL, primaryArtistId: SQL, userId: string) {
  return [
    sql`exists (select 1 from blocked_tracks bt where bt.user_id = ${userId} and bt.recording_id = ${recordingId})`,
    sql`exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = ${primaryArtistId})`,
    sql`exists (
      select 1 from recording_artists ra
      join blocked_artists ba on ba.user_id = ${userId} and ba.artist_id = ra.artist_id
      where ra.recording_id = ${recordingId}
    )`,
  ] as const
}

/** SQL: `userId` blocked the recording itself, or an artist it leads with or credits. */
export function recordingBlocked(recordingId: SQL, primaryArtistId: SQL, userId: string): SQL {
  const [track, primary, credited] = recordingBlocks(recordingId, primaryArtistId, userId)
  return sql`(${track} or ${primary} or ${credited})`
}

/** Separate negative predicates let Postgres anti-join the blocks on broad reads. */
export function recordingNotBlocked(recordingId: SQL, primaryArtistId: SQL, userId: string): SQL {
  const [track, primary, credited] = recordingBlocks(recordingId, primaryArtistId, userId)
  return sql`(not ${track} and not ${primary} and not ${credited})`
}

/** SQL: the album leads with or credits an artist blocked by `userId`. */
export function albumByBlockedArtist(albumId: SQL, primaryArtistId: SQL, userId: string): SQL {
  return sql`(
    exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = ${primaryArtistId})
    or exists (
      select 1 from album_artists aa
      join blocked_artists ba on ba.user_id = ${userId} and ba.artist_id = aa.artist_id
      where aa.album_id = ${albumId}
    )
  )`
}

/**
 * The ids among `ids` (recording ids, merges not followed) that `userId` blocked, or whose
 * primary or credited artist they blocked.
 */
export async function blockedRecordingsFor(userId: string, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)]
  if (!unique.length) return new Set()
  const rows = await db.execute<{ id: string }>(sql`
    select r.id from recordings r
    where r.id = any(${uuidArray(unique)})
      and ${recordingBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}`)
  return new Set(rows.map((row) => row.id))
}

/** Whether `userId` blocked `recordingId` or one of its artists. */
export async function recordingBlockedFor(userId: string, recordingId: string): Promise<boolean> {
  return (await blockedRecordingsFor(userId, [recordingId])).has(recordingId)
}

/**
 * Why `file` is blocked for `userId`: an artist credited on it (via its recording, or its
 * album when unlinked) is, or else its recording is. Null when neither.
 */
export async function fileBlockFor(userId: string, file: { recordingId: string | null; albumId?: string | null }): Promise<'artist' | 'track' | null> {
  if (file.recordingId) {
    const [row] = await db.execute<{ artist: boolean; track: boolean }>(sql`
      select
        exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = r.primary_artist_id)
          or exists (
            select 1 from recording_artists ra
            join blocked_artists ba on ba.user_id = ${userId} and ba.artist_id = ra.artist_id
            where ra.recording_id = r.id
          ) as artist,
        exists (select 1 from blocked_tracks bt where bt.user_id = ${userId} and bt.recording_id = r.id) as track
      from recordings r where r.id = ${file.recordingId}`)
    return row?.artist ? 'artist' : row?.track ? 'track' : null
  }
  if (!file.albumId) return null
  const [row] = await db.execute<{ blocked: boolean }>(sql`
    select exists (
      select 1 from albums a
      where a.id = ${file.albumId} and ${albumByBlockedArtist(sql`a.id`, sql`a.primary_artist_id`, userId)}
    ) as blocked`)
  return row?.blocked ? 'artist' : null
}

/**
 * Refuses a file `userId` blocked, with 403 `artist_blocked` (by a blocked artist) or
 * `track_blocked` (the song itself), so a stale queue, jam, Subsonic client or saved stream
 * URL can never play it.
 */
export async function assertFileNotBlocked(userId: string, file: { recordingId: string | null; albumId?: string | null }): Promise<void> {
  const block = await fileBlockFor(userId, file)
  if (block === 'artist') throw forbidden('You have blocked this artist', 'artist_blocked')
  if (block === 'track') throw forbidden('You have blocked this song', 'track_blocked')
}
