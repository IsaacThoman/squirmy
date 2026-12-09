import { Id, SyncSeq, syncTrackKey, type SyncSnapshotPage } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { badRequest } from '../../lib/errors.js'
import { collectionCounts, collectionFile } from '../catalog/availability.js'
import { albumIsMember, artistIsMember, libraryAlbumIds, libraryShape } from '../catalog/library.js'
import { after, cursorKeys, orderBy, toPage, type Ordering } from '../catalog/pagination.js'
import { isoTime } from '../catalog/sql.js'
import { alignedTrackSummaries } from '../catalog/summaries.js'
import { mixOwnedByUser } from '../radio/index.js'
import { playlistVisibleTo } from '../userdata/playlist-access.js'
import { currentSeq } from './log.js'
import { syncAlbums, syncArtists, syncLibrary, syncMixes, syncPlaylists, uniqueTracks } from './rows.js'

const Cursor = z.object({
  seq: SyncSeq,
  phase: z.enum(['albums', 'playlists', 'mixes', 'likes']),
  position: z.string().nullable(),
})
type Cursor = z.infer<typeof Cursor>
type Phase = Cursor['phase']

const albumLimit = 40
const itemLimit = 2_000
const phases: Phase[] = ['albums', 'playlists', 'mixes', 'likes']

function decodeCursor(cursor: string): Cursor {
  try {
    const bytes = Buffer.from(cursor, 'base64url')
    if (bytes.toString('base64url') !== cursor) throw new Error()
    const value = Cursor.parse(JSON.parse(bytes.toString('utf8')))
    if (value.position === '') throw new Error()
    if (value.phase !== 'likes' && value.position !== null) Id.parse(value.position)
    return value
  } catch {
    throw badRequest('The cursor is not valid for this list', 'invalid_cursor')
  }
}

const encodeCursor = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString('base64url')

const likeOrder: Ordering = {
  name: 'sync:likes',
  keys: [
    { expression: sql`l.created_at`, type: 'timestamptz', descending: true },
    { expression: sql`l.entity_id`, type: 'uuid', descending: true },
  ],
}

async function albumIds(userId: string, position: string | null, limit: number) {
  const shape = await libraryShape(userId, 'albums')
  const member = shape === 'small' ? sql`a.id in (${libraryAlbumIds(userId)})` : albumIsMember('a.id', userId)
  return db.execute<{ id: string }>(sql`
    select a.id from albums a where ${member}
      and a.merged_into_id is null and (${position}::uuid is null or a.id > ${position})
    order by a.id limit ${limit}`)
}

function playlistIds(userId: string, position: string | null, limit: number) {
  return db.execute<{ id: string; itemCount: number }>(sql`
    select p.id, (select count(*)::int from playlist_items i where i.playlist_id = p.id) as "itemCount"
    from playlists p where ${playlistVisibleTo(userId)}
      and (${position}::uuid is null or p.id > ${position})
    order by p.id limit ${limit}`)
}

function savedMixIds(userId: string, position: string | null, limit: number) {
  return db.execute<{ id: string }>(sql`
    select l.entity_id as id from likes l
    where l.user_id = ${userId} and l.entity_type = 'mix'
      and ${mixOwnedByUser(sql`l.entity_id`, userId)}
      and (${position}::uuid is null or l.entity_id > ${position})
    order by l.entity_id limit ${limit}`)
}

async function nextPhase(userId: string, seq: string, start: number): Promise<string | null> {
  const [row] = await db.execute<{ phase: Phase }>(sql`
    select phase from (
      select 0 as n, 'albums' as phase where ${start} <= 0 and (
        (${collectionCounts(userId)} and exists (
          select 1 from media_files f join albums a on a.id = f.album_id
          where ${collectionFile('f')} and a.merged_into_id is null
        ))
        or exists (
          select 1 from likes s join albums a on a.id = s.entity_id
          where s.user_id = ${userId} and s.entity_type = 'album' and a.merged_into_id is null
        )
      )
      union all
      select 1, 'playlists' where ${start} <= 1 and exists (select 1 from playlists p where ${playlistVisibleTo(userId)})
      union all
      select 2, 'mixes' where ${start} <= 2 and exists (
        select 1 from likes l where l.user_id = ${userId} and l.entity_type = 'mix'
          and ${mixOwnedByUser(sql`l.entity_id`, userId)})
      union all
      select 3, 'likes' where ${start} <= 3 and exists (select 1 from likes where user_id = ${userId} and entity_type = 'recording')
    ) available order by n limit 1`)
  return row ? encodeCursor({ seq, phase: row.phase, position: null }) : null
}

export async function snapshot(userId: string, cursor: string | undefined): Promise<SyncSnapshotPage> {
  const state = cursor === undefined ? null : decodeCursor(cursor)
  const seq = state?.seq ?? await currentSeq()
  const page: SyncSnapshotPage = { seq, library: null, albums: [], artists: [], playlists: [], mixes: [], likes: [], tracks: [], nextCursor: null }

  if (!state) {
    const [library, artists, nextCursor] = await Promise.all([
      syncLibrary(userId),
      db.execute<{ id: string }>(sql`
        select a.id from artists a where a.merged_into_id is null and ${artistIsMember('a.id', userId)} order by a.id
      `).then((rows) => syncArtists(userId, rows.map(({ id }) => id))),
      nextPhase(userId, seq, 0),
    ])
    return { ...page, library, artists, nextCursor }
  }

  const { phase, position } = state
  if (phase === 'albums') {
    const rows = await albumIds(userId, position, albumLimit + 1)
    const ids = rows.slice(0, albumLimit).map(({ id }) => id)
    Object.assign(page, await syncAlbums(userId, ids))
    if (rows.length > albumLimit) page.nextCursor = encodeCursor({ seq, phase, position: ids.at(-1)! })
  } else if (phase === 'playlists') {
    // Empty playlists also take space in the response.
    const rows = await playlistIds(userId, position, itemLimit + 1)
    const candidates = rows.slice(0, itemLimit)
    let last = position
    let items = 0
    let cursorIndex = 0
    while (cursorIndex < candidates.length && items < itemLimit) {
      const batch: string[] = []
      let projected = items
      while (cursorIndex < candidates.length && batch.length < 50) {
        const candidate = candidates[cursorIndex]!
        if ((page.playlists.length + batch.length) > 0 && projected + candidate.itemCount > itemLimit) break
        batch.push(candidate.id)
        projected += candidate.itemCount
        cursorIndex++
        if (projected >= itemLimit) break
      }
      if (batch.length === 0) break
      const hydrated = await syncPlaylists(userId, batch)
      let stopped = false
      for (const id of batch) {
        const row = hydrated.get(id)
        if (row) {
          if (page.playlists.length > 0 && items + row.playlist.items.length > itemLimit) {
            stopped = true
            break
          }
          page.playlists.push(row.playlist)
          page.tracks.push(...row.tracks)
          items += row.playlist.items.length
        }
        last = id
        if (items >= itemLimit) {
          stopped = true
          break
        }
      }
      if (stopped) break
    }
    if (rows.length > 0 && last !== rows.at(-1)!.id) page.nextCursor = encodeCursor({ seq, phase, position: last })
  } else if (phase === 'mixes') {
    const rows = await savedMixIds(userId, position, albumLimit + 1)
    const ids = rows.slice(0, albumLimit).map(({ id }) => id)
    Object.assign(page, await syncMixes(userId, ids))
    if (rows.length > albumLimit) page.nextCursor = encodeCursor({ seq, phase, position: ids.at(-1)! })
  } else {
    const rows = await db.execute<{ id: string; likedAt: string; cursorKeys: string[] }>(sql`
      select l.entity_id as id, ${isoTime('l.created_at')} as "likedAt", ${cursorKeys(likeOrder)}
      from likes l where l.user_id = ${userId} and l.entity_type = 'recording' and ${after(likeOrder, position ?? undefined)}
      order by ${orderBy(likeOrder)} limit ${itemLimit + 1}`)
    const visible = rows.slice(0, itemLimit)
    const tracks = await alignedTrackSummaries(userId, visible.map(({ id }) => ({ id })))
    for (const [index, track] of tracks.entries()) {
      if (!track) continue
      page.tracks.push(track)
      page.likes.push({ id: track.id, key: syncTrackKey(track), likedAt: visible[index]!.likedAt })
    }
    const next = toPage(likeOrder, rows, itemLimit, []).nextCursor
    if (next) page.nextCursor = encodeCursor({ seq, phase, position: next })
  }
  const following = phases.indexOf(phase) + 1
  if (!page.nextCursor && following < phases.length) page.nextCursor = await nextPhase(userId, seq, following)
  page.tracks = uniqueTracks(page.tracks)
  return page
}
