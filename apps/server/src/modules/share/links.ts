/**
 * Share links: making, listing and revoking them, and finding the live link behind a token.
 *
 * A token is 32 random bytes (base64url) and only its SHA-256 is stored, as with sessions, so
 * the link is shown once, when it is made. Every way a link stops working (unknown, expired,
 * revoked, its creator disabled, a playlist made private, sharing switched off) answers the
 * same 404, so a request cannot tell which.
 */
import {
  SHARE_LIMIT, queryKeys,
  type CreateShareRequest, type PageQuery, type ShareExpiry, type ShareKind, type ShareLink, type ShareLinkPage,
} from '@squirmy/contracts'
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { playlists, shares, users } from '../../database/schema.js'
import { hashToken, randomToken } from '../../lib/crypto.js'
import { AppError, conflict, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { getServerSettings } from '../../lib/settings.js'
import { invalidate } from '../../realtime/index.js'
import { after, cursorKeys, orderBy, toPage, type Ordering } from '../catalog/pagination.js'
import { albumTrackList } from '../catalog/pages.js'
import { resolveMerged, resolveOne } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { albumSummaries, alignedTrackSummaries, type TrackRef } from '../catalog/summaries.js'
import { shownVersion } from '../catalog/versions.js'
import { playlistSummaries, playlistTrackRefs } from '../userdata/playlists.js'

export type ShareRow = typeof shares.$inferSelect

const DAY_MS = 24 * 60 * 60_000
/**
 * `never` is allowed: a link is revocable by its creator and by admins, dies with the account
 * and the item, and every link stops at once when the operator turns sharing off. A link for a
 * friend's playlist that keeps working is what people expect from other music apps.
 */
const expiryMs: Record<ShareExpiry, number | null> = { '1d': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS, never: null }

/** Expired links stay listed (as expired) this long, then the sweep deletes them. */
export const EXPIRED_KEPT_MS = 30 * DAY_MS

/** The one answer for every link that does not work. */
export const shareNotFound = () => notFound('This link does not work. It may have expired or been revoked.', 'share_not_found')

/** Tokens are 43 base64url characters; anything else cannot be one, and gets the same 404. */
const tokenShape = /^[A-Za-z0-9_-]{43}$/

/**
 * Conditions every live link meets, over `shares`: not expired, made by an enabled account,
 * and for a playlist, one its creator can still see. The operator's switch is checked apart.
 */
const live = sql`(${shares.expiresAt} is null or ${shares.expiresAt} > now())
  and exists (select 1 from users u where u.id = ${shares.userId} and u.disabled_at is null)
  and (${shares.kind} <> 'playlist' or exists (
    select 1 from playlists p where p.id = ${shares.playlistId} and (p.owner_id = ${shares.userId} or p.is_public)))`

async function liveShare(where: ReturnType<typeof eq>): Promise<ShareRow> {
  if (!(await getServerSettings()).sharingEnabled) throw shareNotFound()
  const [share] = await db.select().from(shares).where(and(where, live))
  if (!share) throw shareNotFound()
  return share
}

/** The live link a token names, or the uniform 404. */
export async function shareForToken(token: string): Promise<ShareRow> {
  if (!tokenShape.test(token)) throw shareNotFound()
  return liveShare(eq(shares.tokenHash, hashToken(token)))
}

/** The live link with this id (from a signed stream URL), or the uniform 404. */
export async function shareForId(id: string): Promise<ShareRow> {
  return liveShare(eq(shares.id, id))
}

/** Counts an opening of the public page. */
export async function recordOpen(shareId: string) {
  await db.update(shares).set({ openCount: sql`${shares.openCount} + 1`, lastOpenedAt: new Date() }).where(eq(shares.id, shareId))
}

/**
 * The songs of a shared item now, in order, as refs for `alignedTrackSummaries`: an album's
 * track list (of the edition its creator's page lists, `shownVersion`), a playlist's current
 * songs (the page follows the playlist, it is not a copy), or the one track.
 */
export async function shareTracks(share: ShareRow): Promise<(TrackRef & { disc: number | null; position: number | null })[]> {
  if (share.kind === 'album') {
    const albumId = (await resolveOne('albums', share.albumId!)) ?? share.albumId!
    const { editionId } = await shownVersion(share.userId, albumId)
    return (await albumTrackList(albumId, editionId)).map((track) => ({ id: track.recordingId, albumId, disc: track.disc, position: track.position }))
  }
  if (share.kind === 'playlist') {
    const items = await playlistTrackRefs(share.playlistId!)
    return items.map((item) => ({ id: item.recordingId, albumId: item.albumId, disc: null, position: null }))
  }
  const [recordingId, albumId] = await Promise.all([
    resolveOne('recordings', share.recordingId!),
    share.albumId ? resolveOne('albums', share.albumId) : null,
  ])
  return [{ id: recordingId ?? share.recordingId!, albumId: albumId ?? share.albumId, disc: null, position: null }]
}

/**
 * Looks up whether `share` currently holds `trackId` (following recording merges in both
 * directions up to 16 hops). For playlists this probes `recordings_merged_into` and
 * `playlist_items_recording` directly rather than loading all playlist items.
 */
async function findShareTrack(share: ShareRow, trackId: string, resolveAlbum: boolean): Promise<TrackRef | null> {
  if (share.kind === 'track') {
    const resolved = await resolveMerged('recordings', [share.recordingId!, trackId])
    const shareRecordingId = resolved.get(share.recordingId!) ?? share.recordingId!
    const targetId = resolved.get(trackId) ?? trackId
    if (shareRecordingId !== targetId) return null
    const albumId = resolveAlbum && share.albumId ? (await resolveOne('albums', share.albumId)) ?? share.albumId : null
    return { id: targetId, albumId }
  }
  if (share.kind === 'playlist') {
    const targetId = (await resolveOne('recordings', trackId)) ?? trackId
    // Expand reverse merges from the canonical id via `recordings_merged_into` (partial index),
    // then probe `playlist_items_recording` per id in a lateral join so Postgres never falls
    // back to scanning the playlist or the recordings table.
    const [match] = await db.execute<{ albumId: string | null }>(sql`
      with recursive targets(id, depth) as (
        select ${targetId}::uuid, 0
        union all
        select r.id, t.depth + 1
        from recordings r
        join targets t on r.merged_into_id = t.id
        where t.depth < 16
      )
      select m."albumId"
      from (select distinct id from targets) t
      cross join lateral (
        select pi.album_id as "albumId", pi.position, pi.id
        from playlist_items pi
        where pi.recording_id = t.id and pi.playlist_id = ${share.playlistId!}
      ) m
      order by m.position, m.id
      limit 1`)
    if (!match) return null
    const albumId = resolveAlbum && match.albumId ? (await resolveOne('albums', match.albumId)) ?? match.albumId : null
    return { id: targetId, albumId }
  }
  const [refs, resolvedTrackId] = await Promise.all([
    shareTracks(share),
    resolveOne('recordings', trackId),
  ])
  const targetId = resolvedTrackId ?? trackId
  const current = await resolveMerged('recordings', refs.map((ref) => ref.id))
  const found = refs.find((ref) => (current.get(ref.id) ?? ref.id) === targetId)
  if (!found) return null
  const albumId = resolveAlbum && found.albumId ? (await resolveOne('albums', found.albumId)) ?? found.albumId : null
  return { id: targetId, albumId }
}

/** The ref of a track (by its current id) when the shared item holds it now. */
export async function shareTrack(share: ShareRow, trackId: string): Promise<TrackRef | null> {
  return findShareTrack(share, trackId, true)
}

/** Whether the shared item currently holds `trackId` (used on every stream/Range request). */
export async function shareHasTrack(share: ShareRow, trackId: string): Promise<boolean> {
  return (await findShareTrack(share, trackId, false)) !== null
}

const tooMany = () => conflict(`You can have at most ${SHARE_LIMIT} share links. Revoke some first.`, 'too_many_shares')

/** What a link points at, checked for the user making it. Throws the item's own 404. */
async function target(userId: string, input: CreateShareRequest): Promise<Pick<ShareRow, 'kind' | 'albumId' | 'playlistId' | 'recordingId'>> {
  if (input.kind === 'album') {
    const albumId = await resolveOne('albums', input.id)
    if (!albumId) throw notFound('No such album', 'album_not_found')
    return { kind: 'album', albumId, playlistId: null, recordingId: null }
  }
  if (input.kind === 'playlist') {
    const [playlist] = await db.select({ ownerId: playlists.ownerId, isPublic: playlists.isPublic }).from(playlists).where(eq(playlists.id, input.id))
    if (!playlist || (playlist.ownerId !== userId && !playlist.isPublic)) throw notFound('No such playlist', 'playlist_not_found')
    return { kind: 'playlist', albumId: null, playlistId: input.id, recordingId: null }
  }
  const [recordingId, albumId] = await Promise.all([
    resolveOne('recordings', input.id),
    input.albumId ? resolveOne('albums', input.albumId) : null,
  ])
  if (!recordingId) throw notFound('No such track', 'track_not_found')
  return { kind: 'track', albumId, playlistId: null, recordingId }
}

/** Tells the creator's open screens and the admins' that the links changed. */
async function announce(userId: string) {
  await invalidate([{ user: userId }, 'admins'], [queryKeys.shares(), queryKeys.adminShares()])
}

/** `POST /me/shares`. The answer carries the link's path, which is never shown again. */
export async function createShare(userId: string, input: CreateShareRequest): Promise<ShareLink> {
  if (!(await getServerSettings()).sharingEnabled) throw new AppError(403, 'sharing_disabled', 'Sharing is turned off on this server')
  const values = await target(userId, input)
  const token = randomToken()
  const ttl = expiryMs[input.expiresIn]
  const row = await db.transaction(async (tx) => {
    // Two creates racing must not both slip under the limit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`squirmy:shares:${userId}`}))`)
    const [{ count } = { count: 0 }] = await tx.execute<{ count: number }>(sql`select count(*)::int as count from shares where user_id = ${userId}`)
    if (count >= SHARE_LIMIT) throw tooMany()
    const [inserted] = await tx.insert(shares).values({
      id: newId(), tokenHash: hashToken(token), userId, ...values,
      expiresAt: ttl === null ? null : new Date(Date.now() + ttl),
    }).returning()
    return inserted!
  })
  await announce(userId)
  const [link] = await describe(userId, [row], false)
  return { ...link!, url: `/s/${token}` }
}

/** `DELETE /me/shares/:id` (own links only) and `DELETE /admin/shares/:id` (any). */
export async function revokeShare(id: string, userId: string | null) {
  const where = userId ? and(eq(shares.id, id), eq(shares.userId, userId)) : eq(shares.id, id)
  const [deleted] = await db.delete(shares).where(where).returning({ userId: shares.userId })
  if (!deleted) throw notFound('No such share link', 'share_link_not_found')
  await announce(deleted.userId)
}

const ordering: Ordering = {
  name: 'shares:created',
  keys: [
    { expression: sql.raw('s.created_at'), type: 'timestamptz', descending: true },
    { expression: sql.raw('s.id'), type: 'uuid', descending: true },
  ],
}

/** `GET /me/shares` (one user's) or `GET /admin/shares` (everyone's, with who made each), newest first. */
export async function listShares(viewerId: string, query: PageQuery, options: { all: boolean }): Promise<ShareLinkPage> {
  const rows = await db.execute<{ id: string; cursorKeys: string[] }>(sql`
    select s.id, ${cursorKeys(ordering)} from shares s
    where ${options.all ? sql`true` : sql`s.user_id = ${viewerId}`} and ${after(ordering, query.cursor)}
    order by ${orderBy(ordering)} limit ${query.limit + 1}`)
  const ids = rows.slice(0, query.limit).map((row) => row.id)
  const found = ids.length ? await db.select().from(shares).where(sql`${shares.id} = any(${uuidArray(ids)})`) : []
  const byId = new Map(found.map((row) => [row.id, row]))
  return toPage(ordering, rows, query.limit, await describe(viewerId, ids.flatMap((id) => byId.get(id) ?? []), options.all))
}

/** The rows as `ShareLink`s, in order, with the title, artist and cover of what each points at. */
async function describe(viewerId: string, rows: ShareRow[], withCreator: boolean): Promise<ShareLink[]> {
  const of = (kind: ShareKind) => rows.filter((row) => row.kind === kind)
  const albumRows = of('album')
  const trackRows = of('track')
  const [albumRedirects, recordingRedirects, albumList, playlistList, trackList, creators] = await Promise.all([
    resolveMerged('albums', albumRows.map((row) => row.albumId!)),
    resolveMerged('recordings', trackRows.map((row) => row.recordingId!)),
    albumSummaries(albumRows.map((row) => row.albumId!)),
    playlistSummaries(of('playlist').map((row) => row.playlistId!)),
    alignedTrackSummaries(viewerId, trackRows.map((row) => ({ id: row.recordingId!, albumId: row.albumId }))),
    withCreator && rows.length
      ? db.select({ id: users.id, username: users.username }).from(users).where(sql`${users.id} = any(${uuidArray([...new Set(rows.map((row) => row.userId))])})`)
      : [],
  ])
  const albumsById = new Map(albumList.map((album) => [album.id, album]))
  const playlistsById = new Map(playlistList.map((playlist) => [playlist.id, playlist]))
  const tracksByShare = new Map(trackRows.map((row, index) => [row.id, trackList[index] ?? null]))
  const usersById = new Map(creators.map((user) => [user.id, user]))
  return rows.map((row) => {
    const resolvedAlbumId = row.albumId ? (albumRedirects.get(row.albumId) ?? row.albumId) : null
    const resolvedRecordingId = row.recordingId ? (recordingRedirects.get(row.recordingId) ?? row.recordingId) : null
    const shown = row.kind === 'album'
      ? albumsById.get(resolvedAlbumId!) ?? null
      : row.kind === 'playlist' ? playlistsById.get(row.playlistId!) ?? null : tracksByShare.get(row.id) ?? null
    const title = !shown ? 'Unavailable' : 'name' in shown ? shown.name : shown.title
    const subtitle = shown && 'artistCredit' in shown ? shown.artistCredit : null
    const artwork = !shown ? null
      : 'artworks' in shown ? shown.artworks[0] ?? null
      : 'album' in shown ? shown.album?.artwork ?? null : shown.artwork
    const creator = usersById.get(row.userId)
    return {
      id: row.id,
      kind: row.kind,
      targetId: (row.kind === 'album' ? resolvedAlbumId : row.kind === 'playlist' ? row.playlistId : resolvedRecordingId)!,
      title,
      subtitle,
      artwork,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt?.toISOString() ?? null,
      expired: row.expiresAt !== null && row.expiresAt.getTime() <= Date.now(),
      openCount: row.openCount,
      lastOpenedAt: row.lastOpenedAt?.toISOString() ?? null,
      ...(withCreator && creator ? { createdBy: creator } : {}),
    }
  })
}
