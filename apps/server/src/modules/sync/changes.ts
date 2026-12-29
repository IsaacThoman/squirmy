import { syncTrackKey, type SyncChanges, type SyncChangesQuery, type SyncLikedSummary, type TrackSummary } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { explicitAllowed, explicitTargetsOf, withViewerFlags } from '../catalog/explicit.js'
import { albumIsMember } from '../catalog/library.js'
import { isoTime, uuidArray } from '../catalog/sql.js'
import { trackSummaries, type TrackRef } from '../catalog/summaries.js'
import { savedMixTrackRefs } from '../radio/index.js'
import { playlistVisibleTo } from '../userdata/playlist-access.js'
import { currentSeq } from './log.js'
import { changeLimit, readLog } from './read.js'
import { libraryChange, libraryMembers, syncAlbums, syncArtists, syncLibrary, syncMixes, syncPlaylistsWithoutTracks, uniqueTracks } from './rows.js'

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

/** The playlist items showing the recordings `ids`. */
async function playlistContexts(userId: string, ids: string[]): Promise<TrackRef[]> {
  const items = await db.execute<TrackRef>(sql`
    select distinct i.recording_id as id, i.album_id as "albumId"
    from playlist_items i join playlists p on p.id = i.playlist_id
    where i.recording_id = any(${uuidArray(ids)}) and ${playlistVisibleTo(userId)}
    order by id, "albumId"`)
  return [...items]
}

async function albumContexts(userId: string, ids: string[], alreadyRead: string[]): Promise<TrackSummary[]> {
  // When explicit content is off, a clean recording in `ids` may substitute for an explicit
  // recording on an album page (`cleanTrackLists`); narrow the expansion to only explicit
  // recordings that can actually substitute to `ids` instead of every track by the artist.
  const allowExplicit = await explicitAllowed(userId)
  const expanded = allowExplicit ? ids : [...new Set([...ids, ...(await explicitTargetsOf(ids))])]
  const candidates = await db.execute<{ id: string }>(sql`
    with candidates as (
      select r.id from recordings r where r.id = any(${uuidArray(expanded)})
        or r.merged_into_id = any(${uuidArray(expanded)})
    ), appearances as (
      select rl.album_id as id from release_tracks rt join releases rl on rl.id = rt.release_id
      where rt.recording_id in (select id from candidates)
      union
      select f.album_id from media_files f where f.recording_id in (select id from candidates)
        and (f.missing_since is null or f.remote) and f.album_id is not null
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
    playlistContexts(userId, ids),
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
  return withViewerFlags(() => loadChanges(userId, query))
}

async function loadChanges(userId: string, query: SyncChangesQuery): Promise<SyncChanges> {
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
  const [albumRows, artistRows, playlistRows] = await Promise.all([
    syncAlbums(userId, albumMembers.ids),
    syncArtists(userId, artistMembers.ids),
    syncPlaylistsWithoutTracks(userId, [...playlistIds]),
  ])
  for (const id of playlistIds) {
    const playlist = playlistRows.get(id)
    if (playlist) response.playlists.push(playlist)
    else response.removedPlaylists.push(id)
  }

  const needsLibrary = entries.some(({ entity }) => entity === 'library')
    || response.removedAlbums.length > 0 || response.removedArtists.length > 0
    || response.removedPlaylists.length > 0 || response.removedMixes.length > 0
  const needsLikes = entries.some(({ entity }) => entity === 'likes')

  const [trackRows, library, liked] = await Promise.all([
    changedTracks(userId, entries, albumRows.albums.map(({ id }) => id)),
    needsLibrary ? syncLibrary(userId) : null,
    needsLikes ? likedSummary(userId) : null,
  ])
  response.albums = albumRows.albums
  response.artists = artistRows
  response.tracks = uniqueTracks([...albumRows.tracks, ...mixRows.tracks, ...trackRows.albums, ...trackRows.other])
  response.likes = trackRows.likes
  if (library) response.library = libraryChange(library, query.library)
  if (liked) response.liked = liked
  return response
}
