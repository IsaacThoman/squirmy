import type { SleepTimerChoice } from '@squirmy/client-core';
import type { PlaylistSummary, SleepTimerRequest, TrackSummary } from '@squirmy/contracts';
import { creditEntries, trackActionKey, type TrackAction } from '../library/trackActionList';
import { collectionActions, type CollectionMenuContext, type CollectionRunners } from '../library/collectionMenu';
import type { Collection } from '../library/collections';
import type { AlbumNavProps } from '../library/AlbumButtons';
import type { RowAction } from '../library/BrowseControls';
import type { MenuAction } from '../../modules/tv-menu';

/**
 * The TV uses the shared actions with its own navigation and menus. tvOS has no downloads and no
 * share sheet, so those entries are the phone's alone.
 */
const phoneOnly = new Set<TrackAction['id']>(['download', 'retryDownload', 'removeDownload', 'share']);

/** The shared actions the TV's song menu offers. The page the song is on is left out by `trackActions`. */
export function tvTrackActions(actions: readonly TrackAction[]): TrackAction[] {
  return actions.filter(action => !phoneOnly.has(action.id));
}

export function trackMenuEntry(action: TrackAction): MenuAction {
  // UIKit draws the checkmark for the selected rating.
  const image = action.id === 'rate' && action.checked ? 'star.fill' : action.icon;
  return {
    id: trackActionKey(action), title: action.title, subtitle: action.subtitle, image, destructive: action.destructive,
    checked: action.checked, children: action.children?.map(trackMenuEntry),
  };
}

type SongMenu = { actions: MenuAction[]; onAction: (id: string) => void };

/** UIKit keeps the open menu's actions even if Now Playing moves to another song.
 * Scope each selectable item, including submenu choices, to the song that offered it. */
export function nowPlayingMenu(trackId: string | undefined, menu: SongMenu): SongMenu {
  const prefix = `song:${trackId}:`;
  const scope = (action: MenuAction): MenuAction => action.children
    ? { ...action, children: action.children.map(scope) }
    : { ...action, id: prefix + action.id };
  return {
    actions: menu.actions.map(scope),
    onAction: id => {
      if (trackId && id.startsWith(prefix)) menu.onAction(id.slice(prefix.length));
    },
  };
}

const creditPrefix = 'credit:';

/**
 * Credits, as a submenu: who wrote, produced and played on the song, each with what they did,
 * as the phone's Credits sheet lists them. Choosing one opens their artist page.
 */
export function creditsSubmenu(track: Pick<TrackSummary, 'credits'>): MenuAction {
  return {
    id: 'credits', title: 'Credits', image: 'person.2',
    children: creditEntries(track).map((credit, index) => ({ id: `${creditPrefix}${index}`, title: credit.name, subtitle: credit.role, image: 'music.mic' })),
  };
}

/** The artist a Credits entry opens. */
export function chosenCredit(id: string, track: Pick<TrackSummary, 'credits'>): string | undefined {
  return id.startsWith(creditPrefix) ? creditEntries(track)[Number(id.slice(creditPrefix.length))]?.artistId : undefined;
}

const playlistPrefix = 'playlist:';

/** The Add to playlist submenu: one entry per playlist the viewer owns. */
export function playlistSubmenu(playlists: readonly PlaylistSummary[]): MenuAction {
  return {
    id: 'playlist', title: 'Add to playlist', image: 'text.badge.plus',
    children: playlists.length
      ? playlists.map(playlist => ({ id: `${playlistPrefix}${playlist.id}`, title: playlist.name, image: 'music.note.list' }))
      : [{ id: 'none', title: 'No playlists yet', disabled: true }],
  };
}

/** The playlist an Add to playlist entry stands for. */
export function chosenPlaylist(id: string, playlists: readonly PlaylistSummary[]): PlaylistSummary | undefined {
  return id.startsWith(playlistPrefix) ? playlists.find(playlist => playlist.id === id.slice(playlistPrefix.length)) : undefined;
}

/** Turns the phone's menu rows into menu entries; the row whose `onPress` is `addToPlaylist` becomes the playlists submenu. */
export function rowMenu(rows: readonly RowAction[], playlists: readonly PlaylistSummary[], addToPlaylist?: () => void): MenuAction[] {
  return rows.map((row, index) => row.onPress === addToPlaylist ? playlistSubmenu(playlists)
    : { id: String(index), title: row.title, image: row.icon, destructive: row.destructive });
}

/** Only albums get the playlist picker. A mix's Save as playlist uses the same symbol. */
export function tileMenu(item: Collection, context: CollectionMenuContext, run: CollectionRunners,
  playlists: readonly PlaylistSummary[], addAlbum: (playlist: PlaylistSummary) => void) {
  const rows = collectionActions(item, context, run);
  const addRow = item.kind === 'album' ? rows.find(row => row.icon === 'text.badge.plus') : undefined;
  return {
    actions: rowMenu(rows, playlists, addRow?.onPress),
    onAction: (id: string) => {
      const playlist = addRow && chosenPlaylist(id, playlists);
      if (playlist) return addAlbum(playlist);
      rows[Number(id)]?.onPress();
    },
  };
}

type Choices = NonNullable<AlbumNavProps['choices']>;

/**
 * A menu of choices, such as an album's Versions: each group in place under its heading, the
 * current choice checked. `chosenOption` finds what an entry stands for.
 */
export function choicesMenu(choices: Choices): MenuAction[] {
  return choices.map((group, index) => ({
    id: `choices-${index}`, title: group.heading ?? '', inline: true,
    children: group.options.map(option => ({ id: `choice:${option.id}`, title: option.title, subtitle: option.subtitle, checked: option.checked })),
  }));
}

export function chosenOption(id: string, choices: Choices) {
  return choices.flatMap(group => group.options).find(option => `choice:${option.id}` === id);
}

const sleepPrefix = 'sleep:';
const sleepOff = `${sleepPrefix}off`;

/**
 * The Sleep timer submenu of Now Playing's menu: the lengths and the ends to stop at, checked
 * while set, and Turn off timer while one is.
 */
export function sleepTimerSubmenu(sleep: { choices: readonly SleepTimerChoice[]; chosen: string | null; label: string | null; on: boolean }): MenuAction {
  return {
    // A submenu has no subtitle on tvOS: the time left goes in its title, as on the phone.
    id: 'sleep', title: sleep.label ? `Sleep timer, ${sleep.label}` : 'Sleep timer', image: 'moon.zzz',
    children: [
      { id: 'sleep-choices', title: '', inline: true, children: sleep.choices.map(choice => ({ id: `${sleepPrefix}${choice.id}`, title: choice.label, checked: choice.id === sleep.chosen })) },
      ...(sleep.on ? [{ id: sleepOff, title: 'Turn off timer', image: 'moon.zzz' }] : []),
    ],
  };
}

/** What a Sleep timer entry asks for: a timer, null to turn it off, or undefined for any other entry. */
export function chosenSleepTimer(id: string, choices: readonly SleepTimerChoice[]): SleepTimerRequest | null | undefined {
  if (id === sleepOff) return null;
  if (!id.startsWith(sleepPrefix)) return undefined;
  return choices.find(choice => choice.id === id.slice(sleepPrefix.length))?.request;
}
