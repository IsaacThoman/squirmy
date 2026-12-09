import { titleCase } from '../dialogButtons';
import { trackActionKey, type TrackAction, type TrackActionId } from '../library/trackActionList';
import { menuGroups, menuTitle, trackGroups, trackSymbols, withShareChoices, type MenuGroup } from '../native/menuEntries';

/**
 * The groups of a song's menu on the iOS player are the song menus' everywhere else
 * (`menuGroups`, `trackGroups`): playing it, keeping it, sharing it, where it leads, and last what
 * removes or hides it, in red. Dividers fall between groups that have entries.
 */
export type PlayerMenuGroup = MenuGroup;

/** One entry as the player's menus draw it: its key (`trackActionKey`), title-cased label, symbol and role. */
export type PlayerMenuItem = {
  key: string;
  title: string;
  subtitle?: string;
  icon?: string;
  destructive?: boolean;
  checked?: boolean;
  children?: PlayerMenuItem[];
  action: TrackAction;
};

export type PlayerMenuSection = { group: PlayerMenuGroup; items: PlayerMenuItem[] };

/** An action as the song menus name it (`menuTitle`), with their symbol for it (`trackSymbols`). */
const failure = 'exclamationmark.circle';

function item(action: TrackAction): PlayerMenuItem {
  return {
    key: trackActionKey(action),
    title: menuTitle(action.title),
    ...action.subtitle ? { subtitle: action.subtitle } : {},
    // A failure keeps its ⚠︎, as in the song menus, so it never joins a row of symbols.
    ...action.id === 'rate' || action.expiresIn !== undefined ? {} : { icon: action.icon === failure ? action.icon : trackSymbols[action.id] ?? action.icon },
    // Blocking hides the song or the artist everywhere: red, as a destructive action is.
    ...action.destructive || action.id === 'blockTrack' || action.id === 'blockArtist' ? { destructive: true } : {},
    ...action.checked ? { checked: true } : {},
    ...action.children ? { children: action.children.map(item) } : {},
    action,
  };
}

/**
 * A song's actions in the player's groups, always in the same order (the menu is drawn with a
 * fixed order, so it never turns upside down when it opens upward). A destructive entry of the
 * library group (Remove download) goes to the end with the hiding ones, so red is always last.
 */
export function playerMenuSections(actions: readonly TrackAction[]): PlayerMenuSection[] {
  const groups = new Map<PlayerMenuGroup, PlayerMenuItem[]>(menuGroups.map(group => [group, []]));
  // Share is a submenu of how long its link works, as in every song menu.
  for (const action of withShareChoices(actions)) {
    const made = item(action);
    groups.get(made.destructive ? 'destructive' : trackGroups[action.id] ?? 'library')!.push(made);
  }
  // Within the last group, what is red follows what is not (Unblock before Block artist).
  const last = groups.get('destructive')!;
  last.sort((a, b) => Number(Boolean(a.destructive)) - Number(Boolean(b.destructive)));
  return menuGroups.map(group => ({ group, items: groups.get(group)! })).filter(section => section.items.length > 0);
}

type ListEntry = {
  id: string; title: string; subtitle?: string; icon?: string; destructive?: boolean; inline?: boolean; row?: boolean; label?: string;
  children?: readonly ListEntry[];
};

function listEntry(item: PlayerMenuItem): ListEntry {
  return {
    id: item.key, title: item.title,
    ...item.subtitle ? { subtitle: item.subtitle } : {},
    ...item.checked ? { icon: 'checkmark' } : item.icon ? { icon: item.icon } : {},
    ...item.destructive ? { destructive: true } : {},
    ...item.children ? { children: item.children.map(listEntry) } : {},
  };
}

/**
 * The same menu as entries for the native list's menus (the queue's rows and its song playing):
 * each group a section set apart by dividers, `afterPlay` (Playback Speed, Sleep Timer) its own
 * section after the play group, and `extra` (Move Up, Move Down, Remove from Queue) after where
 * the song leads, its red entries joining the red ones at the end. What plays, two or three
 * entries with a symbol each, is a row across the top, as on a song's menu in a list (`menuSections`).
 */
export function playerMenuEntries(actions: readonly TrackAction[],
  { afterPlay = [], extra = [] }: { afterPlay?: readonly ListEntry[]; extra?: readonly ListEntry[] } = {}): ListEntry[] {
  const sections = playerMenuSections(actions);
  const red = extra.filter(entry => entry.destructive).map(entry => ({ ...entry, title: titleCase(entry.title) }));
  const plain = extra.filter(entry => !entry.destructive).map(entry => ({ ...entry, title: titleCase(entry.title) }));
  const section = (id: string, children: readonly ListEntry[]): ListEntry[] => children.length ? [{ id: `section:${id}`, title: '', inline: true, children }] : [];
  const entries: ListEntry[] = [];
  for (const { group, items } of sections) {
    if (group === 'destructive') continue;
    const children = items.map(listEntry);
    const row = group === 'play' && children.length >= 2 && children.length <= 3 && children.every(child => child.icon && !child.children);
    entries.push(...section(group, children).map(entry => (row ? { ...entry, row: true } : entry)));
    if (group === 'play') entries.push(...section('playback', afterPlay));
  }
  if (!sections.some(({ group }) => group === 'play')) entries.unshift(...section('playback', afterPlay));
  entries.push(...section('queue', plain));
  const hide = sections.find(({ group }) => group === 'destructive')?.items.map(listEntry) ?? [];
  // Red last: what is not red in the last group stays ahead of what is.
  entries.push(...section('destructive', [...hide.filter(entry => !entry.destructive), ...red, ...hide.filter(entry => entry.destructive)]));
  return entries;
}

/** Now Playing's sections, in its own order (`nowPlayingMenuSections`). */
export type NowPlayingMenuGroup = 'goTo' | 'library' | 'play' | 'destructive';

/**
 * A section of Now Playing's menu. With `row`, its two or three entries go across the menu, each a
 * symbol over its name (Save, Download, Add to Playlist; Add to Queue, Similar Songs, Share), as the
 * song menus' rows are. A system menu fits three at that size: a fourth would drop to a line of its own.
 */
export type NowPlayingMenuSection = { group: NowPlayingMenuGroup; items: PlayerMenuItem[]; row?: boolean };

const goToOrder: readonly TrackActionId[] = ['album', 'artist', 'credits', 'info'];
const blockIds: ReadonlySet<TrackActionId> = new Set(['blockTrack', 'blockArtist', 'unblockTrack', 'unblockArtist']);

/**
 * Now Playing's ⋯, which has to fit an iPhone 17 Pro without scrolling: where the song leads first
 * (its album, its artists, its credits and Track Info; the album's and artist's names are on screen
 * already, so they name where they go only when the song has more than one artist), then what keeps
 * it as one row, then what plays or passes it on (Add to Queue, Similar Songs, Share) as another.
 * The player's Playback Speed and Sleep Timer follow as a group of their own (drawn by the caller),
 * and last, in red, Block as one submenu, as the song menus nest it. Fixed order, whichever way
 * the menu opens.
 */
export function nowPlayingMenuSections(actions: readonly TrackAction[]): NowPlayingMenuSection[] {
  // Share is a submenu of how long its link works, as in every song menu.
  const made = withShareChoices(actions).map(item);
  const groupOf = (entry: PlayerMenuItem): NowPlayingMenuGroup => {
    if (entry.destructive) return 'destructive';
    const id = entry.action.id;
    if (id === 'similarSongs') return 'play';
    if (id === 'share') return 'play';
    return (trackGroups[id] ?? 'library') as NowPlayingMenuGroup;
  };
  const of = (group: NowPlayingMenuGroup) => made.filter(entry => groupOf(entry) === group);
  const artists = made.filter(entry => entry.action.id === 'artist').length;
  const goTo = of('goTo').sort((a, b) => rank(a.action.id) - rank(b.action.id))
    .map(({ subtitle, ...entry }) => (entry.action.id === 'artist' && artists > 1 && subtitle ? { ...entry, subtitle } : entry) as PlayerMenuItem);
  const library = of('library');
  const play = of('play');
  const row = (entries: readonly PlayerMenuItem[]) => entries.length >= 2 && entries.length <= 3
    // Share's link choices open from its symbol; any other submenu (Rating) or a failure keeps the list.
    && entries.every(entry => entry.icon && (!entry.children || entry.action.id === 'share') && entry.icon !== failure);
  const last = blockMenu(of('destructive'));
  const sections: NowPlayingMenuSection[] = [
    { group: 'goTo', items: goTo },
    { group: 'library', items: library, ...row(library) ? { row: true } : {} },
    { group: 'play', items: play, ...row(play) ? { row: true } : {} },
    { group: 'destructive', items: [...last.filter(entry => !entry.destructive), ...last.filter(entry => entry.destructive)] },
  ];
  return sections.filter(section => section.items.length > 0);
}

const rank = (id: TrackActionId) => {
  const at = goToOrder.indexOf(id);
  return at < 0 ? goToOrder.length : at;
};

/** Blocking the song and its artist (or unblocking them) as one submenu, when there are two or more. */
function blockMenu(entries: readonly PlayerMenuItem[]): PlayerMenuItem[] {
  const blocks = entries.filter(entry => blockIds.has(entry.action.id));
  if (blocks.length < 2) return [...entries];
  const blocking = blocks.some(entry => entry.action.id === 'blockTrack' || entry.action.id === 'blockArtist');
  const menu: PlayerMenuItem = {
    key: 'section:block', title: blocking ? 'Block' : 'Unblock', icon: blocking ? 'nosign' : 'checkmark.circle',
    ...blocking ? { destructive: true } : {}, children: blocks, action: blocks[0]!.action,
  };
  return entries.flatMap(entry => (entry === blocks[0] ? [menu] : blocks.includes(entry) ? [] : [entry]));
}

/**
 * Now Playing's menu as entries for the native list's menus (the queue's song playing), in
 * `nowPlayingMenuSections`' order, with `playback` (Playback Speed, Sleep Timer) after what plays.
 */
export function nowPlayingMenuEntries(actions: readonly TrackAction[], playback: readonly ListEntry[] = []): ListEntry[] {
  const section = (id: string, children: readonly ListEntry[], extra: Partial<ListEntry> = {}): ListEntry[] =>
    children.length ? [{ id: `section:${id}`, title: '', inline: true, children, ...extra }] : [];
  const entries: ListEntry[] = [];
  const sections = nowPlayingMenuSections(actions);
  for (const { group, items, row } of sections) {
    if (group === 'destructive') entries.push(...section('playback', playback));
    entries.push(...section(group, items.map(listEntry), row ? { row: true } : {}));
  }
  if (!sections.some(({ group }) => group === 'destructive')) entries.push(...section('playback', playback));
  return entries;
}
