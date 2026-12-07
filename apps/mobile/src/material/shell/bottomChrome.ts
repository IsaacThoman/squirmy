import { useEffect, useSyncExternalStore } from 'react';

// How many screens want the bottom chrome hidden now (a count, so two never undo each other).
let hiders = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const snapshot = () => hiders > 0;

/**
 * Hides Android's navigation bar and docked mini-player while `hide` holds, for a mode that
 * takes the whole screen (reordering a playlist): the page then runs to the bottom edge and
 * keeps the system bar's inset itself.
 */
export function useHideBottomChrome(hide: boolean): void {
  useEffect(() => {
    if (!hide) return;
    hiders += 1;
    notify();
    return () => {
      hiders -= 1;
      notify();
    };
  }, [hide]);
}

/** Whether a screen has hidden the bottom chrome (see `useHideBottomChrome`). */
export function useBottomChromeHidden(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
