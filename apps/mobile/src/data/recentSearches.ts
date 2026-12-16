import { recentSearchesStorageKey, type RecentSearch } from '@squirmy/client-core';

// SQLite reads are synchronous. Keep each account's last value until it changes or the
// account is removed, so rendering the Search tab doesn't keep asking for it.
const stored = new Map<string, string | null>();
const listeners = new Set<() => void>();

export function subscribeRecentSearches(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function recentSearchesJson(account: string): string | null {
  const key = recentSearchesStorageKey(account);
  if (!stored.has(key)) {
    try {
      stored.set(key, globalThis.localStorage?.getItem(key) ?? null);
    } catch {
      return null;
    }
  }
  return stored.get(key)!;
}

/** Clear all and account removal both forget the disk and memory copies of Recently Viewed. */
export function saveRecentSearches(account: string, value: RecentSearch[] | null): void {
  const key = recentSearchesStorageKey(account);
  const text = value === null ? null : JSON.stringify(value);
  stored.set(key, text);
  try {
    if (text === null) {
      globalThis.localStorage?.removeItem(key);
      stored.delete(key);
    } else globalThis.localStorage?.setItem(key, text);
  } catch {
    // Keep the change in memory even if app storage is unavailable.
  }
  for (const listener of listeners) listener();
}
