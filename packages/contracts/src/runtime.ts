import type { ArtistSongsQuery, AudioTier, TrackSummary } from './catalog.js'
import type { ChangedEntity } from './realtime.js'
import type { AudioFormatRule, DolbyAtmosMode, EqualizerProfile, EqualizerProfileInput } from './settings.js'

/**
 * Pure runtime constants and helpers with zero Zod dependency.
 *
 * Clients import from `@squirmy/contracts/runtime` on startup-sensitive paths so production
 * builds (`validate: false`) do not construct thousands of unused Zod schemas during cold launch.
 * Everything here is also re-exported from the main `@squirmy/contracts` entry.
 */

/** Every native route lives under this prefix. */
export const API_PREFIX = '/api/v1'

export const ART_SIZES = [96, 160, 300, 600, 1200] as const

export const DEFAULT_PENDING_MESSAGE = 'An admin needs to approve your account before you can listen. This page opens the app as soon as they do.'

export const LIKED_SONGS_ID = '00000000-0000-0000-0000-000000000000'
export const PLAYLIST_NAME_MAX_LENGTH = 120

export const CUSTOM_MIX_LIMIT = 100
export const CUSTOM_MIX_NAME_MAX_LENGTH = 120
export const CUSTOM_MIX_DESCRIPTION_MAX_LENGTH = 500
export const CUSTOM_MIX_MIN_TRACKS = 5
export const CUSTOM_MIX_MAX_TRACKS = 200
export const CUSTOM_MIX_MAX_SOURCES = 6
export const CUSTOM_MIX_RUN_HISTORY = 10

export const SLEEP_FADE_MS = 10_000
export const COMMAND_TRACK_LIMIT = 5000
export const QUEUE_LIMIT = 10_000
export const UNDO_LIMIT = 20
export const UNDO_KEEP_MS = 15 * 60_000
export const HEARTBEAT_INTERVAL_MS = 5_000
export const HEARTBEAT_TIMEOUT_MS = 10_000

export const SYNC_ROWS_LIMIT = 200
export const SYNC_TRACKS_LIMIT = 1000

export const MAX_PARAMETRIC_FILTERS = 20

/**
 * A track row's key: the recording and the album its summary names, since a song shows the
 * album it is listed under (an album page's songs show that album, Liked Songs the album
 * the server picks for it).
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
  /** A song's, album's or artist's Similar songs (`GET /mixes/track/:id`, `GET /mixes/album/:id`, `GET /mixes/artist/:id`), by the seed. Under `home()` too. */
  similarMix: (type: 'track' | 'album' | 'artist', id: string) => ['home', 'similar', type, id] as const,
  libraryAlbums: () => ['library', 'albums'] as const,
  libraryArtists: () => ['library', 'artists'] as const,
  libraryTracks: () => ['library', 'tracks'] as const,
  /** The Library's All (`GET /library/items`), which also moves when a collection is played or a playlist changes. */
  libraryItems: () => ['library', 'items'] as const,
  library: () => ['library'] as const,
  collectionAlbums: () => ['library', 'collection', 'albums'] as const,
  collectionArtists: () => ['library', 'collection', 'artists'] as const,
  collectionTracks: () => ['library', 'collection', 'tracks'] as const,
  collection: () => ['library', 'collection'] as const,
  uploads: () => ['uploads'] as const,
  album: (id: string) => ['album', id] as const,
  albumFormats: (id: string) => ['album', id, 'formats'] as const,
  artist: (id: string) => ['artist', id] as const,
  artistReleases: (id: string, section: string) => ['artist', id, 'releases', section] as const,
  track: (id: string) => ['track', id] as const,
  lyrics: (id: string) => ['lyrics', id] as const,
  artistSongs: (id: string, kind: ArtistSongsQuery['kind']) => ['home', 'artist-songs', id, kind] as const,
  likes: () => ['likes'] as const,
  playlists: () => ['playlists'] as const,
  playlist: (id: string) => ['playlists', id] as const,
  playlistFolders: () => ['playlists', 'folders'] as const,
  history: () => ['history'] as const,
  wants: () => ['wants'] as const,
  cachePins: () => ['cache-pins'] as const,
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
  adminUploads: () => ['admin', 'uploads'] as const,
  shares: () => ['shares'] as const,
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
