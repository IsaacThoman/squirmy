import { titleCase } from '../dialogButtons';
import { trackActionKey, type TrackAction } from '../library/trackActionList';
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
function item(action: TrackAction): PlayerMenuItem {
  return {
    key: trackActionKey(action),
    title: menuTitle(action.title),
    ...action.subtitle ? { subtitle: action.subtitle } : {},
    ...action.id === 'rate' || action.expiresIn !== undefined ? {} : { icon: trackSymbols[action.id] ?? action.icon },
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
