import type { SleepTimerChoice } from '@squirmy/client-core';
import type { PlaylistSummary, SleepTimerRequest, TrackSummary } from '@squirmy/contracts';
import { creditEntries, trackActionKey, type TrackAction, type TrackActionId } from '../library/trackActionList';
import type { AlbumNavProps } from '../library/AlbumButtons';
import type { RowAction } from '../library/BrowseControls';
import { menuTitle, trackSymbols } from '../native/menuEntries';
import type { MenuAction } from '../../modules/tv-menu';
import { cleanA11yLabel } from './format';

/**
 * Words from TV menus beyond iOS's shared `menuTitle` vocabulary so every TV action title and
 * inline section heading uses Apple's Title Case while preserving artist, album and edition names.
 */
const tvTitleWords = new Set([
  'add', 'again', 'album', 'albums', 'all', 'artist', 'artists', 'audio', 'automatic', 'best',
  'block', 'checking', 'clear', 'credits', 'default', 'delete', 'device', 'devices', 'down',
  'download', 'edit', 'end', 'format', 'formats', 'go', 'here', 'history', 'hour', 'hours',
  'info', 'left', 'library', 'listen', 'listening', 'lossless', 'minute', 'minutes', 'mix',
  'move', 'next', 'no', 'now', 'off', 'open', 'past', 'pin', 'play', 'playback', 'playlist',
  'playlists', 'plays', 'queue', 'radio', 'rating', 'refresh', 'remove', 'right', 'runs',
  'save', 'similar', 'sleep', 'song', 'songs', 'spatial', 'speed', 'star', 'stars', 'start',
  'stereo', 'timer', 'together', 'top', 'track', 'turn', 'unblock', 'unpin', 'up', 'versions',
  'wantlist', 'yet',
]);

const tvSmallWords = new Set(['to', 'from', 'by', 'of', 'in', 'on', 'for', 'a', 'an', 'the', 'and', 'or', 'at', 'as']);

/**
 * Formats a TV menu title in Title Case using iOS's `menuTitle` plus TV menu vocabulary.
 * Sentences (like failure messages with `.`) and titles containing proper names ("Go to deadmau5")
 * are left intact, and repeated spaces are collapsed so empty placeholders never double-space.
 */
export function tvMenuTitle(title: string): string {
  const normalized = cleanA11yLabel([title]);
  if (!normalized) return '';
  const base = menuTitle(normalized);
  if (base.includes('.')) return base;
  const [first, ...rest] = base.split(' ');
  if (!first) return base;
  if (!rest.every(word => {
    const lower = word.toLowerCase();
    return tvTitleWords.has(lower) || tvSmallWords.has(lower) || /^\d+$/.test(word);
  })) {
    return base;
  }
  return [
    first,
    ...rest.map(word => {
      const lower = word.toLowerCase();
      if (tvSmallWords.has(lower)) return lower;
      if (tvTitleWords.has(lower)) return lower[0]!.toUpperCase() + lower.slice(1);
      return word;
    }),
  ].join(' ');
}

/**
 * Clean accessibility label for a library heart / save button without double spaces when the
 * target item's name is empty or still loading.
 */
export function libraryActionLabel(saved: boolean, name?: string | null): string {
  return saved
    ? cleanA11yLabel(['Remove', name, 'from library'])
    : cleanA11yLabel(['Save', name, 'to library']);
}

/**
 * The TV uses the shared actions with its own navigation and menus. tvOS has no downloads and no
 * share sheet, and clicking a song row, tile or cover already plays it (and Now Playing is already
 * playing), so redundant Play / Play Now entries are omitted too.
 */
const omittedOnTv = new Set<TrackActionId>(['download', 'retryDownload', 'removeDownload', 'share', 'play', 'resume']);

const failureSymbol = 'exclamationmark.circle';
const blockActionIds = new Set<TrackActionId>(['blockTrack', 'blockArtist', 'unblockTrack', 'unblockArtist']);
const destructiveActionIds = new Set<TrackActionId>(['blockTrack', 'blockArtist', 'remove']);

/** The shared actions the TV's song menu offers. The page the song is on is left out by `trackActions`. */
export function tvTrackActions(actions: readonly TrackAction[]): TrackAction[] {
  return actions.filter(action => !omittedOnTv.has(action.id));
}

export function trackMenuEntry(action: TrackAction): MenuAction {
  const subtitle = action.subtitle ? cleanA11yLabel([action.subtitle]) || undefined : undefined;
  const isRate = action.id === 'rate';
  const image = isRate
    ? undefined
    : action.icon === failureSymbol ? action.icon : trackSymbols[action.id] ?? action.icon;
  const destructive = action.destructive || action.id === 'blockTrack' || action.id === 'blockArtist' ? true : undefined;
  return {
    id: trackActionKey(action),
    title: tvMenuTitle(action.title),
    subtitle,
    image,
    destructive,
    checked: action.checked,
    children: action.children?.map(trackMenuEntry),
  };
}

/**
 * Builds a compact song context menu for TV lists and covers: Title Case, no redundant Play / Play
 * Now, destructive actions last, and 2+ block/unblock entries collapsed into one Block / Unblock
 * submenu so `Block Song` never clips off 1080p.
 */
export function tvTrackMenuEntries(
  actions: readonly TrackAction[],
  playlists: readonly PlaylistSummary[],
  track?: Pick<TrackSummary, 'credits'> | null,
): MenuAction[] {
  const filtered = tvTrackActions(actions);
  const regular: MenuAction[] = [];
  const blocks: { action: TrackAction; entry: MenuAction }[] = [];
  const otherDestructive: MenuAction[] = [];

  for (const action of filtered) {
    const entry = action.id === 'playlist'
      ? playlistSubmenu(playlists)
      : action.id === 'credits' && track
        ? creditsSubmenu(track)
        : trackMenuEntry(action);
    if (blockActionIds.has(action.id)) {
      blocks.push({ action, entry });
    } else if (action.destructive || destructiveActionIds.has(action.id)) {
      otherDestructive.push(entry);
    } else {
      regular.push(entry);
    }
  }

  let blockEntries: MenuAction[] = [];
  if (blocks.length >= 2) {
    const blocking = blocks.some(({ action }) => action.id === 'blockTrack' || action.id === 'blockArtist');
    blockEntries = [{
      id: 'section:block',
      title: blocking ? 'Block' : 'Unblock',
      image: blocking ? 'nosign' : 'checkmark.circle',
      destructive: blocking ? true : undefined,
      children: blocks.map(({ entry }) => entry),
    }];
  } else if (blocks.length === 1) {
    blockEntries = [blocks[0]!.entry];
  }

  const nonDestructiveBlocks = blockEntries.filter(entry => !entry.destructive);
  const destructiveBlocks = blockEntries.filter(entry => entry.destructive);
  return [...regular, ...nonDestructiveBlocks, ...otherDestructive, ...destructiveBlocks];
}

export type SleepTimerMenuState = {
  choices: readonly SleepTimerChoice[];
  chosen: string | null;
  label: string | null;
  on: boolean;
};

export type NowPlayingMenuInput = {
  /** Shared track actions for the currently playing song. */
  actions: readonly TrackAction[];
  /** Viewer's own playlists for the Add to Playlist submenu. */
  playlists: readonly PlaylistSummary[];
  /** Sleep timer state when the device can set a timer. */
  sleep?: SleepTimerMenuState | null;
  /** Whether Listen Together is available from Now Playing. */
  listenTogether?: boolean;
  /** Whether a Listen Together session is currently active. */
  listeningTogether?: boolean;
  /** Include Start Radio even when `similarSongs` is not among `actions`. */
  startRadio?: boolean;
  /** Include Track Info even when `info` is not among `actions`. */
  trackInfo?: boolean;
};

/**
 * Now Playing's `⋯` menu in three tight inline groups that fit comfortably on 1080p without
 * scrolling or clipping `Block Song`, and with no redundant `Play` / `Play Now` entry:
 *
 * - Group 1 (Library / Playlist): Save / Remove from Library, Add to Playlist, Start Radio, optional Rating
 * - Group 2 (Navigation / Info / Session): Go to Album, Go to Artist, Track Info, Listen Together, Sleep Timer
 * - Group 3 (Destructive): Block Song / Unblock Song
 */
export function nowPlayingMenu({
  actions,
  playlists,
  sleep,
  listenTogether = false,
  listeningTogether = false,
  startRadio = false,
  trackInfo = false,
}: NowPlayingMenuInput): MenuAction[] {
  const allowed = tvTrackActions(actions);
  const byId = (id: TrackActionId) => allowed.find(action => action.id === id);

  // Group 1: Library / Playlist
  const libraryGroup: MenuAction[] = [];
  const heart = byId('like') ?? byId('unlike');
  if (heart) libraryGroup.push(trackMenuEntry(heart));
  if (byId('playlist')) libraryGroup.push(playlistSubmenu(playlists));
  const similar = byId('similarSongs');
  if (similar) {
    libraryGroup.push({
      id: trackActionKey(similar),
      title: 'Start Radio',
      image: 'dot.radiowaves.left.and.right',
    });
  } else if (startRadio) {
    libraryGroup.push({
      id: 'startRadio',
      title: 'Start Radio',
      image: 'dot.radiowaves.left.and.right',
    });
  }
  const rating = byId('rating');
  if (rating) libraryGroup.push(trackMenuEntry(rating));

  // Group 2: Navigation / Info / Session
  const navigationGroup: MenuAction[] = [];
  const album = byId('album');
  if (album) navigationGroup.push(trackMenuEntry(album));
  const artists = allowed.filter(action => action.id === 'artist');
  if (artists.length === 1 || artists.length === 2) {
    for (const artist of artists) navigationGroup.push(trackMenuEntry(artist));
  } else if (artists.length > 2) {
    navigationGroup.push({
      id: 'artists',
      title: 'Go to Artist',
      image: 'music.mic',
      children: artists.map(trackMenuEntry),
    });
  }
  const info = byId('info');
  if (info) {
    navigationGroup.push({ id: trackActionKey(info), title: 'Track Info', image: 'info.circle' });
  } else if (trackInfo) {
    navigationGroup.push({ id: 'info', title: 'Track Info', image: 'info.circle' });
  }
  if (listenTogether) {
    navigationGroup.push({
      id: 'listenTogether',
      title: listeningTogether ? 'Listening Together' : 'Listen Together',
      image: 'person.2.fill',
    });
  }
  if (sleep) navigationGroup.push(sleepTimerSubmenu(sleep));

  // Group 3: Destructive
  const destructiveGroup: MenuAction[] = [];
  const blockSong = byId('blockTrack') ?? byId('unblockTrack');
  if (blockSong) destructiveGroup.push(trackMenuEntry(blockSong));

  const groups: MenuAction[] = [];
  if (libraryGroup.length) groups.push({ id: 'group:library', title: '', inline: true, children: libraryGroup });
  if (navigationGroup.length) groups.push({ id: 'group:navigation', title: '', inline: true, children: navigationGroup });
  if (destructiveGroup.length) groups.push({ id: 'group:destructive', title: '', inline: true, children: destructiveGroup });
  return groups;
}

const creditPrefix = 'credit:';

/**
 * Credits, as a submenu: who wrote, produced and played on the song, each with what they did,
 * as the phone's Credits sheet lists them. Choosing one opens their artist page.
 */
export function creditsSubmenu(track: Pick<TrackSummary, 'credits'>): MenuAction {
  return {
    id: 'credits',
    title: 'Credits',
    image: 'person.2',
    children: creditEntries(track).map((credit, index) => ({
      id: `${creditPrefix}${index}`,
      title: cleanA11yLabel([credit.name]),
      subtitle: cleanA11yLabel([credit.role]),
      image: 'music.mic',
    })),
  };
}

/** The artist a Credits entry opens. */
export function chosenCredit(id: string, track: Pick<TrackSummary, 'credits'>): string | undefined {
  return id.startsWith(creditPrefix) ? creditEntries(track)[Number(id.slice(creditPrefix.length))]?.artistId : undefined;
}

const playlistPrefix = 'playlist:';

/** The Add to Playlist submenu: one entry per playlist the viewer owns. */
export function playlistSubmenu(playlists: readonly PlaylistSummary[]): MenuAction {
  return {
    id: 'playlist',
    title: 'Add to Playlist',
    image: 'text.badge.plus',
    children: playlists.length
      ? playlists.map(playlist => ({ id: `${playlistPrefix}${playlist.id}`, title: playlist.name, image: 'music.note.list' }))
      : [{ id: 'none', title: 'No Playlists Yet', disabled: true }],
  };
}

/** The playlist an Add to Playlist entry stands for. */
export function chosenPlaylist(id: string, playlists: readonly PlaylistSummary[]): PlaylistSummary | undefined {
  return id.startsWith(playlistPrefix) ? playlists.find(playlist => playlist.id === id.slice(playlistPrefix.length)) : undefined;
}

/** Turns the phone's menu rows into menu entries; the row whose `onPress` is `addToPlaylist` becomes the playlists submenu. */
export function rowMenu(rows: readonly RowAction[], playlists: readonly PlaylistSummary[], addToPlaylist?: () => void): MenuAction[] {
  return rows.map((row, index) => row.onPress === addToPlaylist ? playlistSubmenu(playlists)
    : {
      id: String(index),
      title: tvMenuTitle(row.title),
      image: row.icon,
      destructive: row.destructive || row.title.startsWith('Block ') ? true : row.destructive,
    });
}

type Choices = NonNullable<AlbumNavProps['choices']>;

/**
 * A menu of choices, such as an album's Audio Versions: each group in place under its heading, the
 * current choice checked. `chosenOption` finds what an entry stands for.
 */
export function choicesMenu(choices: Choices): MenuAction[] {
  return choices.map((group, index) => ({
    id: `choices-${index}`,
    title: group.heading ? tvMenuTitle(group.heading) : '',
    inline: true,
    children: group.options.map(option => ({
      id: `choice:${option.id}`,
      title: tvMenuTitle(option.title),
      subtitle: option.subtitle ? cleanA11yLabel([option.subtitle]) : option.subtitle,
      checked: option.checked,
    })),
  }));
}

export function chosenOption(id: string, choices: Choices) {
  return choices.flatMap(group => group.options).find(option => `choice:${option.id}` === id);
}

const sleepPrefix = 'sleep:';
const sleepOff = `${sleepPrefix}off`;

/**
 * The Sleep Timer submenu of Now Playing's menu: the lengths and the ends to stop at, checked
 * while set, and Turn Off Timer while one is.
 */
export function sleepTimerSubmenu(sleep: SleepTimerMenuState): MenuAction {
  const remaining = sleep.label ? cleanA11yLabel([sleep.label]) : '';
  return {
    // A submenu has no subtitle on tvOS: the time left goes in its title, as on the phone.
    id: 'sleep',
    title: remaining ? `Sleep Timer, ${remaining}` : 'Sleep Timer',
    image: 'moon.zzz',
    children: [
      {
        id: 'sleep-choices',
        title: '',
        inline: true,
        children: sleep.choices.map(choice => ({
          id: `${sleepPrefix}${choice.id}`,
          title: tvMenuTitle(choice.label),
          checked: choice.id === sleep.chosen,
        })),
      },
      ...(sleep.on ? [{ id: sleepOff, title: 'Turn Off Timer', image: 'moon.zzz' }] : []),
    ],
  };
}

/** What a Sleep Timer entry asks for: a timer, null to turn it off, or undefined for any other entry. */
export function chosenSleepTimer(id: string, choices: readonly SleepTimerChoice[]): SleepTimerRequest | null | undefined {
  if (id === sleepOff) return null;
  if (!id.startsWith(sleepPrefix)) return undefined;
  return choices.find(choice => choice.id === id.slice(sleepPrefix.length))?.request;
}
