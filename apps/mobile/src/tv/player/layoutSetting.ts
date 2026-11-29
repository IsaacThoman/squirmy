import { useSyncExternalStore } from 'react';
import { accountItem } from '../../data/accountStorage';

/**
 * How Now Playing lays out the song playing: `single` (Focused) shows it alone, centred, as the
 * web's Now Playing does; `carousel` lines it up between the songs before and after it, as the
 * system's music app does. Kept on this Apple TV: it is how this screen is watched, not the account's.
 */
export type NowPlayingLayout = 'single' | 'carousel';

export const layoutOptions: readonly { value: NowPlayingLayout; label: string }[] = [
  { value: 'single', label: 'Focused' },
  { value: 'carousel', label: 'Carousel' },
];

export const layoutNote = 'Focused shows the song playing on its own. Carousel shows it between the songs before and after it. You can also switch in Now Playing. This setting belongs to this Apple TV.';

/** What was stored, or Focused for nothing or a value this build does not know. */
export function readLayout(value: unknown): NowPlayingLayout {
  return value === 'carousel' ? 'carousel' : 'single';
}

/** The other layout, for the toggle in Now Playing and the row in Settings. */
export function otherLayout(layout: NowPlayingLayout): NowPlayingLayout {
  return layout === 'single' ? 'carousel' : 'single';
}

const layoutItem = accountItem<NowPlayingLayout>('tvNowPlayingLayout', 'device');
const listeners = new Set<() => void>();
let layout: NowPlayingLayout | undefined;

export function storedLayout(): NowPlayingLayout {
  layout ??= readLayout(layoutItem.read());
  return layout;
}

export function setStoredLayout(next: NowPlayingLayout): void {
  layout = next;
  layoutItem.write(next);
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Now Playing's layout and a change, shared by Now Playing's toggle and Settings, so each follows the other. */
export function useNowPlayingLayout(): [NowPlayingLayout, (next: NowPlayingLayout) => void] {
  return [useSyncExternalStore(subscribe, storedLayout), setStoredLayout];
}
