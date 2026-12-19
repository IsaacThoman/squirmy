import { z } from 'zod'
import type { AlbumSummary, ArtistRef, ArtistSummary, Artwork, TrackSummary } from '@squirmy/contracts'
import { ApiError } from '../api/unvalidated.js'
import { trackAlbums } from './helpers.js'
import type { ExternalOptions } from './types.js'

// Some Plex servers serialize numeric IDs and measurements as strings. Keep IDs
// opaque, and leave out filesystem paths and any unknown server extensions.
const key = z.union([z.string(), z.number()]).transform(String).optional().catch(undefined)
const text = z.string().optional().catch(undefined)
const number = z.union([z.number(), z.string().min(1).pipe(z.coerce.number())]).optional().catch(undefined)
const flag = z.union([z.boolean(), z.literal(0), z.literal(1), z.stringbool()]).transform(Boolean).optional().catch(undefined)
const tags = z.array(z.object({ id: key, tag: text, ratingKey: key })).nullish()
export const PlexStream = z.object({
  id: key, streamType: number, key: text, codec: text, bitrate: number, channels: number, bitDepth: number,
  samplingRate: number, gain: number, peak: number, albumGain: number, albumPeak: number, selected: flag,
  languageCode: text, language: text, timed: flag, format: text, title: text, displayTitle: text,
})
export type PlexStream = z.infer<typeof PlexStream>
export const PlexPart = z.object({
  id: key, key: text, size: number, container: text, duration: number, exists: flag, accessible: flag,
  Stream: z.array(PlexStream).optional(),
})
export type PlexPart = z.infer<typeof PlexPart>
export const PlexMedia = z.object({
  id: key, bitrate: number, audioCodec: text, audioChannels: number, container: text, duration: number,
  Part: z.array(PlexPart).optional(),
})
export type PlexMedia = z.infer<typeof PlexMedia>
export const PlexItem = z.object({
  key, allowSync: flag, uuid: text, type: text, subtype: text, ratingKey: key, title: text, titleSort: text, originalTitle: text, thumb: text,
  parentTitle: text, parentRatingKey: key, parentThumb: text, grandparentTitle: text, grandparentRatingKey: key,
  grandparentThumb: text, parentIndex: number, index: number, librarySectionID: key,
  year: number, originallyAvailableAt: text, studio: text, summary: text, contentRating: text, duration: number,
  leafCount: number, childCount: number, viewCount: number, lastViewedAt: number, addedAt: number, updatedAt: number,
  userRating: number, lastRatedAt: number, playlistType: text, playlistItemID: key, playlistItemId: key, smart: flag,
  composite: text, guid: text, Guid: z.array(z.object({ id: text })).nullish(), Genre: tags, Mood: tags, Artist: tags,
  Media: z.array(PlexMedia).optional(),
})
export type PlexItem = z.infer<typeof PlexItem>
const rows = z.object({
  size: number, totalSize: number, offset: number, key, identifier: text, title: text, type: text,
  Metadata: z.array(PlexItem).optional(), Directory: z.array(PlexItem).optional(),
})
export const PlexContainer = rows.extend({
  allowSync: flag, machineIdentifier: text, friendlyName: text, version: text, myPlexSigninState: text, allowMediaDeletion: flag,
  ownerFeatures: text, userId: key, userName: text, Hub: z.array(rows).optional(),
})
export type PlexContainer = z.infer<typeof PlexContainer>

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
