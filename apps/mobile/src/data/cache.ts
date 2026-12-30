import { dehydrate, hashKey, type Query, type QueryClient, type QueryCacheNotifyEvent } from '@tanstack/react-query';
import Storage from 'expo-sqlite/kv-store';
import { AppState } from 'react-native';
import { getCarPlayState, subscribeCarPlay } from '../carplay/state';
import { libraryStoreOf } from '../library-store/registry';
import { confirmedTrackData } from './changes';
import { firstPagesOnly, isDetailKey, keptPages, type SavedPage } from './cacheBudget';
import { dataSerialiser, decodeSaved, encodeSaved, hydrateSaved, saveLimits, serialiseQueries, withSavedParts, type SavedQueries } from './cacheFormat';
import { confirmedState } from './confirmed';

/** How long a saved library stays usable; list queries keep their data at least this long. */
export const cacheMaxAgeMs = 7 * 24 * 3600_000;
/**
 * Album, artist, playlist and track pages are kept for a month, the most recent 500 of them, so
 * a page seen lately opens complete, even offline. Each is saved under its own key and read
 * only when it opens, so neither saving one nor launching reads or writes the others.
 */
export const detailMaxAgeMs = 30 * 24 * 3600_000;
/** How long a page no screen shows stays in memory; past that it is read back from its key when opened again. */
export const detailMemoryMs = 24 * 3600_000;
const pageBudget = { detailMaxAgeMs, maxDetails: 500, maxDetailsLength: 48 * 1024 * 1024 };
/** Saving serialises on the JS thread what changed since the last save, so it waits for loading to settle. */
const saveDelayMs = 10_000;
/**
 * The lists every launch shows are kept apart from the detail pages, which can be far
 * larger: the splash screen waits for the lists alone. Each account has its own lists, page
 * index and pages, so switching to another account and back finds its library still there.
 */
const listsKey = (buster: string) => `squirmy.query-cache.v3.lists:${buster}`;
/** Before each page had its own key, the pages were saved together under this one; removed with the account. */
const oldPagesKey = (buster: string) => `squirmy.query-cache.v3.pages:${buster}`;
const indexKey = (buster: string) => `squirmy.query-cache.v4.index:${buster}`;
const pagePrefix = (buster: string) => `squirmy.query-cache.v4.page:${buster}:`;
const pageKey = (buster: string, hash: string) => `${pagePrefix(buster)}${hash}`;

// These queries are only useful while connected and don't count toward the offline page budget.
const transient = new Set(['me', 'search', 'lyrics', 'jams']);
const isSaved = (query: Query) => {
  const [root, , subpage] = query.queryKey;
  return !transient.has(String(root)) && !(root === 'album' && subpage === 'formats');
};
const shouldDehydrateQuery = (query: Query) => query.state.status === 'success' && isSaved(query);

/** The detail pages saved for one account: the index of them (read after launch), by query hash. */
type SavedPages = {
  buster: string;
  index: Map<string, SavedPage>;
  /** The fetch time of each saved page, cleared on the next data write even if it keeps that time. */
  written: Map<string, number>;
};

let saved: SavedPages | null = null;
/** Settles once the saved page index is in, so a save made meanwhile keeps what it lists. */
let restoringPages: Promise<void> = Promise.resolve();
/** True while it is being read: until then the pages in memory are only some of those saved. */
let pagesPending = false;
/** Counts removals and switches, so an index still being read for an account that left is dropped. */
let removals = 0;
let stopOnDemand: (() => void) | null = null;
/** Serializes cache persistence batches so saves, forgets and removals do not contend with reads. */
let writeQueue: Promise<void> = Promise.resolve();
/** A switch back can read its own queued lists without holding the splash screen for disk writes. */
type QueuedLists = { buster: string; value: string | null };
const queuedLists = new Map<string, QueuedLists>();
/** Max kv-store writes/deletes in flight together per chunk. */
const ioBatchSize = 8;

function enqueueWrite(task: () => Promise<void>, lists?: QueuedLists): Promise<void> {
  const next = writeQueue.then(task, task);
  writeQueue = next.catch(() => undefined);
  if (lists) {
    queuedLists.set(lists.buster, lists);
    void writeQueue.then(() => {
      // A newer flush or removal may already have replaced this one.
      if (queuedLists.get(lists.buster) === lists) queuedLists.delete(lists.buster);
    });
  }
  return next;
}

/** The saved lists for `buster`; a value for another account, or too old, is removed. */
async function readLists(buster: string): Promise<string[]> {
  const key = listsKey(buster);
  // The async API of the store behind `localStorage`: the read runs off the JS thread.
  const queued = queuedLists.get(buster);
  const value = queued ? queued.value : await Storage.getItemAsync(key);
  if (!value) return [];
  const lines = decodeSaved(value, buster, Date.now(), cacheMaxAgeMs);
  if (!lines && !queued) void Storage.removeItemAsync(key).catch(() => undefined);
  return lines ?? [];
}

/**
 * Fills `queryClient` with the saved lists when they belong to `buster`: what the first
 * screen shows. Never rejects, since the splash screen waits for it.
 */
export async function restoreCache(queryClient: QueryClient, buster: string, cancelled?: () => boolean): Promise<void> {
  try {
    const lists = await readLists(buster);
    // Back can abandon a login and open another account while SQLite is reading.
    if (cancelled?.()) return;
    for (const line of lists) hydrateSaved(queryClient, line);
  } catch {
    // Nothing saved can be read: the screens load as they do on a first launch.
  }
}

/** The saved page index for `buster`, or an empty one when there is none (or it is another account's). */
async function readIndex(buster: string): Promise<Map<string, SavedPage>> {
  // Switching straight back can race the previous session's final flush.
  await writeQueue;
  const value = await Storage.getItemAsync(indexKey(buster));
  const index = new Map<string, SavedPage>();
  if (!value) return index;
  try {
    const parsed = JSON.parse(value) as { buster?: string; pages?: [string, number, number][] };
    if (parsed.buster !== buster || !Array.isArray(parsed.pages)) return index;
    for (const [hash, updatedAt, length] of parsed.pages) index.set(hash, { hash, updatedAt, length });
  } catch {
    // A damaged index: its pages load as if never saved, and the next save writes a new one.
  }
  return index;
}

/**
 * Reads the index of the saved album, artist, playlist and track pages, after the first screen.
 * From then on a page is read back as its query is first made, whatever makes it (a page
 * opening, a prefetch): synchronously, so the page's first frame has it. One page is small; it
 * is the read of every page at launch that this avoids.
 */
export function restorePages(queryClient: QueryClient, buster: string): Promise<void> {
  const removal = removals;
  pagesPending = true;
  stopOnDemand?.();
  stopOnDemand = null;
  restoringPages = readIndex(buster).then(index => {
    if (removal !== removals) return;
    const pages: SavedPages = { buster, index, written: new Map() };
    saved = pages;
    // Retroactively hydrate detail queries that mounted while the page index was still loading.
    for (const query of queryClient.getQueryCache().getAll()) {
      if (!pages.index.has(query.queryHash)) continue;
      if (query.state.data === undefined) readPage(queryClient, pages, query.queryHash);
      else if (query.state.dataUpdatedAt === 0) addSavedParts(query, pages);
    }
    stopOnDemand = queryClient.getQueryCache().subscribe(event => {
      // A heart or availability patch keeps the original fetch time. A successful data
      // write still dirties that one page, even when its timestamp hasn't changed.
      if (event.type === 'updated' && event.action.type === 'success') {
        pages.written.delete(event.query.queryHash);
        return;
      }
      if (event.type !== 'added' || !pages.index.has(event.query.queryHash)) return;
      if (event.query.state.data === undefined) readPage(queryClient, pages, event.query.queryHash);
      // Made with the library store's page, which has no time: the saved answer adds what the store does not keep.
      else if (event.query.state.dataUpdatedAt === 0) addSavedParts(event.query, pages);
    });
  }).catch(() => undefined).finally(() => {
    if (removal === removals) pagesPending = false;
  });
  return restoringPages;
}

/** The saved page `hash`, or null when it cannot be read (it is then dropped from the index). */
function readLine(pages: SavedPages, hash: string): string | null {
  let line: string | null = null;
  try {
    line = Storage.getItemSync(pageKey(pages.buster, hash));
  } catch {
    // Unreadable: the page loads from the server.
  }
  if (line === null) pages.index.delete(hash);
  return line;
}

/**
 * Synchronously reads and hydrates a saved v4 detail page into `queryClient` when its index is
 * ready and the page is not in memory yet, returning the cached data if present.
 */
export function peekSavedPage<T>(queryClient: QueryClient, queryKey: readonly unknown[]): T | undefined {
  const existing = queryClient.getQueryData<T>(queryKey);
  if (existing !== undefined) return existing;
  const pages = saved;
  if (!pages) return undefined;
  const hash = hashKey(queryKey);
  if (!pages.index.has(hash)) return undefined;
  readPage(queryClient, pages, hash);
  return queryClient.getQueryData<T>(queryKey);
}

/** Puts the saved page `hash` into its query, which has just been made with no data. */
function readPage(queryClient: QueryClient, pages: SavedPages, hash: string): void {
  const line = readLine(pages, hash);
  if (line === null) return;
  pages.written.set(hash, pages.index.get(hash)!.updatedAt);
  hydrateSaved(queryClient, line);
}

/**
 * A library album's page opens from the library store, which keeps its songs but not its other
 * versions or More by: those come from the album's saved answer, so they are there on the
 * page's first frame too rather than after the server answers. The query keeps the store's
 * time (none), so the page still asks the server.
 */
function addSavedParts(query: Query, pages: SavedPages): void {
  const line = readLine(pages, query.queryHash);
  const data = line === null ? undefined : withSavedParts(query.queryKey, query.state.data, line);
  if (data !== undefined) query.setState({ ...query.state, data });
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
  const json = dataSerialiser();
  const serialise = (data: unknown, hash: string) => json(confirmedTrackData(queryClient.getQueryCache().get(hash), data));
  // Skips rewriting the lists blob when only detail pages changed since the last write.
  let lastListsWrite: { payload: string; timestamp: number } | undefined;
  /** `withPages` false leaves the saved pages: their index is not read yet. */
  const write = (withPages = true) => {
    const timestamp = Date.now();
    const account = withPages && saved?.buster === buster ? saved : null;
    // A page the library store keeps is saved there, and read from there first. A library
    // album's is saved here too, for its other versions and More by, which the store does not
    // keep. A page holding only the store's copy (no time: the server has not answered) is not.
    const store = libraryStoreOf(queryClient);
    const saving = (query: Query) => {
      if (!shouldDehydrateQuery(query) || query.state.dataUpdatedAt <= 0) return false;
      if (query.queryKey[0] !== 'album' && store?.covers(query.queryKey)) return false;
      if (isDetailKey(query.queryKey)) {
        // Detail pages are only persisted when `account` is ready, and unchanged pages already
        // in `account.index` with the same `dataUpdatedAt` stay kept from the index without
        // re-dehydrating or copying their JSON strings.
        if (!account) return false;
        if (account.written.get(query.queryHash) === query.state.dataUpdatedAt && account.index.has(query.queryHash)) return false;
      }
      return true;
    };
    const state = confirmedState(queryClient, dehydrate(queryClient, { shouldDehydrateQuery: saving }));
    const { lists, pages } = serialiseQueries(firstPagesOnly(state), saveLimits, serialise);
    const listsPayload = lists.join('\n');
    const listsChanged = listsPayload !== lastListsWrite?.payload || timestamp - lastListsWrite.timestamp >= cacheMaxAgeMs;
    const writingLists = listsChanged ? { payload: listsPayload, timestamp } : undefined;
    const encodedLists = writingLists ? encodeSaved({ buster, timestamp }, lists) : undefined;
    if (writingLists) lastListsWrite = writingLists;
    const plan = account ? planPageWrite(account, pages, emptiedPages(queryClient), timestamp) : null;
    if (!encodedLists && !plan) return Promise.resolve();
    return enqueueWrite(async () => {
      if (encodedLists) {
        try {
          await Storage.setItemAsync(listsKey(buster), encodedLists);
        } catch (error) {
          if (lastListsWrite === writingLists) lastListsWrite = undefined;
          throw error;
        }
      }
      if (plan) await commitPageWrite(buster, plan);
    }, encodedLists ? { buster, value: encodedLists } : undefined);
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
  let wasCarPlayActive = getCarPlayState().active;
  const stopCarPlay = subscribeCarPlay(() => {
    const active = getCarPlayState().active;
    if (wasCarPlayActive && !active && timer !== undefined) save();
    wasCarPlayActive = active;
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    timer = undefined;
    unsubscribe();
    app.remove();
    stopCarPlay();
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

/** Detail queries in memory with no data: reset because the server said the item is gone. Their saved copies go too. */
function emptiedPages(queryClient: QueryClient): Set<string> {
  return new Set(queryClient.getQueryCache().getAll()
    .filter(query => query.state.data === undefined && isDetailKey(query.queryKey))
    .map(query => query.queryHash));
}

type PageWritePlan = {
  changed: readonly { hash: string; json: string }[];
  dropped: readonly string[];
  /** Snapshot before later saves or drops change the same account's in-memory index. */
  index: string;
};

function serializeIndex(account: SavedPages): string {
  return JSON.stringify({ buster: account.buster, pages: [...account.index.values()].map(page => [page.hash, page.updatedAt, page.length]) });
}

/**
 * Updates the in-memory page index within the budget and returns what needs to be written or
 * removed on disk, or null when nothing changed.
 */
function planPageWrite(account: SavedPages, pages: SavedQueries['pages'], emptied: ReadonlySet<string>, now: number): PageWritePlan | null {
  const inMemory = new Map(pages.map(page => [page.hash, page]));
  const candidates: SavedPage[] = [
    ...pages.map(page => ({ hash: page.hash, updatedAt: page.updatedAt, length: page.json.length })),
    ...[...account.index.values()].filter(page => !inMemory.has(page.hash) && !emptied.has(page.hash)),
  ];
  const kept = keptPages(candidates, now, pageBudget);
  const keptHashes = new Set(kept.map(page => page.hash));
  const changed = kept.flatMap(page => {
    const json = inMemory.get(page.hash)?.json;
    return json !== undefined && account.written.get(page.hash) !== page.updatedAt ? [{ hash: page.hash, json, updatedAt: page.updatedAt }] : [];
  });
  const dropped = [...account.index.keys()].filter(hash => !keptHashes.has(hash));
  const indexChanged = changed.length > 0 || dropped.length > 0 || kept.length !== account.index.size;
  for (const page of changed) account.written.set(page.hash, page.updatedAt);
  for (const hash of dropped) account.written.delete(hash);
  account.index = new Map(kept.map(page => [page.hash, page]));
  if (!indexChanged) return null;
  return { changed, dropped, index: serializeIndex(account) };
}

// A switch detaches the reader immediately. Queued writes still own their account's pages
// and index, and an explicit account removal is ordered after them on the same queue.
async function commitPageWrite(buster: string, plan: PageWritePlan): Promise<void> {
  if (plan.changed.length) await setAll(plan.changed.map(page => [pageKey(buster, page.hash), page.json]));
  if (plan.dropped.length) await removeAll(plan.dropped.map(hash => pageKey(buster, hash)));
  await Storage.setItemAsync(indexKey(buster), plan.index);
}

/**
 * Writes pairs in bounded chunks on the store's own connection. The store's `multiSet` and
 * `multiRemove` take an exclusive transaction on a second connection, which fails with "database
 * is locked" whenever the first is writing too; bounded sequential chunks avoid unbatched storms
 * that contend with `restorePages` and synchronous on-demand reads.
 */
async function setAll(pairs: readonly (readonly [string, string])[]): Promise<void> {
  for (let i = 0; i < pairs.length; i += ioBatchSize) {
    await Promise.all(pairs.slice(i, i + ioBatchSize).map(([key, value]) => Storage.setItemAsync(key, value)));
  }
}

/** Removes keys in bounded chunks, matching `setAll`. */
async function removeAll(keys: readonly string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += ioBatchSize) {
    await Promise.all(keys.slice(i, i + ioBatchSize).map(key => Storage.removeItemAsync(key)));
  }
}

function dropSavedHashes(account: SavedPages, gone: readonly string[]): void {
  if (!gone.length) return;
  for (const hash of gone) {
    account.index.delete(hash);
    account.written.delete(hash);
  }
  const plan = { changed: [], dropped: gone, index: serializeIndex(account) };
  void enqueueWrite(() => commitPageWrite(account.buster, plan)).catch(() => undefined);
}

/**
 * Forgets the saved pages for these exact query keys without scanning or JSON-parsing every
 * cached key hash.
 */
export function forgetSavedPageKeys(keys: readonly (readonly unknown[])[]): void {
  const account = saved;
  if (!account || !keys.length) return;
  const gone: string[] = [];
  for (const key of keys) {
    const hash = hashKey(key);
    if (account.index.has(hash)) gone.push(hash);
  }
  dropSavedHashes(account, gone);
}

/**
 * Forgets the saved pages whose query key `matches`, as their queries are removed: a deleted
 * playlist's, so it does not come back from the saved cache when its page is opened again.
 */
export function forgetSavedPages(matches: (queryKey: readonly unknown[]) => boolean): void {
  const account = saved;
  if (!account) return;
  const gone = [...account.index.keys()].filter(hash => {
    try {
      return matches(JSON.parse(hash) as unknown[]);
    } catch {
      return false;
    }
  });
  dropSavedHashes(account, gone);
}

/** A switch releases the shared client before React renders the next account. */
export function cacheLifetime(): () => boolean {
  const generation = removals;
  return () => generation === removals;
}

/** Pages still being read are dropped: the queries are about to be cleared for another account. */
export function stopRestoring(): void {
  removals += 1;
  pagesPending = false;
  saved = null;
  stopOnDemand?.();
  stopOnDemand = null;
}

/** Removes the library saved for `buster`, when the account is removed from the device. */
export function removeCache(buster: string): void {
  void enqueueWrite(async () => {
    await removeAll([listsKey(buster), oldPagesKey(buster), indexKey(buster)]);
    const keys = await Storage.getAllKeysAsync();
    await removeAll(keys.filter(key => key.startsWith(pagePrefix(buster))));
  }, { buster, value: null }).catch(() => undefined);
}
