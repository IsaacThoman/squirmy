import 'expo-sqlite/localStorage/install';

import Storage from 'expo-sqlite/kv-store';
import { saveRecentSearches } from './recentSearches';

/** Things kept for one account (a server and user) in app storage, and the device's own settings. */
type ItemName = 'likes' | 'session' | 'sessionQueue' | 'downloadCap' | 'cacheLimit' | 'playbackEngine' | 'equalizer' | 'equalizerOutputs' | 'crossfade' | 'smartTransitions'
  | 'plays' | 'transportModes' | 'outputButtonActions'
  | 'libraryView' | 'libraryCategory'
  | 'tabBarMinimizes'
  | 'mediaSuggestions'
  | 'backdropStyle'
  | 'accentColor'
  | 'backgroundColor'
  | 'visualizer'
  | 'tvNowPlayingView'
  | 'tvGuestCode'
  | 'tvIdleReturn'
  | 'audioFormatsCache'
  | 'audioFormatsDownloads';
const accountNames: readonly ItemName[] = ['equalizerOutputs', 'likes', 'session', 'sessionQueue', 'plays', 'audioFormatsCache', 'audioFormatsDownloads'];

// A headless player may hand off to the foreground before SQLite finishes saving.
// Keep only the latest JSON for each busy session key, and serialize its disk writes.
type SessionWrite = { latest: string | null; removeFirst: boolean };
const pendingSessions = new Map<string, SessionWrite>();
const accountEpochs = new Map<string, number>();

async function writeSession(key: string, json: string): Promise<void> {
  const pending = pendingSessions.get(key);
  if (pending) {
    pending.latest = json;
    return;
  }
  const work: SessionWrite = { latest: json, removeFirst: false };
  pendingSessions.set(key, work);
  for (;;) {
    // Deletion must follow an in-flight save, even when the same account signs in again.
    const value = work.removeFirst ? null : work.latest;
    work.removeFirst = false;
    try {
      if (value === null) await Storage.removeItemAsync(key);
      else await Storage.setItemAsync(key, value);
    } catch {
      // A failed operation must not prevent a newer save or removal.
    }
    if (!work.removeFirst && value === work.latest) break;
  }
  pendingSessions.delete(key);
}

/** JSON kept for one account, or for the device as `account`. Reads that fail return null; writes that fail are dropped. */
export function accountItem<T>(name: ItemName, account: string) {
  const key = `squirmy.${name}.v1:${account}`;
  const session = name === 'session' || name === 'sessionQueue';
  const epoch = session ? accountEpochs.get(account) : undefined;
  return {
    read(): T | null {
      try {
        const pending = session ? pendingSessions.get(key) : undefined;
        const json = pending !== undefined ? pending.latest : globalThis.localStorage?.getItem(key);
        return json ? JSON.parse(json) as T : null;
      } catch {
        return null;
      }
    },
    write(value: T): void {
      try {
        globalThis.localStorage?.setItem(key, JSON.stringify(value));
      } catch {
        // Kept in memory for this launch only.
      }
    },
    /** As `write`, with the write itself off the JS thread (the same store, through its async API). */
    writeAsync(value: T): void {
      try {
        if (session) {
          // A stale player can still tear down after removal or a new sign-in.
          if (epoch === accountEpochs.get(account)) void writeSession(key, JSON.stringify(value));
          return;
        }
        void Storage.setItemAsync(key, JSON.stringify(value)).catch(() => undefined);
      } catch {
        // Kept in memory for this launch only.
      }
    },
  };
}

/** Forget account data on explicit removal or deletion. Signing out keeps it for the next sign-in. */
export function removeAccountItems(account: string): void {
  accountEpochs.set(account, (accountEpochs.get(account) ?? 0) + 1);
  saveRecentSearches(account, null);
  for (const name of accountNames) {
    const key = `squirmy.${name}.v1:${account}`;
    try {
      globalThis.localStorage?.removeItem(key);
    } catch {
      // Nothing to remove.
    }
    const pending = pendingSessions.get(key);
    if (pending) {
      pending.latest = null;
      pending.removeFirst = true;
    }
  }
}
