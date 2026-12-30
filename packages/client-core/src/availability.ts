import type { AlbumSummary, ArtistDetail, TrackSummary, User } from '@squirmy/contracts'
import { plural } from './format.js'

/**
 * The parts of a user that decide what they can play. Null or undefined (signed out, or
 * not loaded yet) counts as someone who may not fetch, so nothing looks playable that
 * would then fail. `allowsExplicit` and `blockedArtistIds` left out keep nothing back.
 */
export type Viewer = Pick<User, 'role' | 'canAcquire'> & Partial<Pick<User, 'allowsExplicit' | 'blockedArtistIds'>>

/** The one word unavailable music carries, on hover, long-press and for screen readers. */
export const UNAVAILABLE_LABEL = 'Not available'

/** What an explicit song says instead, for a viewer who has explicit content off. */
export const EXPLICIT_OFF_LABEL = 'Explicit content is off'

/** What a song or album by a blocked artist says instead. */
export const ARTIST_BLOCKED_LABEL = 'Artist blocked'

/** What a song the viewer blocked says instead. */
export const TRACK_BLOCKED_LABEL = 'Song blocked'

/** What a song carries that can block it: its own `blocked` flag and its credited artists. */
type Blockable = { blocked?: boolean; artists?: readonly { id: string }[] }

/** Whether the viewer has blocked `artistId`. */
export function isArtistBlocked(artistId: string | null | undefined, viewer: Viewer | null | undefined): boolean {
  return Boolean(artistId && viewer?.blockedArtistIds?.includes(artistId))
}

/** Whether any credited artist of the track or album is blocked by `viewer`. */
export function artistBlocked(item: { artists?: readonly { id: string }[] } | null | undefined, viewer: Viewer | null | undefined): boolean {
  const blocked = viewer?.blockedArtistIds
  if (!blocked?.length || !item?.artists?.length) return false
  return item.artists.some(artist => blocked.includes(artist.id))
}

/**
 * Whether the viewer blocked the song itself (`TrackSummary.blocked`) or one of its credited
 * artists: either way it is gray, never played, and skipped in queues.
 */
export function isTrackBlocked(track: Blockable | null | undefined, viewer: Viewer | null | undefined): boolean {
  return track?.blocked === true || artistBlocked(track, viewer)
}

/** Why a blocked song is gray (its artist first, then the song itself), or null when it is not blocked. */
export function blockedLabel(track: Blockable | null | undefined, viewer: Viewer | null | undefined): string | null {
  if (artistBlocked(track, viewer)) return ARTIST_BLOCKED_LABEL
  return track?.blocked === true ? TRACK_BLOCKED_LABEL : null
}

/** The menu entry that blocks or unblocks the song itself, worded like the artist's. */
export function trackBlockLabel(track: { blocked?: boolean }): string {
  return track.blocked === true ? 'Unblock song' : 'Block song'
}

/**
 * An explicit song for a viewer who has explicit content off (their setting, or an admin's
 * restriction): gray and never played, whatever its availability. Unknown is not explicit.
 */
export function explicitBlocked(track: { explicit?: boolean | null }, viewer: Viewer | null | undefined): boolean {
  return track.explicit === true && viewer?.allowsExplicit === false
}

/** Why a gray song is gray, in the words every surface uses. */
export function unavailableLabel(track: { explicit?: boolean | null } & Blockable, viewer: Viewer | null | undefined): string {
  const blocked = blockedLabel(track, viewer)
  if (blocked) return blocked
  return explicitBlocked(track, viewer) ? EXPLICIT_OFF_LABEL : UNAVAILABLE_LABEL
}

/**
 * Whether the server fetches music for this user when they play it: admins always, members
 * with `canAcquire`. These are the "requesters" of the presentation rules.
 */
export function canFetch(user: Viewer | null | undefined): boolean {
  return !!user && (user.role === 'admin' || user.canAcquire)
}

/**
 * The single rule every surface uses: a file on the server plays for everyone, and so does
 * one a provider keeps as part of the collection (`remote`); `on_demand` plays for a
 * requester, and nothing else plays; a song the viewer blocked, or one by an
 * artist they blocked (`isTrackBlocked`), or an explicit song for someone who has explicit
 * content off (`explicitBlocked`) never plays. A playable track is never gray,
 * wherever its file is.
 */
export function isPlayable(
  track: Pick<TrackSummary, 'availability'> & { explicit?: boolean | null } & Blockable,
  viewer: Viewer | null | undefined,
): boolean {
  return !isTrackBlocked(track, viewer) && playableIfUnblocked(track, viewer)
}

/**
 * Whether a queue entry for the track starts out `preparing`: the server has no file yet and
 * fetches one when it is played (`on_demand`, and `remote` for a provider's holding).
 */
export function startsPreparing(track: Pick<TrackSummary, 'availability'>): boolean {
  return track.availability === 'on_demand' || track.availability === 'remote'
}

/**
 * `isPlayable` apart from blocks: a blocked song this is true of still goes into a queue,
 * marked blocked, so it shows there grayed out and is skipped.
 */
export function playableIfUnblocked(
  track: Pick<TrackSummary, 'availability'> & { explicit?: boolean | null },
  viewer: Viewer | null | undefined,
): boolean {
  if (explicitBlocked(track, viewer)) return false
  return track.availability === 'server' || track.availability === 'remote' || (track.availability === 'on_demand' && canFetch(viewer))
}

/**
 * How an album card looks: dimmed when nothing on it would play for this viewer, or when one
 * of its credited artists is blocked. A `partial` album is otherwise never dimmed, since some
 * of it plays for anyone.
 */
export function albumPresentation(
  album: Pick<AlbumSummary, 'availability'> & { artists?: readonly { id: string }[] },
  viewer: Viewer | null | undefined,
): 'normal' | 'dimmed' {
  if (artistBlocked(album, viewer)) return 'dimmed'
  switch (album.availability) {
    case 'full':
    case 'partial':
      return 'normal'
    case 'on_demand':
      return canFetch(viewer) ? 'normal' : 'dimmed'
    case 'none':
      return 'dimmed'
  }
}

/**
 * The one line an album page shows about what is missing: "8 of 13 songs available" for a
 * viewer who cannot fetch the rest. Requesters get no line here (the
 * web app has its own for how much is on the server), and a fully available or
 * dimmed album needs no line.
 */
export function albumNote(
  album: Pick<AlbumSummary, 'availability' | 'trackCount' | 'ownedTrackCount'>,
  viewer: Viewer | null | undefined,
): string | null {
  if (album.availability !== 'partial' || canFetch(viewer)) return null
  return `${album.ownedTrackCount} of ${album.trackCount} songs available`
}

/** The heart's state and the words of the menu entry that mirrors it. */
export type LibrarySave = { saved: boolean; label: string }

/**
 * The one library control, for a track, album or artist: the heart and the "Save to library" /
 * "Remove from library" menu entry both show and flip `liked`. A collection item (the server's
 * own files) is in everyone's library whatever the heart says; the heart only ever shows the
 * viewer's own save. `saved` is what the viewer just did, ahead of the server's answer.
 */
export function librarySave(item: { liked: boolean }, saved?: boolean): LibrarySave {
  const value = saved ?? item.liked
  return { saved: value, label: value ? 'Remove from library' : 'Save to library' }
}

/** How many of an artist's releases there are, and how many play for a viewer who may not fetch music. */
export function artistReleaseCounts(artist: Pick<ArtistDetail, 'releaseCount' | 'ownedReleaseCount'>): { total: number; playing: number } {
  return { total: artist.releaseCount, playing: artist.ownedReleaseCount }
}

/**
 * Only someone who may not fetch music is told how much of a discography plays: `3 of
 * 12 releases available`. Null when everything plays for this viewer.
 */
export function artistAvailabilityNote(
  artist: Pick<ArtistDetail, 'releaseCount' | 'ownedReleaseCount'>, viewer: Viewer | null | undefined,
): string | null {
  const { total, playing } = artistReleaseCounts(artist)
  return canFetch(viewer) || playing >= total ? null : `${playing.toLocaleString()} of ${plural(total, 'release')} available`
}
