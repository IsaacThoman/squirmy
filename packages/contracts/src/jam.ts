import { z } from 'zod'
import { AlbumDetail, AlbumSummary, ArtistSummary, LibraryItemsQuery, TrackSummary } from './catalog.js'
import { Id, Ok, page } from './common.js'
import { SearchQuery } from './search.js'
import { PlaybackTiming } from './playback.js'
import { DeviceInfo, JamCommand, JamMember, SessionQueue, SessionState } from './session.js'
import { CreatePlaylistRequest, MixDetail, MixSummary, PlaylistItem, PlaylistSummary } from './userdata.js'

/**
 * A link opens /jam/:token. Only the join request sends that token. All subsequent
 * /api/v1/jam calls carry the revocable participant credential in X-Jam-Token.
 */
export const JamNameRequest = z.object({
  name: z.string().trim().max(32).regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u),
})
export type JamNameRequest = z.infer<typeof JamNameRequest>

export const JamJoinRequest = JamNameRequest.partial().extend({
  token: z.string().min(1).max(128),
  /** Resume this participant, even if the host has since made a new link. */
  guestToken: z.string().min(1).max(128).optional(),
})
export type JamJoinRequest = z.infer<typeof JamJoinRequest>

/** With a version, wait up to 15 seconds for a change. A held queue is not sent again. */
export const JamSessionQuery = z.object({
  version: z.coerce.number().int().nonnegative().optional(),
  queueVersion: z.coerce.number().int().nonnegative().optional(),
  libraryVersion: z.coerce.number().int().nonnegative().optional(),
})
export type JamSessionQuery = z.infer<typeof JamSessionQuery>

export const JamSnapshot = z.object({
  version: z.number().int(),
  queueVersion: z.number().int(),
  serverTime: z.number(),
  hostName: z.string(),
  /** Remotes may browse the host's Library even when editing is off. */
  allowLibraryEdits: z.boolean().optional(),
  /** Find across the whole shared Library, category filters and genre browsing. */
  supportsLibraryFilters: z.boolean().optional(),
  /** Anonymous, unsaved mixes seeded from a shared track, album or artist. */
  supportsSimilarSongs: z.boolean().optional(),
  /** Changes to the Library do not advance the playback or queue versions. */
  libraryVersion: z.number().int().nonnegative().optional(),
  /** Includes the host under a temporary participant id. */
  members: z.array(JamMember),
  deviceName: z.string().nullable(),
  /** Used for the active output icon. Older servers only send the display name. */
  deviceKind: DeviceInfo.shape.kind.nullable().optional(),
  /** Opaque within this session, even when two outputs have the same display name. */
  outputId: z.string().nullable(),
  /** Timing of the current entry only. The host's full signal path remains private. */
  timing: PlaybackTiming.optional(),
  /** What reaches the active speaker, formatted for the Now Playing button. */
  streamFormat: z.object({ label: z.string(), accessibilityLabel: z.string() }).optional(),
  volume: z.number().min(0).max(1),
  /**
   * This participant's latest command that the snapshot already includes, by the id they sent.
   * A snapshot can arrive before the reply to its command, so a client that shows an edit at
   * once needs this to not apply it a second time.
   */
  appliedCommandId: z.string().nullable(),
  state: SessionState.pick({
    current: true, playing: true, positionMs: true, anchorAt: true, rate: true, stalled: true,
    shuffle: true, repeat: true, autoplay: true, context: true, fromManual: true, sleepTimer: true,
  }),
  /**
   * `history` and `playedInCycle` hold only what guests were already shown as current or coming
   * up in this listening session, and what guests queued. Nothing the host played before it
   * started. `playedInCycle` stops at the first entry that is not shared, so its last entry is
   * always the one `previous` goes back to.
   */
  queue: SessionQueue.pick({ manual: true, queue: true, autoplayQueue: true, history: true, playedInCycle: true }).optional(),
})
export type JamSnapshot = z.infer<typeof JamSnapshot>

export const JamJoined = z.object({ guestToken: z.string(), participantId: Id, snapshot: JamSnapshot })
export type JamJoined = z.infer<typeof JamJoined>

export const JamCommandRequest = z.object({
  commandId: z.string().min(1).max(64),
  command: JamCommand,
  /** Ignore a late slider edit after a skip or transfer. */
  ifEntryId: z.string().min(1).max(512).optional(),
  ifOutputId: z.string().min(1).max(64).optional(),
})
export type JamCommandRequest = z.infer<typeof JamCommandRequest>
export const JamCommandResponse = z.object({ ok: z.literal(true), version: z.number().int() })
export type JamCommandResponse = z.infer<typeof JamCommandResponse>

/** Search the collection and the wider catalog. Playlists belong in the guest Library. */
export const JamSearchQuery = SearchQuery.omit({ scope: true, liked: true }).extend({
  type: z.enum(['artist', 'album', 'track', 'lyrics', 'credits']).optional(),
})
export type JamSearchQuery = z.infer<typeof JamSearchQuery>

/** A read-only format label, without owned versions or the host's format preferences. */
export const JamAlbumDetail = AlbumDetail.extend({
  formatLabel: z.string().optional(),
  formatAccessibilityLabel: z.string().optional(),
})
export type JamAlbumDetail = z.infer<typeof JamAlbumDetail>

/** Display-only rows for the currently playing file. No signal, device or file identifiers. */
export const JamTrackDetails = TrackSummary.extend({
  audioSections: z.array(z.object({
    title: z.string(), rows: z.array(z.object({ label: z.string(), value: z.string() })),
  })).optional(),
})
export type JamTrackDetails = z.infer<typeof JamTrackDetails>

/** Find searches only music in the shared Library, never an external catalog. */
export const JamLibrarySearchQuery = SearchQuery.pick({ q: true }).strict()
export type JamLibrarySearchQuery = z.infer<typeof JamLibrarySearchQuery>

export const JamLibraryItemsQuery = LibraryItemsQuery.extend({
  kind: z.enum(['album', 'artist', 'playlist', 'mix']).optional(),
}).refine(query => !query.genre || !query.kind || query.kind === 'album')
export type JamLibraryItemsQuery = z.infer<typeof JamLibraryItemsQuery>

/** A guest sees the music without account ids, collaborators, play times or mix settings. */
const collection = { id: true, name: true, artworks: true, trackCount: true, durationMs: true } as const
export const JamPlaylist = PlaylistSummary.pick(collection).extend({ editable: z.boolean() })
export type JamPlaylist = z.infer<typeof JamPlaylist>
export const JamPlaylistPage = page(JamPlaylist)
export type JamPlaylistPage = z.infer<typeof JamPlaylistPage>
export const JamPlaylistDetail = JamPlaylist.extend({
  items: z.array(PlaylistItem.pick({ itemId: true, track: true })),
})
export type JamPlaylistDetail = z.infer<typeof JamPlaylistDetail>
/** Older hosts report success without saying whether they skipped a duplicate. */
export const JamPlaylistAddResult = Ok.extend({ skipped: z.boolean().optional() })
export type JamPlaylistAddResult = z.infer<typeof JamPlaylistAddResult>
export const JamCreatePlaylistRequest = CreatePlaylistRequest.pick({ name: true }).strict()
export type JamCreatePlaylistRequest = z.infer<typeof JamCreatePlaylistRequest>

// Only generated artist lines are shown. The host's custom mix notes stay private.
export const JamMix = MixSummary.pick({ ...collection, custom: true, liked: true }).extend({
  description: MixSummary.shape.description.optional(),
})
export type JamMix = z.infer<typeof JamMix>
export const JamMixPage = page(JamMix)
export type JamMixPage = z.infer<typeof JamMixPage>
export const JamMixDetail = JamMix.extend({ tracks: MixDetail.shape.tracks })
export type JamMixDetail = z.infer<typeof JamMixDetail>

/** Public music shelves only. Jump Back In and the queue come from the room. */
export const JamHomeShelves = z.object({
  playlists: z.array(JamPlaylist),
  mixes: z.array(JamMix),
  recent: z.array(AlbumSummary),
})
export type JamHomeShelves = z.infer<typeof JamHomeShelves>

export const JamLibraryItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('album'), album: AlbumSummary, pinned: z.boolean() }),
  z.object({ kind: z.literal('artist'), artist: ArtistSummary, pinned: z.boolean() }),
  z.object({ kind: z.literal('playlist'), playlist: JamPlaylist, pinned: z.boolean() }),
  z.object({ kind: z.literal('mix'), mix: JamMix, pinned: z.boolean() }),
  z.object({ kind: z.literal('liked'), pinned: z.boolean() }),
])
export type JamLibraryItem = z.infer<typeof JamLibraryItem>
export const JamLibraryItemPage = page(JamLibraryItem)
export type JamLibraryItemPage = z.infer<typeof JamLibraryItemPage>

/** POST /jam/library/likes returns the subset of these visible ids that are saved. */
export const JamLikes = z.object({
  tracks: z.array(Id).max(500),
  albums: z.array(Id).max(500),
  artists: z.array(Id).max(500),
})
export type JamLikes = z.infer<typeof JamLikes>
