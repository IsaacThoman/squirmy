import { z } from 'zod'
import { Id, page, PageQuery } from './common.js'

/**
 * Where a track's audio can come from, and so how a client presents it. A *requester* is
 * an admin or a member with `canAcquire`; `isPlayable` in client-core is the one rule.
 * - `server`: a file is present on the server. Playable for everyone.
 * - `on_demand`: no file yet, but an acquisition provider can supply one. For a requester
 *   it looks and plays exactly like `server` (the queue entry is `preparing` until the
 *   file arrives, shown as buffering); for anyone else it is unavailable.
 * - `remote`: no file on the server, but a provider keeps one for the operator and its
 *   holdings count as part of the collection. It looks and plays like `server` for
 *   everyone, requester or not; the queue entry is `preparing` until the file arrives.
 * - `none`: no file and no provider covers it. Unavailable for everyone.
 * Unavailable tracks are gray, do not start, and are labelled "Not available".
 */
export const TrackAvailability = z.enum(['none', 'on_demand', 'remote', 'server'])
export type TrackAvailability = z.infer<typeof TrackAvailability>

/**
 * `full` and `partial` count owned tracks against the album's track list: its canonical
 * release, plus owned tracks of that edition that the release does not list.
 * Presentation by viewer (`albumPresentation` and `albumNote` in client-core):
 * - `full`: normal for everyone.
 * - `partial`: normal for everyone; a non-requester's album page says "N of M songs
 *   available" and grays the rest.
 * - `on_demand`: normal for a requester, dimmed for anyone else.
 * - `none`: dimmed for everyone.
 * Requesters never see a count or badge: whether the server holds the files is not theirs
 * to manage. The counts stay for non-requesters and Subsonic.
 */
export const AlbumAvailability = z.enum(['none', 'on_demand', 'partial', 'full'])
export type AlbumAvailability = z.infer<typeof AlbumAvailability>

/**
 * Pixel sizes served by `GET /api/v1/art/:id/:size`. Images are square WebP. 160 is for list
 * rows: a cover of up to 53 points at 3x, a third of the bytes of 300.
 */
export const ART_SIZES = [96, 160, 300, 600, 1200] as const
export type ArtSize = (typeof ART_SIZES)[number]

export const Artwork = z.object({
  id: Id,
  /** Dominant color as #rrggbb, used for album backgrounds. */
  color: z.string().nullable(),
  /** Base64 ThumbHash placeholder. */
  thumbhash: z.string().nullable(),
})
export type Artwork = z.infer<typeof Artwork>

export const ArtistRef = z.object({ id: Id, name: z.string() })
export type ArtistRef = z.infer<typeof ArtistRef>

export const AlbumType = z.enum(['album', 'ep', 'single', 'compilation', 'live', 'soundtrack', 'other'])
export type AlbumType = z.infer<typeof AlbumType>

export const ArtistSummary = z.object({
  id: Id,
  mbid: z.string().nullable(),
  name: z.string(),
  image: Artwork.nullable(),
  /**
   * True when the artist is in the viewer's library: the viewer saved (hearted) the artist,
   * or it is credited on an album in the viewer's library (the server's collection plus what
   * the viewer saved). Not merely on any file the server holds: fetched-for-play files must
   * not make an artist part of the library.
   */
  inLibrary: z.boolean(),
  /**
   * Whether the viewer saved (hearted) the artist, which their row's menu offers to change.
   * Search results carry it; other answers leave it out, as their pages read `ArtistDetail.liked`.
   */
  liked: z.boolean().optional(),
  /**
   * True when the viewer blocked this artist (`PUT /me/blocked-artists/:id`): their songs
   * show grayed out, refuse to play, and are skipped. False without a viewer.
   */
  blocked: z.boolean(),
})
export type ArtistSummary = z.infer<typeof ArtistSummary>

export const AlbumRef = z.object({ id: Id, title: z.string(), artwork: Artwork.nullable() })
export type AlbumRef = z.infer<typeof AlbumRef>

export const AlbumSummary = z.object({
  id: Id,
  mbid: z.string().nullable(),
  title: z.string(),
  /** Display string, e.g. "Mira Vale & Lune Park". */
  artistCredit: z.string(),
  artists: z.array(ArtistRef),
  year: z.number().int().nullable(),
  type: AlbumType,
  artwork: Artwork.nullable(),
  availability: AlbumAvailability,
  trackCount: z.number().int(),
  ownedTrackCount: z.number().int(),
  /**
   * Whether the viewer saved (hearted) the album, which its row's menu offers to change.
   * Search results carry it; other answers leave it out, as their pages read `AlbumDetail.liked`.
   */
  liked: z.boolean().optional(),
})
export type AlbumSummary = z.infer<typeof AlbumSummary>

export const CreditRole = z.enum([
  'composer', 'lyricist', 'conductor', 'arranger', 'producer', 'engineer', 'mixer', 'remixer', 'performer', 'ensemble',
])
export type CreditRole = z.infer<typeof CreditRole>

export const TrackCredit = z.object({ artist: ArtistRef, role: CreditRole, instrument: z.string().optional() })
export type TrackCredit = z.infer<typeof TrackCredit>

export const TrackWork = z.object({
  id: Id,
  mbid: z.string().nullable(),
  title: z.string(),
  movementName: z.string().optional(),
  movementNumber: z.number().int().positive().optional(),
  movementTotal: z.number().int().positive().optional(),
})
export type TrackWork = z.infer<typeof TrackWork>

/**
 * A track is a recording. `id` is the recording id; `album` is the album it is being
 * shown in, which decides the artwork and which file is preferred for playback.
 */
export const TrackSummary = z.object({
  id: Id,
  mbid: z.string().nullable(),
  title: z.string(),
  artistCredit: z.string(),
  artists: z.array(ArtistRef),
  /** 0 when unknown. */
  durationMs: z.number().int().nonnegative(),
  album: AlbumRef.nullable(),
  disc: z.number().int().nullable(),
  position: z.number().int().nullable(),
  availability: TrackAvailability,
  /**
   * The heart: the viewer saved this track to their library (`PUT /me/likes/track/:id`). It
   * is the only library control; Liked Songs lists these tracks.
   */
  liked: z.boolean(),
  explicit: z.boolean().nullable(),
  credits: z.array(TrackCredit).optional(),
  works: z.array(TrackWork).optional(),
  /**
   * True when the server has lyrics for the track, false when it has none (it looked, or
   * lyric lookups are off), and null when it has not looked yet: `GET /tracks/:id/lyrics`
   * looks them up, so a client asks it and shows the lyrics as loading meanwhile.
   */
  hasLyrics: z.boolean().nullable(),
  /**
   * True when the track is in the viewer's library: a collection file links it, the viewer
   * saved (hearted) it, or the viewer saved the album a present file of it belongs to.
   * Shows membership only; the heart is `liked`.
   */
  inLibrary: z.boolean(),
  /**
   * The viewer's star rating, 1 to 5, or null when they gave none (`PUT /me/ratings/track/:id`).
   * Clients show it only for a viewer with `showRatings` on.
   */
  rating: z.number().int().min(1).max(5).nullable(),
  /**
   * The viewer blocked this song itself (`PUT /me/blocked-tracks/:id`): it shows grayed out,
   * refuses to play and is skipped, like a song by a blocked artist (`User.blockedArtistIds`),
   * which this flag does not include.
   */
  blocked: z.boolean(),
})
export type TrackSummary = z.infer<typeof TrackSummary>

export const AlbumDisc = z.object({
  disc: z.number().int(),
  title: z.string().nullable(),
  tracks: z.array(TrackSummary),
})
export type AlbumDisc = z.infer<typeof AlbumDisc>

/** Spatial audio format of a file or acquisition offer. */
export const SpatialAudio = z.enum(['dolby_atmos'])
export type SpatialAudio = z.infer<typeof SpatialAudio>

/**
 * How good a held copy is, where music apps draw the line: `hi_res_lossless` is lossless
 * above 48 kHz or 16 bits, `lossless` any other lossless file, `dolby_atmos` a multichannel
 * Dolby Digital Plus (E-AC-3) copy, and `lossy` the rest.
 */
export const AudioTier = z.enum(['hi_res_lossless', 'lossless', 'dolby_atmos', 'lossy'])
export type AudioTier = z.infer<typeof AudioTier>

/**
 * A version's id: an edition (release) and a tier, `<release id>:<tier>`. Opaque to
 * clients, which only send it back.
 */
export const VersionId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(hi_res_lossless|lossless|dolby_atmos|lossy)$/)
export type VersionId = z.infer<typeof VersionId>

/** The files of a version: their tier, the most common codec, sample rate and bit depth, and the mean bitrate. */
export const VersionQuality = z.object({
  tier: AudioTier,
  /** In the vocabulary of `PlaybackSource.codec`: flac, alac, mp3, aac… */
  codec: z.string(),
  sampleRate: z.number().int().nullable(),
  bitDepth: z.number().int().nullable(),
  bitrate: z.number().int().nullable(),
})
export type VersionQuality = z.infer<typeof VersionQuality>

/** What tells one edition from another, as MusicBrainz describes the release. */
const editionFacts = {
  id: VersionId,
  title: z.string(),
  /** MusicBrainz's note that tells pressings apart ("2011 remaster"). */
  disambiguation: z.string().nullable(),
  releaseDate: z.string().nullable(),
  country: z.string().nullable(),
  label: z.string().nullable(),
  catalogNumber: z.string().nullable(),
  /** The release's media as MusicBrainz lists them: "CD", "2×12\" Vinyl", "Digital Media". */
  format: z.string().nullable(),
  /**
   * The files were matched to this edition. False for files on a track list built from tags
   * or a store: the release facts are then those of the release the album is shown as.
   */
  identified: z.boolean(),
  quality: VersionQuality,
}

/**
 * An edition of the album the server holds files of, in one quality tier: the 1973 LP rip,
 * the 2011 remaster in FLAC, the same remaster as MP3. See `AlbumDetail.ownedVersions`.
 */
export const AlbumVersion = z.object({
  ...editionFacts,
  /** Tracks on the edition. */
  trackCount: z.number().int().nonnegative(),
  /** Of those, the ones with a file in this version. */
  ownedTrackCount: z.number().int().nonnegative(),
})
export type AlbumVersion = z.infer<typeof AlbumVersion>

/** A version of one song: an edition of an album it is on, in one tier, with the quality of the best file. */
export const TrackVersion = z.object({
  ...editionFacts,
  albumId: Id,
  albumTitle: z.string(),
})
export type TrackVersion = z.infer<typeof TrackVersion>

/** `GET /tracks/:id/versions`: every version of the song the server holds, for Track info. */
export const TrackVersions = z.object({
  trackId: Id,
  /** The album asked about first, then the best tier first. */
  versions: z.array(TrackVersion),
  /** The user's pick for this song (`PUT /me/versions/track/:id`), or null for Automatic. */
  versionId: VersionId.nullable(),
  /** The user's pick for the album asked about (`albumId`), or null. */
  albumVersionId: VersionId.nullable(),
})
export type TrackVersions = z.infer<typeof TrackVersions>

export const TrackVersionsQuery = z.object({ albumId: Id.optional() })
export type TrackVersionsQuery = z.infer<typeof TrackVersionsQuery>

/** What a pick names: an album's default version, or one song's. */
export const VersionPickType = z.enum(['album', 'track'])
export type VersionPickType = z.infer<typeof VersionPickType>

/**
 * `PUT /me/versions/:type/:id`. Names a held version (`versionId`) or, for an album with an
 * active acquisition provider, a quality `tier` directly so missing tracks are fetched in it
 * when played. `DELETE` goes back to Automatic.
 */
export const VersionPickRequest = z.union([
  z.object({ versionId: VersionId }),
  z.object({ tier: AudioTier }),
])
export type VersionPickRequest = z.infer<typeof VersionPickRequest>

/**
 * Why an album is in a user's library. `collection`: a file the server's owner brought (scan,
 * upload, inbox) belongs to it, shared by every user. `saved`: the user saved (hearted) it.
 */
export const AlbumLibrary = z.enum(['collection', 'saved'])
export type AlbumLibrary = z.infer<typeof AlbumLibrary>

export const AlbumDetail = AlbumSummary.extend({
  releaseDate: z.string().nullable(),
  genres: z.array(z.string()),
  description: z.string().nullable(),
  label: z.string().nullable(),
  durationMs: z.number().int().nonnegative(),
  discs: z.array(AlbumDisc),
  /**
   * The heart: the viewer saved this album to their library (`PUT /me/likes/album/:id`),
   * which also asks the server to fetch what is missing when the viewer may fetch music.
   */
  liked: z.boolean(),
  wanted: z.boolean(),
  /**
   * True when the page was answered while the album's track list was still being fetched
   * (the server knew of the album but not its songs): what it shows is not final, and an
   * invalidation of the album follows. Ask again with `wait` (`DetailQuery`) to be answered
   * as soon as there is more. An album with a track list is answered at once and never
   * pending; a stale one is refreshed behind the answer, and invalidated if it changed.
   * Absent otherwise.
   */
  detailPending: z.literal(true).optional(),
  /**
   * Why the album is in the viewer's library, or null when it is not. `collection`: a file
   * the server's owner brought (scan, upload, inbox) belongs to it, shared by every user.
   * `saved`: the viewer saved (hearted) it, the same as `liked`; a collection album the viewer
   * also hearted reads `collection`.
   */
  library: AlbumLibrary.nullable(),
  /**
   * Other versions of this album, as its page shows them after the songs: its other editions
   * (a deluxe beside the standard edition, the standard edition from a deluxe) and its lead
   * artist's other rows of the same release, at most 20, the standard edition first, then the
   * lead artist's releases of the same title (a live or remastered record), newest first.
   */
  versions: z.array(AlbumSummary),
  /**
   * More by the album's lead artist (`artist`), shown after the versions: each of the artist's
   * other releases once, by its plainest title, albums and EPs before singles, newest first, at
   * most 12. Taken from the artist's page as it stands. Null when there are none, and for
   * Various Artists, whose discography is everyone's compilations.
   */
  moreBy: z.object({ artist: ArtistRef, albums: z.array(AlbumSummary) }).nullable(),
  /**
   * The editions of this album the server holds files of, one per quality tier (see
   * `AlbumVersion`), oldest edition first and best tier first within one. Clients show a
   * Versions control when there are two or more. Not to be confused with `versions`, which
   * are other album rows.
   */
  ownedVersions: z.array(AlbumVersion),
  /**
   * The version the viewer picked to play by default (`PUT /me/versions/album/:id`): the
   * track list is its edition's, and its files play. Null for Automatic: the album's own
   * edition is listed and each song plays from its best copy.
   */
  versionId: VersionId.nullable(),
  /**
   * True when the viewer may trigger acquisition, the album does not already hold a complete
   * Dolby Atmos version, and an enabled acquisition provider can supply Dolby Atmos for it.
   * Absent or false otherwise.
   */
  dolbyAtmosAvailable: z.boolean().optional(),
  /**
   * True when the viewer may trigger acquisition and at least one enabled provider can be
   * queried for additional formats of this album (`GET /albums/:id/acquire/formats`).
   * Absent or false otherwise.
   */
  canAcquireFormats: z.boolean().optional(),
})
export type AlbumDetail = z.infer<typeof AlbumDetail>

/**
 * The sections of an artist page, in the order clients show them. `album` holds studio
 * albums, and soundtracks too for an artist whose albums are mostly not soundtracks (The
 * Beatles' Help!); `mixtape` holds mixtapes and street albums, which keep `type: 'album'`
 * (MusicBrainz has no type for them); `appears_on` holds releases led by other artists that
 * credit this one, on the release or on one of its tracks.
 */
export const ARTIST_SECTION_KEYS = ['album', 'mixtape', 'ep', 'single', 'live', 'compilation', 'soundtrack', 'other', 'appears_on'] as const
export const ArtistSectionKey = z.enum(ARTIST_SECTION_KEYS)
export type ArtistSectionKey = z.infer<typeof ArtistSectionKey>

/** How many releases each section of `ArtistDetail` carries; `GET /artists/:id/releases` pages the rest. */
export const ARTIST_SECTION_PREVIEW = 12

/**
 * One section of an artist page: its first `ARTIST_SECTION_PREVIEW` releases, newest first,
 * and how many it has in all. When `total` is larger than `items`, clients offer "See all",
 * which pages `GET /artists/:id/releases?section=<key>`.
 */
export const ArtistSection = z.object({
  key: ArtistSectionKey,
  /** An English heading ("Albums", "Appears on"). */
  title: z.string(),
  total: z.number().int().nonnegative(),
  items: z.array(AlbumSummary),
})
export type ArtistSection = z.infer<typeof ArtistSection>

/** The longest `wait` of `DetailQuery`, in milliseconds. */
export const MAX_DETAIL_WAIT_MS = 20_000

/**
 * Query of `GET /albums/:id`, `GET /artists/:id` and `GET /tracks/:id/lyrics`. `wait`: the
 * client saw the page `detailPending` (or the lyrics `pending`) and asks to be answered when
 * there is more instead of polling. The server
 * holds the request on the fetch in progress until it lands, has something to show (an
 * album's track list, a page of an artist's discography), or `wait` milliseconds pass (at
 * most `MAX_DETAIL_WAIT_MS`), then answers the page as it is then. Without it, or for a page
 * that is not pending, the answer is immediate.
 */
export const DetailQuery = z.object({ wait: z.coerce.number().int().min(0).max(MAX_DETAIL_WAIT_MS).optional() })
export type DetailQuery = z.infer<typeof DetailQuery>

/** Query of `GET /artists/:id/releases`: one section of the artist page, paged. */
export const ArtistReleasesQuery = PageQuery.extend({ section: ArtistSectionKey })
export type ArtistReleasesQuery = z.infer<typeof ArtistReleasesQuery>

/** Top songs come with the artist. Fetch a personal list only when the listener chooses it. */
export const ArtistSongsQuery = z.object({ kind: z.enum(['most-listened', 'liked']) })
export type ArtistSongsQuery = z.infer<typeof ArtistSongsQuery>
export const ArtistSongs = z.object({ tracks: z.array(TrackSummary) })
export type ArtistSongs = z.infer<typeof ArtistSongs>

export const ArtistDetail = ArtistSummary.extend({
  sortName: z.string().nullable(),
  /** Tells same-name artists apart ("1960s British band"); clients show it beside the name. */
  disambiguation: z.string().nullable(),
  bio: z.string().nullable(),
  bioUrl: z.string().nullable(),
  genres: z.array(z.string()),
  /** The heart: the viewer saved (follows) this artist, which puts it in their library. */
  liked: z.boolean(),
  topTracks: z.array(TrackSummary),
  composedOrProduced: z.array(TrackSummary).optional(),
  /**
   * The page's release sections in display order, empty ones left out. Each release shows
   * once: rows of one release (editions, store copies) show as the one that stands for it.
   */
  sections: z.array(ArtistSection),
  /** How many releases the artist leads (every section but `appears_on`). */
  releaseCount: z.number().int().nonnegative(),
  /**
   * How many of those have a file on the server, which is what plays for a viewer who
   * cannot fetch music ("12 of 40 releases available").
   */
  ownedReleaseCount: z.number().int().nonnegative(),
  similar: z.array(ArtistSummary),
  /**
   * As on `AlbumDetail`, for an artist the server had never filled in: the profile and
   * discography are still being fetched. The page shows what is known (a provider's
   * discography first, then MusicBrainz's as it comes in), and invalidations of the artist
   * follow as it fills in. Ask again with `wait` to be answered at the next of those.
   */
  detailPending: z.literal(true).optional(),
})
export type ArtistDetail = z.infer<typeof ArtistDetail>

/** A word of a synced line and when it is sung, in milliseconds into the song. */
export const LyricWord = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  /** The word as written, with the space after it: a line's words joined spell its text. */
  text: z.string(),
})
export type LyricWord = z.infer<typeof LyricWord>

export const LyricLine = z.object({
  startMs: z.number().int().nonnegative(),
  /** Empty for an instrumental gap. */
  text: z.string(),
  /** Each word's time, when the lyrics have them (Enhanced LRC or TTML word timing). */
  words: z.array(LyricWord).optional(),
  translation: z.string().optional(),
  romanized: z.string().optional(),
})
export type LyricLine = z.infer<typeof LyricLine>

export const Lyrics = z.object({
  trackId: Id,
  /**
   * LRC text with [mm:ss.xx] timestamps, when synced lyrics exist. Only line stamps: word
   * timing, where there is some, is in `lines`.
   */
  synced: z.string().nullable(),
  plain: z.string().nullable(),
  /** Alternate lyrics as timestamped LRC. */
  translation: z.string().nullish(),
  romanized: z.string().nullish(),
  instrumental: z.boolean(),
  source: z.string(),
  /**
   * `synced` read into lines, with each word's time and a line's translation when the lyrics
   * have them. Empty without synced lyrics.
   */
  lines: z.array(LyricLine),
  /**
   * The lookup is still running: nothing is known yet (no text, no lines), and not that the
   * track has none. An invalidation of `queryKeys.lyrics` follows when it ends, whatever it
   * found; clients show the lyrics as loading and ask again with `wait` (`DetailQuery`), which
   * the server answers when the lookup ends.
   */
  pending: z.literal(true).optional(),
})
export type Lyrics = z.infer<typeof Lyrics>

export const LibrarySort = z.enum(['recent', 'title', 'artist', 'year'])
export type LibrarySort = z.infer<typeof LibrarySort>

/** Query of `GET /library/albums`, `/library/artists` and `/library/tracks`. */
export const LibraryQuery = PageQuery.extend({
  sort: LibrarySort.default('recent'),
  /** Only items with this genre, matched case-insensitively. */
  genre: z.string().min(1).optional(),
})
export type LibraryQuery = z.infer<typeof LibraryQuery>

/**
 * Orders of `GET /library/items`, the Library's All: `played` (the default) puts what the
 * user last started playback from first (see `LibraryItem.playedAt`), then what they never
 * played, most recently added first; the rest are the album list's orders. Under `title`
 * an artist goes by its name and a playlist by its own; under `artist` (the creator) an
 * artist goes by its name ahead of its albums, a playlist by its owner, Liked Songs by the
 * user; under `year` only albums have one, so the rest follow the albums without a year.
 */
export const LibraryItemsSort = z.enum(['played', 'recent', 'title', 'artist', 'year'])
export type LibraryItemsSort = z.infer<typeof LibraryItemsSort>

/** Query of `GET /library/items`. A genre keeps the list to the albums that carry it. */
export const LibraryItemsQuery = PageQuery.extend({
  sort: LibraryItemsSort.default('played'),
  genre: z.string().min(1).optional(),
})
export type LibraryItemsQuery = z.infer<typeof LibraryItemsQuery>

/** An item of `GET /library/genres`, sorted by name. */
export const GenreSummary = z.object({ name: z.string(), albumCount: z.number().int() })
export type GenreSummary = z.infer<typeof GenreSummary>

/** Query of `GET /genres/recommended`: a genre as `GET /library/genres` names it, in any case. */
export const GenreRecommendationsQuery = z.object({ genre: z.string().trim().min(1).max(200) })
export type GenreRecommendationsQuery = z.infer<typeof GenreRecommendationsQuery>

/**
 * `GET /genres/recommended`: albums of a genre picked for the user from their listening, none
 * of them in their library, best first. Only albums they can play: with a file on the server,
 * or on demand for a user who may have tracks fetched.
 */
export const GenreRecommendations = z.object({ albums: z.array(AlbumSummary) })
export type GenreRecommendations = z.infer<typeof GenreRecommendations>

/** Query of `GET /tracks/:id`: the album the track is shown in (see `TrackSummary.album`). */
export const TrackQuery = z.object({ albumId: Id.optional() })
export type TrackQuery = z.infer<typeof TrackQuery>

/** `POST /api/v1/tracks/summaries` hydrates queue entries and playlists in one call. */
export const TrackSummariesRequest = z.object({
  tracks: z.array(z.object({ id: Id, albumId: Id.nullable().optional() })).max(500),
})
export type TrackSummariesRequest = z.infer<typeof TrackSummariesRequest>
export const TrackSummariesResponse = z.object({
  tracks: z.array(TrackSummary),
  /**
   * For each item of `tracks`, the id the request named. It differs from the item's `id`
   * when that track was merged into another, so a client can file the answer under the id
   * it holds (a queue entry, a playlist item).
   */
  requestedIds: z.array(Id),
})
export type TrackSummariesResponse = z.infer<typeof TrackSummariesResponse>

/** Responses of the library lists and of `GET /me/likes/:type`. */
export const TrackPage = page(TrackSummary)
export type TrackPage = z.infer<typeof TrackPage>
export const AlbumPage = page(AlbumSummary)
export type AlbumPage = z.infer<typeof AlbumPage>
export const ArtistPage = page(ArtistSummary)
export type ArtistPage = z.infer<typeof ArtistPage>
export const GenrePage = page(GenreSummary)
export type GenrePage = z.infer<typeof GenrePage>
