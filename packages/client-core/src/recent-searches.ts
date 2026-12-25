import type {
  AlbumAvailability, AlbumRef, AlbumSummary, AlbumType, ArtistRef, ArtistSummary,
  Artwork, MixSummary, PlaylistSummary, TrackAvailability, TrackSummary,
} from '@squirmy/contracts'
import { searchItemKey } from './search.js'

/**
 * Results the viewer opened or played from Search, newest first. Kept on the device,
 * per server and user; each app stores the list where it keeps small preferences.
 */
export type RecentSearch =
  | { type: 'artist'; artist: ArtistSummary }
  | { type: 'album'; album: AlbumSummary }
  | { type: 'track'; track: TrackSummary }
  | { type: 'playlist'; playlist: PlaylistSummary }
  | { type: 'mix'; mix: MixSummary }

/** How many recently viewed results are kept. */
export const RECENT_SEARCH_LIMIT = 20

const UUID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i
const ALBUM_TYPES = new Set<string>(['album', 'ep', 'single', 'compilation', 'live', 'soundtrack', 'other'])
const ALBUM_AVAILABILITIES = new Set<string>(['none', 'on_demand', 'partial', 'full'])
const TRACK_AVAILABILITIES = new Set<string>(['none', 'on_demand', 'remote', 'server'])
const COLLABORATOR_ROLES = new Set<string>(['add', 'edit'])

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)
const isNullableStr = (v: unknown): v is string | null => v === null || typeof v === 'string'
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const isNullableInt = (v: unknown): v is number | null => v === null || isInt(v)
const isOptBool = (v: unknown): v is boolean | undefined => v === undefined || typeof v === 'boolean'

function isArtwork(v: unknown): v is Artwork {
  return isObj(v) && isUuid(v.id) && isNullableStr(v.color) && isNullableStr(v.thumbhash)
}

function isArtistRef(v: unknown): v is ArtistRef {
  return isObj(v) && isUuid(v.id) && typeof v.name === 'string'
}

function isAlbumRef(v: unknown): v is AlbumRef {
  return isObj(v) && isUuid(v.id) && typeof v.title === 'string' && (v.artwork === null || isArtwork(v.artwork))
}

function isArtistSummary(v: unknown): v is ArtistSummary {
  return isObj(v)
    && isUuid(v.id)
    && isNullableStr(v.mbid)
    && typeof v.name === 'string'
    && (v.image === null || isArtwork(v.image))
    && typeof v.inLibrary === 'boolean'
    && isOptBool(v.liked)
    && typeof v.blocked === 'boolean'
}

function isAlbumSummary(v: unknown): v is AlbumSummary {
  return isObj(v)
    && isUuid(v.id)
    && isNullableStr(v.mbid)
    && typeof v.title === 'string'
    && typeof v.artistCredit === 'string'
    && Array.isArray(v.artists) && v.artists.every(isArtistRef)
    && isNullableInt(v.year)
    && typeof v.type === 'string' && ALBUM_TYPES.has(v.type as AlbumType)
    && (v.artwork === null || isArtwork(v.artwork))
    && typeof v.availability === 'string' && ALBUM_AVAILABILITIES.has(v.availability as AlbumAvailability)
    && isInt(v.trackCount)
    && isInt(v.ownedTrackCount)
    && isOptBool(v.liked)
}

function isTrackSummary(v: unknown): v is TrackSummary {
  return isObj(v)
    && isUuid(v.id)
    && isNullableStr(v.mbid)
    && typeof v.title === 'string'
    && typeof v.artistCredit === 'string'
    && Array.isArray(v.artists) && v.artists.every(isArtistRef)
    && isInt(v.durationMs) && v.durationMs >= 0
    && (v.album === null || isAlbumRef(v.album))
    && isNullableInt(v.disc)
    && isNullableInt(v.position)
    && typeof v.availability === 'string' && TRACK_AVAILABILITIES.has(v.availability as TrackAvailability)
    && typeof v.liked === 'boolean'
    && (v.explicit === null || typeof v.explicit === 'boolean')
    && (v.hasLyrics === null || typeof v.hasLyrics === 'boolean')
    && typeof v.inLibrary === 'boolean'
    && (v.rating === null || (isInt(v.rating) && v.rating >= 1 && v.rating <= 5))
    && typeof v.blocked === 'boolean'
}

function isPlaylistSummary(v: unknown): v is PlaylistSummary {
  return isObj(v)
    && isUuid(v.id)
    && typeof v.name === 'string'
    && isNullableStr(v.description)
    && isUuid(v.ownerId)
    && typeof v.ownerName === 'string'
    && typeof v.isPublic === 'boolean'
    && isInt(v.trackCount)
    && isInt(v.durationMs)
    && Array.isArray(v.artworks) && v.artworks.every(isArtwork)
    && typeof v.updatedAt === 'string'
    && (v.folderId === undefined || v.folderId === null || isUuid(v.folderId))
    && isOptBool(v.customCover)
    && (v.collaboratorRole === undefined || v.collaboratorRole === null || (typeof v.collaboratorRole === 'string' && COLLABORATOR_ROLES.has(v.collaboratorRole)))
}

const SEED_TYPES = new Set<string>(['track', 'album', 'artist'])

function isMixSeed(v: unknown): boolean {
  return isObj(v) && typeof v.type === 'string' && SEED_TYPES.has(v.type) && isUuid(v.id)
}

function isMixSummary(v: unknown): v is MixSummary {
  return isObj(v)
    && isUuid(v.id)
    && typeof v.name === 'string'
    && typeof v.description === 'string'
    && Array.isArray(v.artworks) && v.artworks.every(isArtwork)
    && isInt(v.trackCount)
    && isInt(v.durationMs)
    && typeof v.generatedAt === 'string'
    && (v.seed === null || isMixSeed(v.seed))
    && isOptBool(v.liked)
    && isOptBool(v.custom)
    && (v.presetSlug === undefined || typeof v.presetSlug === 'string')
}

function isRecentSearch(v: unknown): v is RecentSearch {
  if (!isObj(v)) return false
  switch (v.type) {
    case 'artist': return isArtistSummary(v.artist)
    case 'album': return isAlbumSummary(v.album)
    case 'track': return isTrackSummary(v.track)
    case 'playlist': return isPlaylistSummary(v.playlist)
    case 'mix': return isMixSummary(v.mix)
    default: return false
  }
}

/** `entry` first, without an earlier copy of it, at most `RECENT_SEARCH_LIMIT` long. */
export function addRecentSearch(list: readonly RecentSearch[], entry: RecentSearch): RecentSearch[] {
  const key = searchItemKey(entry)
  return [entry, ...list.filter(other => searchItemKey(other) !== key)].slice(0, RECENT_SEARCH_LIMIT)
}

export function removeRecentSearch(list: readonly RecentSearch[], key: string): RecentSearch[] {
  return list.filter(entry => searchItemKey(entry) !== key)
}

/** Reads the stored list, skipping entries that do not parse. */
export function parseRecentSearches(json: string | null | undefined): RecentSearch[] {
  if (!json) return []
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(value) || value.length === 0) return []
  const result: RecentSearch[] = []
  for (const entry of value) {
    if (isRecentSearch(entry)) {
      result.push(entry)
      if (result.length >= RECENT_SEARCH_LIMIT) break
    }
  }
  return result
}

/** Where an app keeps the list for one account. */
export const recentSearchesStorageKey = (scope: string) => `squirmy.search.recent.${scope}`
