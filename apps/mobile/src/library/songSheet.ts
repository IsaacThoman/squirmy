import { splitQuick } from '../material/splitQuick';
import type { TrackAction, TrackActionId } from './trackActionList';

/**
 * The quick row's names for a song's actions (`QuickActions`), shorter than the list's where
 * the list's would not fit a quarter of the row: Play now is Play.
 */
export const songQuickTitles: Partial<Record<TrackActionId, string>> = {
  play: 'Play', resume: 'Play', next: 'Play next', last: 'Add to queue', playlist: 'Add to playlist',
  share: 'Share', similarSongs: 'Similar songs', download: 'Download',
};

/** How many buttons the quick row holds: the same count on every song's sheet. */
export const songQuickCount = 4;

/**
 * The quick row's candidates, in order; the first four the song has fill it. A song that is not
 * playing gets Play, Play next, Add to queue and Add to playlist. The song playing has no Play
 * next (it would play twice) and Play only while paused outside Now Playing, so its row is
 * Add to queue, Add to playlist, Share and Similar songs: the same group, four buttons, with
 * what that song can do.
 */
const quickOrder: readonly TrackActionId[] = ['play', 'resume', 'next', 'last', 'playlist', 'share', 'similarSongs', 'download'];

/**
 * The list under the row, in three groups at most so the sheet fits a phone without scrolling:
 * what the song is and where it leads (Track info first, then its album, artist and credits),
 * keeping and finding more (library, rating, download, playlists, wantlist, similar songs,
 * share), then blocking or removing it. "Continue from here" leads, as it changes what plays.
 */
const listGroups: readonly (readonly TrackActionId[])[] = [
  ['continue', 'play', 'resume', 'next', 'last', 'info', 'album', 'artist', 'credits'],
  ['like', 'unlike', 'rating', 'download', 'retryDownload', 'removeDownload', 'playlist', 'want', 'unwant', 'similarSongs', 'share'],
  ['blockTrack', 'unblockTrack', 'blockArtist', 'unblockArtist', 'remove'],
];

/**
 * One row of the list: an action, or one row standing for several of a kind (a song by two
 * artists has one Go to artist and one Block artist) that opens in place to show each.
 */
export type SongSheetRow =
  | { kind: 'action'; action: TrackAction }
  | { kind: 'submenu'; key: string; title: string; subtitle: string; icon: string; children: TrackAction[] };

/**
 * A song's actions laid out as its Android sheet draws them: the quick row and the grouped
 * list. Every song's sheet, from a list, the playing row or Now Playing, has the same row of
 * four (fewer only when the song can do fewer things, as offline). `nowPlaying` leaves out
 * Play, which is the player's own button there.
 */
export function songSheet(actions: readonly TrackAction[], { nowPlaying = false }: { nowPlaying?: boolean } = {}): {
  quick: TrackAction[]; groups: SongSheetRow[][];
} {
  const shown = nowPlaying ? actions.filter(action => action.id !== 'resume' && action.id !== 'play') : actions;
  const candidates = quickOrder.flatMap(id => shown.filter(action => action.id === id)).slice(0, songQuickCount);
  const { quick, rest } = splitQuick(shown.map(action => ({ action, quick: candidates.includes(action) })));
  const listed = rest.map(entry => entry.action);
  const groups = listGroups
    .map(ids => collapse(ids.flatMap(id => listed.filter(action => action.id === id))))
    .filter(group => group.length > 0);
  // In the row's own order, which is not the list's: Add to playlist before Share.
  return { quick: quick.length ? candidates : [], groups };
}

/** Several Go to artist (or Block artist) entries become one row with a submenu; one stays as it is. */
function collapse(actions: readonly TrackAction[]): SongSheetRow[] {
  const rows: SongSheetRow[] = [];
  const artists = actions.filter(action => action.id === 'artist');
  const blocks = actions.filter(action => action.id === 'blockArtist' || action.id === 'unblockArtist');
  for (const action of actions) {
    if (artists.length > 1 && action.id === 'artist') {
      if (action === artists[0]) rows.push(submenu('artist', 'Go to artist', artists, child => child.subtitle ?? child.title));
      continue;
    }
    if (blocks.length > 1 && blocks.includes(action)) {
      if (action === blocks[0]) {
        const title = blocks.every(block => block.id === 'unblockArtist') ? 'Unblock artist' : 'Block artist';
        rows.push(submenu('blockArtist', title, blocks, child => child.artistRef?.name ?? child.title));
      }
      continue;
    }
    rows.push({ kind: 'action', action });
  }
  return rows;
}

function submenu(key: string, title: string, children: TrackAction[], name: (child: TrackAction) => string): SongSheetRow {
  return { kind: 'submenu', key, title, subtitle: children.map(name).join(', '), icon: children[0]!.icon, children };
}
