import { syncTrackKey, type SyncChanges, type SyncChangesQuery, type SyncLikedSummary, type TrackSummary } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { albumIsMember, artistIsMember } from '../catalog/library.js'
import { isoTime, uuidArray } from '../catalog/sql.js'
import { trackSummaries, type TrackRef } from '../catalog/summaries.js'
import { playlistVisibleTo } from '../userdata/playlist-access.js'
import { playlistTrackRefs } from '../userdata/playlists.js'
import { changeLimit, currentSeq, readLog } from './log.js'
import { syncAlbums, syncArtists, syncLibrary, syncPlaylist, uniqueTracks } from './rows.js'

type Entry = NonNullable<Awaited<ReturnType<typeof readLog>>['entries']>[number]

async function changedMembers(userId: string, entity: 'album' | 'artist', entries: Entry[]) {
  const candidates = entries.filter((row) => row.entity === entity && row.id !== null)
  if (candidates.length === 0) return { ids: [], removed: [] }
  const table = entity === 'album' ? 'albums' : 'artists'
  const member = entity === 'album' ? albumIsMember : artistIsMember
  const rows = await db.execute<{ id: string }>(sql`
    select a.id from ${sql.identifier(table)} a where a.id = any(${uuidArray(candidates.map(({ id }) => id))})
      and a.merged_into_id is null and ${member('a.id', userId)} order by a.id`)
  const ids = new Set(rows.map(({ id }) => id))
  return { ids: [...ids], removed: candidates.flatMap(({ id, userTargeted }) => id && userTargeted && !ids.has(id) ? [id] : []) }
}

async function likedSummary(userId: string): Promise<SyncLikedSummary> {
  const [row] = await db.execute<SyncLikedSummary>(sql`
    select count(*)::int as count, ${isoTime('max(created_at)')} as latest from likes
    where user_id = ${userId} and entity_type = 'recording'`)
  return row!
}

async function changedPlaylistIds(userId: string, entries: Entry[]) {
  const ids = new Set(entries.flatMap(({ id, entity }) => id && entity === 'playlist' ? [id] : []))
  if (entries.some(({ entity }) => entity === 'playlists')) {
    const earliest = Math.min(...entries.map((row) => new Date(row.earliest).getTime()))
    const rows = await db.execute<{ id: string }>(sql`
      select p.id from playlists p where ${playlistVisibleTo(userId)}
        and p.updated_at >= ${new Date(earliest - 1_000).toISOString()}::timestamptz
      order by p.id limit ${changeLimit + 1}`)
    for (const { id } of rows) ids.add(id)
  }
  return ids
}

async function playlistContexts(userId: string, ids: string[]): Promise<TrackRef[]> {
  const [items, smart] = await Promise.all([
    db.execute<TrackRef>(sql`
      select distinct i.recording_id as id, i.album_id as "albumId"
      from playlist_items i join playlists p on p.id = i.playlist_id
      where i.recording_id = any(${uuidArray(ids)}) and p.rules is null and ${playlistVisibleTo(userId)}
      order by id, "albumId"`),
    db.execute<{ id: string }>(sql`
      select p.id from playlists p where p.rules is not null and ${playlistVisibleTo(userId)} order by p.id`),
  ])
  const changed = new Set(ids)
  const refs = [...items]
  for (const { id } of smart) {
    for (const item of await playlistTrackRefs(id)) {
      if (changed.has(item.recordingId)) refs.push({ id: item.recordingId, albumId: item.albumId })
    }
  }
  return refs
}

async function albumContexts(userId: string, ids: string[], alreadyRead: string[]): Promise<TrackSummary[]> {
  // Clean substitutions are selected from the same primary artist. Use that to find
  // possible albums and let the album page choose the edition and substitutions.
  const allowExplicit = await explicitAllowed(userId)
  const candidates = await db.execute<{ id: string }>(sql`
    with candidates as (
      select r.id from recordings r where r.id = any(${uuidArray(ids)})
        or r.merged_into_id = any(${uuidArray(ids)})
        ${allowExplicit ? sql`` : sql`or r.primary_artist_id in (
          select primary_artist_id from recordings where id = any(${uuidArray(ids)})
        )`}
    ), appearances as (
      select rl.album_id as id from release_tracks rt join releases rl on rl.id = rt.release_id
      where rt.recording_id in (select id from candidates)
      union
      select f.album_id from media_files f where f.recording_id in (select id from candidates)
        and f.missing_since is null and f.album_id is not null
    )
    select a.id from appearances a where ${albumIsMember('a.id', userId)}
      and not (a.id = any(${uuidArray(alreadyRead)})) order by a.id`)
  const { tracks } = await syncAlbums(userId, candidates.map(({ id }) => id))
  const changed = new Set(ids)
  return tracks.filter(({ id }) => changed.has(id))
}

async function changedTracks(userId: string, entries: Entry[], alreadyRead: string[]) {
  const changed = entries.filter((row) => row.entity === 'track' && row.id !== null)
  const ids = changed.map((row) => row.id!)
  const likes: SyncChanges['likes'] = []
  if (ids.length === 0) return { albums: [], other: [], likes }

  const [saved, playlistRefs, albums] = await Promise.all([
    db.execute<{ id: string; at: string }>(sql`
      select entity_id as id, ${isoTime('created_at')} as at from likes
      where user_id = ${userId} and entity_type = 'recording' and entity_id = any(${uuidArray(ids)})`),
    playlistContexts(userId, ids),
    albumContexts(userId, ids, alreadyRead),
  ])
  const liked = new Map(saved.map(({ id, at }) => [id, at]))
  const userRows = changed.filter(({ userTargeted }) => userTargeted)
  const [defaultTracks, playlistTracks] = await Promise.all([
    trackSummaries(userId, [...new Set([...liked.keys(), ...userRows.map(({ id }) => id!)])].map((id) => ({ id }))),
    trackSummaries(userId, playlistRefs),
  ])
  const noContext = new Map(defaultTracks.map((track) => [track.id, track]))
  for (const { id } of userRows) {
    const track = noContext.get(id!)
    likes.push({ id: id!, key: track ? syncTrackKey(track) : `${id}|`, likedAt: liked.get(id!) ?? null })
  }
  return { albums, other: [...defaultTracks.filter((track) => liked.has(track.id)), ...playlistTracks], likes }
}

function emptyChanges(seq: string, resync: boolean): SyncChanges {
  return {
    seq, resync, albums: [], removedAlbums: [], artists: [], removedArtists: [],
    playlists: [], removedPlaylists: [], tracks: [], likes: [], liked: null, library: null,
  }
}

export async function changes(userId: string, query: SyncChangesQuery): Promise<SyncChanges> {
  const { seq, entries } = await readLog(userId, query.since)
  if (!entries) return emptyChanges(seq, true)
  if (entries.length === 0) return emptyChanges(seq, false)
  const response = emptyChanges(seq, false)
  const playlistIds = await changedPlaylistIds(userId, entries)
  const otherCount = entries.filter(({ entity, id }) => id !== null && entity !== 'playlist').length
  if (playlistIds.size + otherCount > changeLimit) return emptyChanges(await currentSeq(), true)

  const [albumMembers, artistMembers] = await Promise.all([
    changedMembers(userId, 'album', entries),
    changedMembers(userId, 'artist', entries),
  ])
  response.removedAlbums = albumMembers.removed
  response.removedArtists = artistMembers.removed
  const [albumRows, artistRows] = await Promise.all([
    syncAlbums(userId, albumMembers.ids),
    syncArtists(userId, artistMembers.ids),
  ])
  const trackRows = await changedTracks(userId, entries, albumRows.albums.map(({ id }) => id))
  response.albums = albumRows.albums
  response.artists = artistRows
  response.tracks = uniqueTracks([...albumRows.tracks, ...trackRows.albums, ...trackRows.other])
  response.likes = trackRows.likes

  for (const id of playlistIds) {
    const row = await syncPlaylist(userId, id)
    if (row) response.playlists.push(row.playlist)
    else response.removedPlaylists.push(id)
  }

  if (entries.some(({ entity }) => entity === 'library')
    || response.removedAlbums.length || response.removedArtists.length || response.removedPlaylists.length) {
    const library = await syncLibrary(userId)
    if (library.hash !== query.library) response.library = library
  }
  if (entries.some(({ entity }) => entity === 'likes')) response.liked = await likedSummary(userId)
  return response
}
