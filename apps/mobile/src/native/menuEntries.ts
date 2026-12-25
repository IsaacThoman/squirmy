import { shareExpiryChoices, sheetChoice } from '../library/shareChoices';
import { trackActionKey, type TrackAction, type TrackActionId } from '../library/trackActionList';

/**
 * One entry of an `ActionMenu` (and of the native lists' menus): a button, a submenu of
 * `children`, or with `inline` a section of the menu, its entries set apart by dividers under an
 * optional `title`, and with `row` too a row of up to three across the menu's top (UIKit's medium
 * elements). `icon` is an SF Symbol name; `checked` marks the current choice of a submenu.
 */
export type MenuEntry = {
  id: string;
  title: string;
  /** A quieter line under the title, such as a setting's value ("1×"). */
  subtitle?: string;
  /** What VoiceOver reads instead of the title and subtitle. */
  label?: string;
  icon?: string;
  destructive?: boolean;
  checked?: boolean;
  children?: readonly MenuEntry[];
  inline?: boolean;
  row?: boolean;
  /** With `row`: the row's symbols alone, up to four across (UIKit's small elements), each read by its title. */
  compact?: boolean;
};

/** The entries as the native menu reads them. Only what it draws, so equal menus give equal strings. */
export function menuEntriesJson(entries: readonly MenuEntry[]): string {
  return JSON.stringify(entries.map(plain));
}

function plain({ id, title, subtitle, label, icon, destructive, checked, children, inline, row, compact }: MenuEntry): MenuEntry {
  return {
    id, title,
    ...subtitle ? { subtitle } : {},
    ...label ? { label } : {},
    ...icon ? { icon } : {},
    ...destructive ? { destructive } : {},
    ...checked ? { checked } : {},
    ...inline ? { inline } : {},
    ...row ? { row } : {},
    ...compact ? { compact } : {},
    ...children ? { children: children.map(plain) } : {},
  };
}

/** The entry of `id` among `items` and their submenus, as `entryId` names them. */
export function findEntry<T extends { children?: readonly T[] }>(items: readonly T[], id: string, entryId: (item: T) => string): T | undefined {
  for (const item of items) {
    if (entryId(item) === id) return item;
    const inner = item.children && findEntry(item.children, id, entryId);
    if (inner) return inner;
  }
  return undefined;
}

/**
 * The sections of an iOS menu, in the order every menu keeps (`docs/ios-design.md`, Menus): what
 * plays, what keeps it (library, playlists, downloads, pins), sharing, where it leads, what edits
 * it, and last whatever removes or blocks, in red. A menu never reorders them: it opens with
 * `menuOrder(.fixed)` wherever it is on the screen.
 */
export const menuGroups = ['play', 'library', 'share', 'goTo', 'edit', 'destructive'] as const;
export type MenuGroup = (typeof menuGroups)[number];

/**
 * `entries` cut into `menuGroups` sections (inline entries, so dividers set them apart), each
 * section keeping the order its entries came in. A destructive entry always goes to the last.
 * A menu of one section stays flat. What plays, two or three entries with a symbol each, is a row
 * across the top, as in Apple Music, so a song's menu fits without scrolling.
 */
export function menuSections<T extends MenuEntry>(entries: readonly T[], groupOf: (entry: T) => MenuGroup): MenuEntry[] {
  const groups = new Map<MenuGroup, T[]>();
  for (const entry of entries) {
    const group = entry.destructive ? 'destructive' : groupOf(entry);
    groups.set(group, [...groups.get(group) ?? [], entry]);
  }
  const sections = menuGroups.flatMap(group => {
    const items = groups.get(group);
    return items?.length ? [{ group, items }] : [];
  });
  if (sections.length <= 1) return [...entries];
  return sections.map(({ group, items }) => ({
    id: `section:${group}`, title: '', inline: true, children: items,
    ...group === 'play' && items.length >= 2 && items.length <= 3 && items.every(item => item.icon && !item.children) ? { row: true } : {},
  }));
}

export const trackGroups: Record<TrackActionId, MenuGroup> = {
  continue: 'play', play: 'play', resume: 'play', next: 'play', last: 'play',
  like: 'library', unlike: 'library', rating: 'library', rate: 'library', download: 'library', retryDownload: 'library',
  removeDownload: 'library', playlist: 'library', want: 'library', unwant: 'library',
  share: 'share',
  album: 'goTo', artist: 'goTo', similarSongs: 'goTo', credits: 'goTo', info: 'goTo',
  unblockTrack: 'destructive', unblockArtist: 'destructive', blockTrack: 'destructive', blockArtist: 'destructive', remove: 'destructive',
};

/**
 * How iOS names a song's actions, title case as the system's menus are (`menuTitle`), with one
 * symbol each: Block song and Block artist no longer share ⊘, nor Rating and the wantlist ☆.
 * Saving keeps the shared heart (and Remove from Library its slashed heart), as the row's and
 * Now Playing's button draw it.
 */
export const trackSymbols: Partial<Record<TrackActionId, string>> = {
  blockArtist: 'person.slash', unblockArtist: 'person', unblockTrack: 'checkmark.circle',
  want: 'bookmark', unwant: 'bookmark.slash',
};

/**
 * iOS's Share as a submenu of how long the link works (For 1 Day … Until I Revoke It): the
 * choice is made in the menu, and the system's share sheet follows with the link, where an alert
 * used to ask first. Each choice is the share action with its `expiresIn`.
 */
export function withShareChoices(actions: readonly TrackAction[]): TrackAction[] {
  return actions.map(action => (action.id === 'share' && !action.children
    ? {
      ...action,
      // Each choice runs Share's own bound command with its lifetime: a menu that runs what it is
      // handed (`useRunTrackAction`) has nothing else to run it with.
      children: shareExpiryChoices.map(choice => ({
        id: 'share' as const, title: sheetChoice(choice), icon: '', expiresIn: choice.expiresIn,
        ...action.run ? { run: () => action.run!(choice.expiresIn) } : {},
      })),
    }
    : action));
}

/**
 * A track's actions as `ActionMenu` entries in sections (`menuSections`), each named by its
 * `trackActionKey`. Blocking is red: it hides music everywhere. A rating's stars are a checked
 * choice, without a symbol each.
 */
export function trackMenuEntries(actions: readonly TrackAction[]): MenuEntry[] {
  // Share goes with what keeps the song, not in a section of its own: one divider less, so the
  // menu fits. Only here; the player's menus (`playerMenu.ts`) keep `trackGroups` as they are.
  return menuSections(blockSubmenu(withShareChoices(actions).map(trackEntry)), entry => (entry.action === 'share' ? 'library' : trackGroups[entry.action]))
    .map(compactLibrary).map(plain);
}

/**
 * What keeps a song (Save, Download, Add to Playlist, Share) as a row of symbols under the row of
 * what plays, as Apple's menus put a few common actions: a song's menu then fits on an iPhone
 * without scrolling, which a list of every entry did not. Share's link choices open from its
 * symbol; any other submenu among them (Rating) or a failure keeps the list.
 */
function compactLibrary(section: MenuEntry): MenuEntry {
  const items = section.children;
  // A failure says what went wrong in words ("Couldn’t save to library. Try again"), which a symbol alone would hide.
  if (section.id !== 'section:library' || !items || items.length < 3 || items.length > 4
    || !items.every(item => item.icon && (!item.children || item.icon === shareSymbol) && item.icon !== failureSymbol)) return section;
  return { ...section, row: true, compact: true };
}

const failureSymbol = 'exclamationmark.circle';

const blockActions = new Set<TrackActionId>(['blockTrack', 'blockArtist', 'unblockTrack', 'unblockArtist']);

/**
 * Blocking the song and blocking its artist as one Block submenu, in red, so a song's menu fits
 * on an iPhone without scrolling (a playlist's song has Remove from Playlist there too).
 */
type TrackEntry = MenuEntry & { action: TrackActionId };

function blockSubmenu(entries: readonly TrackEntry[]): TrackEntry[] {
  const blocks = entries.filter(entry => blockActions.has(entry.action));
  if (blocks.length < 2) return [...entries];
  const blocking = blocks.some(entry => entry.action === 'blockTrack' || entry.action === 'blockArtist');
  const menu: TrackEntry = {
    action: blocks[0]!.action, id: 'section:block', title: blocking ? 'Block' : 'Unblock', icon: blocking ? 'nosign' : 'checkmark.circle',
    ...blocking ? { destructive: true } : {}, children: blocks.map(plain),
  };
  return entries.flatMap((entry): TrackEntry[] => (entry === blocks[0] ? [menu] : blocks.includes(entry) ? [] : [entry]));
}

const shareSymbol = 'square.and.arrow.up';

function trackEntry(action: TrackAction): MenuEntry & { action: TrackActionId } {
  // A rating's stars and a link's lifetimes are choices of their submenu, without a symbol each.
  const bare = action.id === 'rate' || action.expiresIn !== undefined;
  return {
    action: action.id, id: trackActionKey(action), title: menuTitle(action.title),
    // A failure keeps its ⚠︎ (`compactLibrary`).
    ...bare ? {} : { icon: action.icon === failureSymbol ? action.icon : trackSymbols[action.id] ?? action.icon },
    ...action.destructive || action.id === 'blockTrack' || action.id === 'blockArtist' ? { destructive: true } : {},
    ...action.checked ? { checked: true } : {},
    ...action.children ? { children: action.children.map(child => plain(trackEntry(child))) } : {},
  };
}

/** Runs the action of an `ActionMenu` entry made by `trackMenuEntries`. */
export function runTrackEntry(actions: readonly TrackAction[], id: string, onRun: (action: TrackAction) => void) {
  const action = findEntry(withShareChoices(actions), id, trackActionKey);
  if (action) onRun(action);
}

/**
 * A collection's action (`RowAction`), as far as its menu is concerned; `children` make it a
 * submenu (Share's link choices), and so do `choices`, a submenu of groups whose one in force is
 * checked (an album's Audio Format).
 */
type RowEntry = {
  title: string; icon?: string; destructive?: boolean; children?: readonly RowEntry[];
  choices?: readonly { heading?: string; options: readonly { id: string; title: string; subtitle?: string; checked?: boolean }[] }[];
};

/**
 * What separates a choice's action from its own id in a choice entry's id (`choiceEntryId`): a
 * character no title has, so a choice never takes another entry's id.
 */
const choiceSeparator = '\u001f';

/** The id of `choice` in the submenu of the action titled `action` (`RowEntry.choices`). */
export function choiceEntryId(action: string, choice: string): string {
  return `${action}${choiceSeparator}${choice}`;
}

/** Whether a menu entry is one of an action's choices, drawn checked or not (`choiceEntryId`). */
export function isChoiceEntry(id: string): boolean {
  return id.includes(choiceSeparator);
}

/** Where a collection's action goes, by its symbol: the actions share one vocabulary of symbols. */
const rowGroups: Record<string, MenuGroup> = {
  'play.fill': 'play', 'shuffle': 'play', 'text.line.first.and.arrowtriangle.forward': 'play',
  'text.line.last.and.arrowtriangle.forward': 'play', 'arrow.turn.down.right': 'play',
  'heart': 'library', 'heart.slash': 'library', 'star': 'library', 'star.slash': 'library', 'text.badge.plus': 'library',
  'arrow.down.circle': 'library', 'pin': 'library', 'pin.slash': 'library', 'applewatch': 'library', 'applewatch.slash': 'library',
  'exclamationmark.circle': 'library',
  'square.and.arrow.up': 'share',
  'music.note.list': 'goTo', 'music.mic': 'goTo', 'waveform': 'goTo', 'person.2': 'goTo', 'info.circle': 'goTo',
  'pencil': 'edit', 'arrow.up.arrow.down': 'edit', 'square.stack': 'edit', 'slider.horizontal.3': 'edit', 'arrow.clockwise': 'edit', 'clock.arrow.circlepath': 'edit', 'clock': 'edit',
  'nosign': 'destructive', 'trash': 'destructive', 'minus.circle': 'destructive',
};

/**
 * The symbols iOS swaps in for a collection's actions, so related entries don't repeat one (the
 * wantlist's ☆). Saving keeps its heart, as a song's does (`trackSymbols`).
 */
const rowSymbols: Record<string, string> = { 'star': 'bookmark', 'star.slash': 'bookmark.slash' };

/**
 * A collection's actions (an album, playlist, artist or mix: its page's ⋯, its tile's and its
 * row's menus) as menu entries in sections, each named by its title as given, which is unique in
 * a menu; the title shown is the title-case one. Block artist is red, as a song's is.
 */
export function rowMenuEntries(actions: readonly RowEntry[]): MenuEntry[] {
  return menuSections(actions.map(action => ({ ...rowEntry(action), group: (action.icon && rowGroups[action.icon]) || 'goTo' })),
    entry => entry.group).map(plain);
}

function rowEntry(action: RowEntry): MenuEntry {
  return {
    id: action.title, title: menuTitle(action.title),
    ...action.icon ? { icon: rowSymbols[action.icon] ?? action.icon } : {},
    ...action.destructive || action.title.startsWith('Block ') ? { destructive: true } : {},
    ...action.children ? { children: action.children.map(rowEntry) } : {},
    ...action.choices ? { children: choiceSections(action.title, action.choices) } : {},
  };
}

/** An action's choices as its submenu: a section for each group, under its heading, each choice checked or not. */
function choiceSections(action: string, groups: NonNullable<RowEntry['choices']>): MenuEntry[] {
  return groups.map((group, index) => ({
    id: choiceEntryId(action, `section:${index}`), title: group.heading ?? '', inline: true,
    children: group.options.map(option => ({
      id: choiceEntryId(action, option.id), title: menuTitle(option.title),
      ...option.subtitle ? { subtitle: option.subtitle } : {},
      ...option.checked ? { checked: true } : {},
    })),
  }));
}

/** The action of a `rowMenuEntries` entry, named by its title, in a submenu too. */
export function findRowAction<T extends { title: string; children?: readonly T[] }>(actions: readonly T[], id: string): T | undefined {
  return findEntry(actions, id, action => action.title);
}

type RunnableRow = { title: string; onPress: () => void; children?: readonly RunnableRow[]; choices?: readonly { options: readonly { id: string; onPress: () => void }[] }[] };

/** Runs the `rowMenuEntries` entry of `id`: an action, or one of an action's choices (`choiceEntryId`). */
export function runRowEntry(actions: readonly RunnableRow[], id: string): void {
  if (!isChoiceEntry(id)) {
    findRowAction(actions, id)?.onPress();
    return;
  }
  const at = id.indexOf(choiceSeparator);
  const choice = id.slice(at + choiceSeparator.length);
  findRowAction(actions, id.slice(0, at))?.choices?.flatMap(group => group.options).find(option => option.id === choice)?.onPress();
}

/**
 * The words the app's menus use, as title case gives them: the shared actions are named in
 * sentence case (Android's menus), iOS's menus in title case. A title with any other word in it
 * names something ("Go to deadmau5", "More by Björk") and is left as it is.
 */
const titleWords = new Set([
  'next', 'queue', 'playlist', 'library', 'wantlist', 'songs', 'song', 'artist', 'album', 'mix', 'top', 'download', 'info',
  'here', 'runs', 'rating', 'similar', 'track', 'again', 'versions', 'stars', 'star', 'format', 'songs', 'checking', 'formats',
  'range', 'days', 'day', 'year', 'time', 'last', 'all',
]);
const smallWords = new Set(['to', 'from', 'by', 'of', 'in', 'on', 'for', 'a', 'an', 'the', 'and', 'or', 'at']);

/** `title` in title case (`titleWords`); a failure's "Couldn’t save to library. Try again" stays a sentence. */
export function menuTitle(title: string): string {
  if (title === 'Play now') return 'Play';
  const [first, ...rest] = title.split(' ');
  if (title.includes('.') || !rest.every(word => titleWords.has(word) || smallWords.has(word) || /^\d+$/.test(word))) return title;
  return [first, ...rest.map(word => (titleWords.has(word) ? word[0]!.toUpperCase() + word.slice(1) : word))].join(' ');
}
