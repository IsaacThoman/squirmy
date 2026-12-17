import { useSyncExternalStore } from 'react';
import { accountItem } from '../../data/accountStorage';
import type { Panel } from './model';

/** The last view chosen on this Apple TV, shared across profiles. */
const viewItem = accountItem<Panel>('tvNowPlayingView', 'device');
const listeners = new Set<() => void>();
let view: Panel | undefined;

/** What was stored, including the old 'none' value for artwork. */
export function readView(value: unknown): Panel {
  return value === 'lyrics' || value === 'queue' ? value : 'artwork';
}

export function storedView(): Panel {
  view ??= readView(viewItem.read());
  return view;
}

export function setStoredView(next: Panel): void {
  if (next === view) return;
  view = next;
  viewItem.write(next);
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Now Playing's view and a change to it, saved as it changes. */
export function useNowPlayingView(): [Panel, (next: Panel) => void] {
  return [useSyncExternalStore(subscribe, storedView), setStoredView];
}
