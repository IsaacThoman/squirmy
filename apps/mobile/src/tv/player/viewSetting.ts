import { useSyncExternalStore } from 'react';
import { accountItem } from '../../data/accountStorage';
import type { Panel } from './model';

/**
 * Which of Now Playing's views was chosen last, so it opens the same way: the queue's
 * covers by default, a visualizer, lyrics or the current cover alone. Kept on this Apple TV: it is
 * how this screen is watched, not the account's.
 */
const viewItem = accountItem<Panel>('tvNowPlayingView', 'device');
const listeners = new Set<() => void>();
let view: Panel | undefined;

/** What was stored, or the queue for nothing or a value this build does not know. */
export function readView(value: unknown): Panel {
  return value === 'lyrics' || value === 'none' || value === 'visualizer' || value === 'visualizerLyrics' ? value : 'queue';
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
