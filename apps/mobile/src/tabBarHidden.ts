import { useEffect, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

/*
 * The iPhone's tab bar steps aside while a list is in edit mode, as it does in Photos' and Mail's
 * select modes: the tab bar and the mini-player beside it would otherwise sit over the bottom
 * rows' drag handles. The iPad's tabs are at the top, clear of the rows, so they stay.
 */

const listeners = new Set<() => void>();
let editors = 0;

function hidden(): boolean {
  return editors > 0;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether the tab bar (with its bottom accessory) is hidden. */
export function useTabBarHidden(): boolean {
  return useSyncExternalStore(subscribe, hidden);
}

/** Hides the iPhone's tab bar while `editing`, and shows it again when editing ends or the page goes. */
export function useHideTabBarWhile(editing: boolean): void {
  useEffect(() => {
    if (!editing || Platform.OS !== 'ios' || Platform.isPad || Platform.isTV) return;
    editors += 1;
    for (const listener of listeners) listener();
    return () => {
      editors -= 1;
      for (const listener of listeners) listener();
    };
  }, [editing]);
}
