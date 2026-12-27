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
import { fileForSong, fileOrderForSong, songsWithDuration } from '../songs.js'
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
async function playlistRows(userId: string, filter: { ids?: string[]; ownerId?: string; skipStats?: boolean }): Promise<PlaylistRow[]> {
  if (filter.skipStats) {
    return db.execute<PlaylistRow>(sql`
      select p.id, p.name, p.description, p.owner_id as "ownerId", u.username as owner, p.is_public as "isPublic",
        ${isoTime('p.created_at')} as created, ${isoTime('p.updated_at')} as changed,
        0::int as "songCount", 0::int8 as "durationMs", coalesce(${servableArt('p.artwork_asset_id')}, cover.id) as "artworkId",
        (select case when c.can_edit then 'edit' else 'add' end from playlist_collaborators c
         where c.playlist_id = p.id and c.user_id = ${userId}) as "collaboratorRole"
      from playlists p
      join users u on u.id = p.owner_id
      left join lateral (
        select ${servableArt('a.artwork_asset_id')} as id from playlist_items i join albums a on a.id = i.album_id
        where p.artwork_asset_id is null and i.playlist_id = p.id and ${servableArt('a.artwork_asset_id')} is not null order by i.position limit 1
      ) cover on true
      where ${filter.ownerId ? sql`p.owner_id = ${filter.ownerId}` : playlistVisibleTo(userId)}
        ${filter.ids ? sql`and p.id = any(${uuidArray(filter.ids)})` : sql``}
      order by p.updated_at desc, p.id desc`)
  }
  return db.execute<PlaylistRow>(sql`
    with visible as materialized (
      select p.id, p.name, p.description, p.owner_id as "ownerId", u.username as owner, p.is_public as "isPublic",
        ${isoTime('p.created_at')} as created, ${isoTime('p.updated_at')} as changed,
        p.updated_at, p.artwork_asset_id
      from playlists p
      join users u on u.id = p.owner_id
      where ${filter.ownerId ? sql`p.owner_id = ${filter.ownerId}` : playlistVisibleTo(userId)}
        ${filter.ids ? sql`and p.id = any(${uuidArray(filter.ids)})` : sql``}
    ),
    stats as (
      select i.playlist_id, count(*)::int as "songCount", coalesce(sum(r.duration_ms), 0)::int8 as "durationMs"
      from playlist_items i
      join visible v on v.id = i.playlist_id
      join recordings r on r.id = i.recording_id
      where exists (select 1 from media_files f where f.recording_id = i.recording_id and ${presentFiles('f')})
        and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)}
      group by i.playlist_id
    )
    select v.id, v.name, v.description, v."ownerId", v.owner, v."isPublic", v.created, v.changed,
      coalesce(s."songCount", 0)::int as "songCount", coalesce(s."durationMs", 0)::int8 as "durationMs",
      coalesce(${servableArt('v.artwork_asset_id')}, cover.id) as "artworkId",
      (select case when c.can_edit then 'edit' else 'add' end from playlist_collaborators c
       where c.playlist_id = v.id and c.user_id = ${userId}) as "collaboratorRole"
    from visible v
    left join stats s on s.playlist_id = v.id
    left join lateral (
      select ${servableArt('a.artwork_asset_id')} as id from playlist_items i join albums a on a.id = i.album_id
      where v.artwork_asset_id is null and i.playlist_id = v.id and ${servableArt('a.artwork_asset_id')} is not null order by i.position limit 1
    ) cover on true
    order by v.updated_at desc, v.id desc`)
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
async function playlistItems(ids: string[], user: SubsonicUser, includeOnDemand: boolean, preloadedAllowed?: boolean) {
  const items = await db.execute<{ playlistId: string; itemId: string; recordingId: string; albumId: string | null }>(sql`
    select playlist_id as "playlistId", id as "itemId", recording_id as "recordingId", album_id as "albumId"
    from playlist_items where playlist_id = any(${uuidArray(ids)}) order by playlist_id, position, id`)
  if (!items.length) return []
  const [resolved, albums, allowed, hasPicks] = await Promise.all([
    resolveMerged('recordings', items.map((item) => item.recordingId)),
    resolveMerged('albums', items.flatMap((item) => item.albumId ? [item.albumId] : [])),
    preloadedAllowed !== undefined ? Promise.resolve(preloadedAllowed) : explicitAllowed(user.id),
    db.execute<{ any: boolean }>(sql`select exists (select 1 from version_picks where user_id = ${user.id}) as any`).then(([row]) => Boolean(row?.any)),
  ])
  const pairKey = (recording: string, album: string | null) => `${recording}|${album ?? ''}`
  const resolvedPairs = new Map<string, { recording: string; album: string | null }>()
  for (const item of items) {
    const recording = resolved.get(item.recordingId)
    if (!recording) continue
    const album = item.albumId ? albums.get(item.albumId) ?? null : null
    const key = pairKey(recording, album)
    if (!resolvedPairs.has(key)) resolvedPairs.set(key, { recording, album })
  }
  const pairs = [...resolvedPairs.values()]
  if (!pairs.length) return items.map((item) => ({ ...item, durationMs: 0, visible: false }))
  const recordingIds = [...new Set(pairs.map((pair) => pair.recording))]
  const recordingIdArray = uuidArray(recordingIds)
  // The advisory and duration follow the same preferred file as the displayed song.
  // Deduplicating `(recording, album)` pairs avoids re-evaluating shared tracks across playlists.
  const bulk = pairs.length >= 200
  const slotsQuery = bulk
    ? sql`
      with req as materialized (
        select recording, album, idx from unnest(${uuidArray(pairs.map((pair) => pair.recording))},
          ${uuidArray(pairs.map((pair) => pair.album))}) with ordinality as t(recording, album, idx)
      ),
      held_files as materialized (
        select id, recording_id, album_id, duration_ms, tags, lossless, bitrate, added_at, missing_since, source, release_id, codec, channels, sample_rate, bit_depth
        from media_files candidate
        where candidate.recording_id = any(${recordingIdArray})
          and (${presentFiles('candidate')} or candidate.remote)
      ),
      best_file as (
        select distinct on (req.idx) req.idx as req_idx, candidate.id, candidate.album_id, candidate.duration_ms, candidate.tags
        from req
        join held_files candidate on candidate.recording_id = req.recording and ${presentFiles('candidate')}
        order by req.idx, ${fileOrderForSong(user.id, sql`req.recording`, sql`req.album`, hasPicks)}
      )
      ${allowed ? sql`` : sql`, explicit_files as (select distinct recording_id from held_files where tags ? 'explicit')`}
      select req.recording, req.album, f.id is not null as owned,
        coalesce(nullif(f.duration_ms, 0), r.duration_ms, 0) as "durationMs",
        ${allowed ? sql`false` : sql`coalesce(
          (f.tags ->> 'explicit')::boolean,
          case when ef.recording_id is not null then ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`f.album_id`)} else r.explicit end,
          false
        )`} as explicit
      from req
      join recordings r on r.id = req.recording
      left join best_file f on f.req_idx = req.idx
      ${allowed ? sql`` : sql`left join explicit_files ef on ef.recording_id = r.id`}
      where r.id = any(${recordingIdArray})`
    : sql`
      select req.recording, req.album, f.id is not null as owned,
        coalesce(nullif(f.duration_ms, 0), r.duration_ms, 0) as "durationMs",
        ${allowed ? sql`false` : sql`coalesce((f.tags ->> 'explicit')::boolean, ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`f.album_id`)}, false)`} as explicit
      from unnest(${uuidArray(pairs.map((pair) => pair.recording))},
        ${uuidArray(pairs.map((pair) => pair.album))}) as req(recording, album)
      join recordings r on r.id = req.recording
      left join lateral (${fileForSong(user.id, sql`r.id`, sql`req.album`, hasPicks)}) f on true
      where r.id = any(${recordingIdArray})`
  const [slots, blocked] = await Promise.all([
    db.execute<{ recording: string; album: string | null; owned: boolean; durationMs: number; explicit: boolean }>(slotsQuery),
    blockedRecordingsFor(user.id, recordingIds),
  ])
  const covered = includeOnDemand
    ? await onDemandRecordings(slots.filter((slot) => !slot.owned && !slot.explicit && !blocked.has(slot.recording)).map((slot) => slot.recording))
    : new Set<string>()
  const byPair = new Map(slots.map((slot) => [pairKey(slot.recording, slot.album), slot]))
  return items.map((item) => {
    const recording = resolved.get(item.recordingId)
    const album = item.albumId ? albums.get(item.albumId) ?? null : null
    const slot = recording ? byPair.get(pairKey(recording, album)) : undefined
    const visible = !!slot && !slot.explicit && !blocked.has(slot.recording) && (slot.owned || covered.has(slot.recording))
    return { ...item, durationMs: visible ? slot.durationMs : 0, visible }
  })
}

async function readPlaylist(userId: string, value: string): Promise<PlaylistRow> {
  const [row] = await playlistRows(userId, { ids: [expectId(value, 'playlist').id], skipStats: true })
  if (!row) throw notFound('Playlist')
  return row
}

async function playlistWithSongs(user: SubsonicUser, id: string): Promise<Payload> {
  const userId = user.id
  const [[row], includeOnDemand, rawItems] = await Promise.all([
    playlistRows(userId, { ids: [id], skipStats: true }),
    onDemandPolicy(user).then(Boolean),
    db.execute<{ recordingId: string; albumId: string | null }>(sql`
      select recording_id as "recordingId", album_id as "albumId"
      from playlist_items where playlist_id = ${id} order by position, id`),
  ])
  if (!row) throw notFound('Playlist')
  const { entries: entry, durationMs } = await songsWithDuration(
    userId,
    rawItems.map((item) => ({ id: item.recordingId, albumId: item.albumId })),
    includeOnDemand,
  )
  return { ...toPlaylist(row, userId), songCount: entry.length, duration: seconds(durationMs), entry }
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
    const [includeOnDemand, allowed] = await Promise.all([
      onDemandPolicy(user).then(Boolean),
      explicitAllowed(user.id),
    ])
    const recompute = includeOnDemand || !allowed
    const rows = await playlistRows(user.id, { ownerId, skipStats: recompute })
    if (rows.length && recompute) {
      const byId = new Map(rows.map((row) => [row.id, row]))
      const items = await playlistItems([...byId.keys()], user, includeOnDemand, allowed)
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
