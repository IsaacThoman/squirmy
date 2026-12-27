import type { AlbumSummary, ArtistRef, ArtistSummary, Artwork, TrackSummary } from '@squirmy/contracts'
import { ApiError } from '../api/unvalidated.js'
import { trackAlbums } from './helpers.js'
import type { ExternalOptions } from './types.js'

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

// Some Plex servers serialize numeric IDs and measurements as strings. Keep IDs
// opaque, and leave out filesystem paths and any unknown server extensions.
function asKey(v: unknown): string | undefined {
  if (typeof v === 'string') return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return undefined
}

function asText(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string' && v.length > 0) {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function asFlag(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (v === 1) return true
  if (v === 0) return false
  if (typeof v === 'string') {
    switch (v.toLowerCase()) {
      case 'true': case '1': case 'yes': case 'on': case 'y': case 'enabled': return true
      case 'false': case '0': case 'no': case 'off': case 'n': case 'disabled': return false
    }
  }
  return undefined
}

export type PlexTag = { id?: string; tag?: string; ratingKey?: string }
export type PlexGuid = { id?: string }

export type PlexStream = {
  id?: string; streamType?: number; key?: string; codec?: string; bitrate?: number; channels?: number; bitDepth?: number
  samplingRate?: number; gain?: number; peak?: number; albumGain?: number; albumPeak?: number; selected?: boolean
  languageCode?: string; language?: string; timed?: boolean; format?: string; title?: string; displayTitle?: string
}

export type PlexPart = {
  id?: string; key?: string; size?: number; container?: string; duration?: number; exists?: boolean; accessible?: boolean
  Stream?: PlexStream[]
}

export type PlexMedia = {
  id?: string; bitrate?: number; audioCodec?: string; audioChannels?: number; container?: string; duration?: number
  Part?: PlexPart[]
}

export type PlexItem = {
  key?: string; allowSync?: boolean; uuid?: string; type?: string; subtype?: string; ratingKey?: string
  title?: string; titleSort?: string; originalTitle?: string; thumb?: string
  parentTitle?: string; parentRatingKey?: string; parentThumb?: string
  grandparentTitle?: string; grandparentRatingKey?: string; grandparentThumb?: string
  parentIndex?: number; index?: number; librarySectionID?: string
  year?: number; originallyAvailableAt?: string; studio?: string; summary?: string; contentRating?: string; duration?: number
  leafCount?: number; childCount?: number; viewCount?: number; lastViewedAt?: number; addedAt?: number; updatedAt?: number
  userRating?: number; lastRatedAt?: number; playlistType?: string; playlistItemID?: string; playlistItemId?: string; smart?: boolean
  composite?: string; guid?: string; Guid?: PlexGuid[] | null; Genre?: PlexTag[] | null; Mood?: PlexTag[] | null; Artist?: PlexTag[] | null
  Media?: PlexMedia[]
}

export type PlexRows = {
  size?: number; totalSize?: number; offset?: number; key?: string; identifier?: string; title?: string; type?: string
  Metadata?: PlexItem[]; Directory?: PlexItem[]
}

export type PlexContainer = PlexRows & {
  allowSync?: boolean; machineIdentifier?: string; friendlyName?: string; version?: string; myPlexSigninState?: string
  allowMediaDeletion?: boolean; ownerFeatures?: string; userId?: string; userName?: string; Hub?: PlexRows[]
}

function parseOptionalArray<T>(raw: unknown, parseItem: (item: unknown) => T | null): T[] | undefined | null {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) return null
  const out = new Array<T>(raw.length)
  for (let i = 0; i < raw.length; i += 1) {
    const parsed = parseItem(raw[i])
    if (parsed === null) return null
    out[i] = parsed
  }
  return out
}

function parseNullishArray<T>(raw: unknown, parseItem: (item: unknown) => T | null): T[] | null | undefined | false {
  if (raw === undefined || raw === null) return raw
  if (!Array.isArray(raw)) return false
  const out = new Array<T>(raw.length)
  for (let i = 0; i < raw.length; i += 1) {
    const parsed = parseItem(raw[i])
    if (parsed === null) return false
    out[i] = parsed
  }
  return out
}

function parseTag(raw: unknown): PlexTag | null {
  if (!isObj(raw)) return null
  return { id: asKey(raw.id), tag: asText(raw.tag), ratingKey: asKey(raw.ratingKey) }
}

function parseGuid(raw: unknown): PlexGuid | null {
  if (!isObj(raw)) return null
  return { id: asText(raw.id) }
}

function parseStream(raw: unknown): PlexStream | null {
  if (!isObj(raw)) return null
  return {
    id: asKey(raw.id), streamType: asNumber(raw.streamType), key: asText(raw.key), codec: asText(raw.codec),
    bitrate: asNumber(raw.bitrate), channels: asNumber(raw.channels), bitDepth: asNumber(raw.bitDepth),
    samplingRate: asNumber(raw.samplingRate), gain: asNumber(raw.gain), peak: asNumber(raw.peak),
    albumGain: asNumber(raw.albumGain), albumPeak: asNumber(raw.albumPeak), selected: asFlag(raw.selected),
    languageCode: asText(raw.languageCode), language: asText(raw.language), timed: asFlag(raw.timed),
    format: asText(raw.format), title: asText(raw.title), displayTitle: asText(raw.displayTitle),
  }
}

function parsePart(raw: unknown): PlexPart | null {
  if (!isObj(raw)) return null
  const Stream = parseOptionalArray(raw.Stream, parseStream)
  if (Stream === null) return null
  return {
    id: asKey(raw.id), key: asText(raw.key), size: asNumber(raw.size), container: asText(raw.container),
    duration: asNumber(raw.duration), exists: asFlag(raw.exists), accessible: asFlag(raw.accessible),
    Stream,
  }
}

function parseMedia(raw: unknown): PlexMedia | null {
  if (!isObj(raw)) return null
  const Part = parseOptionalArray(raw.Part, parsePart)
  if (Part === null) return null
  return {
    id: asKey(raw.id), bitrate: asNumber(raw.bitrate), audioCodec: asText(raw.audioCodec),
    audioChannels: asNumber(raw.audioChannels), container: asText(raw.container), duration: asNumber(raw.duration),
    Part,
  }
}

function parseItem(raw: unknown): PlexItem | null {
  if (!isObj(raw)) return null
  const Guid = parseNullishArray(raw.Guid, parseGuid)
  if (Guid === false) return null
  const Genre = parseNullishArray(raw.Genre, parseTag)
  if (Genre === false) return null
  const Mood = parseNullishArray(raw.Mood, parseTag)
  if (Mood === false) return null
  const Artist = parseNullishArray(raw.Artist, parseTag)
  if (Artist === false) return null
  const Media = parseOptionalArray(raw.Media, parseMedia)
  if (Media === null) return null
  return {
    key: asKey(raw.key), allowSync: asFlag(raw.allowSync), uuid: asText(raw.uuid), type: asText(raw.type),
    subtype: asText(raw.subtype), ratingKey: asKey(raw.ratingKey), title: asText(raw.title),
    titleSort: asText(raw.titleSort), originalTitle: asText(raw.originalTitle), thumb: asText(raw.thumb),
    parentTitle: asText(raw.parentTitle), parentRatingKey: asKey(raw.parentRatingKey), parentThumb: asText(raw.parentThumb),
    grandparentTitle: asText(raw.grandparentTitle), grandparentRatingKey: asKey(raw.grandparentRatingKey),
    grandparentThumb: asText(raw.grandparentThumb), parentIndex: asNumber(raw.parentIndex), index: asNumber(raw.index),
    librarySectionID: asKey(raw.librarySectionID), year: asNumber(raw.year), originallyAvailableAt: asText(raw.originallyAvailableAt),
    studio: asText(raw.studio), summary: asText(raw.summary), contentRating: asText(raw.contentRating),
    duration: asNumber(raw.duration), leafCount: asNumber(raw.leafCount), childCount: asNumber(raw.childCount),
    viewCount: asNumber(raw.viewCount), lastViewedAt: asNumber(raw.lastViewedAt), addedAt: asNumber(raw.addedAt),
    updatedAt: asNumber(raw.updatedAt), userRating: asNumber(raw.userRating), lastRatedAt: asNumber(raw.lastRatedAt),
    playlistType: asText(raw.playlistType), playlistItemID: asKey(raw.playlistItemID), playlistItemId: asKey(raw.playlistItemId),
    smart: asFlag(raw.smart), composite: asText(raw.composite), guid: asText(raw.guid),
    Guid, Genre, Mood, Artist, Media,
  }
}

function parseRows(raw: unknown): PlexRows | null {
  if (!isObj(raw)) return null
  const Metadata = parseOptionalArray(raw.Metadata, parseItem)
  if (Metadata === null) return null
  const Directory = parseOptionalArray(raw.Directory, parseItem)
  if (Directory === null) return null
  return {
    size: asNumber(raw.size), totalSize: asNumber(raw.totalSize), offset: asNumber(raw.offset),
    key: asKey(raw.key), identifier: asText(raw.identifier), title: asText(raw.title), type: asText(raw.type),
    Metadata, Directory,
  }
}

export function parsePlexContainer(raw: unknown): PlexContainer | null {
  const base = parseRows(raw)
  if (!base) return null
  const obj = raw as Obj
  const Hub = parseOptionalArray(obj.Hub, parseRows)
  if (Hub === null) return null
  return {
    ...base,
    allowSync: asFlag(obj.allowSync), machineIdentifier: asText(obj.machineIdentifier), friendlyName: asText(obj.friendlyName),
    version: asText(obj.version), myPlexSigninState: asText(obj.myPlexSigninState), allowMediaDeletion: asFlag(obj.allowMediaDeletion),
    ownerFeatures: asText(obj.ownerFeatures), userId: asKey(obj.userId), userName: asText(obj.userName),
    ...(Hub !== undefined ? { Hub } : {}),
  }
}

export const PlexContainer = {
  parse(raw: unknown): PlexContainer {
    const parsed = parsePlexContainer(raw)
    if (!parsed) throw new TypeError('Invalid Plex container')
    return parsed
  },
  safeParse(raw: unknown): { success: true; data: PlexContainer } | { success: false } {
    const data = parsePlexContainer(raw)
    return data ? { success: true, data } : { success: false }
  },
}

export function ratingKey(row: PlexItem) {
  if (!row.ratingKey) throw new ApiError(502, 'invalid_response', 'Plex returned an item without a library ID.')
  return row.ratingKey
}

export function plexDate(seconds?: number) {
  const date = new Date((seconds ?? 0) * 1000)
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString()
}

export const genresOf = (row: PlexItem) => row.Genre?.flatMap(g => g.tag ? [g.tag] : []) ?? []
export const liked = (row: PlexItem) => (row.userRating ?? 0) >= 8
const mbid = (row: PlexItem) => row.Guid?.find(g => g.id?.startsWith('mbid://'))?.id?.slice(7) || null
const title = (item: PlexItem) => item.title || 'Untitled'
const albumType = (item: PlexItem) => {
  switch (item.subtype) {
    case 'single': case 'ep': case 'compilation': case 'live': case 'soundtrack': return item.subtype
    default: return 'album'
  }
}

export function plexMetadata({ id }: ExternalOptions) {
  const albumOf = trackAlbums()
  // Signed links, filesystem paths and absolute URLs must never become durable IDs.
  function cover(path?: string): Artwork | null {
    if (!path || !/^\/(?:library|playlists)\/[\w./%-]+$/.test(path) || path.includes('..')) return null
    return { id: id('art', path), color: null, thumbhash: null }
  }
  function artist(row: PlexItem): ArtistSummary {
    return { id: id('artist', ratingKey(row)), name: title(row), mbid: mbid(row), inLibrary: true, liked: liked(row), blocked: false, image: cover(row.thumb) }
  }
  function artists(row: PlexItem, parent?: AlbumSummary): ArtistRef[] {
    const people = row.Artist?.flatMap(person => person.ratingKey && person.tag ? [{ id: id('artist', person.ratingKey), name: person.tag }] : [])
    if (people?.length) return people
    const key = row.type === 'album' ? row.parentRatingKey : row.grandparentRatingKey
    const name = row.type === 'album' ? row.parentTitle : row.grandparentTitle
    return key && name ? [{ id: id('artist', key), name }] : parent?.artists ?? []
  }
  function album(row: PlexItem): AlbumSummary {
    const count = row.leafCount ?? row.childCount ?? 0
    return {
      id: id('album', ratingKey(row)), title: title(row), mbid: mbid(row), artwork: cover(row.thumb),
      artistCredit: row.parentTitle || '', artists: artists(row), type: albumType(row), year: row.year || null,
      trackCount: count, ownedTrackCount: count, availability: 'full', liked: liked(row),
    }
  }
  function track(row: PlexItem, parent?: AlbumSummary): TrackSummary {
    const trackId = id('track', ratingKey(row))
    const parts = row.Media?.flatMap(m => m.Part ?? [])
    const unavailable = parts?.length && parts.every(p => p.exists === false || p.accessible === false)
    const hasLyrics = parts?.some(p => p.Stream?.some(s => s.streamType === 4)) || null
    const credit = row.originalTitle || row.grandparentTitle || parent?.artistCredit || ''
    const art = cover(row.thumb) ?? cover(row.parentThumb)
    return {
      id: trackId, title: title(row), mbid: mbid(row), artistCredit: credit, artists: artists(row, parent),
      album: albumOf(trackId, row.parentRatingKey && id('album', row.parentRatingKey), row.parentTitle, art, parent,
        row.thumb && row.thumb !== row.parentThumb ? cover(row.thumb) : null),
      durationMs: Math.max(0, Math.round(row.duration ?? row.Media?.[0]?.duration ?? 0)), disc: row.parentIndex ?? null,
      position: row.index ?? null, inLibrary: true, availability: unavailable ? 'none' : 'server',
      liked: liked(row), blocked: false, hasLyrics,
      rating: row.userRating && row.userRating > 0 ? Math.min(5, Math.max(1, Math.floor(row.userRating / 2))) : null,
      explicit: row.contentRating ? row.contentRating.toLowerCase() === 'explicit' : null,
    }
  }
  return { cover, artist, album, track }
}
export type PlexMetadata = ReturnType<typeof plexMetadata>
