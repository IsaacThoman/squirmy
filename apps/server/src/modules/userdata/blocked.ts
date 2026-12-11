import { BLOCKED_ARTIST_LIMIT, BLOCKED_TRACK_LIMIT, queryKeys, type ArtistPage, type PageQuery } from '@squirmy/contracts'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { blockedArtists, blockedTracks } from '../../database/schema.js'
import { conflict } from '../../lib/errors.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { after, cursorKeys, orderBy, toPage, type Ordering } from '../catalog/pagination.js'
import { resolveMerged } from '../catalog/redirects.js'
import { artistSummaries } from '../catalog/summaries.js'
import { syncBlocks } from '../sessions/service.js'
import { resolveEntity } from './entities.js'

/**
 * Blocks an artist for `userId` (idempotent). Follows merge redirects; 404 when unknown.
 * Updates live sessions so currently playing tracks by that artist skip immediately and
 * queued/autoplay entries gray out, then invalidates `me`, `blockedArtists`, the artist
 * page and Home (so mix pictures refresh).
 */
export async function blockArtist(userId: string, id: string): Promise<string> {
  const artistId = await resolveEntity('artist', id)
  await db.transaction(async (tx) => {
    const [existing] = await tx.select({ artistId: blockedArtists.artistId }).from(blockedArtists)
      .where(and(eq(blockedArtists.userId, userId), eq(blockedArtists.artistId, artistId)))
    if (existing) return
    const [row] = await tx.execute<{ count: number }>(sql`select count(*)::int as count from blocked_artists where user_id = ${userId}`)
    if ((row?.count ?? 0) >= BLOCKED_ARTIST_LIMIT) {
      throw conflict(`You can block at most ${BLOCKED_ARTIST_LIMIT} artists`, 'too_many_blocked_artists')
    }
    await tx.insert(blockedArtists).values({ userId, artistId }).onConflictDoNothing()
  })
  await syncBlocks(userId)
  await invalidate({ user: userId }, [queryKeys.me(), queryKeys.blockedArtists(), queryKeys.artist(artistId), queryKeys.home(), queryKeys.customMixes(), ['library', 'genres']])
  return artistId
}

/**
 * Unblocks an artist for `userId` (idempotent), removing rows under the given id and
 * wherever its merge redirects lead.
 */
export async function unblockArtist(userId: string, id: string): Promise<void> {
  const resolved = (await resolveMerged('artists', [id])).get(id)
  const ids = [...new Set([id, resolved ?? id])]
  await db.delete(blockedArtists).where(and(eq(blockedArtists.userId, userId), inArray(blockedArtists.artistId, ids)))
  await syncBlocks(userId)
  await invalidate({ user: userId }, [queryKeys.me(), queryKeys.blockedArtists(), queryKeys.artist(resolved ?? id), queryKeys.home(), queryKeys.customMixes(), ['library', 'genres']])
}

/**
 * Blocks a song (a track; merge redirects followed, 404 `track_not_found` when unknown) for
 * `userId` (idempotent). The song stays listed everywhere, grayed out: its `blocked` goes out
 * to the user's devices as a `patch` change, so every cached row turns gray in place, and
 * live sessions mark its entries blocked and skip it if it is playing. Home is invalidated
 * so mix pictures leave it out.
 */
export async function blockTrack(userId: string, id: string): Promise<string> {
  const recordingId = await resolveEntity('track', id)
  await db.transaction(async (tx) => {
    const [existing] = await tx.select({ recordingId: blockedTracks.recordingId }).from(blockedTracks)
      .where(and(eq(blockedTracks.userId, userId), eq(blockedTracks.recordingId, recordingId)))
    if (existing) return
    const [row] = await tx.execute<{ count: number }>(sql`select count(*)::int as count from blocked_tracks where user_id = ${userId}`)
    if ((row?.count ?? 0) >= BLOCKED_TRACK_LIMIT) {
      throw conflict(`You can block at most ${BLOCKED_TRACK_LIMIT} songs`, 'too_many_blocked_tracks')
    }
    await tx.insert(blockedTracks).values({ userId, recordingId }).onConflictDoNothing()
  })
  await announceTrackBlock(userId, recordingId, true)
  return recordingId
}

/**
 * Unblocks a song for `userId` (idempotent), removing rows under the given id and wherever
 * its merge redirects lead. A song by a blocked artist stays gray for that reason.
 */
export async function unblockTrack(userId: string, id: string): Promise<void> {
  const resolved = (await resolveMerged('recordings', [id])).get(id)
  const ids = [...new Set([id, resolved ?? id])]
  await db.delete(blockedTracks).where(and(eq(blockedTracks.userId, userId), inArray(blockedTracks.recordingId, ids)))
  await announceTrackBlock(userId, resolved ?? id, false)
}

async function announceTrackBlock(userId: string, recordingId: string, blocked: boolean): Promise<void> {
  await syncBlocks(userId)
  await publishChanges({ user: userId }, [{ kind: 'patch', entity: 'track', id: recordingId, fields: { blocked } }])
  await invalidate({ user: userId }, [queryKeys.home(), queryKeys.customMixes()])
}

const blockedOrdering: Ordering = {
  name: 'blocked:artist',
  keys: [
    { expression: sql.raw('b.created_at'), type: 'timestamptz', descending: true },
    { expression: sql.raw('b.artist_id'), type: 'uuid', descending: true },
  ],
}

/** One page of the user's blocked artists, newest blocked first. */
export async function listBlockedArtists(userId: string, query: PageQuery): Promise<ArtistPage> {
  const rows = await db.execute<{ id: string; cursorKeys: string[] }>(sql`
    select b.artist_id as id, ${cursorKeys(blockedOrdering)} from blocked_artists b
    where b.user_id = ${userId} and ${after(blockedOrdering, query.cursor)}
    order by ${orderBy(blockedOrdering)} limit ${query.limit + 1}`)
  const ids = rows.slice(0, query.limit).map((row) => row.id)
  const items = await artistSummaries(ids, userId)
  return toPage(blockedOrdering, rows, query.limit, items)
}
