import { createHash } from 'node:crypto'
import { Id, LibraryItemsSort, syncLibraryParts, syncTrackKey, type SyncAlbum, type SyncArtist, type SyncLibrary, type SyncLibraryChange, type SyncLibraryPart, type SyncMix, type SyncPlaylist, type SyncRows, type SyncRowsRequest, type TrackSummary } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { AppError } from '../../lib/errors.js'
import { libraryItemOrders } from '../catalog/library-items.js'
import { albumIsMember, artistIsMember } from '../catalog/library.js'
import { syncAlbumDetails } from '../catalog/pages.js'
import { resolveMerged } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { albumForTrackNoContext, alignedTrackSummaries, artistSummaries } from '../catalog/summaries.js'
import { storedMixDetails } from '../radio/index.js'
import { getPlaylist, getPlaylistBatch, getPlaylists } from '../userdata/playlists.js'

const partHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 11)

/** The value of one part of the Library's All. */
function partOf(library: Omit<SyncLibrary, 'hash'>, part: SyncLibraryPart): unknown {
  return part === 'pins' ? library.pins : part === 'playedAt' ? library.playedAt : library.order[part]
}

/** The Library's All for the user, its `hash` one short hash per part (`syncLibraryParts`), joined. */
export async function syncLibrary(userId: string): Promise<SyncLibrary> {
  const library = await libraryItemOrders(userId)
  const hash = syncLibraryParts.map((part) => partHash(partOf(library, part))).join('.')
  return { ...library, hash }
}

/**
 * What a client holding the Library of hash `held` needs to have `library`: the parts whose
 * hash differs (all of them for a hash of another shape), or null when none does.
 */
export function libraryChange(library: SyncLibrary, held: string | undefined): SyncLibraryChange | null {
  if (library.hash === held) return null
  const old = held?.split('.') ?? []
  const differs = (part: SyncLibraryPart) => old.length !== syncLibraryParts.length
    || old[syncLibraryParts.indexOf(part)] !== library.hash.split('.')[syncLibraryParts.indexOf(part)]
  const change: SyncLibraryChange = { hash: library.hash, order: {} }
  if (differs('pins')) change.pins = library.pins
  if (differs('playedAt')) change.playedAt = library.playedAt
  for (const sort of LibraryItemsSort.options) if (differs(sort)) change.order[sort] = library.order[sort]
  return change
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
  const pages = await syncAlbumDetails(userId, ids)
  for (const page of pages) {
    const { discs, versions: _versions, moreBy: _moreBy, detailPending: _detailPending, ...album } = page
    albums.push({ ...album, discs: discs.map((disc) => ({
      ...disc,
      tracks: disc.tracks.map((track) => {
        tracks.push(track)
        return { key: syncTrackKey(track), position: track.position }
      }),
    })) })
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

export async function syncPlaylists(userId: string, ids: readonly string[]) {
  const details = await getPlaylists(userId, ids)
  const byId = new Map<string, { playlist: SyncPlaylist; tracks: TrackSummary[] }>()
  for (const [id, { items, ...detail }] of details) {
    byId.set(id, {
      playlist: { ...detail, items: items.map(({ track, ...item }) => ({ ...item, key: syncTrackKey(track) })) },
      tracks: items.map(({ track }) => track),
    })
  }
  return byId
}

/**
 * Resolves each `(recordingId, albumId)` pair to the `syncTrackKey` that `alignedTrackSummaries`
 * would produce, or `null` when the recording does not exist (or has a broken redirect chain),
 * without hydrating full `TrackSummary` rows.
 */
async function alignedSyncTrackKeys(refs: readonly { recordingId: string; albumId: string | null }[]): Promise<(string | null)[]> {
  if (refs.length === 0) return []
  const [recordingIds, albumIds] = await Promise.all([
    resolveMerged('recordings', refs.map((ref) => ref.recordingId)),
    resolveMerged('albums', refs.flatMap((ref) => ref.albumId ? [ref.albumId] : [])),
  ])
  const resolved = refs.map((ref) => {
    const id = recordingIds.get(ref.recordingId)
    return id ? { id, albumId: ref.albumId ? albumIds.get(ref.albumId) ?? null : null } : null
  })
  const missingAlbumIds = [...new Set(resolved.flatMap((ref) => ref && ref.albumId === null ? [ref.id] : []))]
  const fallbackAlbums = new Map<string, string | null>()
  if (missingAlbumIds.length > 0) {
    const rows = await db.execute<{ id: string; albumId: string | null }>(sql`
      select r.id, al.id as "albumId"
      from recordings r
      left join lateral (${albumForTrackNoContext}) chosen on true
      left join albums al on al.id = chosen.album_id
      where r.id = any(${uuidArray(missingAlbumIds)})`)
    for (const row of rows) fallbackAlbums.set(row.id, row.albumId)
  }
  return resolved.map((ref) => {
    if (!ref) return null
    if (ref.albumId !== null) return `${ref.id}|${ref.albumId}`
    if (!fallbackAlbums.has(ref.id)) return null
    return `${ref.id}|${fallbackAlbums.get(ref.id) ?? ''}`
  })
}

/**
 * Sync playlist rows without hydrating `TrackSummary` objects. Used by `GET /sync/changes`,
 * which returns `SyncPlaylist` rows with track keys and omits playlist track summaries.
 */
export async function syncPlaylistsWithoutTracks(userId: string, ids: readonly string[]): Promise<Map<string, SyncPlaylist>> {
  const byId = new Map<string, SyncPlaylist>()
  const { headers, items } = await getPlaylistBatch(userId, ids)
  if (headers.length === 0) return byId
  const keys = await alignedSyncTrackKeys(items)
  const itemsByPlaylist = new Map<string, SyncPlaylist['items']>()
  for (const [index, item] of items.entries()) {
    const key = keys[index]
    if (!key) continue
    const list = itemsByPlaylist.get(item.playlistId)
    const entry = { itemId: item.id, addedAt: item.addedAt, addedByName: item.addedByName, key }
    if (list) list.push(entry)
    else itemsByPlaylist.set(item.playlistId, [entry])
  }
  for (const header of headers) {
    byId.set(header.id, { ...header, items: itemsByPlaylist.get(header.id) ?? [] })
  }
  return byId
}

export async function syncMixes(userId: string, ids?: readonly string[]) {
  const details = await storedMixDetails(userId, ids)
  const mixes: SyncMix[] = []
  const tracks: TrackSummary[] = []
  for (const { tracks: list, ...summary } of details) {
    mixes.push({ ...summary, tracks: list.map((track) => syncTrackKey(track)) })
    tracks.push(...list)
  }
  return { mixes, tracks: uniqueTracks(tracks) }
}

/** Of `ids`, the albums or artists in the user's library. */
export async function libraryMembers(userId: string, entity: 'album' | 'artist', ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const member = entity === 'album' ? albumIsMember : artistIsMember
  const rows = await db.execute<{ id: string }>(sql`
    select a.id from ${sql.identifier(entity === 'album' ? 'albums' : 'artists')} a where a.id = any(${uuidArray(ids)})
      and a.merged_into_id is null and ${member('a.id', userId)}`)
  return new Set(rows.map(({ id }) => id))
}

/** `POST /sync/rows`: the rows the Library's order lists that a client lacks, with their track rows. */
export async function syncRows(userId: string, request: SyncRowsRequest): Promise<SyncRows> {
  const playlistIds = request.playlists.map((id) => id.toLowerCase())
  const [albumIds, artistIds] = await Promise.all([
    libraryMembers(userId, 'album', request.albums),
    libraryMembers(userId, 'artist', request.artists),
  ])
  const [albums, artists, mixRows, playlistRows] = await Promise.all([
    syncAlbums(userId, [...albumIds]),
    syncArtists(userId, [...artistIds]),
    syncMixes(userId, request.mixes),
    syncPlaylists(userId, playlistIds),
  ])
  const playlists: SyncPlaylist[] = []
  const tracks = [...albums.tracks, ...mixRows.tracks]
  for (const id of playlistIds) {
    const row = playlistRows.get(id)
    if (!row) continue
    playlists.push(row.playlist)
    tracks.push(...row.tracks)
  }
  return { albums: albums.albums, artists, playlists, mixes: mixRows.mixes, tracks: uniqueTracks(tracks) }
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
