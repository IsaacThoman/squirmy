import { syncTrackKey, type SyncChanges, type SyncChangesQuery, type SyncLikedSummary, type TrackSummary } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { explicitAllowed } from '../catalog/explicit.js'
import { albumIsMember } from '../catalog/library.js'
import { isoTime, uuidArray } from '../catalog/sql.js'
import { trackSummaries, type TrackRef } from '../catalog/summaries.js'
import { savedMixTrackRefs } from '../radio/index.js'
import { playlistVisibleTo } from '../userdata/playlist-access.js'
import { playlistTrackRefs } from '../userdata/playlists.js'
import { currentSeq } from './log.js'
import { changeLimit, readLog } from './read.js'
import { libraryChange, libraryMembers, syncAlbums, syncArtists, syncLibrary, syncMixes, syncPlaylist, uniqueTracks } from './rows.js'

type Entry = NonNullable<Awaited<ReturnType<typeof readLog>>['entries']>[number]

async function changedMembers(userId: string, entity: 'album' | 'artist', entries: Entry[]) {
  const candidates = entries.filter((row) => row.entity === entity && row.id !== null)
  if (candidates.length === 0) return { ids: [], removed: [] }
  const ids = candidates.map(({ id }) => id!)
  const [members, live] = await Promise.all([libraryMembers(userId, entity, ids), liveRows(entity, ids)])
  // An entity that left this user's library is reported for the user's own changes; one that
  // is gone (deleted, merged into another) whoever's change it was, as any library may hold it.
  return {
    ids: [...members],
    removed: candidates.flatMap(({ id, userTargeted }) => !members.has(id!) && (userTargeted || !live.has(id!)) ? [id!] : []),
  }
}

/** Of `ids`, the albums or artists that exist and were not merged into another. */
async function liveRows(entity: 'album' | 'artist', ids: readonly string[]): Promise<Set<string>> {
  const rows = await db.execute<{ id: string }>(sql`
    select a.id from ${sql.identifier(entity === 'album' ? 'albums' : 'artists')} a
    where a.id = any(${uuidArray(ids)}) and a.merged_into_id is null`)
  return new Set(rows.map(({ id }) => id))
}

/**
 * How many liked songs the snapshot lists and the latest save: likes of recordings that no
 * longer exist are not listed there, so they are not counted here either.
 */
async function likedSummary(userId: string): Promise<SyncLikedSummary> {
  const [row] = await db.execute<SyncLikedSummary>(sql`
    select count(*)::int as count, ${isoTime('max(l.created_at)')} as latest from likes l
    join recordings r on r.id = l.entity_id
    where l.user_id = ${userId} and l.entity_type = 'recording'`)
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

/**
 * The playlist items showing the recordings `ids`. Smart playlists are evaluated only for the
 * user's own changes (`evaluate`): evaluating every one the user can see for each song whose
 * availability changed anywhere on the server would cost every pull of every client.
 */
async function playlistContexts(userId: string, ids: string[], evaluate: readonly string[]): Promise<TrackRef[]> {
  const [items, smart] = await Promise.all([
    db.execute<TrackRef>(sql`
      select distinct i.recording_id as id, i.album_id as "albumId"
      from playlist_items i join playlists p on p.id = i.playlist_id
      where i.recording_id = any(${uuidArray(ids)}) and p.rules is null and ${playlistVisibleTo(userId)}
      order by id, "albumId"`),
    db.execute<{ id: string }>(sql`
      select p.id from playlists p where p.rules is not null and ${playlistVisibleTo(userId)} order by p.id`),
  ])
  const changed = new Set(evaluate)
  const refs = [...items]
  if (changed.size === 0) return refs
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

  const [saved, playlistRefs, mixRefs, albums] = await Promise.all([
    db.execute<{ id: string; at: string }>(sql`
      select entity_id as id, ${isoTime('created_at')} as at from likes
      where user_id = ${userId} and entity_type = 'recording' and entity_id = any(${uuidArray(ids)})`),
    playlistContexts(userId, ids, changed.flatMap(({ id, userTargeted }) => userTargeted ? [id!] : [])),
    savedMixTrackRefs(userId, ids),
    albumContexts(userId, ids, alreadyRead),
  ])
  const liked = new Map(saved.map(({ id, at }) => [id, at]))
  const userRows = changed.filter(({ userTargeted }) => userTargeted)
  const [defaultTracks, collectionTracks] = await Promise.all([
    trackSummaries(userId, [...new Set([...liked.keys(), ...userRows.map(({ id }) => id!)])].map((id) => ({ id }))),
    trackSummaries(userId, [...playlistRefs, ...mixRefs]),
  ])
  const noContext = new Map(defaultTracks.map((track) => [track.id, track]))
  for (const { id } of userRows) {
    const track = noContext.get(id!)
    // A recording that no longer exists is not in Liked Songs, whatever its like says.
    likes.push({ id: id!, key: track ? syncTrackKey(track) : `${id}|`, likedAt: track ? liked.get(id!) ?? null : null })
  }
  return { albums, other: [...defaultTracks.filter((track) => liked.has(track.id)), ...collectionTracks], likes }
}

function emptyChanges(seq: string, resync: boolean): SyncChanges {
  return {
    seq, resync, albums: [], removedAlbums: [], artists: [], removedArtists: [],
    playlists: [], removedPlaylists: [], mixes: [], removedMixes: [], tracks: [], likes: [], liked: null, library: null,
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

  const mixIds = entries.filter(({ entity, id }) => entity === 'mix' && id !== null).map(({ id }) => id!)
  const [albumMembers, artistMembers, mixRows] = await Promise.all([
    changedMembers(userId, 'album', entries),
    changedMembers(userId, 'artist', entries),
    syncMixes(userId, mixIds),
  ])
  response.removedAlbums = albumMembers.removed
  response.removedArtists = artistMembers.removed
  const presentMixIds = new Set(mixRows.mixes.map(({ id }) => id))
  response.mixes = mixRows.mixes
  response.removedMixes = mixIds.filter((id) => !presentMixIds.has(id))
  const [albumRows, artistRows] = await Promise.all([
    syncAlbums(userId, albumMembers.ids),
    syncArtists(userId, artistMembers.ids),
  ])
  const trackRows = await changedTracks(userId, entries, albumRows.albums.map(({ id }) => id))
  response.albums = albumRows.albums
  response.artists = artistRows
  response.tracks = uniqueTracks([...albumRows.tracks, ...mixRows.tracks, ...trackRows.albums, ...trackRows.other])
  response.likes = trackRows.likes

  for (const id of playlistIds) {
    const row = await syncPlaylist(userId, id)
    if (row) response.playlists.push(row.playlist)
    else response.removedPlaylists.push(id)
  }

  if (entries.some(({ entity }) => entity === 'library')
    || response.removedAlbums.length || response.removedArtists.length || response.removedPlaylists.length || response.removedMixes.length) {
    response.library = libraryChange(await syncLibrary(userId), query.library)
  }
  if (entries.some(({ entity }) => entity === 'likes')) response.liked = await likedSummary(userId)
  return response
}
