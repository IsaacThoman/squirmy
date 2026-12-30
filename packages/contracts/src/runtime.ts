import type { ArtistSongsQuery, AudioTier, TrackSummary } from './catalog.js'
import type { ChangedEntity } from './realtime.js'
import type { SearchFacets, SearchKind, SearchResultKind } from './search.js'
import type { AudioFormatRule, DolbyAtmosMode, EqualizerProfile, EqualizerProfileInput, MostPlayedWindow } from './settings.js'

/**
 * Pure runtime constants and helpers with zero Zod dependency.
 *
 * Clients import from `@squirmy/contracts/runtime` on startup-sensitive paths so production
 * builds (`validate: false`) do not construct thousands of unused Zod schemas during cold launch.
 * Everything here is also re-exported from the main `@squirmy/contracts` entry.
 */

/** 32 log bands, 8 scalar levels and the server clock. See session.ts. */
export const VISUALIZER_FRAME_BYTES = 48

/**
 * Compact binary audio-feature timeline (`SVIS` v1) served by `GET /tracks/:id/visualizer`
 * and `GET /jam/visualizer/envelope`. 16-byte header followed by 40-byte frames at 50 Hz
 * (20 ms hop): 32 log-spaced bands (20 Hz–16 kHz) plus bass, mid, high, onset, left/right
 * RMS, stereo width and spectral centroid, each quantized 0..255.
 */
export const VISUALIZER_ENVELOPE_MAGIC = 0x53495653
export const VISUALIZER_ENVELOPE_VERSION = 1
export const VISUALIZER_ENVELOPE_HEADER_BYTES = 16
export const VISUALIZER_ENVELOPE_HOP_MS = 20
export const VISUALIZER_ENVELOPE_STRIDE = 40

/** Every native route lives under this prefix. */
export const API_PREFIX = '/api/v1'

/**
 * Pixel sizes served by `GET /api/v1/art/:id/:size`. Images are square WebP. 160 is for list
 * rows: a cover of up to 53 points at 3x, a third of the bytes of 300.
 */
export const ART_SIZES = [96, 160, 300, 600, 1200] as const

/**
 * The sections of an artist page, in the order clients show them. `album` holds studio
 * albums, and soundtracks too for an artist whose albums are mostly not soundtracks (The
 * Beatles' Help!); `mixtape` holds mixtapes and street albums, which keep `type: 'album'`
 * (MusicBrainz has no type for them); `appears_on` holds releases led by other artists that
 * credit this one, on the release or on one of its tracks.
 */
export const ARTIST_SECTION_KEYS = ['album', 'mixtape', 'ep', 'single', 'live', 'compilation', 'soundtrack', 'other', 'appears_on'] as const

/** How many releases each section of `ArtistDetail` carries; `GET /artists/:id/releases` pages the rest. */
export const ARTIST_SECTION_PREVIEW = 12

/** The longest `wait` of `DetailQuery`, in milliseconds. */
export const MAX_DETAIL_WAIT_MS = 20_000

/** What a waiting account is told until the admin writes their own `pendingMessage`. */
export const DEFAULT_PENDING_MESSAGE = 'An admin needs to approve your account before you can listen. This page opens the app as soon as they do.'

/** Eight characters with ambiguous glyphs removed, with an optional dash when entered. */
export const pairingAlphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
export const APP_PASSWORD_LIMIT = 50
export const RECOVERY_CODE_COUNT = 10
export const PASSKEY_LIMIT = 20

/** Liked Songs has no row of its own; this id stands for it where an id is needed, as in `PUT /me/pins/liked/:id`. */
export const LIKED_SONGS_ID = '00000000-0000-0000-0000-000000000000'
/** Most items one user pins. */
export const LIBRARY_PIN_LIMIT = 50
/** Most artists one user blocks. Blocking past it fails with `too_many_blocked_artists` (409). */
export const BLOCKED_ARTIST_LIMIT = 1000
/** Most songs one user blocks. Blocking past it fails with `too_many_blocked_tracks` (409). */
export const BLOCKED_TRACK_LIMIT = 5000
/** Most playlists one user owns. Creating another fails with `too_many_playlists` (409). */
export const PLAYLIST_LIMIT = 1000
/** Longest playlist name, counted after trimming. */
export const PLAYLIST_NAME_MAX_LENGTH = 120
export const PLAYLIST_ITEM_LIMIT = 10_000

/** Lookback windows available for the built-in Most played mix, in menu order. */
export const MOST_PLAYED_WINDOWS = ['7d', '30d', '90d', '365d', 'all'] as const
export const DEFAULT_MOST_PLAYED_WINDOW = '90d' as const

/** Lookback span in days for a Most played window, or null for all time. */
export function mostPlayedWindowDays(window: MostPlayedWindow): number | null {
  switch (window) {
    case '7d': return 7
    case '30d': return 30
    case '90d': return 90
    case '365d': return 365
    case 'all': return null
  }
}

/** Most custom mixes one user may own. */
export const CUSTOM_MIX_LIMIT = 100
/** Longest custom mix name, after trimming. */
export const CUSTOM_MIX_NAME_MAX_LENGTH = 120
/** Longest custom mix description. */
export const CUSTOM_MIX_DESCRIPTION_MAX_LENGTH = 500
/** Track count bounds for a custom mix. */
export const CUSTOM_MIX_MIN_TRACKS = 5
export const CUSTOM_MIX_MAX_TRACKS = 200
/** Most mix sources blended in one custom mix recipe. */
export const CUSTOM_MIX_MAX_SOURCES = 6
/** Most past runs kept per custom mix (for repeat cooldown and restore). */
export const CUSTOM_MIX_RUN_HISTORY = 10

/** Longest `time` sleep timer `setSleepTimer` takes. */
export const SLEEP_TIMER_MAX_MS = 24 * 60 * 60_000
/** How long before a sleep timer stops playback the playing device starts fading out. */
export const SLEEP_FADE_MS = 10_000
/** Most tracks one `playTracks`, `continueFrom` or `enqueue` carries. */
export const COMMAND_TRACK_LIMIT = 5000
/**
 * Most entries `manual` and `queue` hold together. The session lives in the server's memory
 * and is sent whole on large queue changes, so it has to stay small enough to copy and send
 * often. `enqueue` past it is refused (`queue_full`); `previous` may still put an entry back
 * in front of a full queue.
 */
export const QUEUE_LIMIT = 10_000
export const UNDO_LIMIT = 20
export const UNDO_KEEP_MS = 15 * 60_000
/** How often the server pings each socket. */
export const HEARTBEAT_INTERVAL_MS = 5_000
/** How long the server waits for the answer to a ping before closing the socket: two pings' worth. */
export const HEARTBEAT_TIMEOUT_MS = 10_000
/** How long the session waits for an active device that went away before `deviceLost`. */
export const DEVICE_GRACE_MS = 20_000

/** Most albums, artists, playlists and mixes one `POST /sync/rows` asks for, of each. */
export const SYNC_ROWS_LIMIT = 200
/** Most track rows one `POST /sync/tracks` asks for. */
export const SYNC_TRACKS_LIMIT = 1000

/** Most filters in one parametric equalizer profile. */
export const MAX_PARAMETRIC_FILTERS = 20
/** Most MilkDrop visualizer presets one user may like. */
export const MAX_LIKED_MILKDROP_PRESETS = 500
/** Maximum byte/character length of a MilkDrop preset identifier. */
export const MILKDROP_PRESET_ID_MAX_LENGTH = 240

/** Normalizes stored liked MilkDrop preset IDs: unique non-blank strings within the cap. */
export function normalizeLikedMilkdropPresets(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > MILKDROP_PRESET_ID_MAX_LENGTH || item.trim().length === 0) continue
    if (seen.has(item)) continue
    seen.add(item)
    result.push(item)
    if (result.length >= MAX_LIKED_MILKDROP_PRESETS) break
  }
  return result
}

export const HISTORY_IMPORT_MAX_BYTES = 128 * 1024 ** 2

export const editableCreditRoles = ['composer', 'lyricist', 'arranger', 'producer'] as const

/** Length of a share preview. The server cuts the audio itself, so a client cannot ask for more. */
export const SHARE_PREVIEW_MS = 30_000
/** Most links one account may hold, expired ones included until they are cleaned up. */
export const SHARE_LIMIT = 500

/** Tokens a path template may use. `{disc}` only has a value on multi-disc releases. */
export const ORGANIZE_TEMPLATE_TOKENS = ['albumartist', 'artist', 'album', 'year', 'disc', 'track', 'title', 'ext'] as const

/**
 * The template used when a root has none. Text in square brackets is dropped when a
 * token inside it has no value, so an album without a year has no "()" and a
 * single-disc album has no disc prefix.
 */
export const DEFAULT_ORGANIZE_TEMPLATE = '{albumartist}/{album}[ ({year})]/[[{disc}-]{track} ]{title}.{ext}'

/** What the admin UI says about undo when a batch writes tags. */
export const ORGANIZE_TAGS_NOT_REVERTED =
  'Undo moves files back to where they were, but tags written by this batch stay as they are.'

/** Folder at the top of a managed root that holds imports until they are filed. */
export const INCOMING_FOLDER = '_Incoming'
/**
 * Folder of a managed root that Organize files provider deliveries under, with the root's
 * template inside it, so the root's own folders hold only music someone brought. The
 * scanner treats files found there as provider deliveries (cache).
 */
export const FETCHED_FOLDER = '_Fetched'

/** Extensions the library scans as audio, lower case. */
export const AUDIO_EXTENSIONS = ['mp3', 'flac', 'm4a', 'mp4', 'aac', 'ogg', 'oga', 'opus', 'wav', 'aiff', 'aif', 'wv', 'ape', 'wma', 'dsf'] as const
const audioExtensions = new Set<string>(AUDIO_EXTENSIONS)
const coverExtensions = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'])
const sidecarExtensions = new Set(['lrc', 'ttml', 'cue', 'log'])

export type ImportFileKind = 'audio' | 'sidecar' | 'archive'

/**
 * What an import takes a file as, by its name (or path) alone, or null when it is
 * `unsupported_type`. Clients ask it before sending, so a file the server would refuse is
 * shown as refused from the start; the server asks it again.
 */
export function importFileKind(name: string): ImportFileKind | null {
  const base = name.slice(name.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  const extension = base.slice(dot + 1).toLowerCase()
  if (audioExtensions.has(extension)) return 'audio'
  if (extension === 'zip') return 'archive'
  if (sidecarExtensions.has(extension)) return 'sidecar'
  const stem = base.slice(0, dot).toLowerCase()
  return (stem === 'cover' || stem === 'folder') && coverExtensions.has(extension) ? 'sidecar' : null
}

/**
 * The app schemes a Last.fm approval may return to (`LastFmConnectRequest.returnTo`): the iOS
 * app's, and its development build's. Anything else returns to the web app.
 */
export const lastFmReturnSchemes = ['squirmy', 'squirmy-dev'] as const

/** Whether `url` is a return address `LastFmConnectRequest` allows: one of the app schemes, no spaces. */
export function isLastFmReturn(url: string): boolean {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/\S*$/i.exec(url)?.[1]
  return Boolean(scheme && (lastFmReturnSchemes as readonly string[]).includes(scheme))
}

export const isCatalogSearchKind = (kind: SearchResultKind): kind is SearchKind =>
  kind === 'artist' || kind === 'album' || kind === 'track'

export const hasSearchFacets = ({ quality, decade, liked }: SearchFacets) =>
  Boolean(quality || decade || liked)

/**
 * A track row's key: the recording and the album its summary names, since a song shows the
 * album it is listed under (an album page's songs show that album, Liked Songs the album
 * the server picks for it). Rows of one recording share everything but the album, disc and
 * position, and the per-viewer fields of all of them change together.
 */
export function syncTrackKey(track: Pick<TrackSummary, 'id' | 'album'>): string {
  return `${track.id}|${track.album?.id ?? ''}`
}

/**
 * Query keys shared by the clients and by server-side invalidations. Keys are prefix
 * matched, so invalidating `queryKeys.playlists()` also refreshes each playlist.
 */
export const queryKeys = {
  me: () => ['me'] as const,
  /** `GET /setup/status`. Clients may add the server's URL after it. */
  setupStatus: () => ['setup-status'] as const,
  home: () => ['home'] as const,
  /** A mix made for the user (`GET /mixes/:id`). Under `home()`: mixes are made again with Home's rails. */
  mix: (id: string) => ['home', 'mix', id] as const,
  /** Past runs of a custom mix (`GET /mixes/:id/runs`). Under `mix(id)`. */
  mixRuns: (id: string) => ['home', 'mix', id, 'runs'] as const,
  /** The user's custom mixes (`GET /mixes`). */
  customMixes: () => ['mixes'] as const,
  /** Categorized daily and preset mixes for discovery (`GET /mixes/discover`). */
  mixDiscover: () => ['home', 'mixes', 'discover'] as const,
  /** A lazy preset mix (`GET /mixes/preset/:slug`), by slug. Under `home()`. */
  presetMix: (slug: string) => ['home', 'mix', 'preset', slug] as const,
  /** A song's, album's or artist's Similar songs (`GET /mixes/track/:id`, `GET /mixes/album/:id`, `GET /mixes/artist/:id`), by the seed. Under `home()` too. */
  similarMix: (type: 'track' | 'album' | 'artist', id: string) => ['home', 'similar', type, id] as const,
  libraryAlbums: () => ['library', 'albums'] as const,
  libraryArtists: () => ['library', 'artists'] as const,
  libraryTracks: () => ['library', 'tracks'] as const,
  /** The Library's All (`GET /library/items`), which also moves when a collection is played or a playlist changes. */
  libraryItems: () => ['library', 'items'] as const,
  library: () => ['library'] as const,
  /**
   * The server's music (`GET /collection/albums`, `/collection/artists`, `/collection/tracks`).
   * Under `library()`, so whatever changes the collection, which every library may include,
   * reaches these lists too.
   */
  collectionAlbums: () => ['library', 'collection', 'albums'] as const,
  collectionArtists: () => ['library', 'collection', 'artists'] as const,
  collectionTracks: () => ['library', 'collection', 'tracks'] as const,
  collection: () => ['library', 'collection'] as const,
  /** The user's uploads (`GET /me/uploads` and an album's songs under it). */
  uploads: () => ['uploads'] as const,
  album: (id: string) => ['album', id] as const,
  /** Formats enabled providers can supply for an album (`GET /albums/:id/acquire/formats`). Under `album(id)`, so its invalidation covers it. */
  albumFormats: (id: string) => ['album', id, 'formats'] as const,
  artist: (id: string) => ['artist', id] as const,
  /** One section of an artist page, paged (`GET /artists/:id/releases`). Under `artist(id)`, so its invalidation covers it. */
  artistReleases: (id: string, section: string) => ['artist', id, 'releases', section] as const,
  track: (id: string) => ['track', id] as const,
  lyrics: (id: string) => ['lyrics', id] as const,
  /** Refresh the selected artist list with the listener's hearts or plays. */
  artistSongs: (id: string, kind: ArtistSongsQuery['kind']) => ['home', 'artist-songs', id, kind] as const,
  likes: () => ['likes'] as const,
  playlists: () => ['playlists'] as const,
  playlist: (id: string) => ['playlists', id] as const,
  playlistFolders: () => ['playlists', 'folders'] as const,
  history: () => ['history'] as const,
  /** What the user played in a period (`GET /me/listening`). Under `history()`, so each finished play covers it. */
  listening: (period: string) => ['history', 'listening', period] as const,
  wants: () => ['wants'] as const,
  /** The user's cache pins (`GET /me/cache-pins`). */
  cachePins: () => ['cache-pins'] as const,
  /** The user's blocked artists (`GET /me/blocked-artists`). */
  blockedArtists: () => ['blocked-artists'] as const,
  search: () => ['search'] as const,
  settings: () => ['settings'] as const,
  scrobbling: () => ['scrobbling'] as const,
  jamLink: (id: string) => ['jams', 'link', id] as const,
  admin: () => ['admin'] as const,
  adminRoots: () => ['admin', 'roots'] as const,
  adminJobs: () => ['admin', 'jobs'] as const,
  adminReviews: () => ['admin', 'reviews'] as const,
  adminUsers: () => ['admin', 'users'] as const,
  adminOrganize: () => ['admin', 'organize'] as const,
  /** Everyone's uploads (`GET /admin/uploads`). */
  adminUploads: () => ['admin', 'uploads'] as const,
  /** The user's share links (`GET /me/shares`). */
  shares: () => ['shares'] as const,
  /** Everyone's share links (`GET /admin/shares`). */
  adminShares: () => ['admin', 'shares'] as const,
} as const

/** The query key of an entity's own page, which an `updated` or `deleted` change refetches. */
export function changedEntityKey(entity: ChangedEntity, id: string): readonly unknown[] {
  if (entity === 'track') return queryKeys.track(id)
  if (entity === 'album') return queryKeys.album(id)
  if (entity === 'artist') return queryKeys.artist(id)
  if (entity === 'mix') return queryKeys.mix(id)
  return queryKeys.playlist(id)
}

/**
 * Default audio format priority: Lossy and Dolby Atmos first (both acquired on demand),
 * falling back to owned Lossless and Hi-Res Lossless without acquiring them on demand.
 */
export const DEFAULT_AUDIO_FORMATS: readonly AudioFormatRule[] = [
  { tier: 'lossy', acquireOnDemand: true },
  { tier: 'dolby_atmos', acquireOnDemand: true },
  { tier: 'lossless', acquireOnDemand: false },
  { tier: 'hi_res_lossless', acquireOnDemand: false },
]

const AUDIO_TIER_SET: ReadonlySet<string> = new Set<AudioTier>(['lossy', 'lossless', 'hi_res_lossless', 'dolby_atmos'])

/** Fresh copy of the default audio format priority, optionally ranking Dolby Atmos first. */
export function defaultAudioFormats(preferAtmos = false): AudioFormatRule[] {
  const base = DEFAULT_AUDIO_FORMATS.map((rule) => ({ ...rule }))
  if (!preferAtmos) return base
  const atmos = base.find((rule) => rule.tier === 'dolby_atmos')!
  return [atmos, ...base.filter((rule) => rule.tier !== 'dolby_atmos')]
}

/**
 * Normalizes a stored or partial format priority list so every `AudioTier` appears
 * exactly once, keeping valid user order and appending any missing tiers from the defaults.
 */
export function normalizeAudioFormats(raw: unknown, fallbackPreferAtmos = false): AudioFormatRule[] {
  const defaults = defaultAudioFormats(fallbackPreferAtmos)
  if (!Array.isArray(raw)) return defaults
  const seen = new Set<AudioTier>()
  const result: AudioFormatRule[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const candidate = item as { tier?: unknown; acquireOnDemand?: unknown }
    if (typeof candidate.tier !== 'string' || !AUDIO_TIER_SET.has(candidate.tier) || typeof candidate.acquireOnDemand !== 'boolean') continue
    const tier = candidate.tier as AudioTier
    if (seen.has(tier)) continue
    seen.add(tier)
    result.push({ tier, acquireOnDemand: candidate.acquireOnDemand })
  }
  if (result.length === 0) return defaults
  for (const fallback of defaults) {
    if (!seen.has(fallback.tier)) result.push({ ...fallback })
  }
  return result
}

/** Derives the legacy `dolbyAtmos` mode from an ordered `audioFormats` list. */
export function dolbyAtmosFromFormats(formats: readonly AudioFormatRule[]): DolbyAtmosMode {
  const index = formats.findIndex((rule) => rule.tier === 'dolby_atmos')
  return index >= 0 && index < formats.length - 1 ? 'auto' : 'off'
}

/** Moves `dolby_atmos` to the front (`auto`) or back (`off`) of an ordered `audioFormats` list. */
export function applyDolbyAtmosMode(formats: readonly AudioFormatRule[], mode: DolbyAtmosMode): AudioFormatRule[] {
  const normalized = normalizeAudioFormats(formats)
  const atmos = normalized.find((rule) => rule.tier === 'dolby_atmos')!
  const stereo = normalized.filter((rule) => rule.tier !== 'dolby_atmos')
  return mode === 'auto' ? [{ ...atmos }, ...stereo] : [...stereo, { ...atmos }]
}

/**
 * True when `formats` uses the best-stereo-first acquisition order (`hi_res_lossless`, `lossless`,
 * `lossy` all on-demand) and does not acquire `dolby_atmos` on demand.
 */
export function isDefaultStereoFormats(formats: readonly AudioFormatRule[]): boolean {
  const normalized = normalizeAudioFormats(formats)
  const atmos = normalized.find((rule) => rule.tier === 'dolby_atmos')
  if (atmos?.acquireOnDemand) return false
  const stereo = normalized.filter((rule) => rule.tier !== 'dolby_atmos')
  return stereo.length === 3
    && stereo[0]!.tier === 'hi_res_lossless' && stereo[0]!.acquireOnDemand
    && stereo[1]!.tier === 'lossless' && stereo[1]!.acquireOnDemand
    && stereo[2]!.tier === 'lossy' && stereo[2]!.acquireOnDemand
}

/** True when `profile` is a parametric equalizer profile rather than a ten-band graphic curve. */
export function isParametricEqualizerProfile<T extends EqualizerProfile | EqualizerProfileInput>(
  profile: T,
): profile is Extract<T, { mode: 'parametric' }> {
  return 'mode' in profile && profile.mode === 'parametric'
}

export type EqualizerProfileChange =
  | { kind: 'create'; input: EqualizerProfileInput }
  | { kind: 'update'; id: string; input: EqualizerProfileInput }
  | { kind: 'delete'; id: string }

/** Squirmy stores these on the server. Other servers use the same rules in local storage. */
export function changeEqualizerProfiles(
  profiles: readonly EqualizerProfile[],
  change: EqualizerProfileChange,
  newId: () => string,
): { equalizerProfiles: EqualizerProfile[] } | { status: number; code: string; message: string } {
  if (change.kind !== 'create' && !profiles.some(profile => profile.id === change.id)) {
    return { status: 404, code: 'equalizer_profile_not_found', message: 'This profile no longer exists.' }
  }
  if (change.kind === 'delete') return { equalizerProfiles: profiles.filter(profile => profile.id !== change.id) }
  const name = change.input.name.toLowerCase()
  if (profiles.some(profile => (change.kind === 'create' || profile.id !== change.id) && profile.name.toLowerCase() === name)) {
    return { status: 409, code: 'equalizer_profile_name_taken', message: 'You already have a profile with this name.' }
  }
  if (change.kind === 'update') {
    return { equalizerProfiles: profiles.map(profile => profile.id === change.id ? { ...change.input, id: change.id } : profile) }
  }
  // Keep the settings document bounded. Each copy accompanies ordinary settings reads.
  if (profiles.length >= 100) {
    return { status: 409, code: 'too_many_equalizer_profiles', message: 'You can save up to 100 profiles. Delete one to make room.' }
  }
  return { equalizerProfiles: [...profiles, { ...change.input, id: newId() }] }
}
