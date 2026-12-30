/**
 * Playlists. Items point at recordings (plus the album they were added from), so they
 * survive re-rips and keep tracks that are not owned; those render gray.
 *
 * `playlist_items.position` is dense and 0-based. Every change to the items locks the
 * playlist row first, so concurrent adds, moves and removals serialize.
 */
import {
  PLAYLIST_ITEM_LIMIT, PLAYLIST_LIMIT, queryKeys,
  type AddPlaylistItemsResult, type Artwork, type CreatePlaylistRequest, type PageQuery, type PlaylistDetail, type PlaylistPage, type PlaylistSummary,
  type MovePlaylistItemRequest, type PlaylistCollaborator, type PlaylistCollaboratorRole, type PlaylistDedupeResult,
  type PlaylistFolder, type PlaylistPerson, type UpdatePlaylistRequest,
} from '@squirmy/contracts'
import { and, eq, sql } from 'drizzle-orm'
import { db, type Transaction } from '../../database/client.js'
import { playlistCollaborators, playlistFolders, playlistItems, playlists, users } from '../../database/schema.js'
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js'
import { matchKey } from '../../lib/text.js'
import { newId } from '../../lib/ids.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { after, cursorKeys, orderBy, toPage, type Ordering } from '../catalog/pagination.js'
import { isoTime, uuidArray } from '../catalog/sql.js'
import { alignedTrackSummaries, servable } from '../catalog/summaries.js'
import { recordCollectionAdd } from '../sessions/collection-plays.js'
import { storeImage } from '../artwork/index.js'
import { editionFreeKey } from '../search/keys.js'
import { playlistVisibleTo } from './playlist-access.js'

const playlistNotFound = () => notFound('No such playlist', 'playlist_not_found')
/** Thrown by every path that would grow a playlist past `PLAYLIST_ITEM_LIMIT`. */
export const playlistFull = () => conflict(`A playlist holds at most ${PLAYLIST_ITEM_LIMIT.toLocaleString('en')} tracks`, 'playlist_full')

type SummaryRow = Omit<PlaylistSummary, 'durationMs'> & { durationMs: number | string; cover: Artwork | null }

/**
 * Summaries of playlists in input order, leaving out ids that do not exist, and those the
 * viewer cannot read when `visibleTo` is given.
 */
export async function playlistSummaries(ids: readonly string[], visibleTo?: string): Promise<PlaylistSummary[]> {
  if (ids.length === 0) return []
  const role = visibleTo ? sql`(select case when c.can_edit then 'edit' else 'add' end
    from playlist_collaborators c where c.playlist_id = p.id and c.user_id = ${visibleTo})` : sql`null`
  const rows = await db.execute<SummaryRow>(sql`
    select p.id, p.name, p.description, p.owner_id as "ownerId", coalesce(u.display_name, u.username) as "ownerName",
      p.is_public as "isPublic", ${isoTime('p.updated_at')} as "updatedAt",
      stats."trackCount", stats."durationMs", covers.artworks,
      ${visibleTo ? sql`case when p.owner_id = ${visibleTo} then p.folder_id end` : sql`null`} as "folderId",
      ${role} as "collaboratorRole",
      (p.artwork_asset_id is not null) as "customCover",
      case when custom.id is not null then json_build_object('id', custom.id, 'color', custom.color, 'thumbhash', custom.thumbhash) end as cover
    from playlists p
    join users u on u.id = p.owner_id
    left join assets custom on custom.id = p.artwork_asset_id and ${servable('custom')}
    cross join lateral (
      select count(*)::int as "trackCount", coalesce(sum(r.duration_ms), 0)::int8 as "durationMs"
      from playlist_items i join recordings r on r.id = i.recording_id where i.playlist_id = p.id
    ) stats
    cross join lateral (
      select coalesce(json_agg(json_build_object('id', c.id, 'color', c.color, 'thumbhash', c.thumbhash) order by c.first), '[]'::json) as artworks
      from (
        -- Albums in order of first appearance, then their covers one by one until four are
        -- found: the lateral join keeps Postgres from joining every item to its album.
        select art.id, art.color, art.thumbhash, firsts.first
        from (
          select i.album_id, min(i.position) as first from playlist_items i
          where i.playlist_id = p.id and i.album_id is not null
          group by i.album_id order by first
        ) firsts
        cross join lateral (
          select art.id, art.color, art.thumbhash from albums al join assets art on art.id = al.artwork_asset_id and ${servable('art')}
          where al.id = firsts.album_id
        ) art
        order by firsts.first limit 4
      ) c
    ) covers
    where p.id = any(${uuidArray([...new Set(ids)])})
      ${visibleTo ? sql`and ${playlistVisibleTo(visibleTo)}` : sql``}`)
  const byId = new Map(rows.map(({ cover, ...row }): [string, PlaylistSummary] => [
    row.id,
    { ...row, durationMs: Number(row.durationMs), artworks: cover ? [cover] : row.artworks },
  ]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}

/** The songs a playlist holds now, in order, as refs. Does not check who may read it. */
export async function playlistTrackRefs(id: string): Promise<{ recordingId: string; albumId: string | null }[]> {
  const items = await db.execute<{ recordingId: string; albumId: string | null }>(sql`
    select recording_id as "recordingId", album_id as "albumId" from playlist_items where playlist_id = ${id} order by position`)
  return [...items]
}

const playlistOrdering: Ordering = {
  name: 'playlists:updated',
  keys: [
    { expression: sql.raw('p.updated_at'), type: 'timestamptz', descending: true },
    { expression: sql.raw('p.id'), type: 'uuid', descending: true },
  ],
}

/** One page of visible playlists, or only the viewer's own. */
export async function listPlaylists(userId: string, query: PageQuery, options: { ownOnly?: boolean } = {}): Promise<PlaylistPage> {
  const visible = options.ownOnly ? sql`p.owner_id = ${userId}` : playlistVisibleTo(userId)
  const rows = await db.execute<{ id: string; cursorKeys: string[] }>(sql`
    select p.id, ${cursorKeys(playlistOrdering)} from playlists p
    where ${visible} and ${after(playlistOrdering, query.cursor)}
    order by ${orderBy(playlistOrdering)} limit ${query.limit + 1}`)
  return toPage(playlistOrdering, rows, query.limit, await playlistSummaries(rows.slice(0, query.limit).map((row) => row.id), userId))
}

type PlaylistHeadRow = {
  id: string
  name: string
  description: string | null
  ownerId: string
  ownerName: string
  isPublic: boolean
  updatedAt: string
  folderId: string | null
  collaboratorRole: 'add' | 'edit' | null
  customCover: boolean
  cover: Artwork | null
  collaborative: boolean
}

/** A playlist with its items. Visible to its owner, collaborators and, when public, all users. */
export async function getPlaylist(userId: string, id: string): Promise<PlaylistDetail> {
  const role = sql`(select case when c.can_edit then 'edit' else 'add' end
    from playlist_collaborators c where c.playlist_id = p.id and c.user_id = ${userId})`
  const [[head], items] = await Promise.all([
    db.execute<PlaylistHeadRow>(sql`
      select p.id, p.name, p.description, p.owner_id as "ownerId", coalesce(u.display_name, u.username) as "ownerName",
        p.is_public as "isPublic", ${isoTime('p.updated_at')} as "updatedAt",
        case when p.owner_id = ${userId} then p.folder_id end as "folderId",
        ${role} as "collaboratorRole",
        (p.artwork_asset_id is not null) as "customCover",
        case when custom.id is not null then json_build_object('id', custom.id, 'color', custom.color, 'thumbhash', custom.thumbhash) end as cover,
        exists (select 1 from playlist_collaborators c where c.playlist_id = p.id) as collaborative
      from playlists p
      join users u on u.id = p.owner_id
      left join assets custom on custom.id = p.artwork_asset_id and ${servable('custom')}
      where p.id = ${id} and ${playlistVisibleTo(userId)}`),
    db.execute<{ id: string; recordingId: string; albumId: string | null; addedAt: string; addedByName: string | null }>(sql`
      select i.id, i.recording_id as "recordingId", i.album_id as "albumId", ${isoTime('i.added_at')} as "addedAt",
        coalesce(u.display_name, u.username) as "addedByName"
      from playlist_items i
      join playlists p on p.id = i.playlist_id
      left join users u on u.id = i.added_by
      where i.playlist_id = ${id} and ${playlistVisibleTo(userId)}
      order by i.position, i.id`),
  ])
  if (!head) throw playlistNotFound()
  const tracks = await alignedTrackSummaries(userId, items.map((item) => ({ id: item.recordingId, albumId: item.albumId })))
  const detailItems: PlaylistDetail['items'] = []
  let durationMs = 0
  const seenCovers = new Set<string>()
  const mosaic: Artwork[] = []
  for (const [index, item] of items.entries()) {
    const track = tracks[index]
    if (!track) continue
    detailItems.push({ itemId: item.id, addedAt: item.addedAt, addedByName: item.addedByName, track })
    durationMs += track.durationMs
    if (!head.cover && mosaic.length < 4 && item.albumId && track.album?.artwork && !seenCovers.has(track.album.artwork.id)) {
      seenCovers.add(track.album.artwork.id)
      mosaic.push(track.album.artwork)
    }
  }
  const { cover, ...rest } = head
  return {
    ...rest,
    trackCount: detailItems.length,
    durationMs,
    artworks: cover ? [cover] : mosaic,
    items: detailItems,
  }
}

export type PlaylistItemRow = {
  playlistId: string
  id: string
  recordingId: string
  albumId: string | null
  addedAt: string
  addedByName: string | null
}

export type PlaylistBatch = {
  headers: (PlaylistSummary & { collaborative: boolean })[]
  items: PlaylistItemRow[]
}

/**
 * Visible playlist summaries, collaboration flags and raw item rows for `ids`, without
 * hydrating track summaries. Shared by `getPlaylists` and sync deltas that only need track keys.
 */
export async function getPlaylistBatch(userId: string, ids: readonly string[]): Promise<PlaylistBatch> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return { headers: [], items: [] }
  const idArray = uuidArray(unique)
  const [visible, summaries, items] = await Promise.all([
    db.execute<{ id: string; collaborative: boolean }>(sql`
      select p.id, exists (select 1 from playlist_collaborators c where c.playlist_id = p.id) as collaborative
      from playlists p where p.id = any(${idArray}) and ${playlistVisibleTo(userId)}`),
    playlistSummaries(unique, userId),
    db.execute<PlaylistItemRow>(sql`
      select i.playlist_id as "playlistId", i.id, i.recording_id as "recordingId", i.album_id as "albumId",
        ${isoTime('i.added_at')} as "addedAt", coalesce(u.display_name, u.username) as "addedByName"
      from playlist_items i
      join playlists p on p.id = i.playlist_id
      left join users u on u.id = i.added_by
      where i.playlist_id = any(${idArray}) and ${playlistVisibleTo(userId)}
      order by i.playlist_id, i.position, i.id`),
  ])
  if (visible.length === 0) return { headers: [], items: [] }
  const summaryById = new Map(summaries.map((summary) => [summary.id, summary]))
  const headers: (PlaylistSummary & { collaborative: boolean })[] = []
  for (const { id, collaborative } of visible) {
    const summary = summaryById.get(id)
    if (!summary) continue
    headers.push({ ...summary, collaborative })
  }
  return { headers, items: [...items] }
}

/** Batched `getPlaylist` for sync: hydrates every visible playlist in `ids` in one pass. */
export async function getPlaylists(userId: string, ids: readonly string[]): Promise<Map<string, PlaylistDetail>> {
  const result = new Map<string, PlaylistDetail>()
  const { headers, items } = await getPlaylistBatch(userId, ids)
  if (headers.length === 0) return result
  const tracks = await alignedTrackSummaries(userId, items.map((item) => ({ id: item.recordingId, albumId: item.albumId })))
  const itemsByPlaylist = new Map<string, PlaylistDetail['items']>()
  for (const [index, item] of items.entries()) {
    const track = tracks[index]
    if (!track) continue
    const list = itemsByPlaylist.get(item.playlistId)
    const entry = { itemId: item.id, addedAt: item.addedAt, addedByName: item.addedByName, track }
    if (list) list.push(entry)
    else itemsByPlaylist.set(item.playlistId, [entry])
  }
  for (const header of headers) {
    result.set(header.id, { ...header, items: itemsByPlaylist.get(header.id) ?? [] })
  }
  return result
}

/**
 * Locks a playlist for a change by `userId`. A playlist the user cannot see is 404; a
 * visible one they do not own is 403.
 */
async function lockOwned(tx: Transaction, userId: string, id: string) {
  const [row] = await tx.select().from(playlists).where(eq(playlists.id, id)).for('update')
  return checkAccess(tx, userId, row, 'owner')
}

type ItemAccess = 'add' | 'edit' | 'owner'

async function checkAccess(
  client: Transaction | typeof db,
  userId: string,
  row: typeof playlists.$inferSelect | undefined,
  access: ItemAccess,
) {
  if (!row) throw playlistNotFound()
  if (row.ownerId === userId) return row
  const [member] = await client.select({ canEdit: playlistCollaborators.canEdit }).from(playlistCollaborators)
    .where(and(eq(playlistCollaborators.playlistId, row.id), eq(playlistCollaborators.userId, userId)))
  if (!row.isPublic && !member) throw playlistNotFound()
  if (access === 'owner') throw forbidden('Only the owner can change this playlist')
  if (!member || (access === 'edit' && !member.canEdit)) throw forbidden('You do not have permission to change these songs')
  return row
}

async function lockItems(tx: Transaction, userId: string, id: string, access: ItemAccess = 'edit') {
  const [row] = await tx.select().from(playlists).where(eq(playlists.id, id)).for('update')
  return checkAccess(tx, userId, row, access)
}

async function touch(tx: Transaction, id: string) {
  await tx.update(playlists).set({ updatedAt: new Date() }).where(eq(playlists.id, id))
}

async function collaboratorIds(client: Transaction | typeof db, id: string) {
  const members = await client.select({ id: playlistCollaborators.userId }).from(playlistCollaborators)
    .where(eq(playlistCollaborators.playlistId, id))
  return members.map((member) => member.id)
}

function playlistTargets(ids: readonly string[]) {
  return ids.length === 1 ? { user: ids[0]! } : ids.map((user) => ({ user }))
}

async function invalidatePlaylist(playlist: { id: string; ownerId: string; isPublic: boolean }, extra: string[] = []) {
  const users = [...new Set([playlist.ownerId, ...extra, ...await collaboratorIds(db, playlist.id)])]
  const targets = playlistTargets(users)
  // A collaborator grant or visibility change can alter a viewer's copy even if the
  // playlist's timestamp alone cannot identify what changed.
  const detail = queryKeys.playlist(playlist.id)
  if (!playlist.isPublic) {
    await invalidate(targets, [queryKeys.playlists(), queryKeys.libraryItems(), queryKeys.home(), queryKeys.search(), detail])
    return
  }
  await invalidate([{ user: playlist.ownerId }, 'all'], [queryKeys.playlists(), queryKeys.libraryItems(), queryKeys.search(), detail])
  await invalidate(targets, [queryKeys.home()])
}

/** Creates an empty playlist owned by the user, who may own at most `PLAYLIST_LIMIT`. */
export async function createPlaylist(
  userId: string,
  input: CreatePlaylistRequest,
  tracks: readonly { trackId: string; albumId: string | null }[] = [],
): Promise<PlaylistSummary> {
  const row = await db.transaction(async (tx) => {
    // One user's creates take turns, so concurrent ones cannot all pass the count.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`squirmy:playlists:${userId}`}, 0))`)
    if (await tx.$count(playlists, eq(playlists.ownerId, userId)) >= PLAYLIST_LIMIT) {
      throw conflict(`You can have at most ${PLAYLIST_LIMIT.toLocaleString('en')} playlists`, 'too_many_playlists')
    }
    const [row] = await tx.insert(playlists).values({
      id: newId(),
      ownerId: userId,
      name: input.name,
      description: input.description ?? null,
      isPublic: input.isPublic ?? false,
    }).returning()
    if (tracks.length) await insertItems(tx, userId, row!.id, 0, tracks)
    return row!
  })
  // A new playlist heads the Library's Recently played, as a play would.
  await recordCollectionAdd(userId, { type: 'playlist', id: row.id })
  await invalidatePlaylist(row)
  return (await playlistSummaries([row.id], userId))[0]!
}

/** Renames, re-describes, files or publishes a playlist. Owner only. */
export async function updatePlaylist(userId: string, id: string, input: UpdatePlaylistRequest): Promise<PlaylistSummary> {
  const { before, after: updated } = await db.transaction(async (tx) => {
    if (input.folderId) {
      const [folder] = await tx.select({ id: playlistFolders.id }).from(playlistFolders)
        .where(and(eq(playlistFolders.id, input.folderId), eq(playlistFolders.ownerId, userId))).for('key share')
      if (!folder) throw notFound('No such playlist folder', 'playlist_folder_not_found')
    }
    const before = await lockOwned(tx, userId, id)
    const [updated] = await tx.update(playlists).set({
      folderId: input.folderId,
      name: input.name,
      description: input.description,
      isPublic: input.isPublic,
      updatedAt: new Date(),
    }).where(eq(playlists.id, id)).returning()
    return { before, after: updated! }
  })
  await invalidatePlaylist({ ...updated, isPublic: before.isPublic || updated.isPublic })
  return (await playlistSummaries([id], userId))[0]!
}

/** Deletes a playlist and its items. Owner only. */
export async function deletePlaylist(userId: string, id: string): Promise<void> {
  const { row, members } = await db.transaction(async (tx) => {
    const row = await lockOwned(tx, userId, id)
    const members = await collaboratorIds(tx, id)
    await tx.delete(playlists).where(eq(playlists.id, id))
    await tx.execute(sql`delete from cache_pins where entity_type = 'playlist' and entity_id = ${id}`)
    return { row, members }
  })
  // Before the lists: a page open on it closes rather than keep showing the old copy.
  await publishChanges(row.isPublic ? [{ user: userId }, 'all'] : playlistTargets([userId, ...members]), [{ kind: 'deleted', entity: 'playlist', ids: [id] }])
  await invalidatePlaylist(row, members)
}

type PlaylistTracks = readonly { trackId: string; albumId?: string | null }[]

export async function addPlaylistItems(
  userId: string,
  id: string,
  tracks: PlaylistTracks,
  options: { skipDuplicates?: boolean } = {},
): Promise<AddPlaylistItemsResult> {
  const addedItemIds = await appendPlaylistItems(userId, id, tracks, options)
  return { ...await getPlaylist(userId, id), addedItemIds }
}

/**
 * Answers the ids of the items it made, under the playlist lock: Undo takes out exactly those,
 * and a guest needs to know if another listener just added the same song, without fetching the
 * owner's whole playlist again.
 *
 * Appends tracks in request order. Unknown track ids fail the whole request with
 * `track_not_found`. Each item remembers the album it was added from: the one given, or
 * the album its summary would show. With `skipDuplicates`, tracks already in the
 * playlist or repeated in the request are left out. Fails with `playlist_full` when the
 * playlist would hold more than `PLAYLIST_ITEM_LIMIT`.
 */
export async function appendPlaylistItems(
  userId: string,
  id: string,
  tracks: PlaylistTracks,
  options: { skipDuplicates?: boolean } = {},
): Promise<string[]> {
  // Permission first, so a caller learns nothing about tracks from a playlist they cannot change.
  await checkItemAccess(userId, id, 'add')
  if (tracks.length > PLAYLIST_ITEM_LIMIT) throw playlistFull()
  const summaries = await alignedTrackSummaries(userId, tracks.map((track) => ({ id: track.trackId, albumId: track.albumId })))
  const unknown = tracks.filter((_, index) => !summaries[index]).map((track) => track.trackId)
  if (unknown.length > 0) throw badRequest('Some tracks do not exist', 'track_not_found', { ids: unknown })

  const { playlist, added } = await db.transaction(async (tx) => {
    const playlist = await lockItems(tx, userId, id, 'add')
    const present = await tx.select({ recordingId: playlistItems.recordingId, position: playlistItems.position }).from(playlistItems).where(eq(playlistItems.playlistId, id))
    const seen = new Set(options.skipDuplicates ? present.map((item) => item.recordingId) : [])
    const rows = summaries.flatMap((summary) => {
      if (!summary || seen.has(summary.id)) return []
      if (options.skipDuplicates) seen.add(summary.id)
      return [{ recordingId: summary.id, albumId: summary.album?.id ?? null }]
    })
    if (present.length + rows.length > PLAYLIST_ITEM_LIMIT) throw playlistFull()
    if (rows.length === 0) return { playlist, added: [] }
    const start = present.reduce((max, item) => Math.max(max, item.position + 1), 0)
    const added = await insertItems(tx, userId, id, start, rows.map((row) => ({ trackId: row.recordingId, albumId: row.albumId })))
    await touch(tx, id)
    return { playlist, added }
  })
  await invalidatePlaylist(playlist)
  return added
}

async function checkItemAccess(userId: string, id: string, access: ItemAccess) {
  await checkAccess(db, userId, (await db.select().from(playlists).where(eq(playlists.id, id)))[0], access)
}

async function insertItems(tx: Transaction, userId: string, id: string, start: number, rows: readonly { trackId: string; albumId: string | null }[]) {
  const items = rows.map((row, index) => ({
    id: newId(), playlistId: id, position: start + index, recordingId: row.trackId, albumId: row.albumId, addedBy: userId,
  }))
  await tx.insert(playlistItems).values(items)
  return items.map((item) => item.id)
}

async function setPositions(tx: Transaction, id: string, ids: readonly string[]) {
  // A catalog cascade can leave gaps; use ordinality to restore the dense order.
  await tx.execute(sql`
    update playlist_items i set position = moved.ordinality - 1
    from unnest(${uuidArray([...ids])}) with ordinality as moved(id, ordinality)
    where i.playlist_id = ${id} and i.id = moved.id and i.position <> moved.ordinality - 1`)
}

/** Resolve both ends of a move against the currently locked order. */
export async function movePlaylistItem(userId: string, id: string, move: MovePlaylistItemRequest): Promise<void> {
  const { itemId, toIndex, anchor, expectedSource } = move
  const playlist = await db.transaction(async (tx) => {
    const playlist = await lockItems(tx, userId, id)
    const order = (await tx.select({ id: playlistItems.id }).from(playlistItems)
      .where(eq(playlistItems.playlistId, id)).orderBy(playlistItems.position, playlistItems.id)).map((item) => item.id)
    const from = order.indexOf(itemId)
    if (from < 0) throw notFound('No such playlist item', 'playlist_item_not_found')
    if (expectedSource && (order[from - 1] !== expectedSource.previousId || order[from + 1] !== expectedSource.nextId)) {
      throw conflict('The playlist changed before the move could be undone.', 'playlist_changed')
    }
    order.splice(from, 1)
    const neighbor = anchor ? order.indexOf(anchor.itemId) : -1
    if (anchor && neighbor < 0) throw conflict('The destination song is gone. Try the move again.', 'playlist_changed')
    const to = anchor ? neighbor + Number(anchor.side === 'after') : Math.min(toIndex, order.length)
    if (from === to) return playlist
    order.splice(to, 0, itemId)
    await setPositions(tx, id, order)
    await touch(tx, id)
    return playlist
  })
  await invalidatePlaylist(playlist)
}

/** How long a removed song can be put back, and how many the server remembers at most. */
const RESTORE_MS = 15 * 60_000
const RESTORE_LIMIT = 50_000
/** How many of the songs before a removed one are remembered to find its place again. */
const RESTORE_ANCHORS = 20

/**
 * Songs just removed from playlists, by item id, oldest first, so Undo puts back the same items:
 * when and by whom they were added included. In memory only, like the queue's undo; a restart
 * forgets them and the undo is refused.
 */
const removals = new Map<string, {
  item: typeof playlistItems.$inferSelect
  removedBy: string
  at: number
  /** The items before it, nearest first. */
  before: string[]
  /** How many copies of the recording the removal left. More than that by now: someone added it again. */
  left: number
}>()

function forgetOldRemovals() {
  for (const [itemId, { at }] of removals) {
    if (Date.now() - at < RESTORE_MS && removals.size <= RESTORE_LIMIT) return
    removals.delete(itemId)
  }
}

/** Removes one item and closes the gap. */
export async function removePlaylistItem(userId: string, id: string, itemId: string): Promise<PlaylistDetail> {
  if (await removeItems(userId, id, [itemId]) === 0) throw notFound('No such playlist item', 'playlist_item_not_found')
  return getPlaylist(userId, id)
}

/** Removes several items in one change. Those gone already are left out. */
export async function removePlaylistItems(userId: string, id: string, itemIds: readonly string[]): Promise<PlaylistDetail> {
  await removeItems(userId, id, itemIds)
  return getPlaylist(userId, id)
}

async function removeItems(userId: string, id: string, itemIds: readonly string[]): Promise<number> {
  const wanted = new Set(itemIds)
  const { playlist, order, removed } = await db.transaction(async (tx) => {
    const playlist = await lockItems(tx, userId, id)
    const order = await itemsInOrder(tx, id)
    const removed = order.filter((item) => wanted.has(item.id))
    if (removed.length > 0) {
      await tx.delete(playlistItems).where(and(eq(playlistItems.playlistId, id), sql`${playlistItems.id} = any(${uuidArray(removed.map((item) => item.id))})`))
      await setPositions(tx, id, order.filter((item) => !wanted.has(item.id)).map((item) => item.id))
      await touch(tx, id)
    }
    return { playlist, order, removed }
  })
  if (removed.length === 0) return 0
  const copies = countCopies(order.filter((item) => !wanted.has(item.id)))
  const at = Date.now()
  order.forEach((item, index) => {
    if (!wanted.has(item.id)) return
    const before = order.slice(Math.max(0, index - RESTORE_ANCHORS), index).map((one) => one.id).reverse()
    removals.set(item.id, { item: { ...item, position: index }, removedBy: userId, at, before, left: copies.get(item.recordingId) ?? 0 })
  })
  forgetOldRemovals()
  await invalidatePlaylist(playlist)
  return removed.length
}

/**
 * Undo of a removal: puts back the items `userId` just removed together, each after the nearest
 * song that was before it and is still there. Whatever else changed meanwhile stays. A song that
 * was added again since is not doubled: it stays where it was put. Fails with `nothing_to_undo`
 * once the removal is forgotten.
 */
export async function restorePlaylistItems(userId: string, id: string, itemIds: readonly string[]): Promise<PlaylistDetail> {
  await checkItemAccess(userId, id, 'edit')
  forgetOldRemovals()
  const found = [...new Set(itemIds)].flatMap((itemId) => {
    const removal = removals.get(itemId)
    return removal && removal.removedBy === userId && removal.item.playlistId === id ? [removal] : []
  }).sort((a, b) => a.item.position - b.item.position)
  if (found.length === 0) throw conflict('These songs can’t be put back any more.', 'nothing_to_undo')
  // Follows merges since, and leaves out songs that left the catalog.
  const summaries = await alignedTrackSummaries(userId, found.map(({ item }) => ({ id: item.recordingId, albumId: item.albumId })))

  const { playlist, restored } = await db.transaction(async (tx) => {
    const playlist = await lockItems(tx, userId, id)
    const items = await itemsInOrder(tx, id)
    const present = new Set(items.map((item) => item.id))
    const copies = countCopies(items)
    const order = items.map((item) => item.id)
    const rows: (typeof playlistItems.$inferInsert)[] = []
    found.forEach(({ item, before, left }, index) => {
      const summary = summaries[index]
      if (!summary || present.has(item.id)) return
      const again = (copies.get(summary.id) ?? 0) - left
      if (again > 0) {
        copies.set(summary.id, left + again - 1)
        return
      }
      const anchor = before.find((itemId) => order.includes(itemId))
      order.splice(anchor ? order.indexOf(anchor) + 1 : Math.min(before.length ? item.position : 0, order.length), 0, item.id)
      rows.push({ ...item, recordingId: summary.id, albumId: summary.album?.id ?? null })
    })
    if (rows.length === 0) return { playlist, restored: false }
    if (order.length > PLAYLIST_ITEM_LIMIT) throw playlistFull()
    await tx.insert(playlistItems).values(rows)
    await setPositions(tx, id, order)
    await touch(tx, id)
    return { playlist, restored: true }
  })
  for (const { item } of found) removals.delete(item.id)
  if (restored) await invalidatePlaylist(playlist)
  return getPlaylist(userId, id)
}

function itemsInOrder(tx: Transaction, id: string) {
  return tx.select().from(playlistItems).where(eq(playlistItems.playlistId, id)).orderBy(playlistItems.position, playlistItems.id)
}

function countCopies(items: readonly { recordingId: string }[]) {
  const copies = new Map<string, number>()
  for (const { recordingId } of items) copies.set(recordingId, (copies.get(recordingId) ?? 0) + 1)
  return copies
}

export type PlaylistItemSlot = { itemId: string } | { trackId: string; albumId?: string | null }

/**
 * Replaces the playlist's items with `slots`, in order. A slot with `itemId` keeps that
 * item (and when it was added); one with `trackId` adds a track as `addPlaylistItems`
 * would. Items not named are removed. Unknown tracks fail with `track_not_found`, items
 * of another playlist with `playlist_item_not_found`, more than `PLAYLIST_ITEM_LIMIT`
 * slots with `playlist_full`. Refuses stale snapshots.
 */
export async function replacePlaylistItems(userId: string, id: string, slots: readonly PlaylistItemSlot[], expectedIds: readonly string[], access: 'owner' | 'edit' = 'owner'): Promise<void> {
  await checkItemAccess(userId, id, access)
  if (slots.length > PLAYLIST_ITEM_LIMIT) throw playlistFull()
  const added = slots.flatMap((slot) => 'trackId' in slot ? [slot] : [])
  const summaries = await alignedTrackSummaries(userId, added.map((slot) => ({ id: slot.trackId, albumId: slot.albumId })))
  const unknown = added.filter((_, index) => !summaries[index]).map((slot) => slot.trackId)
  if (unknown.length > 0) throw badRequest('Some tracks do not exist', 'track_not_found', { ids: unknown })

  const playlist = await db.transaction(async (tx) => {
    const playlist = await lockItems(tx, userId, id, access)
    const current = await tx.select({ id: playlistItems.id }).from(playlistItems)
      .where(eq(playlistItems.playlistId, id)).orderBy(playlistItems.position, playlistItems.id)
    if (current.length !== expectedIds.length || current.some((item, index) => item.id !== expectedIds[index])) {
      throw conflict('The playlist changed. Reload it and try again.', 'playlist_changed')
    }
    const existing = new Set(expectedIds)
    const kept = slots.flatMap((slot, position) => 'itemId' in slot ? [{ id: slot.itemId, position }] : [])
    if (kept.some((item) => !existing.has(item.id)) || new Set(kept.map((item) => item.id)).size !== kept.length) {
      throw notFound('No such playlist item', 'playlist_item_not_found')
    }
    await tx.delete(playlistItems).where(and(
      eq(playlistItems.playlistId, id),
      sql`${playlistItems.id} <> all(${uuidArray(kept.map((item) => item.id))})`,
    ))
    if (kept.length > 0) {
      await tx.execute(sql`
        update playlist_items set position = moved.position
        from unnest(${uuidArray(kept.map((item) => item.id))}, ${`{${kept.map((item) => item.position).join(',')}}`}::int[]) as moved(id, position)
        where playlist_items.id = moved.id`)
    }
    let next = 0
    const inserts = slots.flatMap((slot, position) => {
      if (!('trackId' in slot)) return []
      const summary = summaries[next++]!
      return [{ id: newId(), playlistId: id, position, recordingId: summary.id, albumId: summary.album?.id ?? null, addedBy: userId }]
    })
    if (inserts.length > 0) await tx.insert(playlistItems).values(inserts)
    await touch(tx, id)
    return playlist
  })
  await invalidatePlaylist(playlist)
}

export async function listPlaylistFolders(userId: string): Promise<PlaylistFolder[]> {
  return db.select({ id: playlistFolders.id, name: playlistFolders.name }).from(playlistFolders)
    .where(eq(playlistFolders.ownerId, userId)).orderBy(playlistFolders.name, playlistFolders.id)
}

export async function createPlaylistFolder(userId: string, name: string): Promise<PlaylistFolder> {
  const folder = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`squirmy:playlist-folders:${userId}`}, 0))`)
    if (await tx.$count(playlistFolders, eq(playlistFolders.ownerId, userId)) >= PLAYLIST_LIMIT) {
      throw conflict('You have reached the playlist folder limit', 'too_many_playlist_folders')
    }
    const [row] = await tx.insert(playlistFolders).values({ id: newId(), ownerId: userId, name })
      .returning({ id: playlistFolders.id, name: playlistFolders.name })
    return row!
  })
  await invalidate({ user: userId }, [queryKeys.playlists()])
  return folder
}

export async function deletePlaylistFolder(userId: string, id: string): Promise<void> {
  const ids = await db.transaction(async (tx) => {
    const owned = and(eq(playlistFolders.ownerId, userId), eq(playlistFolders.id, id))
    const [folder] = await tx.select({ id: playlistFolders.id }).from(playlistFolders).where(owned).for('update')
    if (!folder) throw notFound('No such playlist folder', 'playlist_folder_not_found')
    // Folder membership is only visible to the owner, so keep the shared update time.
    const rows = await tx.update(playlists).set({ folderId: null })
      .where(eq(playlists.folderId, id)).returning({ id: playlists.id })
    await tx.delete(playlistFolders).where(owned)
    return rows.map((row) => row.id)
  })
  await invalidate({ user: userId }, [queryKeys.playlists(), queryKeys.libraryItems(), queryKeys.home(), ...ids.map(queryKeys.playlist)])
}

/** The owner can invite existing accounts directly. Expose names and handles for the picker. */
export async function playlistPeople(userId: string, id: string, search: string): Promise<PlaylistPerson[]> {
  await requirePlaylistOwner(userId, id)
  return db.execute<PlaylistPerson>(sql`
    select id, username, coalesce(display_name, username) as name from users where id <> ${userId}
      and (strpos(lower(username), lower(${search})) > 0 or strpos(lower(coalesce(display_name, '')), lower(${search})) > 0)
    order by lower(username), id limit 50`)
}

export async function listPlaylistCollaborators(userId: string, id: string): Promise<PlaylistCollaborator[]> {
  await requirePlaylistOwner(userId, id)
  return db.execute<PlaylistCollaborator>(sql`
    select u.id, u.username, coalesce(u.display_name, u.username) as name,
      case when c.can_edit then 'edit' else 'add' end as role
    from playlist_collaborators c join users u on u.id = c.user_id where c.playlist_id = ${id}
    order by lower(u.username), u.id`)
}

async function requirePlaylistOwner(userId: string, id: string) {
  return checkAccess(db, userId, (await db.select().from(playlists).where(eq(playlists.id, id)))[0], 'owner')
}

export async function setPlaylistCollaborator(userId: string, id: string, collaboratorId: string, role: PlaylistCollaboratorRole | null) {
  const changed = await db.transaction(async (tx) => {
    const playlist = await lockItems(tx, userId, id, 'owner')
    if (userId === collaboratorId) throw badRequest('You already own this playlist', 'playlist_owner')
    const key = and(eq(playlistCollaborators.playlistId, id), eq(playlistCollaborators.userId, collaboratorId))
    const [before] = await tx.select().from(playlistCollaborators).where(key)
    if (role === null) {
      if (!before) return null
      await tx.delete(playlistCollaborators).where(key)
    } else {
      const canEdit = role === 'edit'
      if (before?.canEdit === canEdit) return null
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, collaboratorId)).for('key share')
      if (!user) throw notFound('No such user', 'user_not_found')
      await tx.insert(playlistCollaborators).values({ playlistId: id, userId: collaboratorId, canEdit })
        .onConflictDoUpdate({ target: [playlistCollaborators.playlistId, playlistCollaborators.userId], set: { canEdit } })
    }
    return playlist
  })
  if (changed) {
    if (role === null && !changed.isPublic) {
      await publishChanges({ user: collaboratorId }, [{ kind: 'deleted', entity: 'playlist', ids: [id] }])
    }
    await invalidatePlaylist(changed, [collaboratorId])
  }
}

export async function setPlaylistCover(userId: string, id: string, bytes: Uint8Array | null): Promise<PlaylistSummary> {
  await requirePlaylistOwner(userId, id)
  const artworkAssetId = bytes ? (await storeImage(bytes, { kind: 'cover', source: `upload:playlist:${id}` })).id : null
  const playlist = await db.transaction(async (tx) => {
    const playlist = await lockOwned(tx, userId, id)
    await tx.update(playlists).set({ artworkAssetId, updatedAt: new Date() }).where(eq(playlists.id, id))
    return playlist
  })
  await invalidatePlaylist(playlist)
  return (await playlistSummaries([id], userId))[0]!
}

export async function dedupePlaylist(userId: string, id: string, editions: boolean): Promise<PlaylistDedupeResult> {
  const { playlist, removed } = await db.transaction(async (tx) => {
    const playlist = await lockItems(tx, userId, id)
    const items = await tx.execute<{ id: string; recordingId: string; title: string; artist: string }>(sql`
      select i.id, i.recording_id as "recordingId", r.title, r.artist_credit as artist
      from playlist_items i join recordings r on r.id = i.recording_id
      where i.playlist_id = ${id} order by i.position, i.id`)
    const seen = new Set<string>()
    const copies: string[] = []
    const kept: string[] = []
    for (const item of items) {
      const title = editions && editionFreeKey(item.title)
      const artist = editions && matchKey(item.artist)
      const key = title && artist ? `${artist}|${title}` : item.recordingId
      if (seen.has(key)) copies.push(item.id)
      else kept.push(item.id)
      seen.add(key)
    }
    if (copies.length) {
      await tx.execute(sql`delete from playlist_items where playlist_id = ${id} and id = any(${uuidArray(copies)})`)
      await setPositions(tx, id, kept)
      await touch(tx, id)
    }
    return { playlist, removed: copies.length }
  })
  if (removed) await invalidatePlaylist(playlist)
  return { removed, playlist: await getPlaylist(userId, id) }
}
