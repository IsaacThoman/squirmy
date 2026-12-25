import type {
  AlbumSummary, ArtistSummary, HomeItem, HomeResponse, HomeSection,
  LibraryItem, MixSummary, Page, PlaybackContext, PlaylistSummary,
} from '@squirmy/contracts'
import { LIKED_SONGS_ID } from '@squirmy/contracts/runtime'
import { JUMP_BACK_IN } from './home.js'

/** Most items Home's Jump back in rail keeps, matching the server's `JUMP_BACK_IN`. */
export const JUMP_BACK_IN_LIMIT = 12

/** The collection a playback context names for Recently played and Jump back in. */
export type PlayedCollection = {
  kind: 'album' | 'artist' | 'playlist' | 'liked' | 'mix'
  id: string
}

export type OptimisticCollectionPlay = { context: PlaybackContext; at: string }

/** The library or Home collection a playback context names, matching the server's `playedCollection`. */
export function playedCollection(context: PlaybackContext | null | undefined): PlayedCollection | null {
  if (!context) return null
  if (context.type === 'liked') return { kind: 'liked', id: LIKED_SONGS_ID }
  if (!context.id) return null
  if (context.type !== 'album' && context.type !== 'playlist' && context.type !== 'artist' && context.type !== 'mix') return null
  return { kind: context.type, id: context.id }
}

/** Strips detail-only fields from an album so cached Home rails keep only the summary. */
export function albumSummaryOf(album: AlbumSummary): AlbumSummary {
  return {
    id: album.id, mbid: album.mbid, title: album.title, artistCredit: album.artistCredit, artists: album.artists,
    year: album.year, type: album.type, artwork: album.artwork, availability: album.availability,
    trackCount: album.trackCount, ownedTrackCount: album.ownedTrackCount,
    ...album.liked !== undefined ? { liked: album.liked } : {},
  }
}

/** Strips detail-only fields from an artist so cached Home rails keep only the summary. */
export function artistSummaryOf(artist: ArtistSummary): ArtistSummary {
  return {
    id: artist.id, mbid: artist.mbid, name: artist.name, image: artist.image,
    inLibrary: artist.inLibrary, blocked: artist.blocked,
    ...artist.liked !== undefined ? { liked: artist.liked } : {},
  }
}

/** Strips detail-only fields from a playlist so cached Home rails keep only the summary. */
export function playlistSummaryOf(playlist: PlaylistSummary): PlaylistSummary {
  return {
    id: playlist.id, name: playlist.name, description: playlist.description,
    ownerId: playlist.ownerId, ownerName: playlist.ownerName, isPublic: playlist.isPublic,
    trackCount: playlist.trackCount, durationMs: playlist.durationMs, artworks: playlist.artworks,
    updatedAt: playlist.updatedAt,
    ...playlist.folderId !== undefined ? { folderId: playlist.folderId } : {},
    ...playlist.customCover !== undefined ? { customCover: playlist.customCover } : {},
    ...playlist.collaboratorRole !== undefined ? { collaboratorRole: playlist.collaboratorRole } : {},
  }
}

/** Strips detail-only fields from a mix so cached Home rails keep only the summary. */
export function mixSummaryOf(mix: MixSummary): MixSummary {
  return {
    id: mix.id, name: mix.name, description: mix.description, artworks: mix.artworks,
    trackCount: mix.trackCount, durationMs: mix.durationMs, generatedAt: mix.generatedAt,
    seed: mix.seed, liked: mix.liked, custom: mix.custom,
    ...mix.schedule !== undefined ? { schedule: mix.schedule } : {},
    ...mix.nextRunAt !== undefined ? { nextRunAt: mix.nextRunAt } : {},
    ...mix.lastRunError !== undefined ? { lastRunError: mix.lastRunError } : {},
    ...mix.presetSlug !== undefined ? { presetSlug: mix.presetSlug } : {},
    ...mix.presetCategory !== undefined ? { presetCategory: mix.presetCategory } : {},
  }
}

function matchesItem(item: LibraryItem | HomeItem, played: PlayedCollection): boolean {
  if (item.kind !== played.kind) return false
  switch (item.kind) {
    case 'liked': return true
    case 'album': return item.album.id === played.id
    case 'artist': return item.artist.id === played.id
    case 'playlist': return item.playlist.id === played.id
    case 'mix': return item.mix.id === played.id
  }
}

/**
 * Optimistically moves a played library collection to the first unpinned slot of a cached
 * `GET /library/items?sort=played` page list. Never adds items outside the library, keeps
 * pinned items in place, and updates the played item's timestamp even when it stays put.
 */
export function reorderLibraryItems<P extends Page<LibraryItem>>(
  pages: readonly P[],
  context: PlaybackContext | null | undefined,
  playedAtIso: string,
): readonly P[] {
  const played = playedCollection(context)
  if (!played || !pages.length) return pages

  let foundPage = -1
  let foundIndex = -1
  let insertPage = -1
  let insertIndex = -1

  for (let p = 0; p < pages.length; p++) {
    const items = pages[p]!.items
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!
      if (insertPage === -1 && !item.pinned) {
        insertPage = p
        insertIndex = i
      }
      if (foundPage === -1 && matchesItem(item, played)) {
        foundPage = p
        foundIndex = i
      }
    }
  }

  if (foundPage === -1) return pages
  const target = pages[foundPage]!.items[foundIndex]!
  if (target.pinned || (foundPage === insertPage && foundIndex === insertIndex)) {
    if (target.playedAt === playedAtIso) return pages
    return pages.map((page, p) => p === foundPage
      ? { ...page, items: page.items.map((item, i) => i === foundIndex ? { ...item, playedAt: playedAtIso } : item) }
      : page)
  }

  const moved: LibraryItem = { ...target, playedAt: playedAtIso }
  return pages.map((page, p) => {
    if (p === foundPage && p === insertPage) {
      const next = [...page.items]
      next.splice(foundIndex, 1)
      next.splice(insertIndex, 0, moved)
      return { ...page, items: next }
    }
    if (p === insertPage) {
      const next = [...page.items]
      next.splice(insertIndex, 0, moved)
      return { ...page, items: next }
    }
    if (p === foundPage) {
      return { ...page, items: page.items.filter((_, i) => i !== foundIndex) }
    }
    return page
  })
}

/** Finds a `HomeItem` for `played` inside Home's own sections, without needing another cache lookup. */
export function homeItemFromSections(sections: readonly HomeSection[], played: PlayedCollection): HomeItem | undefined {
  if (played.kind === 'liked') return { kind: 'liked' }
  for (const section of sections) {
    if (section.kind === 'items') {
      const item = section.items.find(entry => matchesItem(entry, played))
      if (item) return item
    } else if (section.kind === 'albums' && played.kind === 'album') {
      const album = section.albums.find(entry => entry.id === played.id)
      if (album) return { kind: 'album', album }
    } else if (section.kind === 'artists' && played.kind === 'artist') {
      const artist = section.artists.find(entry => entry.id === played.id)
      if (artist) return { kind: 'artist', artist }
    } else if (section.kind === 'playlists' && played.kind === 'playlist') {
      const playlist = section.playlists.find(entry => entry.id === played.id)
      if (playlist) return { kind: 'playlist', playlist }
    } else if (section.kind === 'tracks' && played.kind === 'mix' && section.mix?.id === played.id) {
      return { kind: 'mix', mix: section.mix }
    }
  }
  return undefined
}

/**
 * Optimistically moves (or prepends, when a summary is already cached) a played collection to the
 * front of Home's Jump back in rail. Returns `home` unchanged when already first or unavailable.
 */
export function reorderJumpBackIn(
  home: HomeResponse,
  context: PlaybackContext | null | undefined,
  resolveItem?: (played: PlayedCollection) => HomeItem | undefined,
): HomeResponse {
  const played = playedCollection(context)
  if (!played) return home
  const sectionIndex = home.sections.findIndex(section => section.id === JUMP_BACK_IN && section.kind === 'items')
  const section = home.sections[sectionIndex]
  const items = section?.kind === 'items' ? section.items : []
  const existingIndex = items.findIndex(item => matchesItem(item, played))
  if (existingIndex === 0) return home

  let nextItems: HomeItem[]
  if (existingIndex > 0) {
    const moved = items[existingIndex]!
    nextItems = [moved, ...items.slice(0, existingIndex), ...items.slice(existingIndex + 1)]
  } else {
    const item = homeItemFromSections(home.sections, played) ?? resolveItem?.(played)
    if (!item) return home
    if (item.kind === 'album' && item.album.availability === 'none') return home
    nextItems = [item, ...items].slice(0, JUMP_BACK_IN_LIMIT)
  }

  const nextSection = { id: JUMP_BACK_IN, title: section?.title ?? 'Jump back in', kind: 'items' as const, items: nextItems }
  return {
    ...home,
    sections: sectionIndex === -1 ? [nextSection, ...home.sections]
      : home.sections.map((entry, index) => (index === sectionIndex ? nextSection : entry)),
  }
}
