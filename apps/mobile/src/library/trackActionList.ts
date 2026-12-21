import { creditGroups, isArtistBlocked, isPlayable, isTrackBlocked, librarySave, trackBlockLabel, type PlaybackNotice, type Viewer } from '@squirmy/client-core';
import type { ShareExpiry, TrackSummary } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import type { TrackDownload } from '../downloads/model';
import type { Page } from './links';
import { similarSongsId } from './similarSongs';

/** One thing to do with a track: a command, a page to open, or a sheet to open. */
export type TrackAction = {
  id: TrackActionId;
  title: string;
  /** What a page action leads to, such as the album's title, for a menu that shows it under the title. */
  subtitle?: string;
  icon: string;
  destructive?: boolean;
  /** The bound command. Share takes how long its link works, chosen in its submenu (`withShareChoices`). */
  run?: (expiresIn?: ShareExpiry) => void;
  href?: Href;
  /** A page in the tab on screen when the action runs. */
  page?: { page: Extract<Page, 'album' | 'artist' | 'songs'>; id: string };
  sheet?: boolean;
  /** Shown as a submenu of these actions, as the stars of Rating. */
  children?: TrackAction[];
  /** Marked as the current choice of its submenu. */
  checked?: boolean;
  /** The stars a Rate action gives, 0 for none. */
  rating?: number;
  /** The artist targeted by Block / Unblock artist. */
  artistRef?: { id: string; name: string };
  /** iOS: how long the link Share makes works, chosen in its submenu (`withShareChoices`); elsewhere Share asks. */
  expiresIn?: ShareExpiry;
};

export type TrackActionId =
  | 'play' | 'resume' | 'next' | 'last' | 'like' | 'unlike' | 'download' | 'retryDownload' | 'removeDownload'
  | 'playlist' | 'similarSongs' | 'share' | 'want' | 'unwant' | 'album' | 'artist' | 'blockTrack' | 'unblockTrack' | 'blockArtist' | 'unblockArtist' | 'remove' | 'info' | 'rating' | 'rate'
  | 'credits' | 'continue';

export type TrackActionOptions = {
  /** The playlist the track is shown in, for "Remove from playlist". */
  playlist?: { id: string; itemId: string; onRemove?: (itemId: string) => void };
  /** The album whose page the track is shown on, which "Go to album" would only reopen. */
  album?: string;
  /** The artist whose page the track is shown on, which "Go to artist" would only reopen. */
  artist?: string;
  /**
   * The track plays now from another list than the one it is shown in: "Continue from here"
   * makes this list what plays after it. The row carries it out (`SongRowHandlers.continueFrom`).
   */
  continueHere?: boolean;
};

/** "Continue from here", on the row of the song playing from another list and in its menu. */
export const continueAction = { id: 'continue', title: 'Continue from here', icon: 'arrow.turn.down.right' } as const satisfies TrackAction;

/** What a track's menu depends on, read by the row that shows it. */
export type TrackActionState = {
  /** The heart: saved to the user's library, counting what the user just did here. */
  liked: boolean;
  /** The heart's change the server just refused (`useLikeFailure`): the library entry says so, and tries again. */
  likeFailure?: boolean;
  playable: boolean;
  offline: boolean;
  /** Whether the track is the current entry, and if so whether it plays. */
  current: 'playing' | 'paused' | null;
  download: TrackDownload | undefined;
  /** Downloaded on its own, not only as part of an album or playlist, so it can be removed here. */
  onItsOwn: boolean;
  /** The server has the wantlist on. */
  wantlist: boolean;
  /** On the wantlist already, so the menu offers to take it off. */
  wanted?: boolean;
  /** The wantlist change the server just refused (`useWantFailure`): the wantlist entry says so, and tries again. */
  wantFailure?: boolean;
  /** Who is signed in: radios and similar mixes need a seed the server can play for them. */
  viewer?: Viewer | null;
  /** The server lets members make public links: Share makes one, as on web. */
  sharing?: boolean;
  /** The user shows star ratings (`showRatings`): the menu offers 1 to 5 stars, as on web. */
  ratings?: boolean;
  /** Whether the account may start or retry offline downloads. */
  canDownload?: boolean;
  /** Whether blocking songs and artists is supported by this server. */
  blocks?: boolean;
  /** Whether Similar songs mixes for tracks are supported by this server. */
  similarSongs?: boolean;
  /** Whether adding songs to playlists is supported by this server. */
  playlists?: boolean;
};

/**
 * What the player's status line says when a song is queued from a menu or a swipe, where the
 * queue isn't on screen (the app has no toasts), in the web menu's words.
 */
export function queuedNotice(title: string, placement: 'next' | 'last'): PlaybackNotice {
  return { message: placement === 'next' ? 'Playing next' : 'Added to queue', detail: title };
}

/** A menu entry whose last try the server refused: it says so, and choosing it tries again. */
const failed = (what: string) => ({ title: `${what}. Try again`, icon: 'exclamationmark.circle' });

/** A key for an action in a list: a track has one "Go to" action per artist, and Rating one Rate per number of stars. */
export function trackActionKey(action: Pick<TrackAction, 'id' | 'page' | 'rating' | 'artistRef' | 'expiresIn'>): string {
  if (action.rating !== undefined) return `${action.id}:${action.rating}`;
  if (action.expiresIn !== undefined) return `${action.id}:${action.expiresIn}`;
  if (action.artistRef) return `${action.id}:${action.artistRef.id}`;
  return action.page ? `${action.id}:${action.page.id}` : action.id;
}

/** What a rating reads as in the menu and to VoiceOver. */
export const starsLabel = (stars: number) => (stars === 1 ? '1 star' : `${stars} stars`);

/** "Rating: 4 stars": a submenu of 5 to 1 stars with the song's own checked, and No rating once it has one, as on web. */
export function ratingAction(track: Pick<TrackSummary, 'rating'>): TrackAction {
  const current = track.rating ?? 0;
  return {
    id: 'rating', title: current ? `Rating: ${starsLabel(current)}` : 'Rating', icon: 'star',
    children: [
      ...[5, 4, 3, 2, 1].map((stars): TrackAction => ({
        id: 'rate', rating: stars, title: starsLabel(stars), icon: stars === current ? 'checkmark' : 'star', checked: stars === current,
      })),
      ...current ? [{ id: 'rate' as const, rating: 0, title: 'No rating', icon: 'star.slash' }] : [],
    ],
  };
}

/**
 * What can be done with `track`, in menu order. Gray tracks can only be saved to or removed
 * from the library, wanted (when the server has the wantlist on) and opened. The library entry
 * flips the heart (`librarySave`), so a track has one, collection songs too. Offline, what
 * needs the server is left out, and hearts wait for it. The result only describes the
 * actions; `useTrackActionRunner` carries one out when it is chosen.
 */
export function trackActions(track: TrackSummary, state: TrackActionState, { playlist, album, artist, continueHere = false }: TrackActionOptions = {}): TrackAction[] {
  const {
    liked, likeFailure, playable, offline, current, download, onItsOwn, wantlist, wanted, wantFailure, viewer,
    sharing = false, ratings = false, canDownload = true, blocks = true, similarSongs = true, playlists = true,
  } = state;
  const online = !offline;
  const available = online && isPlayable(track, viewer);
  const library = librarySave({ liked });
  const downloadAction: TrackAction | false = download?.state === 'failed' && onItsOwn
    ? (canDownload
      ? { id: 'retryDownload', title: 'Retry download', icon: 'arrow.clockwise' }
      : { id: 'removeDownload', title: 'Remove download', icon: 'trash', destructive: true })
    : download && onItsOwn
      ? { id: 'removeDownload', title: download.state === 'done' ? 'Remove download' : 'Cancel download',
        icon: download.state === 'done' ? 'trash' : 'xmark.circle', destructive: download.state === 'done' }
      // What plays for this user downloads: a song the server does not have yet is fetched first.
      : !download && available && canDownload && { id: 'download', title: 'Download', icon: 'arrow.down.circle' };
  const items: (TrackAction | false)[] = [
    continueHere && continueAction,
    // The current track can only be resumed; queueing it next would play it twice.
    playable && current === null && { id: 'play', title: 'Play now', icon: 'play.fill' },
    playable && current === 'paused' && { id: 'resume', title: 'Play', icon: 'play.fill' },
    playable && current === null && { id: 'next', title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' },
    playable && { id: 'last', title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward' },
    // A refused change was set back, so the entry that would make it again says it failed.
    library.saved
      ? { id: 'unlike', ...likeFailure === undefined ? { title: library.label, icon: 'heart.slash' } : failed('Couldn’t remove from library') }
      : { id: 'like', ...likeFailure === undefined ? { title: library.label, icon: 'heart' } : failed('Couldn’t save to library') },
    // Stars grade a song beside the heart; they never put it in the library.
    ratings && online && ratingAction(track),
    downloadAction,
    playlists && playable && online && { id: 'playlist', title: 'Add to playlist', icon: 'text.badge.plus', sheet: true,
      href: { pathname: '/add-to-playlist', params: { trackId: track.id, albumId: track.album?.id ?? '' } } },
    // Opening a mix needs a seed available on the server, even if this device cannot start playback.
    similarSongs && available && { id: 'similarSongs', title: 'Similar songs', icon: 'waveform',
      page: { page: 'songs', id: similarSongsId('track', track.id) } },
    sharing && online && { id: 'share', title: 'Share', icon: 'square.and.arrow.up' },
    // Only what does not play for this user: for someone who may fetch music nothing is wanted.
    // Added or removed alike, as on web. A blocked song is gray by choice: there is nothing to fetch.
    wantlist && !playable && track.availability !== 'server' && !isTrackBlocked(track, viewer) && online && (wanted
      ? { id: 'unwant', ...wantFailure === undefined ? { title: 'Remove from wantlist', icon: 'star.slash' } : failed('Couldn’t remove from wantlist') }
      : { id: 'want', ...wantFailure === undefined ? { title: 'Add to wantlist', icon: 'star' } : failed('Couldn’t add to wantlist') }),
    ...trackLinks(track, album, artist, 'menu'),
    online && blocks && { id: track.blocked ? 'unblockTrack' : 'blockTrack', title: trackBlockLabel(track), icon: 'nosign' },
    ...(online && blocks ? blockArtistActions(track, viewer, artist) : []),
    // Who wrote, produced and played on it, each opening their page.
    Boolean(track.credits?.length) && { id: 'credits', title: 'Credits', icon: 'person.2', sheet: true,
      href: { pathname: '/track-credits', params: { id: track.id, albumId: track.album?.id ?? '' } } },
    playlist !== undefined && online && { id: 'remove', title: 'Remove from playlist', icon: 'minus.circle', destructive: true },
    // What the device playing it says of its file and stream: only the current song has that.
    current !== null && { id: 'info', title: 'Track info', icon: 'info.circle', sheet: true, href: '/track-info' },
  ];
  return items.filter((item): item is TrackAction => Boolean(item));
}

/**
 * A song's credits, one entry each, grouped by role in `creditGroups`' order: who it names
 * ("Name · Instrument"), what they did, and the artist page it opens. The phone's Credits sheet
 * lists them as rows, the TV's song menu as a submenu.
 */
export function creditEntries(track: Pick<TrackSummary, 'credits'>): { key: string; name: string; role: string; artistId: string }[] {
  return creditGroups(track.credits).flatMap(group => group.credits.map(({ artist, name }) => ({
    key: `${group.role}:${artist.id}:${name}`, name, role: group.label, artistId: artist.id,
  })));
}

/**
 * The pages a track leads to: its album, unless that is the page it is shown on, then each
 * credited artist's but the one whose page it is shown on, as on an artist's page a featured
 * artist is often not the first. Each is named when there is more than one artist. Only what
 * exists: a track with no album has no "Go to album".
 */
export function trackLinks(track: TrackSummary, album?: string, here?: string, presentation: 'player' | 'menu' = 'player'): TrackAction[] {
  // The phone player's links use fixed titles and read the name only from the subtitle.
  const named = presentation === 'menu' && track.artists.length > 1;
  const links: TrackAction[] = [];
  if (track.album && track.album.id !== album) {
    links.push({ id: 'album', title: 'Go to album', subtitle: track.album.title, icon: 'square.stack', page: { page: 'album', id: track.album.id } });
  }
  for (const artist of track.artists) {
    if (artist.id === here) continue;
    links.push({
      id: 'artist', title: named ? `Go to ${artist.name}` : 'Go to artist', subtitle: named ? undefined : artist.name, icon: 'music.mic',
      page: { page: 'artist', id: artist.id },
    });
  }
  return links;
}

/** Block / Unblock artist entries for credited artists on a track (excluding `here`, whose page has its own controls). */
function blockArtistActions(track: TrackSummary, viewer: Viewer | null | undefined, here?: string): TrackAction[] {
  const candidates = track.artists.filter(artist => artist.id !== here);
  const many = candidates.length > 1;
  return candidates.map(artist => {
    const blocked = isArtistBlocked(artist.id, viewer);
    return {
      id: blocked ? 'unblockArtist' : 'blockArtist',
      title: blocked ? (many ? `Unblock ${artist.name}` : 'Unblock artist') : (many ? `Block ${artist.name}` : 'Block artist'),
      icon: 'nosign',
      artistRef: { id: artist.id, name: artist.name },
    };
  });
}
