import { TVEventControl } from 'react-native';

/**
 * Reference-counted holder for the tvOS Menu key. React Native's `TVEventControl` tracks a single
 * boolean, so overlapping owners (the sidebar on a tab root and a modal panel pushed over the
 * tabs) would otherwise disable the key when the outgoing owner cleans up after the incoming
 * owner has already enabled it.
 */
let holders = 0;

export function acquireTVMenuKey(): () => void {
  holders += 1;
  TVEventControl.enableTVMenuKey();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders = Math.max(0, holders - 1);
    if (holders === 0) TVEventControl.disableTVMenuKey();
  };
}

/** Re-asserts Menu key capture while at least one owner still holds it. */
export function refreshTVMenuKey(): void {
  if (holders > 0) TVEventControl.enableTVMenuKey();
}

/** Reset between tests. */
export function resetTVMenuKeyForTest(): void {
  holders = 0;
}
