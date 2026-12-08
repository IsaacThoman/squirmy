import type { TrackAction, TrackActionId } from './trackActionList';

/**
 * One of the quick row's four slots: the action it runs, or none when the song can't do it here
 * (the song playing can't be played next; offline, nothing can be shared), when the slot shows
 * disabled rather than giving its place to another action.
 */
export type SongQuickSlot = { id: TrackActionId; title: string; icon: string; action?: TrackAction };

/**
 * The quick row, the same four slots in the same order on every song's sheet, from a list, the
 * playing row or Now Playing: Play next, Add to queue, Add to playlist and Share, so the hand
 * learns where each is. Play is the row's own tap (and the player's button for the song playing),
 * so it leads the list instead. Where the server has public links off, Similar songs takes
 * Share's slot, on every sheet alike.
 */
const quickSlots: readonly { ids: readonly TrackActionId[]; title: string; icon: string }[] = [
  { ids: ['next'], title: 'Play next', icon: 'text.line.first.and.arrowtriangle.forward' },
  { ids: ['last'], title: 'Add to queue', icon: 'text.line.last.and.arrowtriangle.forward' },
  { ids: ['playlist'], title: 'Add to playlist', icon: 'text.badge.plus' },
  { ids: ['share', 'similarSongs'], title: 'Share', icon: 'square.and.arrow.up' },
];

/**
 * Now Playing's row, for the song playing: Play and Play next can't apply to it (the player's
 * own button plays it), and queueing it again is rarely meant, so the row holds what you do with
 * the song you're hearing (keep it, find more like it, send it, see what plays) and only what it
 * can do now: a slot it can't use is left out rather than drawn disabled.
 */
const nowPlayingSlots: readonly TrackActionId[] = ['playlist', 'similarSongs', 'share', 'info'];

/**
 * The list under the row, in three groups at most so the sheet fits a phone without scrolling:
 * playing it and what it is and where it leads (Play first, Track info, then its album, artist and credits),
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
  | { kind: 'submenu'; key: string; title: string; subtitle: string; icon: string; children: TrackAction[]; destructive?: boolean };

/**
 * A song's actions laid out as its Android sheet draws them: the quick row and the grouped
 * list. Every song's sheet has the same four slots (`quickSlots`); the row goes only when the
 * song can do none of them, as a song that isn't available. `nowPlaying` is the playing song's
 * sheet in Now Playing, with a row of its own (`nowPlayingSlots`) and without Play.
 */
export function songSheet(actions: readonly TrackAction[], { nowPlaying = false }: { nowPlaying?: boolean } = {}): {
  quick: SongQuickSlot[]; groups: SongSheetRow[][];
} {
  const shown = (nowPlaying ? actions.filter(action => action.id !== 'resume' && action.id !== 'play') : actions).map(asDrawn);
  if (nowPlaying) return playingSheet(shown);
  const quick = quickSlots.map((slot): SongQuickSlot => {
    const action = slot.ids.flatMap(id => shown.filter(entry => entry.id === id))[0];
    return action ? { id: action.id, title: action.title, icon: action.icon, action } : { id: slot.ids[0]!, title: slot.title, icon: slot.icon };
  });
  const inRow = new Set(quick.flatMap(slot => slot.action ? [slot.action] : []));
  const listed = shown.filter(action => !inRow.has(action));
  const groups = listGroups
    .map(ids => collapse(ids.flatMap(id => listed.filter(action => action.id === id))))
    .filter(group => group.length > 0);
  return { quick: inRow.size > 0 ? quick : [], groups };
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
  if (action.id === 'play') return { ...action, title: 'Play' };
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
