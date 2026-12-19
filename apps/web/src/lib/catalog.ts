import { ARTIST_SECTION_KEYS } from '@squirmy/contracts/runtime'
import type { AlbumDetail, ArtistSectionKey, User } from '@squirmy/contracts'

// What plays and how it looks is one rule shared with the iOS app, so the two cannot drift.
export {
  albumNote, albumPresentation, albumTypeLabel, ARTIST_BLOCKED_LABEL, artistAvailabilityNote, artistBlocked, artistReleaseCounts, blockedLabel, canFetch, explicitBlocked,
  isArtistBlocked, isPlayable, isTrackBlocked, librarySave, playableIfUnblocked, relatedAlbums, releaseSubtitle, TRACK_BLOCKED_LABEL, trackBlockLabel, UNAVAILABLE_LABEL,
  unavailableLabel, type Viewer,
} from '@squirmy/client-core'

/** The headings of an artist page's sections. */
const sectionTitles: Record<ArtistSectionKey, string> = {
  album: 'Albums', mixtape: 'Mixtapes', ep: 'EPs', single: 'Singles', live: 'Live albums', compilation: 'Compilations',
  soundtrack: 'Soundtracks', other: 'Other releases', appears_on: 'Appears on',
}

export const isArtistSectionKey = (key: string): key is ArtistSectionKey => (ARTIST_SECTION_KEYS as readonly string[]).includes(key)

/** A section's heading in the app's words; a key that is not a section's (from a link) shows `title`. */
export const artistSectionTitle = (key: string, title = key) => (isArtistSectionKey(key) ? sectionTitles[key] : title)

/** Where "See all" leads for one section of an artist page. */
export const artistReleasesPath = (artistId: string, section: ArtistSectionKey) => `/artist/${artistId}/releases/${section}`

/**
 * An album whose songs the server is still looking up: it said so (`detailPending`) and none
 * are known yet. Its page shows the list as loading. An album the server answers for without
 * songs and without saying it is looking is one whose songs nobody knows; it says so rather
 * than load forever.
 */
export function awaitsTrackList(album: Pick<AlbumDetail, 'discs' | 'detailPending'>): boolean {
  return album.discs.every(disc => !disc.tracks.length) && Boolean(album.detailPending)
}

/** Admins, and members with "can upload", may add music through the server. */
export function canUploadMusic(user: Pick<User, 'role' | 'canUpload'>) {
  return user.role === 'admin' || user.canUpload
}

/** Tile colors for genres, picked by name so a genre keeps its color. */
const genreColors = ['#344763', '#5a342a', '#4a4d71', '#5f404b', '#334e48', '#64342e', '#644936', '#543553', '#3f4854', '#60464f', '#4d324b', '#54523d']

export function genreColor(name: string) {
  let hash = 0
  for (const char of name.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return genreColors[Math.abs(hash) % genreColors.length]
}
