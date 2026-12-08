import { z } from 'zod'
import { AlbumDetail, ArtistSummary, LibraryItemsSort, TrackSummary } from './catalog.js'
import { Id, IsoDateTime } from './common.js'
import { MixDetail, PlaylistDetail } from './userdata.js'

/**
 * Library sync: the user's library as rows a client keeps on the device, so a library
 * album, playlist or Liked Songs opens from what it already holds, and a reconnect asks
 * only for what changed.
 *
 * - `GET /sync/snapshot` pages the whole library: library albums with their track lists,
 *   library artists, the playlists the user can see with their items, liked songs, the
 *   rows of the songs they list, and the Library's order. Its first page carries `seq`.
 * - `GET /sync/changes?since=<seq>` answers the current rows of what changed after `seq`
 *   (or `resync`, when that is too far back or too much), and the next `seq`.
 * - `POST /sync/tracks` answers rows of songs by key, for items a change listed but did not carry,
 *   and `POST /sync/rows` rows of albums, artists and playlists the Library's order lists anew.
 * - The socket's `changes` and `invalidate` messages carry the `seq` they were recorded at,
 *   so a client knows when it is behind and asks for the changes.
 *
 * Rows are the server's own answers: an album row is what `GET /albums/:id` answers for the
 * user (less the other albums it names), a playlist row what `GET /playlists/:id` answers, and a
 * track row a `TrackSummary` as the album it names shows it. A client composes pages from
 * them that equal the server's, so its answer later changes nothing on screen.
 */

/** A point in the change log: a non-negative integer, as a decimal string. */
export const SyncSeq = z.string().regex(/^\d+$/)
export type SyncSeq = z.infer<typeof SyncSeq>

/**
 * A track row's key: the recording and the album its summary names, since a song shows the
 * album it is listed under (an album page's songs show that album, Liked Songs the album
 * the server picks for it). Rows of one recording share everything but the album, disc and
 * position, and the per-viewer fields of all of them change together.
 */
export function syncTrackKey(track: Pick<TrackSummary, 'id' | 'album'>): string {
  return `${track.id}|${track.album?.id ?? ''}`
}

/** One song of an album's track list: its row and its place on the album. */
export const SyncAlbumTrack = z.object({ key: z.string(), position: z.number().int().nullable() })
export type SyncAlbumTrack = z.infer<typeof SyncAlbumTrack>

/**
 * A library album: `GET /albums/:id` for the user, without `versions` and `moreBy` (other
 * albums, which the page asks the server for) or `detailPending` (an album in a library has
 * its track list), and with its songs as track row keys.
 */
export const SyncAlbum = AlbumDetail.omit({ discs: true, versions: true, moreBy: true, detailPending: true }).extend({
  discs: z.array(z.object({ disc: z.number().int(), title: z.string().nullable(), tracks: z.array(SyncAlbumTrack) })),
})
export type SyncAlbum = z.infer<typeof SyncAlbum>

/** A library artist: its summary and the heart. Its page (top songs, discography, about) is not synced. */
export const SyncArtist = ArtistSummary.extend({ liked: z.boolean() })
export type SyncArtist = z.infer<typeof SyncArtist>

/** One song of a playlist: `PlaylistItem` with its track row's key in place of the summary. */
export const SyncPlaylistItem = z.object({
  itemId: Id,
  addedAt: IsoDateTime,
  key: z.string(),
  addedByName: z.string().nullable().optional(),
})
export type SyncPlaylistItem = z.infer<typeof SyncPlaylistItem>

/** A playlist the user can see: `GET /playlists/:id` for the user, with its songs as track row keys. */
export const SyncPlaylist = PlaylistDetail.omit({ items: true }).extend({ items: z.array(SyncPlaylistItem) })
export type SyncPlaylist = z.infer<typeof SyncPlaylist>

/** A mix the user saved: `GET /mixes/:id` as stored, with its songs as track row keys. */
export const SyncMix = MixDetail.omit({ tracks: true }).extend({ tracks: z.array(z.string()) })
export type SyncMix = z.infer<typeof SyncMix>

/** A liked song (a saved recording) and when it was saved. Liked Songs lists them newest first. */
export const SyncLike = z.object({ id: Id, key: z.string(), likedAt: IsoDateTime })
export type SyncLike = z.infer<typeof SyncLike>

/**
 * The Library's All (`GET /library/items`) as ids in each of its orders: library albums and
 * artists, the playlists the user can see, and Liked Songs (`LIKED_SONGS_ID`). `pins` head
 * the list, most recently pinned first, and are left out of `order`. Every album, artist and
 * playlist row a client keeps is in it: a row the order no longer lists has left the library.
 * `hash` names this answer part by part (`syncLibraryParts`), so a change sends only the
 * parts that differ from the ones a client holds.
 */
export const SyncLibrary = z.object({
  hash: z.string(),
  pins: z.array(Id),
  order: z.record(LibraryItemsSort, z.array(Id)),
  /** When each played item was last played from (`LibraryItem.playedAt`), by id. */
  playedAt: z.record(z.string(), IsoDateTime),
})
export type SyncLibrary = z.infer<typeof SyncLibrary>

/** The parts of `SyncLibrary`, in the order their hashes are joined (with `.`) into `SyncLibrary.hash`. */
export const syncLibraryParts = ['pins', ...LibraryItemsSort.options, 'playedAt'] as const
export type SyncLibraryPart = (typeof syncLibraryParts)[number]

/**
 * The Library's All as it changed: its new `hash`, and only the parts whose hash differs
 * from the client's (a heart moves Liked Songs in two orders and leaves the other three).
 */
export const SyncLibraryChange = z.object({
  hash: z.string(),
  pins: z.array(Id).optional(),
  order: z.partialRecord(LibraryItemsSort, z.array(Id)),
  playedAt: z.record(z.string(), IsoDateTime).optional(),
})
export type SyncLibraryChange = z.infer<typeof SyncLibraryChange>

/** How many liked songs there are and when the latest was saved, for a client to check its list against. */
export const SyncLikedSummary = z.object({ count: z.number().int().nonnegative(), latest: IsoDateTime.nullable() })
export type SyncLikedSummary = z.infer<typeof SyncLikedSummary>

export const SyncSnapshotQuery = z.object({ cursor: z.string().optional() })
export type SyncSnapshotQuery = z.infer<typeof SyncSnapshotQuery>

/**
 * One page of `GET /sync/snapshot`. The first page (no cursor) carries `seq` and `library`;
 * each page carries the track rows its albums, playlists and likes list. Changes made while
 * the pages are read are in `GET /sync/changes?since=<seq>`, which the client asks once it
 * has every page.
 */
export const SyncSnapshotPage = z.object({
  seq: SyncSeq,
  library: SyncLibrary.nullable(),
  albums: z.array(SyncAlbum),
  artists: z.array(SyncArtist),
  playlists: z.array(SyncPlaylist),
  mixes: z.array(SyncMix).default([]),
  likes: z.array(SyncLike),
  tracks: z.array(TrackSummary),
  nextCursor: z.string().nullable(),
})
export type SyncSnapshotPage = z.infer<typeof SyncSnapshotPage>

export const SyncChangesQuery = z.object({
  since: SyncSeq,
  /** `SyncLibrary.hash` of the order the client holds; only the parts that differ are sent. */
  library: z.string().optional(),
})
export type SyncChangesQuery = z.infer<typeof SyncChangesQuery>

/**
 * `GET /sync/changes`: the current rows of what changed after `since`. Albums, artists,
 * playlists and mixes listed are upserted and those in `removed*` dropped; `tracks` are rows
 * that changed and the rows of albums and mixes listed here (a playlist's new items that the
 * client does not hold are asked for with `POST /sync/tracks`). `likes` set or clear
 * (`likedAt: null`) a song's place in Liked Songs. `library` comes when the Library's order
 * changed, with the parts that changed. `liked` comes when the likes may have changed in a way
 * `likes` does not carry; a client whose own count or latest differs takes a new snapshot.
 * `resync`: the client is too far behind (the log was pruned, or more changed than a delta
 * carries) and takes a new snapshot; nothing else is set then.
 */
export const SyncChanges = z.object({
  seq: SyncSeq,
  resync: z.boolean(),
  albums: z.array(SyncAlbum),
  removedAlbums: z.array(Id),
  artists: z.array(SyncArtist),
  removedArtists: z.array(Id),
  playlists: z.array(SyncPlaylist),
  removedPlaylists: z.array(Id),
  mixes: z.array(SyncMix).default([]),
  removedMixes: z.array(Id).default([]),
  tracks: z.array(TrackSummary),
  likes: z.array(z.object({ id: Id, key: z.string(), likedAt: IsoDateTime.nullable() })),
  liked: SyncLikedSummary.nullable(),
  library: SyncLibraryChange.nullable(),
})
export type SyncChanges = z.infer<typeof SyncChanges>

/** Most albums, artists, playlists and mixes one `POST /sync/rows` asks for, of each. */
export const SYNC_ROWS_LIMIT = 200

/**
 * `POST /sync/rows`: rows of albums, artists, playlists and mixes the Library's order lists
 * and the client does not hold (an album back in the library after a scan re-added its files).
 * Ids that are not in the user's library, or a playlist they cannot see, are left out.
 */
export const SyncRowsRequest = z.object({
  albums: z.array(Id).max(SYNC_ROWS_LIMIT).default([]),
  artists: z.array(Id).max(SYNC_ROWS_LIMIT).default([]),
  playlists: z.array(Id).max(SYNC_ROWS_LIMIT).default([]),
  mixes: z.array(Id).max(SYNC_ROWS_LIMIT).default([]),
})
export type SyncRowsRequest = z.infer<typeof SyncRowsRequest>

/** The rows asked for, and the track rows their albums, playlists and mixes list. */
export const SyncRows = z.object({
  albums: z.array(SyncAlbum),
  artists: z.array(SyncArtist),
  playlists: z.array(SyncPlaylist),
  mixes: z.array(SyncMix).default([]),
  tracks: z.array(TrackSummary),
})
export type SyncRows = z.infer<typeof SyncRows>

/** Most track rows one `POST /sync/tracks` asks for. */
export const SYNC_TRACKS_LIMIT = 1000

/** `POST /sync/tracks`: rows by key (`syncTrackKey`). Keys of songs that no longer exist are left out of the answer. */
export const SyncTracksRequest = z.object({ keys: z.array(z.string()).max(SYNC_TRACKS_LIMIT) })
export type SyncTracksRequest = z.infer<typeof SyncTracksRequest>

export const SyncTracks = z.object({ tracks: z.array(TrackSummary) })
export type SyncTracks = z.infer<typeof SyncTracks>
