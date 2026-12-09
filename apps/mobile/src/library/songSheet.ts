import type { TrackAction, TrackActionId } from './trackActionList';

/** A Now Playing sheet belongs to the specific queue entry that opened it, including repeats. */
export function leftSheetEntry(opened: string | undefined, current: string | undefined): boolean {
  return opened !== undefined && opened !== current;
}

/** One button of the quick row: an action the song can do here. */
export type SongQuickSlot = { id: TrackActionId; title: string; icon: string; action: TrackAction };

/**
 * The quick row: Play, Play next, Add to queue and Add to playlist, the same four in the same
 * order on every song's sheet, so the hand learns where each is. A button the song can't use
 * there gives its place to the next that it can rather than showing disabled: the song playing
 * can't be played (it is) nor played next, so its row is Add to queue, Add to playlist, Share and
 * Similar songs; offline it is Play, Play next and Add to queue alone. Play is Play whether the
 * song starts or resumes.
 */
const quickOrder: readonly (readonly TrackActionId[])[] = [['play', 'resume'], ['next'], ['last'], ['playlist'], ['share'], ['similarSongs']];
const quickSize = 4;

/**
 * Now Playing's row, for the song playing: Play and Play next can't apply to it (the player's
 * own button plays it), and queueing it again is rarely meant, so the row holds what you do with
 * the song you're hearing (keep it, find more like it, send it, see what plays) and only what it
 * can do now: a slot it can't use is left out rather than drawn disabled.
 */
const nowPlayingSlots: readonly TrackActionId[] = ['playlist', 'similarSongs', 'share', 'info'];

/**
 * The list under the row, in three groups at most so the sheet fits a phone without scrolling:
 * playing it and what it is and where it leads (Track info, then its album, artist and credits),
 * keeping and finding more (library, rating, download, playlists, wantlist, similar songs,
 * share), then blocking or removing it. "Continue from here" leads, as it changes what plays.
 * What the quick row holds is not listed again.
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
  | { kind: 'submenu'; key: string; title: string; subtitle: string; icon: string; children: TrackAction[]; destructive?: boolean };

/**
 * A song's actions laid out as its Android sheet draws them: the quick row (`quickOrder`) and the
 * grouped list. The row goes only when the song can do none of its actions, as a song that isn't
 * available. `nowPlaying` is the playing song's sheet in Now Playing, with a row of its own
 * (`nowPlayingSlots`) and without Play.
 */
export function songSheet(actions: readonly TrackAction[], { nowPlaying = false }: { nowPlaying?: boolean } = {}): {
  quick: SongQuickSlot[]; groups: SongSheetRow[][];
} {
  const shown = (nowPlaying ? actions.filter(action => action.id !== 'resume' && action.id !== 'play') : actions).map(asDrawn);
  if (nowPlaying) return playingSheet(shown);
  const quick = quickOrder
    .flatMap(ids => shown.filter(action => ids.includes(action.id)).slice(0, 1))
    .slice(0, quickSize)
    .map((action): SongQuickSlot => ({ id: action.id, title: action.title, icon: action.icon, action }));
  const inRow = new Set(quick.map(slot => slot.action));
  const listed = shown.filter(action => !inRow.has(action));
  const groups = listGroups
    .map(ids => collapse(ids.flatMap(id => listed.filter(action => action.id === id))))
    .filter(group => group.length > 0);
  return { quick, groups };
}

/** Now Playing's sheet (`nowPlayingSlots`): a row of two or more, or none and everything in the list. */
function playingSheet(shown: readonly TrackAction[]): { quick: SongQuickSlot[]; groups: SongSheetRow[][] } {
  const inRow = nowPlayingSlots.flatMap(id => shown.filter(action => action.id === id).slice(0, 1));
  const quick = inRow.length >= 2 ? inRow.map((action): SongQuickSlot => ({ id: action.id, title: action.title, icon: action.icon, action })) : [];
  const listed = shown.filter(action => !quick.some(slot => slot.action === action));
  const groups = listGroups
    .map(ids => collapse(ids.flatMap(id => listed.filter(action => action.id === id))))
    .filter(group => group.length > 0);
  return { quick, groups };
}

/** What blocks the song or its artist: drawn as destructive (in `error`), as removing it from a playlist is. */
const destructiveIds: ReadonlySet<TrackActionId> = new Set(['blockTrack', 'blockArtist', 'remove']);

/**
 * An action as the sheet names and draws it. Play is Play whether the song starts or resumes
 * (the shared list says Play now for one, which the sheet read as a second action), and what
 * blocks the song or its artist is destructive.
 */
function asDrawn(action: TrackAction): TrackAction {
  if (action.id === 'play' || action.id === 'resume') return { ...action, title: 'Play' };
  if (destructiveIds.has(action.id) && !action.destructive) return { ...action, destructive: true };
  return action;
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
  const destructive = children.every(child => child.destructive);
  return { kind: 'submenu', key, title, subtitle: children.map(name).join(', '), icon: children[0]!.icon, children, ...destructive ? { destructive } : null };
}

/** How much of the next row shows, fading, under the last whole one at the half-height detent. */
export const detentPeek = 24;

/**
 * Where a song sheet's half-height detent rests: the sheet's height there, from its top to the
 * screen's foot (`partialHeight`), and the fade over its foot (`bottomFade`). Material rests a
 * sheet at half the screen, which cut a row in half and sat the gesture bar on its second line;
 * this rests it at the first row's end at or past half the screen, that row ending above the
 * gesture bar and the room under it (the next row's start) fading into the sheet, so the sheet
 * reads as going on. `rowEnds` are where the list's rows end, measured from the list's top;
 * `above` is everything over the list (the drag handle, the song and the quick row). None when
 * no row ends past half the screen: the sheet then opens whole.
 */
export function halfDetent({ screen, above, rowEnds, bottomInset }: {
  screen: number; above: number; rowEnds: readonly number[]; bottomInset: number;
}): { partialHeight: number; bottomFade: number; lastRowEnd: number } | null {
  const bottomFade = bottomInset + detentPeek;
  const end = [...rowEnds].sort((a, b) => a - b).find(rowEnd => above + rowEnd + bottomFade >= screen / 2);
  return end === undefined ? null : { partialHeight: above + end + bottomFade, bottomFade, lastRowEnd: end };
}
