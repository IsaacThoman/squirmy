import 'expo-sqlite/localStorage/install';
import { useSyncExternalStore } from 'react';
import Watch, { type PhoneMessage, type WatchState } from '../../modules/watch';
import { requestsOfSignedIn, settleRequests, watchKey, type WatchRequests, type WatchTarget } from './model';

export type WatchSnapshot = {
  /** Null until the bridge has answered, and in builds without the watch app. */
  watch: WatchState | null;
  /** Per account: what was asked of the watch that its status does not show yet. */
  requests: ReadonlyMap<string, WatchRequests>;
  /** The titles of those asked for, for Settings to list them meanwhile. */
  titles: ReadonlyMap<string, string>;
};

const storageKey = 'squirmy.watch.requests.v1';
const listeners = new Set<() => void>();
let snapshot: WatchSnapshot = { watch: null, requests: readRequests(), titles: readTitles() };
let started = false;

/**
 * The paired watch as the bridge last said, and the downloads asked of it. One store for the
 * app: pages' menus and Settings read it, `WatchCompanion` writes to the watch.
 */
export const watchStore = {
  subscribe(listener: () => void) {
    start();
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => snapshot,

  /** Sends a download request and remembers it until the watch's status shows it. */
  async request(target: WatchTarget, accountKey: string, message: PhoneMessage) {
    if (!Watch) throw new Error('No Apple Watch');
    await Watch.send(message);
    const requests = new Map(snapshot.requests.get(accountKey));
    requests.set(watchKey(target), message.t === 'download.add' ? 'add' : 'remove');
    const titles = new Map(snapshot.titles).set(watchKey(target), target.title);
    set({ ...snapshot, requests: new Map(snapshot.requests).set(accountKey, requests), titles });
  },
};

export function useWatchSnapshot(): WatchSnapshot {
  return useSyncExternalStore(watchStore.subscribe, watchStore.get);
}

function start() {
  if (started || !Watch?.isAvailable) return;
  started = true;
  Watch.addListener('onState', update);
  void Watch.getState().then(update, () => undefined);
}

function update(watch: WatchState) {
  const key = watch.status?.accountKey;
  let requests = requestsOfSignedIn(snapshot.requests, watch.status);
  const mine = key ? requests.get(key) : undefined;
  if (key && mine) {
    const settled = settleRequests(mine, watch.status ?? null);
    if (settled !== mine) requests = new Map(requests).set(key, settled);
  }
  // A watch that was unpaired or lost the app keeps nothing asked of it.
  if (!watch.installed && requests.size) requests = new Map();
  set({ ...snapshot, watch, requests });
}

function set(next: WatchSnapshot) {
  if (next.requests !== snapshot.requests) writeRequests(next.requests, next.titles);
  snapshot = next;
  listeners.forEach(listener => listener());
}

// Kept across launches: the watch may take a while to say it has a download, and the menu
// should not offer it again meanwhile.
function readRequests(): ReadonlyMap<string, WatchRequests> {
  const saved = read<{ requests?: Record<string, Record<string, 'add' | 'remove'>> }>();
  return new Map(Object.entries(saved?.requests ?? {}).map(([account, items]) => [account, new Map(Object.entries(items))]));
}

function readTitles(): ReadonlyMap<string, string> {
  return new Map(Object.entries(read<{ titles?: Record<string, string> }>()?.titles ?? {}));
}

function read<T>(): T | null {
  try {
    const json = globalThis.localStorage?.getItem(storageKey);
    return json ? JSON.parse(json) as T : null;
  } catch {
    return null;
  }
}

function writeRequests(requests: ReadonlyMap<string, WatchRequests>, titles: ReadonlyMap<string, string>) {
  const kept = new Set([...requests.values()].flatMap(items => [...items.keys()]));
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify({
      requests: Object.fromEntries([...requests].filter(([, items]) => items.size).map(([account, items]) => [account, Object.fromEntries(items)])),
      titles: Object.fromEntries([...titles].filter(([key]) => kept.has(key))),
    }));
  } catch {
    // Kept for this launch only.
  }
}
