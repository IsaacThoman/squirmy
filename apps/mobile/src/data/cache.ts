import { dehydrate, type Query, type QueryClient, type QueryCacheNotifyEvent } from '@tanstack/react-query';
import Storage from 'expo-sqlite/kv-store';
import { AppState } from 'react-native';
import { withinBudget } from './cacheBudget';
import { dataSerialiser, decodeSaved, encodeSaved, hydrateSaved, saveLimits, serialiseQueries } from './cacheFormat';

/** How long a saved library stays usable; list queries keep their data at least this long. */
export const cacheMaxAgeMs = 7 * 24 * 3600_000;
/** Album, artist, playlist and track pages are kept for a day, and only the most recent of them. */
export const detailMaxAgeMs = 24 * 3600_000;
const maxDetails = 40;
/** Saving serialises on the JS thread what changed since the last save, so it waits for loading to settle. */
const saveDelayMs = 10_000;
/**
 * The lists every launch shows are kept apart from the detail pages, which can be far
 * larger: the splash screen waits for the lists alone. Each account has its own pair, so
 * switching to another account and back finds its library still there.
 */
const listsKey = (buster: string) => `squirmy.query-cache.v3.lists:${buster}`;
const pagesKey = (buster: string) => `squirmy.query-cache.v3.pages:${buster}`;

// The session and searches go stale at once; everything else opens the app instantly.
const transient = new Set(['me', 'search', 'lyrics']);
const isSaved = (query: Query) => !transient.has(String(query.queryKey[0]));
const shouldDehydrateQuery = (query: Query) => query.state.status === 'success' && isSaved(query);

/** Settles once the saved detail pages are in, so a save made meanwhile keeps them. */
let restoringPages: Promise<void> = Promise.resolve();
/** True while they are being read: until then the pages in memory are only some of those saved. */
let pagesPending = false;
/** Counts removals and switches, so pages still being read for an account that left are dropped. */
let removals = 0;

/** The saved queries of `part` for `buster`; a value for another account, or too old, is removed. */
async function readSaved(part: 'lists' | 'pages', buster: string): Promise<string[]> {
  const key = part === 'lists' ? listsKey(buster) : pagesKey(buster);
  // The async API of the store behind `localStorage`: the read runs off the JS thread.
  const saved = await Storage.getItemAsync(key);
  if (!saved) return [];
  const lines = decodeSaved(saved, buster, Date.now(), cacheMaxAgeMs);
  if (!lines) void Storage.removeItemAsync(key).catch(() => undefined);
  return lines ?? [];
}

/**
 * Fills `queryClient` with the saved lists when they belong to `buster`: what the first
 * screen shows. Never rejects, since the splash screen waits for it.
 */
export async function restoreCache(queryClient: QueryClient, buster: string): Promise<void> {
  try {
    for (const line of await readSaved('lists', buster)) hydrateSaved(queryClient, line);
  } catch {
    // Nothing saved can be read: the screens load as they do on a first launch.
  }
}

const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/**
 * Adds the saved album, artist, playlist and track pages, one per task, so touches and
 * frames go on in between. A page loaded meanwhile keeps its newer data.
 */
export function restorePages(queryClient: QueryClient, buster: string): Promise<void> {
  const removal = removals;
  pagesPending = true;
  restoringPages = (async () => {
    for (const line of await readSaved('pages', buster)) {
      await nextTask();
      if (removal !== removals) return;
      hydrateSaved(queryClient, line);
    }
  })().catch(() => undefined).finally(() => {
    if (removal === removals) pagesPending = false;
  });
  return restoringPages;
}

/**
 * Data that is saved arrived or left. Fetch status changes alone leave nothing new to save,
 * a query added with its data already is one read back from the saved cache, and a search
 * (typed a key at a time) or the session is never saved.
 */
function changesData(event: QueryCacheNotifyEvent): boolean {
  if (!isSaved(event.query)) return false;
  if (event.type === 'removed') return true;
  return event.type === 'updated' && event.action.type === 'success';
}

/** Stops saving; `flush` first writes what is unsaved, before the account's queries are cleared. */
export type CacheSaver = { stop: () => void; flush: () => void };

/**
 * Saves `queryClient` a while after its data changes, and at once when the app leaves the
 * screen (iOS may end it there).
 */
export function saveCache(queryClient: QueryClient, buster: string): CacheSaver {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  // Remembers each query's JSON while its data stays the same object: a save serialises what changed.
  const serialise = dataSerialiser();
  /** `withPages` false keeps the saved pages: those in memory are only the ones read back so far. */
  const write = (withPages = true) => {
    const timestamp = Date.now();
    const state = withinBudget(dehydrate(queryClient, { shouldDehydrateQuery }), timestamp, { detailMaxAgeMs, maxDetails });
    const { lists, pages } = serialiseQueries(state, saveLimits, serialise);
    return Promise.all([
      Storage.setItemAsync(listsKey(buster), encodeSaved({ buster, timestamp }, lists)),
      withPages ? Storage.setItemAsync(pagesKey(buster), encodeSaved({ buster, timestamp }, pages)) : undefined,
    ]);
  };
  const save = () => {
    clearTimeout(timer);
    timer = undefined;
    // Once stopped, the queries may already be another account's.
    void restoringPages.then(() => stopped ? undefined : write()).catch(() => undefined);
  };
  const unsubscribe = queryClient.getQueryCache().subscribe(event => {
    if (timer === undefined && changesData(event)) timer = setTimeout(save, saveDelayMs);
  });
  const app = AppState.addEventListener('change', status => {
    if (status !== 'active' && timer !== undefined) save();
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    timer = undefined;
    unsubscribe();
    app.remove();
  };
  return {
    stop,
    // Written as the cache is now, at once: the dehydration happens before the queries are cleared.
    flush: () => {
      if (stopped) return;
      const writing = write(!pagesPending);
      stop();
      void writing.catch(() => undefined);
    },
  };
}

/** Pages still being read are dropped: the queries are about to be cleared for another account. */
export function stopRestoring(): void {
  removals += 1;
  pagesPending = false;
}

/** Removes the library saved for `buster`, when the account is removed from the device. */
export function removeCache(buster: string): void {
  for (const key of [listsKey(buster), pagesKey(buster)]) void Storage.removeItemAsync(key).catch(() => undefined);
}
