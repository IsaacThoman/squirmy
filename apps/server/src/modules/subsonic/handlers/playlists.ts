/**
 * Playlists, through the userdata service. Subsonic clients only see the tracks the
 * server can play, so counts, durations and song indexes are over those, and edits keep
 * the hidden tracks: `songIndexToRemove=1` removes the second playable track, and an
 * overwrite (createPlaylist with `playlistId`) fills the playable slots in order.
 */
import { CreatePlaylistRequest, PLAYLIST_ITEM_LIMIT } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../../database/client.js'
import { isoTime, uuidArray } from '../../catalog/sql.js'
import { resolveMerged } from '../../catalog/redirects.js'
import { onDemandRecordings } from '../../acquisition/coverage.js'
import { blockedRecordingsFor, recordingNotBlocked } from '../../catalog/blocked.js'
import { trackExplicit } from '../../catalog/credits.js'
import { explicitAllowed } from '../../catalog/explicit.js'
import { onDemandPolicy } from '../on-demand.js'
import type { SubsonicUser } from '../auth.js'
import { usernameKey } from '../../auth/service.js'
import {
  addPlaylistItems, createPlaylist, deletePlaylist, playlistFull, replacePlaylistItems, updatePlaylist, type PlaylistItemSlot,
} from '../../userdata/playlists.js'
import { playlistVisibleTo } from '../../userdata/playlist-access.js'
import { coverArtId, expectId, playlistId } from '../ids.js'
import { invalidParameter, missingParameter, notAuthorized, notFound, type Context, type Handler, type Payload } from '../protocol.js'
import { fileForSong, songs } from '../songs.js'
import { presentFiles, seconds, servableArt } from '../sql.js'

type PlaylistRow = {
  id: string
  name: string
  description: string | null
  ownerId: string
  owner: string
  isPublic: boolean
  created: string
  changed: string
  songCount: number
  durationMs: number | string
  artworkId: string | null
  collaboratorRole: 'add' | 'edit' | null
}

/** Visible playlists, or all of `ownerId`'s (for admins), newest change first. */
async function playlistRows(userId: string, filter: { ids?: string[]; ownerId?: string }): Promise<PlaylistRow[]> {
  return db.execute<PlaylistRow>(sql`
    select p.id, p.name, p.description, p.owner_id as "ownerId", u.username as owner, p.is_public as "isPublic",
      ${isoTime('p.created_at')} as created, ${isoTime('p.updated_at')} as changed,
      stats."songCount", stats."durationMs", coalesce(${servableArt('p.artwork_asset_id')}, cover.id) as "artworkId",
      (select case when c.can_edit then 'edit' else 'add' end from playlist_collaborators c
       where c.playlist_id = p.id and c.user_id = ${userId}) as "collaboratorRole"
    from playlists p
    join users u on u.id = p.owner_id
    cross join lateral (
      select count(*)::int as "songCount", coalesce(sum(r.duration_ms), 0)::int8 as "durationMs"
      from playlist_items i join recordings r on r.id = i.recording_id
      where i.playlist_id = p.id
        and exists (select 1 from media_files f where f.recording_id = i.recording_id and ${presentFiles('f')})
        and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}
    ) stats
    left join lateral (
      select ${servableArt('a.artwork_asset_id')} as id from playlist_items i join albums a on a.id = i.album_id
      where i.playlist_id = p.id and ${servableArt('a.artwork_asset_id')} is not null order by i.position limit 1
    ) cover on true
    where ${filter.ownerId ? sql`p.owner_id = ${filter.ownerId}` : playlistVisibleTo(userId)}
      ${filter.ids ? sql`and p.id = any(${uuidArray(filter.ids)})` : sql``}
    order by p.updated_at desc, p.id desc`)
}

function toPlaylist(row: PlaylistRow, userId: string): Payload {
  return {
    id: playlistId(row.id),
    name: row.name,
    comment: row.description ?? undefined,
    owner: row.owner,
    public: row.isPublic,
    songCount: row.songCount,
    duration: seconds(Number(row.durationMs)),
    created: row.created,
    changed: row.changed,
    coverArt: row.artworkId ? coverArtId(row.artworkId) : undefined,
    readonly: row.ownerId !== userId && row.collaboratorRole === null,
  }
}

/** Every item in order, with whether the server can play it (what Subsonic clients see). */
async function playlistItems(ids: string[], user: SubsonicUser, includeOnDemand: boolean) {
  const items = await db.execute<{ playlistId: string; itemId: string; recordingId: string; albumId: string | null }>(sql`
    select playlist_id as "playlistId", id as "itemId", recording_id as "recordingId", album_id as "albumId"
    from playlist_items where playlist_id = any(${uuidArray(ids)}) order by playlist_id, position, id`)
  if (!items.length) return []
  const [resolved, albums, allowed] = await Promise.all([
    resolveMerged('recordings', items.map((item) => item.recordingId)),
    resolveMerged('albums', items.flatMap((item) => item.albumId ? [item.albumId] : [])),
    explicitAllowed(user.id),
  ])
  // The advisory and duration follow the same preferred file as the displayed song.
  // Keeping the item id here preserves duplicate slots when an index is removed.
  const [slots, blocked] = await Promise.all([
    db.execute<{ item: string; recording: string; owned: boolean; durationMs: number; explicit: boolean }>(sql`
      select slot.item, r.id as recording, f.id is not null as owned,
        coalesce(nullif(f.duration_ms, 0), r.duration_ms, 0) as "durationMs",
        ${allowed ? sql`false` : sql`coalesce((f.tags ->> 'explicit')::boolean, ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`f.album_id`)}, false)`} as explicit
      from unnest(${uuidArray(items.map((item) => item.itemId))},
        ${uuidArray(items.map((item) => resolved.get(item.recordingId) ?? null))},
        ${uuidArray(items.map((item) => albums.get(item.albumId ?? '') ?? null))}) as slot(item, recording, album)
      join recordings r on r.id = slot.recording
      left join lateral (${fileForSong(user.id, sql`r.id`, sql`slot.album`)}) f on true`),
    blockedRecordingsFor(user.id, [...resolved.values()]),
  ])
  const covered = includeOnDemand
    ? await onDemandRecordings(slots.filter((slot) => !slot.owned && !slot.explicit && !blocked.has(slot.recording)).map((slot) => slot.recording))
    : new Set<string>()
  const byItem = new Map(slots.map((slot) => [slot.item, slot]))
  return items.map((item) => {
    const slot = byItem.get(item.itemId)
    const visible = !!slot && !slot.explicit && !blocked.has(slot.recording) && (slot.owned || covered.has(slot.recording))
    return { ...item, durationMs: visible ? slot.durationMs : 0, visible }
  })
}

async function readPlaylist(userId: string, value: string): Promise<PlaylistRow> {
  const [row] = await playlistRows(userId, { ids: [expectId(value, 'playlist').id] })
  if (!row) throw notFound('Playlist')
  return row
}

async function playlistWithSongs(user: SubsonicUser, id: string): Promise<Payload> {
  const userId = user.id
  const [row] = await playlistRows(userId, { ids: [id] })
  if (!row) throw notFound('Playlist')
  const includeOnDemand = !!await onDemandPolicy(user)
  const items = (await playlistItems([id], user, includeOnDemand)).filter((item) => item.visible)
  const entry = await songs(userId, items.map((item) => ({ id: item.recordingId, albumId: item.albumId })), includeOnDemand)
  return { ...toPlaylist(row, userId), songCount: entry.length, duration: seconds(items.reduce((sum, item) => sum + item.durationMs, 0)), entry }
}

/**
 * The playlist's full item list after the visible part became `visible`: hidden items
 * keep their places, visible slots take the new list in order, and the rest goes last.
 */
export function mergeVisible(items: readonly { itemId: string; visible: boolean }[], visible: readonly PlaylistItemSlot[]): PlaylistItemSlot[] {
  const pending = [...visible]
  const merged: PlaylistItemSlot[] = []
  for (const item of items) {
    if (!item.visible) merged.push({ itemId: item.itemId })
    else if (pending.length > 0) merged.push(pending.shift()!)
  }
  return [...merged, ...pending]
}

/** Refuses more ids than a playlist holds before any of them reaches a query. */
function songIds(values: readonly string[]): string[] {
  if (values.length > PLAYLIST_ITEM_LIMIT) throw playlistFull()
  return values.map((value) => expectId(value, 'track').id)
}

/** Names and comments within the native API's limits, so both kinds of client can show what either saved. */
function playlistName(value: string): string {
  const parsed = CreatePlaylistRequest.shape.name.safeParse(value)
  if (!parsed.success) throw invalidParameter('name')
  return parsed.data
}

function playlistComment(value: string): string | null {
  const parsed = CreatePlaylistRequest.shape.description.safeParse(value || null)
  if (!parsed.success) throw invalidParameter('comment')
  return parsed.data ?? null
}

async function createOrOverwrite({ user, params }: Context): Promise<Payload> {
  const tracks = songIds(params.all('songId'))
  const existing = params.string('playlistId')
  if (existing) {
    const row = await readPlaylist(user.id, existing)
    if (row.ownerId !== user.id) throw notAuthorized()
    const name = params.string('name')
    if (name) await updatePlaylist(user.id, row.id, { name: playlistName(name) })
    // Tracks already in the playlist keep their items, and with them when they were added.
    const items = await playlistItems([row.id], user, !!await onDemandPolicy(user))
    const reusable = new Map<string, string[]>()
    for (const item of items.filter((candidate) => candidate.visible)) {
      const list = reusable.get(item.recordingId) ?? []
      list.push(item.itemId)
      reusable.set(item.recordingId, list)
    }
    const visible = tracks.map((trackId): PlaylistItemSlot => {
      const itemId = reusable.get(trackId)?.shift()
      return itemId ? { itemId } : { trackId }
    })
    await replacePlaylistItems(user.id, row.id, mergeVisible(items, visible), items.map((item) => item.itemId))
    return { playlist: await playlistWithSongs(user, row.id) }
  }
  const name = params.string('name')
  if (!name) throw missingParameter('name')
  const created = await createPlaylist(user.id, { name: playlistName(name) })
  if (tracks.length > 0) await addPlaylistItems(user.id, created.id, tracks.map((trackId) => ({ trackId })))
  return { playlist: await playlistWithSongs(user, created.id) }
}

async function updatePlaylistHandler({ user, params }: Context): Promise<Payload> {
  const row = await readPlaylist(user.id, params.required('playlistId'))
  if (row.ownerId !== user.id && !row.collaboratorRole) throw notAuthorized()
  const name = params.string('name')
  const comment = params.string('comment')
  const isPublic = params.bool('public')
  const added = songIds(params.all('songIdToAdd'))
  const removed = new Set(params.all('songIndexToRemove').map((value) => {
    if (!/^\d+$/.test(value)) throw invalidParameter('songIndexToRemove')
    return Number(value)
  }))
  const metadata = name !== undefined || comment !== undefined || isPublic !== undefined
  if (metadata && row.ownerId !== user.id) throw notAuthorized()
  if (removed.size && row.collaboratorRole === 'add') throw notAuthorized()
  if (metadata) {
    await updatePlaylist(user.id, row.id, {
      name: name ? playlistName(name) : undefined,
      description: comment === undefined ? undefined : playlistComment(comment),
      isPublic,
    })
  }
  if (!removed.size && added.length) {
    await addPlaylistItems(user.id, row.id, added.map((trackId) => ({ trackId })))
  } else if (removed.size) {
    const items = await playlistItems([row.id], user, !!await onDemandPolicy(user))
    const visible = items.filter((item) => item.visible)
    if ([...removed].some((index) => index >= visible.length)) throw invalidParameter('songIndexToRemove')
    const removedIds = new Set(visible.filter((_, index) => removed.has(index)).map((item) => item.itemId))
    const kept = items.filter((item) => !removedIds.has(item.itemId)).map((item): PlaylistItemSlot => ({ itemId: item.itemId }))
    await replacePlaylistItems(user.id, row.id, [...kept, ...added.map((trackId) => ({ trackId }))], items.map((item) => item.itemId), 'edit')
  }
  return {}
}

export const playlistEndpoints: Record<string, Handler> = {
  getPlaylists: async ({ user, params }) => {
    const username = params.string('username')
    let ownerId: string | undefined
    if (username && usernameKey(username) !== user.usernameKey) {
      if (user.role !== 'admin') throw notAuthorized()
      const [owner] = await db.execute<{ id: string }>(sql`select id from users where username_key = ${usernameKey(username)}`)
      if (!owner) throw notFound('User')
      ownerId = owner.id
    }
    const rows = await playlistRows(user.id, { ownerId })
    const includeOnDemand = rows.length > 0 && !!await onDemandPolicy(user)
    if (rows.length && (includeOnDemand || !await explicitAllowed(user.id))) {
      const byId = new Map(rows.map((row) => [row.id, row]))
      const items = await playlistItems([...byId.keys()], user, includeOnDemand)
      for (const row of rows) {
        row.songCount = 0
        row.durationMs = 0
      }
      for (const item of items) {
        if (!item.visible) continue
        const row = byId.get(item.playlistId)!
        row.songCount++
        row.durationMs = Number(row.durationMs) + item.durationMs
      }
    }
    return { playlists: { playlist: rows.map((row) => toPlaylist(row, user.id)) } }
  },
  getPlaylist: async ({ user, params }) => ({ playlist: await playlistWithSongs(user, expectId(params.required('id'), 'playlist').id) }),
  createPlaylist: createOrOverwrite,
  updatePlaylist: updatePlaylistHandler,
  deletePlaylist: async ({ user, params }) => {
    const row = await readPlaylist(user.id, params.required('id'))
    if (row.ownerId !== user.id) throw notAuthorized()
    await deletePlaylist(user.id, row.id)
    return {}
  },
}
