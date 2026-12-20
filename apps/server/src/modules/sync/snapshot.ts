import { Id, SyncSeq, syncTrackKey, type SyncSnapshotPage } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { badRequest } from '../../lib/errors.js'
import { collectionCounts, collectionFile } from '../catalog/availability.js'
import { albumIsMember, artistIsMember, libraryAlbumIds, libraryArtistIds, libraryShape } from '../catalog/library.js'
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
const playlistBatchSize = 25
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

async function artistIds(userId: string) {
  const shape = await libraryShape(userId, 'albums')
  const member = shape === 'small' ? sql`a.id = any(array(${libraryArtistIds(userId)}))` : artistIsMember('a.id', userId)
  return db.execute<{ id: string }>(sql`
    select a.id from artists a where a.merged_into_id is null and ${member} order by a.id`)
}

async function albumIds(userId: string, position: string | null, limit: number) {
  const shape = await libraryShape(userId, 'albums')
  const member = shape === 'small' ? sql`a.id in (${libraryAlbumIds(userId)})` : albumIsMember('a.id', userId)
  return db.execute<{ id: string }>(sql`
    select a.id from albums a where ${member}
      and a.merged_into_id is null and (${position}::uuid is null or a.id > ${position})
    order by a.id limit ${limit}`)
}

function playlistCandidates(userId: string, position: string | null) {
  return sql`from playlists p where ${playlistVisibleTo(userId)} ${position ? sql`and p.id > ${position}` : sql``}`
}

function playlistIds(userId: string, position: string | null, limit: number, remainingItems: number) {
  return db.execute<{ id: string; itemCount: number }>(sql`
    select p.id, (select count(*)::int from (
      select 1 from playlist_items i where i.playlist_id = p.id limit ${remainingItems + 1}
    ) items) as "itemCount"
    ${playlistCandidates(userId, position)}
    order by p.id limit ${limit}`)
}

async function snapshotPlaylists(userId: string, position: string | null, page: SyncSnapshotPage): Promise<string | null> {
  let last = position
  let items = 0
  let scanned = 0
  const next = () => encodeCursor({ seq: page.seq, phase: 'playlists', position: last })
  // Empty playlists also take space. Cap their number separately from the item budget.
  while (scanned < itemLimit && items < itemLimit) {
    const limit = Math.min(playlistBatchSize, itemLimit - scanned)
    const candidates = await playlistIds(userId, last, limit, itemLimit - items)
    let index = 0
    while (index < candidates.length && items < itemLimit) {
      const batch: string[] = []
      let projected = items
      while (index < candidates.length && projected < itemLimit) {
        const candidate = candidates[index]!
        // Always leave room for the first playlist, even if it exceeds the item budget.
        if ((page.playlists.length > 0 || batch.length > 0) && projected + candidate.itemCount > itemLimit) break
        batch.push(candidate.id)
        projected += candidate.itemCount
        index++
      }
      if (!batch.length) return next()
      const hydrated = await syncPlaylists(userId, batch)
      for (const id of batch) {
        const row = hydrated.get(id)
        if (row) {
          // Item rows may have changed since the lookahead.
          if (page.playlists.length > 0 && items + row.playlist.items.length > itemLimit) return next()
          page.playlists.push(row.playlist)
          page.tracks.push(...row.tracks)
          items += row.playlist.items.length
        }
        last = id
        if (items >= itemLimit) break
      }
    }
    if (candidates.length && last !== candidates.at(-1)!.id) return next()
    if (candidates.length < limit) return null
    scanned += candidates.length
  }
  const [more] = await db.execute(sql`select p.id ${playlistCandidates(userId, last)} limit 1`)
  return more ? next() : null
}

function savedMixIds(userId: string, position: string | null, limit: number) {
  return db.execute<{ id: string }>(sql`
    select id from (
      select l.entity_id as id from likes l
      where l.user_id = ${userId} and l.entity_type = 'mix'
        and ${mixOwnedByUser(sql`l.entity_id`, userId)}
      union
      select cm.id from custom_mixes cm
      where cm.user_id = ${userId}
    ) saved
    where (${position}::uuid is null or saved.id > ${position})
    order by saved.id limit ${limit}`)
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
      select 2, 'mixes' where ${start} <= 2 and (
        exists (
          select 1 from likes l where l.user_id = ${userId} and l.entity_type = 'mix'
            and ${mixOwnedByUser(sql`l.entity_id`, userId)})
        or exists (select 1 from custom_mixes cm where cm.user_id = ${userId})
      )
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
      artistIds(userId).then((rows) => syncArtists(userId, rows.map(({ id }) => id))),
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
    page.nextCursor = await snapshotPlaylists(userId, position, page)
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
