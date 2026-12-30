import { z } from 'zod'
import { AlbumSummary, ArtistSongsQuery, ArtistSummary, Artwork, TrackSummary } from './catalog.js'
import { Id, IsoDateTime, page } from './common.js'
import { CustomMixConfig, MixPresetCategory, MixSchedule } from './mixes.js'
import { MostPlayedWindow } from './settings.js'
import {
  BLOCKED_ARTIST_LIMIT, BLOCKED_TRACK_LIMIT, LIBRARY_PIN_LIMIT, LIKED_SONGS_ID,
  PLAYLIST_ITEM_LIMIT, PLAYLIST_LIMIT, PLAYLIST_NAME_MAX_LENGTH,
} from './runtime.js'
export {
  BLOCKED_ARTIST_LIMIT, BLOCKED_TRACK_LIMIT, LIBRARY_PIN_LIMIT, LIKED_SONGS_ID,
  PLAYLIST_ITEM_LIMIT, PLAYLIST_LIMIT, PLAYLIST_NAME_MAX_LENGTH,
}

/** One live listener who has opted in to sharing with signed-in users on the server. */
export const FriendActivity = z.object({
  username: z.string(),
  displayName: z.string().nullable(),
  track: TrackSummary.pick({ id: true, title: true, artistCredit: true, explicit: true }),
  albumTitle: z.string().nullable(),
  updatedAt: IsoDateTime,
})
export type FriendActivity = z.infer<typeof FriendActivity>

/** `GET /me/activity` */
export const ActivityResponse = z.object({ items: z.array(FriendActivity) })
export type ActivityResponse = z.infer<typeof ActivityResponse>

/**
 * `PUT/DELETE /me/likes/:type/:id`, both idempotent: the heart, the one way to save something
 * to a library. A user's library is the server's collection plus what they saved, so saving
 * never needs a file and removing deletes nothing but the save. Saving an album or track also
 * asks for its missing files when the user may fetch music; saving a mix keeps it in the
 * library and spares a Similar songs mix from pruning without fetching its rotating songs.
 * Saving an unknown id is 404. `PUT` answers `Ok`, `DELETE` an `UnlikeResponse`.
 * `GET /me/likes/:type` lists the saves, newest first (Liked Songs for tracks, saved mixes
 * for `mix`).
 */
export const LikeEntityType = z.enum(['track', 'album', 'artist', 'mix'])
export type LikeEntityType = z.infer<typeof LikeEntityType>

/** Entities that accept 1–5 star ratings (`PUT /me/ratings/:type/:id`). */
export const RatingEntityType = z.enum(['track', 'album', 'artist'])
export type RatingEntityType = z.infer<typeof RatingEntityType>

/**
 * Query of `PUT /me/likes/:type/:id`. `savedAt`: when the save was made, for Undo of a removal,
 * which passes back the `savedAt` the removal answered so the item returns to its place in
 * Recently added and Liked Songs instead of the top. A time in the future is taken as now.
 */
export const LikeQuery = z.object({ savedAt: IsoDateTime.optional() })
export type LikeQuery = z.infer<typeof LikeQuery>

/** Answer of `DELETE /me/likes/:type/:id`: when the removed save was made, null when there was none. */
export const UnlikeResponse = z.object({ ok: z.literal(true), savedAt: IsoDateTime.nullable() })
export type UnlikeResponse = z.infer<typeof UnlikeResponse>

/**
 * `PUT /me/ratings/:type/:id`: the user's 1 to 5 stars for a track, album or artist; 0 removes
 * them. Idempotent, follows merges, 404 for an unknown id. Answers `Ok`. Ratings sit beside the
 * heart and never put anything in the library; the apps show them only with `showRatings` on.
 */
export const RatingRequest = z.object({ rating: z.number().int().min(0).max(5) })
export type RatingRequest = z.infer<typeof RatingRequest>

export const PlaylistCollaboratorRole = z.enum(['add', 'edit'])
export type PlaylistCollaboratorRole = z.infer<typeof PlaylistCollaboratorRole>

export const PlaylistPerson = z.object({ id: Id, name: z.string(), username: z.string() })
export type PlaylistPerson = z.infer<typeof PlaylistPerson>
export const PlaylistCollaborator = PlaylistPerson.extend({ role: PlaylistCollaboratorRole })
export type PlaylistCollaborator = z.infer<typeof PlaylistCollaborator>

export const PlaylistFolder = z.object({ id: Id, name: z.string() })
export type PlaylistFolder = z.infer<typeof PlaylistFolder>

export const PlaylistSummary = z.object({
  id: Id,
  name: z.string(),
  description: z.string().nullable(),
  ownerId: Id,
  ownerName: z.string(),
  isPublic: z.boolean(),
  trackCount: z.number().int(),
  durationMs: z.number().int(),
  /** Up to four covers from the playlist's first tracks, for a mosaic. */
  artworks: z.array(Artwork),
  updatedAt: IsoDateTime,
  /** The viewer's folder for this playlist, present only for its owner. */
  folderId: Id.nullable().optional(),
  customCover: z.boolean().optional(),
  /** A non-owner's permission to change the songs. */
  collaboratorRole: PlaylistCollaboratorRole.nullable().optional(),
})
export type PlaylistSummary = z.infer<typeof PlaylistSummary>

/** One song of a playlist. */
export const PlaylistItem = z.object({ itemId: Id, addedAt: IsoDateTime, track: TrackSummary, addedByName: z.string().nullable().optional() })
export type PlaylistItem = z.infer<typeof PlaylistItem>

export const PlaylistDetail = PlaylistSummary.extend({
  items: z.array(PlaylistItem),
  collaborative: z.boolean().optional(),
})
export type PlaylistDetail = z.infer<typeof PlaylistDetail>

/** `GET /api/v1/playlists`: owned, public and collaborative playlists, recently updated first. */
export const PlaylistPage = page(PlaylistSummary)
export type PlaylistPage = z.infer<typeof PlaylistPage>

/** The song, album or artist a Similar songs mix was made from. */
export const MixSeed = z.object({ type: z.enum(['track', 'album', 'artist']), id: Id })
export type MixSeed = z.infer<typeof MixSeed>

/**
 * A mix made for the user. Three kinds share this shape and `GET /mixes/:id`:
 *
 * - Home's Made for you: a few artists they play who belong together, by the artists' genres,
 *   similar-artist data and what the user plays side by side, with songs they love and songs
 *   like them. Its id is a slot ("Mix 1").
 * - Home's live song lists (Most played, Rediscover): built-in per-user mixes whose ids stay
 *   fixed while their songs follow the user's listening.
 * - Similar songs, from a song (`GET /mixes/track/:id`), an album (`GET /mixes/album/:id`)
 *   or an artist (`GET /mixes/artist/:id`): an opener, then songs that sound like the seed and
 *   share its genres. Its id belongs to the user and the seed.
 *
 * Daily mixes and Similar songs are made at most once a (UTC) day, so they stay the same all
 * day while their ids stay fixed from day to day. Hearting a mix (`PUT /me/likes/mix/:id`)
 * saves it to the user's library.
 */
export const MixSummary = z.object({
  id: Id,
  /**
   * "Mix 1 · Indie, Folk": the slot and the mix's leading genres, or its first artists without
   * genres. A Similar songs mix is "Similar to ‹song or album title›".
   */
  name: z.string(),
  /** Its leading artists: "Mira Vale, Low Tide and more". */
  description: z.string(),
  /** Up to four covers of different albums, for a mosaic. */
  artworks: z.array(Artwork),
  trackCount: z.number().int(),
  durationMs: z.number().int(),
  /** When its songs were picked. */
  generatedAt: IsoDateTime,
  /** What a Similar songs mix was made from; null for Home's mixes. */
  seed: MixSeed.nullable(),
  /** A live artist list. Its songs and ranking are resolved on each read. */
  artistSongs: ArtistSongsQuery.extend({ artistId: Id }).optional(),
  /** Lookback window for the built-in Most played live mix; omitted on every other mix. */
  mostPlayedWindow: MostPlayedWindow.optional(),
  /** The heart: the viewer saved this mix to their library (`PUT /me/likes/mix/:id`). Always true for custom mixes. */
  liked: z.boolean().default(false),
  /** True for a user-created custom mix with its own recipe and schedule. */
  custom: z.boolean().default(false),
  /** Refresh schedule for custom mixes; null/undefined for system mixes. */
  schedule: MixSchedule.nullable().optional(),
  /** Next scheduled refresh time for custom mixes. */
  nextRunAt: IsoDateTime.nullable().optional(),
  /** Last run error message for a custom mix, if the latest refresh failed. */
  lastRunError: z.string().nullable().optional(),
  /** Stable preset slug (`mood:chill`, `genre:indie-folk`) for lazy preset mixes (`GET /mixes/preset/:slug`). */
  presetSlug: z.string().optional(),
  /** Discovery category for system mixes (`daily`, `mood`, `activity`, `genre`, `decade`, `discovery`). */
  presetCategory: MixPresetCategory.optional(),
})
export type MixSummary = z.infer<typeof MixSummary>

/** One category shelf returned by `GET /mixes/discover`. */
export const MixDiscoverSection = z.object({
  category: MixPresetCategory,
  title: z.string(),
  items: z.array(MixSummary),
})
export type MixDiscoverSection = z.infer<typeof MixDiscoverSection>

/** `GET /mixes/discover`: categorized daily mixes and lazy preset mixes available to the user. */
export const MixDiscoverResponse = z.object({
  sections: z.array(MixDiscoverSection),
  totalCount: z.number().int().nonnegative(),
})
export type MixDiscoverResponse = z.infer<typeof MixDiscoverResponse>

/** `GET /me/likes/mix` or `GET /mixes`: mixes in the user's library, newest first. */
export const MixPage = page(MixSummary)
export type MixPage = z.infer<typeof MixPage>

/**
 * `GET /mixes/:id`: the mix with its songs in play order, only those the user can play now.
 * Play it with `playTracks` and the context `{ type: 'mix', id, title: name }`. Another
 * user's mix, or one gone since, is 404. A Similar songs mix last made on an earlier day is
 * made again first.
 *
 * `GET /mixes/track/:id`, `GET /mixes/album/:id`, `GET /mixes/artist/:id`: the user's Similar
 * songs mix of a track, album or artist, made on the first open of the day and stored. 404
 * for an unknown one; 409 `not_playable` for a track the user cannot start or an album or
 * artist with no track they can (or a blocked artist).
 */
export const MixDetail = MixSummary.extend({
  tracks: z.array(TrackSummary),
  /** Recipe and settings for a custom mix; null/undefined for system mixes. */
  config: CustomMixConfig.nullable().optional(),
})
export type MixDetail = z.infer<typeof MixDetail>

/**
 * One item of the Library's All (`GET /library/items`, sorted by `LibraryItemsSort`): an
 * album or artist in the user's library, a playlist they can see, a mix they saved, or Liked
 * Songs, which is always there. Defined here rather than in catalog.ts because it holds a
 * `PlaylistSummary` and `MixSummary`.
 *
 * `playedAt` is when the user last started playback from it: Play, Shuffle or a song of its
 * page (or a card's Play), on any device. Songs started from Search, Home, a radio or the
 * queue, and playback that carries on by itself, do not count. Null when never.
 */
const playedAt = IsoDateTime.nullable()
/** The user pinned it (`PUT /me/pins/:kind/:id`): it heads the list. */
const pinned = z.boolean()
export const LibraryItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('album'), album: AlbumSummary, playedAt, pinned }),
  z.object({ kind: z.literal('artist'), artist: ArtistSummary, playedAt, pinned }),
  z.object({ kind: z.literal('playlist'), playlist: PlaylistSummary, playedAt, pinned }),
  z.object({ kind: z.literal('mix'), mix: MixSummary, playedAt, pinned }),
  z.object({ kind: z.literal('liked'), playedAt, pinned }),
])
export type LibraryItem = z.infer<typeof LibraryItem>

/**
 * `PUT/DELETE /me/pins/:kind/:id`, both idempotent and answering `Ok`: pins an item of the
 * Library's All to its top, or unpins it. The first page of `GET /library/items` (no cursor)
 * starts with the pinned items, most recently pinned first, whatever the sort, and the rest of
 * the list leaves them out; so that page holds up to `limit` items beyond the pins. A pin shows
 * while its item is in the library (a playlist while the user may see it, a mix while it is
 * saved), and under a genre only pinned albums of that genre show. Album and artist ids follow
 * merges; an unknown id is 404. Liked Songs is pinned with `LIKED_SONGS_ID`. More than
 * `LIBRARY_PIN_LIMIT` pins is `too_many_pins` (409); pins whose item left the library do not
 * count.
 */
export const LibraryPinKind = z.enum(['album', 'artist', 'playlist', 'liked', 'mix'])
export type LibraryPinKind = z.infer<typeof LibraryPinKind>

export const LibraryItemPage = page(LibraryItem)
export type LibraryItemPage = z.infer<typeof LibraryItemPage>

export const CreatePlaylistRequest = z.object({
  name: z.string().trim().min(1).max(PLAYLIST_NAME_MAX_LENGTH),
  description: z.string().max(2000).nullable().optional(),
  isPublic: z.boolean().optional(),
})
export type CreatePlaylistRequest = z.infer<typeof CreatePlaylistRequest>
export const PlaylistFolderRequest = CreatePlaylistRequest.pick({ name: true })
export type PlaylistFolderRequest = z.infer<typeof PlaylistFolderRequest>

export const UpdatePlaylistRequest = CreatePlaylistRequest.partial().extend({ folderId: Id.nullable().optional() })
export type UpdatePlaylistRequest = z.infer<typeof UpdatePlaylistRequest>

/**
 * Appends tracks in order. `albumId` defaults to the album the track would be shown in.
 * With `skipDuplicates`, tracks already in the playlist (or repeated in the request) are left out.
 */
export const AddPlaylistItemsRequest = z.object({
  tracks: z.array(z.object({ trackId: Id, albumId: Id.nullable().optional() })).min(1).max(1000),
  skipDuplicates: z.boolean().optional(),
})
export type AddPlaylistItemsRequest = z.infer<typeof AddPlaylistItemsRequest>
/** The playlist after the songs went in, and which of its items they are, for Undo. Other music servers do not say. */
export const AddPlaylistItemsResult = PlaylistDetail.extend({ addedItemIds: z.array(Id).optional() })
export type AddPlaylistItemsResult = z.infer<typeof AddPlaylistItemsResult>

/** Items to take out of a playlist, or, for `restore`, items just taken out to put back. */
export const PlaylistItemIdsRequest = z.object({ itemIds: z.array(Id).min(1).max(PLAYLIST_ITEM_LIMIT) })
export type PlaylistItemIdsRequest = z.infer<typeof PlaylistItemIdsRequest>

export const MovePlaylistItemRequest = z.object({
  itemId: Id, toIndex: z.number().int().min(0),
  /** The item at the destination when the drag began. Keeps the intended neighbor after other edits. */
  anchor: z.object({ itemId: Id, side: z.enum(['before', 'after']) }).optional(),
  /** Undo only. Check both neighbors of this occurrence before moving it. An absent neighbor means the start or end. */
  expectedSource: z.object({ previousId: Id.optional(), nextId: Id.optional() }).strict().optional(),
})
export type MovePlaylistItemRequest = z.infer<typeof MovePlaylistItemRequest>

export const PlaylistDedupeRequest = z.object({ editions: z.boolean().optional() })
export const PlaylistDedupeResult = z.object({ removed: z.number().int(), playlist: PlaylistDetail })
export type PlaylistDedupeResult = z.infer<typeof PlaylistDedupeResult>

export const PlaylistExportFormat = z.enum(['m3u8', 'xspf', 'json'])
export type PlaylistExportFormat = z.infer<typeof PlaylistExportFormat>
export const PlaylistImportResult = z.object({
  playlist: PlaylistSummary,
  matched: z.number().int(),
  unmatched: z.array(z.object({ line: z.number().int(), text: z.string() })),
})
export type PlaylistImportResult = z.infer<typeof PlaylistImportResult>

/** One play, newest first. Back-to-back plays of the same track are collapsed into the latest. */
export const HistoryItem = z.object({ playedAt: IsoDateTime, track: TrackSummary })
export type HistoryItem = z.infer<typeof HistoryItem>
export const HistoryPage = page(HistoryItem)
export type HistoryPage = z.infer<typeof HistoryPage>

/** One card of a Home rail that holds several kinds of things (Jump back in, Made for you). */
export const HomeItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('album'), album: AlbumSummary }),
  z.object({ kind: z.literal('artist'), artist: ArtistSummary }),
  z.object({ kind: z.literal('playlist'), playlist: PlaylistSummary }),
  z.object({ kind: z.literal('liked') }),
  z.object({ kind: z.literal('mix'), mix: MixSummary }),
])
export type HomeItem = z.infer<typeof HomeItem>

/**
 * One rail on the Home screen. Every kind is a titled row of one sort of card, so each app
 * draws a section by its kind alone; the id only says which rail it is (for a See all, and
 * for tests).
 */
export const HomeSection = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('albums'), id: z.string(), title: z.string(), albums: z.array(AlbumSummary) }),
  z.object({ kind: z.literal('artists'), id: z.string(), title: z.string(), artists: z.array(ArtistSummary) }),
  z.object({ kind: z.literal('tracks'), id: z.string(), title: z.string(), tracks: z.array(TrackSummary), mix: MixSummary.optional() }),
  z.object({ kind: z.literal('playlists'), id: z.string(), title: z.string(), playlists: z.array(PlaylistSummary) }),
  z.object({ kind: z.literal('items'), id: z.string(), title: z.string(), items: z.array(HomeItem) }),
])
export type HomeSection = z.infer<typeof HomeSection>
export const HomeResponse = z.object({ sections: z.array(HomeSection) })
export type HomeResponse = z.infer<typeof HomeResponse>

/**
 * Query of `GET /home`. `tz`: the device's IANA time zone ("Europe/Berlin"). With it, Home
 * puts first the rails that hold what the user plays at this time of day. An unknown zone is
 * ignored.
 */
export const HomeQuery = z.object({
  tz: z.string().max(64).optional(),
})
export type HomeQuery = z.infer<typeof HomeQuery>

/** `PUT/DELETE /me/wants/:type/:id`. */
export const WantEntityType = z.enum(['album', 'track'])
export type WantEntityType = z.infer<typeof WantEntityType>

/** An item of `GET /me/wants`, newest first. `fulfilledAt` is set once an import completed it. */
export const WantItem = z.discriminatedUnion('type', [
  z.object({ type: z.literal('album'), wantedAt: IsoDateTime, fulfilledAt: IsoDateTime.nullable(), album: AlbumSummary }),
  z.object({ type: z.literal('track'), wantedAt: IsoDateTime, fulfilledAt: IsoDateTime.nullable(), track: TrackSummary }),
])
export type WantItem = z.infer<typeof WantItem>
export const WantPage = page(WantItem)
export type WantPage = z.infer<typeof WantPage>

/** `PUT/DELETE /me/cache-pins/:type/:id`: pin an item in the provider cache so eviction never deletes it. */
export const CachePinEntityType = z.enum(['album', 'track', 'playlist'])
export type CachePinEntityType = z.infer<typeof CachePinEntityType>

/** `GET /me/cache-pins`: ids the viewer pinned in the server cache. Empty while cache pins are off. */
export const CachePinsResponse = z.object({
  albumIds: z.array(Id),
  trackIds: z.array(Id),
  playlistIds: z.array(Id),
})
export type CachePinsResponse = z.infer<typeof CachePinsResponse>
