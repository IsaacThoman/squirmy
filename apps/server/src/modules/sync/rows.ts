import { createHash } from 'node:crypto'
import { Id, syncTrackKey, type SyncAlbum, type SyncArtist, type SyncLibrary, type SyncPlaylist, type TrackSummary } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { AppError } from '../../lib/errors.js'
import { libraryItemOrders } from '../catalog/library-items.js'
import { syncAlbumDetail } from '../catalog/pages.js'
import { uuidArray } from '../catalog/sql.js'
import { alignedTrackSummaries, artistSummaries } from '../catalog/summaries.js'
import { getPlaylist } from '../userdata/playlists.js'

export async function syncLibrary(userId: string): Promise<SyncLibrary> {
  const library = await libraryItemOrders(userId)
  const hash = createHash('sha256').update(JSON.stringify(library)).digest('base64url').slice(0, 22)
  return { ...library, hash }
}

export async function syncArtists(userId: string, ids: readonly string[]): Promise<SyncArtist[]> {
  if (ids.length === 0) return []
  const [artists, likes] = await Promise.all([
    artistSummaries(ids, userId),
    db.execute<{ id: string }>(sql`
      select entity_id as id from likes where user_id = ${userId} and entity_type = 'artist'
        and entity_id = any(${uuidArray(ids)})`),
  ])
  const liked = new Set(likes.map(({ id }) => id))
  return artists.map((artist) => ({ ...artist, liked: liked.has(artist.id) }))
}

export async function syncAlbums(userId: string, ids: readonly string[]) {
  const albums: SyncAlbum[] = []
  const tracks: TrackSummary[] = []
  for (let start = 0; start < ids.length; start += 4) {
    const pages = await Promise.all(ids.slice(start, start + 4).map(async (id) => {
      try {
        const page = await syncAlbumDetail(userId, id)
        return page.id === id ? page : null
      } catch (error) {
        if (error instanceof AppError && error.code === 'album_not_found') return null
        throw error
      }
    }))
    for (const page of pages) {
      if (!page) continue
      const { discs, versions: _versions, moreBy: _moreBy, detailPending: _detailPending, ...album } = page
      albums.push({ ...album, discs: discs.map((disc) => ({
        ...disc,
        tracks: disc.tracks.map((track) => {
          tracks.push(track)
          return { key: syncTrackKey(track), position: track.position }
        }),
      })) })
    }
  }
  return { albums, tracks }
}

export async function syncPlaylist(userId: string, id: string) {
  try {
    const { items, ...detail } = await getPlaylist(userId, id)
    const playlist: SyncPlaylist = {
      ...detail,
      items: items.map(({ track, ...item }) => ({ ...item, key: syncTrackKey(track) })),
    }
    return { playlist, tracks: items.map(({ track }) => track) }
  } catch (error) {
    if (error instanceof AppError && error.code === 'playlist_not_found') return null
    throw error
  }
}

export function uniqueTracks(tracks: readonly TrackSummary[]): TrackSummary[] {
  const unique = new Map<string, TrackSummary>()
  for (const track of tracks) {
    const key = syncTrackKey(track)
    if (!unique.has(key)) unique.set(key, track)
  }
  return [...unique.values()]
}

export async function syncTracks(userId: string, keys: readonly string[]) {
  const refs = [...new Set(keys)].flatMap((key) => {
    const [id, albumId, extra] = key.split('|')
    if (extra !== undefined || !id || albumId === undefined || !Id.safeParse(id).success
      || (albumId !== '' && !Id.safeParse(albumId).success)) return []
    return [{ id: id.toLowerCase(), albumId: albumId.toLowerCase() || null }]
  })
  const tracks = await alignedTrackSummaries(userId, refs)
  return { tracks: uniqueTracks(tracks.flatMap((track, index) => {
    const ref = refs[index]!
    return track && track.id === ref.id && (!ref.albumId || track.album?.id === ref.albumId) ? [track] : []
  })) }
}
