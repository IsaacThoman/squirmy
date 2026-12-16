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
  id: string; title: string; subtitle?: string; icon?: string; destructive?: boolean; checked?: boolean; inline?: boolean; row?: boolean; compact?: boolean;
  label?: string;
  children?: readonly ListEntry[];
};

function listEntry(item: PlayerMenuItem): ListEntry {
  return {
    id: item.key, title: item.title,
    ...item.subtitle ? { subtitle: item.subtitle } : {},
    // A choice that is on is `checked`, which the menus draw with their own checkmark and VoiceOver reads as selected.
    ...item.checked ? { checked: true } : item.icon ? { icon: item.icon } : {},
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
export type NowPlayingMenuGroup = 'palette' | 'list' | 'destructive';

/**
 * A section of Now Playing's menu. With `row`, its entries are one row of symbols across the
 * menu's top (Save, Download, Add to Playlist, Share), each read by its title, as Apple's
 * palette rows are: no names under them to wrap onto two lines.
 */
export type NowPlayingMenuSection = { group: NowPlayingMenuGroup; items: PlayerMenuItem[]; row?: boolean };

/** What the palette holds, in its order: keeping the song, then passing it on. */
const paletteOrder: readonly TrackActionId[] = ['like', 'unlike', 'download', 'playlist', 'share'];
/** The palette's most: a system menu shows four symbols across. */
const paletteMax = 4;
/** The list's order: where the song leads, then what plays from it, then the rest of what keeps it (Rating, the wantlist). */
const listOrder: readonly TrackActionId[] = ['album', 'artist', 'credits', 'info', 'similarSongs', 'next', 'last'];
const blockIds: ReadonlySet<TrackActionId> = new Set(['blockTrack', 'blockArtist', 'unblockTrack', 'unblockArtist']);
/** What Now Playing's own controls already do: its play button plays and resumes the song. */
const onScreen: ReadonlySet<TrackActionId> = new Set(['play', 'resume']);

/**
 * Now Playing's ⋯ in three groups, as Apple's menus are: a row of symbols for what keeps the song or
 * passes it on (Save, Download, Add to Playlist, Share; Share opens how long its link works), then
 * one list of labelled rows (where the song leads: its album, its artists, its credits and Track
 * Info; Similar Songs and Add to Queue; Rating or the wantlist when on; the player's Playback Speed
 * and Sleep Timer, added by the caller), and last, in red, Block as one submenu. Only keep an
 * artist subtitle when it distinguishes two otherwise identical destinations. A failed save or
 * download says so in words, so it leaves the row for the list.
 * Fixed order, whichever way the menu opens.
 */
export function nowPlayingMenuSections(actions: readonly TrackAction[]): NowPlayingMenuSection[] {
  // Share is a submenu of how long its link works, as in every song menu.
  const made = withShareChoices(actions.filter(action => !onScreen.has(action.id))).map(item);
  const artists = made.filter(entry => entry.action.id === 'artist').length;
  const fitsRow = (entry: PlayerMenuItem) => paletteOrder.includes(entry.action.id) && Boolean(entry.icon) && entry.icon !== failure
    && (!entry.children || entry.action.id === 'share');
  // Last: what is red, and unblocking, which isn't red but sits with Block (`docs/ios-design.md`, Menus).
  const isLast = (entry: PlayerMenuItem) => Boolean(entry.destructive) || blockIds.has(entry.action.id);
  const palette = made.filter(entry => !isLast(entry) && fitsRow(entry))
    .sort((a, b) => paletteOrder.indexOf(a.action.id) - paletteOrder.indexOf(b.action.id)).slice(0, paletteMax);
  const list = made.filter(entry => !isLast(entry) && !palette.includes(entry))
    .sort((a, b) => rank(a.action.id) - rank(b.action.id))
    .map(({ subtitle, ...entry }) => {
      if (entry.action.id === 'artist' && artists > 1 && subtitle && entry.action.title !== `Go to ${subtitle}`) {
        return { ...entry, subtitle };
      }
      return entry;
    });
  const last = blockMenu(made.filter(isLast));
  const sections: NowPlayingMenuSection[] = [
    // One or two symbols alone read as a broken row; they go with the list's labelled rows instead.
    ...palette.length >= 3 ? [{ group: 'palette' as const, items: palette, row: true }] : [],
    { group: 'list', items: palette.length >= 3 ? list : [...palette, ...list] },
    { group: 'destructive', items: [...last.filter(entry => !entry.destructive), ...last.filter(entry => entry.destructive)] },
  ];
  return sections.filter(section => section.items.length > 0);
}

const rank = (id: TrackActionId) => {
  const at = listOrder.indexOf(id);
  return at < 0 ? listOrder.length : at;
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
 * Now Playing's menu as `ActionMenu` entries, for its ⋯ and the queue's song playing, in
 * `nowPlayingMenuSections`' order: the row of symbols (UIKit's small elements), then the list
 * with `playback` (Playback Speed, Sleep Timer) at its end, then the red entries.
 */
export function nowPlayingMenuEntries(actions: readonly TrackAction[], playback: readonly ListEntry[] = []): ListEntry[] {
  const section = (id: string, children: readonly ListEntry[], extra: Partial<ListEntry> = {}): ListEntry[] =>
    children.length ? [{ id: `section:${id}`, title: '', inline: true, children, ...extra }] : [];
  const sections = nowPlayingMenuSections(actions);
  const of = (group: NowPlayingMenuGroup) => sections.find(found => found.group === group)?.items.map(listEntry) ?? [];
  return [
    ...section('palette', of('palette'), { row: true, compact: true }),
    ...section('list', [...of('list'), ...playback]),
    ...section('destructive', of('destructive')),
  ];
}
