import { trackActionKey, type TrackAction, type TrackActionId } from '../library/trackActionList';
import { titleCase } from './menuTitle';

/**
 * The groups of a song's menu on the iOS player, top to bottom, as Apple's menus group them:
 * playing it, keeping it (library, download, playlists), sharing and finding more like it, where
 * it leads, and last, in red, what hides it. Dividers fall between groups that have entries.
 */
export type PlayerMenuGroup = 'play' | 'library' | 'share' | 'goTo' | 'hide';

const groupOf: Record<TrackActionId, PlayerMenuGroup> = {
  continue: 'play', play: 'play', resume: 'play', next: 'play', last: 'play',
  like: 'library', unlike: 'library', rating: 'library', rate: 'library',
  download: 'library', retryDownload: 'library', removeDownload: 'library',
  playlist: 'library', want: 'library', unwant: 'library', remove: 'library',
  share: 'share', similarSongs: 'share',
  album: 'goTo', artist: 'goTo', credits: 'goTo', info: 'goTo',
  blockTrack: 'hide', unblockTrack: 'hide', blockArtist: 'hide', unblockArtist: 'hide',
};

const order: readonly PlayerMenuGroup[] = ['play', 'library', 'share', 'goTo', 'hide'];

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

/**
 * Symbols that would repeat within the hiding group: Block song keeps ⊘, Block artist takes the
 * person with a cross, so the two never share a symbol (HIG: no repeated icons in related items).
 */
const hideIcons: Partial<Record<TrackActionId, string>> = {
  blockArtist: 'person.crop.circle.badge.minus',
  unblockArtist: 'person.crop.circle.badge.plus',
  unblockTrack: 'checkmark.circle',
};

function item(action: TrackAction, group: PlayerMenuGroup): PlayerMenuItem {
  return {
    key: trackActionKey(action),
    title: titleCase(action.title),
    ...action.subtitle ? { subtitle: action.subtitle } : {},
    icon: (group === 'hide' ? hideIcons[action.id] : undefined) ?? action.icon,
    // Blocking hides the song or the artist everywhere: red, as a destructive action is.
    ...action.destructive || action.id === 'blockTrack' || action.id === 'blockArtist' ? { destructive: true } : {},
    ...action.checked ? { checked: true } : {},
    ...action.children ? { children: action.children.map(child => item(child, group)) } : {},
    action,
  };
}

/**
 * A song's actions in the player's groups, always in the same order (the menu is drawn with a
 * fixed order, so it never turns upside down when it opens upward). A destructive entry of the
 * library group (Remove download) goes to the end with the hiding ones, so red is always last.
 */
export function playerMenuSections(actions: readonly TrackAction[]): PlayerMenuSection[] {
  const groups = new Map<PlayerMenuGroup, PlayerMenuItem[]>(order.map(group => [group, []]));
  for (const action of actions) {
    const group = groupOf[action.id] ?? 'library';
    const made = item(action, group);
    groups.get(made.destructive && group !== 'hide' ? 'hide' : group)!.push(made);
  }
  // Within the last group, what is red follows what is not (Unblock before Block artist).
  const hide = groups.get('hide')!;
  hide.sort((a, b) => Number(Boolean(a.destructive)) - Number(Boolean(b.destructive)));
  return order.map(group => ({ group, items: groups.get(group)! })).filter(section => section.items.length > 0);
}

type ListEntry = {
  id: string; title: string; subtitle?: string; icon?: string; destructive?: boolean; inline?: boolean; label?: string;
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
 * the song leads, its red entries joining the red ones at the end.
 */
export function playerMenuEntries(actions: readonly TrackAction[],
  { afterPlay = [], extra = [] }: { afterPlay?: readonly ListEntry[]; extra?: readonly ListEntry[] } = {}): ListEntry[] {
  const sections = playerMenuSections(actions);
  const red = extra.filter(entry => entry.destructive).map(entry => ({ ...entry, title: titleCase(entry.title) }));
  const plain = extra.filter(entry => !entry.destructive).map(entry => ({ ...entry, title: titleCase(entry.title) }));
  const section = (id: string, children: readonly ListEntry[]): ListEntry[] => children.length ? [{ id: `section:${id}`, title: '', inline: true, children }] : [];
  const entries: ListEntry[] = [];
  for (const { group, items } of sections) {
    if (group === 'hide') continue;
    entries.push(...section(group, items.map(listEntry)));
    if (group === 'play') entries.push(...section('playback', afterPlay));
  }
  if (!sections.some(({ group }) => group === 'play')) entries.unshift(...section('playback', afterPlay));
  entries.push(...section('queue', plain));
  const hide = sections.find(({ group }) => group === 'hide')?.items.map(listEntry) ?? [];
  // Red last: what is not red in the last group stays ahead of what is.
  entries.push(...section('hide', [...hide.filter(entry => !entry.destructive), ...red, ...hide.filter(entry => entry.destructive)]));
  return entries;
}
