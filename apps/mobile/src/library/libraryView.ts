import { useState, useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';
import { savedLibraryView, type LibraryView } from './gridLayout';

/** Kept on this device only: an iPad and a phone want different grids. */
const item = accountItem<LibraryView>('libraryView', 'device');
const listeners = new Set<() => void>();
let view: LibraryView | null = null;

function current(): LibraryView {
  view ??= savedLibraryView(item.read());
  return view;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The Library's grid or list and its tile size, shared by every page that draws such a grid. */
export function useLibraryView(): LibraryView {
  return useSyncExternalStore(subscribe, current);
}

export function setLibraryView(next: LibraryView): void {
  view = next;
  item.write(next);
  for (const listener of listeners) listener();
}

// What the Library shows, chosen from its title. 'Library' is everything.
export const libraryCategories = ['Library', 'Playlists', 'Mixes', 'Albums', 'Artists', 'Songs'] as const;
export type LibraryCategory = typeof libraryCategories[number];
const categoryItem = accountItem<LibraryCategory>('libraryCategory', 'device');

/** Android's Library remembers its chip. The server catalog and title menu have independent selections. */
export function useLibraryCategory(persist: boolean) {
  const [category, setCategory] = useState<LibraryCategory>(() => {
    const saved = persist ? categoryItem.read() : null;
    return saved && libraryCategories.includes(saved) ? saved : 'Library';
  });
  return [category, (next: LibraryCategory) => {
    setCategory(next);
    if (persist) categoryItem.write(next);
  }] as const;
}
