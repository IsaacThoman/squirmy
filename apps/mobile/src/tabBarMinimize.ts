import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { accountItem } from './data/accountStorage';
import { usesNativeTabs } from './tabChrome';

/**
 * Whether the iPhone's tab bar shrinks as a page scrolls down, as Apple Music's does, and grows
 * back as it scrolls up (the mini-player moves in beside it meanwhile). Off by default, keeping a
 * tab bar that doesn't move until turned on. Kept on this device only: it is about the phone in
 * hand.
 */
const item = accountItem<boolean>('tabBarMinimizes', 'device');
const listeners = new Set<() => void>();
let minimizes: boolean | null = null;

function current(): boolean {
  minimizes ??= item.read() ?? false;
  return minimizes;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTabBarMinimizes(): boolean {
  return useSyncExternalStore(subscribe, current);
}

export function setTabBarMinimizes(next: boolean): void {
  minimizes = next;
  item.write(next);
  for (const listener of listeners) listener();
}

/** The native tab bar's `minimizeBehavior` for the setting. */
export function minimizeBehavior(minimizes: boolean): 'onScrollDown' | 'never' {
  return minimizes ? 'onScrollDown' : 'never';
}

/** Settings' row and its footer. */
export const tabBarMinimizeLabel = 'Minimize When Scrolling';
export const tabBarMinimizeNote = 'The tab bar shrinks while you scroll down, leaving more of the page in view.';

/** Whether Settings has the row: only the iPhone's floating tab bar minimizes (the iPad's is at the top). */
export function tabBarMinimizeAvailable(): boolean {
  return usesNativeTabs() && !(Platform.OS === 'ios' && Platform.isPad);
}
