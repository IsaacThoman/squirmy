import type { TrackAction, TrackActionId } from '../library/trackActionList';

/**
 * The song menu as Now Playing opens it on Android, for the song already playing: what to know
 * about it and where it leads come first (Track info, Go to album, Go to artist), as iOS's
 * player menu leads with them, then keeping it (library, rating, playlist, download), queueing
 * it again, sharing it, and blocking last. Playing it is the player's own button, so Play (and
 * Continue from here) are left out. Groups are drawn with dividers between them.
 */
const groups: readonly (readonly TrackActionId[])[] = [
  ['info', 'album', 'artist'],
  ['like', 'unlike', 'rating', 'playlist', 'download', 'retryDownload', 'removeDownload', 'want', 'unwant'],
  ['next', 'last', 'similarSongs', 'share'],
  ['credits', 'blockTrack', 'unblockTrack', 'blockArtist', 'unblockArtist', 'remove'],
];

export function nowPlayingMenu(actions: readonly TrackAction[]): TrackAction[][] {
  return groups
    .map(ids => ids.flatMap(id => actions.filter(action => action.id === id)))
    .filter(group => group.length > 0);
}
