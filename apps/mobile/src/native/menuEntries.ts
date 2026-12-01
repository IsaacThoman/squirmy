import { trackActionKey, type TrackAction } from '../library/trackActionList';

/** One entry of an `ActionMenu`: a button, or a submenu of `children`. `icon` is an SF Symbol name. */
export type MenuEntry = {
  id: string;
  title: string;
  icon?: string;
  destructive?: boolean;
  children?: readonly MenuEntry[];
};

/** The entries as the native menu reads them. Only what it draws, so equal menus give equal strings. */
export function menuEntriesJson(entries: readonly MenuEntry[]): string {
  return JSON.stringify(entries.map(plain));
}

function plain({ id, title, icon, destructive, children }: MenuEntry): MenuEntry {
  return {
    id, title,
    ...icon ? { icon } : {},
    ...destructive ? { destructive } : {},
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

/** A track's actions as `ActionMenu` entries, each named by its `trackActionKey`. */
export function trackMenuEntries(actions: readonly TrackAction[]): MenuEntry[] {
  return actions.map(action => ({
    id: trackActionKey(action), title: action.title, icon: action.icon, destructive: action.destructive,
    children: action.children && trackMenuEntries(action.children),
  }));
}

/** Runs the action of an `ActionMenu` entry made by `trackMenuEntries`. */
export function runTrackEntry(actions: readonly TrackAction[], id: string, onRun: (action: TrackAction) => void) {
  const action = findEntry(actions, id, trackActionKey);
  if (action) onRun(action);
}
