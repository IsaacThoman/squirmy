import { useSyncExternalStore } from 'react';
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
