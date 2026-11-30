import { desc, eq, sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { blockedArtists } from '../../database/schema.js'
import { forbidden } from '../../lib/errors.js'
import { uuidArray } from './sql.js'

/**
 * Per-user blocked artists (`blocked_artists`). A blocked artist's songs show grayed out,
 * refuse to play (descriptor, stream and Subsonic return 403 `artist_blocked`), and are
 * skipped automatically in queues and autoplay while staying visible there. Blocked artists
 * are also kept out of station and mix artwork.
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

function recordingArtistBlocks(recordingId: SQL, primaryArtistId: SQL, userId: string) {
  return [
    sql`exists (select 1 from blocked_artists ba where ba.user_id = ${userId} and ba.artist_id = ${primaryArtistId})`,
    sql`exists (
      select 1 from recording_artists ra
      join blocked_artists ba on ba.user_id = ${userId} and ba.artist_id = ra.artist_id
      where ra.recording_id = ${recordingId}
    )`,
  ] as const
}

/** SQL: the recording leads with or credits an artist blocked by `userId`. */
export function recordingByBlockedArtist(recordingId: SQL, primaryArtistId: SQL, userId: string): SQL {
  const [primary, credited] = recordingArtistBlocks(recordingId, primaryArtistId, userId)
  return sql`(${primary} or ${credited})`
}

/** Separate negative predicates let Postgres anti-join the blocked artists on broad reads. */
export function recordingWithoutBlockedArtists(recordingId: SQL, primaryArtistId: SQL, userId: string): SQL {
  const [primary, credited] = recordingArtistBlocks(recordingId, primaryArtistId, userId)
  return sql`(not ${primary} and not ${credited})`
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

/** The ids among `ids` (recording ids, merges not followed) whose primary or credited artist is blocked by `userId`. */
export async function blockedRecordingsFor(userId: string, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)]
  if (!unique.length) return new Set()
  const rows = await db.execute<{ id: string }>(sql`
    select r.id from recordings r
    where r.id = any(${uuidArray(unique)})
      and ${recordingByBlockedArtist(sql`r.id`, sql`r.primary_artist_id`, userId)}`)
  return new Set(rows.map((row) => row.id))
}

/** Whether `recordingId` is by an artist blocked by `userId`. */
export async function recordingBlockedFor(userId: string, recordingId: string): Promise<boolean> {
  return (await blockedRecordingsFor(userId, [recordingId])).has(recordingId)
}

/** Whether any artist credited on `file` (via its recording, or album when unlinked) is blocked by `userId`. */
export async function fileBlockedFor(userId: string, file: { recordingId: string | null; albumId?: string | null }): Promise<boolean> {
  if (file.recordingId) return recordingBlockedFor(userId, file.recordingId)
  if (!file.albumId) return false
  const [row] = await db.execute<{ blocked: boolean }>(sql`
    select exists (
      select 1 from albums a
      where a.id = ${file.albumId} and ${albumByBlockedArtist(sql`a.id`, sql`a.primary_artist_id`, userId)}
    ) as blocked`)
  return Boolean(row?.blocked)
}

/**
 * Refuses a file by an artist `userId` has blocked with 403 `artist_blocked`, so a stale
 * queue, older client, jam, Subsonic client or saved stream URL can never play it.
 */
export async function assertFileNotBlocked(userId: string, file: { recordingId: string | null; albumId?: string | null }): Promise<void> {
  if (await fileBlockedFor(userId, file)) {
    throw forbidden('You have blocked this artist', 'artist_blocked')
  }
}
