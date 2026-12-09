import { mergeSearch, continuesQuery, filterKind, keepOrder, searchItemKey, searchItemsOfKind, type SearchFilter, type SearchItem } from '@squirmy/client-core';
import {
  addRecentSearch, parseRecentSearches, recentSearchesStorageKey, type RecentSearch,
} from '@squirmy/client-core';
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAccountKey } from '../account/AccountProvider';
import { useSearch, useSearchPages } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useViewer } from '../downloads/DownloadsProvider';
import { useShownSubscription } from '../screenVisibility';
import { searchItems } from './search';
import { useLocalSearch } from './useLocalSearch';

/** The results for what is typed and the filter chosen, however they were found. */
export type SearchList = {
  /** Null until an answer that may be shown has arrived. */
  items: SearchItem[] | null;
  /** The items answer an earlier query or filter and stay while the new answer loads. */
  stale: boolean;
  /** More results for what is typed are on their way (the catalog's, or the next page). */
  pending: boolean;
  failed: boolean;
  /** The catalog could not be searched; what is listed is the server's own music. */
  catalogFailed: boolean;
  /** A failed search is being asked again (Try again): its failure stays shown until the answer. */
  retrying?: boolean;
  refetch: () => Promise<unknown>;
  loadMore?: () => void;
  /**
   * The next page did not load. The list ends with the failure and Try again (`retryMore`)
   * instead of asking again each time its end comes into view.
   */
  moreFailed?: boolean;
  retryMore?: () => void;
  /** The server can't be reached: these are what the phone holds that matches (`useLocalSearch`). */
  local?: boolean;
};

/** The Search tab shows the first answer and fills in a slow catalog while the query is open. */
export function useSearchList(text: string, filter: SearchFilter, { acrossScopes = false }: {
  /**
   * iOS: on a change from everything to one kind, everything's results of that kind stand in,
   * faded, until the kind's own arrive, and the last results stand in under any new search, not
   * only one typed on from them, so the results never clear to a spinner (Apple Music's do not).
   */
  acrossScopes?: boolean;
} = {}): SearchList {
  const viewer = useViewer();
  const { offline } = useRealtime();
  const term = text.trim();
  const local = useLocalSearch(text, 'all', offline);
  const { term: asked, query: search } = useSearch(filter === 'all' ? text : '');
  const { term: pageTerm, query: pages } = useSearchPages(text, filterKind(filter));
  const answered = asked === term && term.length > 0;
  const response = answered && !search.isPlaceholderData ? search.data : undefined;
  const catalogFailed = response?.catalogStatus === 'failed' || (response?.catalogStatus === 'pending' && search.isError);
  const pending = response?.catalogStatus === 'pending' && !search.isError;

  // The order rows were shown in for this query once both answers were in, so a refreshed answer does not move them.
  const shownOrder = useRef<{ term: string; order: string[] } | null>(null);
  const all = useMemo(() => {
    if (!response) return null;
    const items = searchItems(response.library, response.catalog ?? undefined, viewer, term);
    if (pending) return items;
    const kept = keepOrder(items, shownOrder.current?.term === term ? shownOrder.current.order : null);
    shownOrder.current = { term, order: kept.order };
    return kept.items;
  }, [response, pending, viewer, term]);

  const paged = useMemo(() => {
    const kind = filterKind(filter);
    if (!kind || !pages.data) return null;
    const seen = new Set<string>();
    const items: SearchItem[] = [];
    for (const page of pages.data.pages) {
      const merged = mergeSearch(page.library, page.catalog, viewer, { query: term });
      const rows = searchItemsOfKind(merged, kind);
      for (const item of rows) {
        if (!seen.has(searchItemKey(item))) {
          seen.add(searchItemKey(item));
          items.push(item);
        }
      }
    }
    return items;
  }, [filter, pages.data, viewer, term]);

  const current = useMemo((): SearchList | null => {
    if (!term) return null;
    if (filter === 'all') {
      if (answered && search.isError && !response) {
        return { items: null, stale: false, pending: false, failed: true, catalogFailed: false, refetch: search.refetch };
      }
      if (!all) return null;
      return {
        items: all, stale: false, pending, failed: false, catalogFailed, retrying: catalogFailed && search.isFetching,
        refetch: search.refetch,
      };
    }
    if (pageTerm !== term) return null;
    if (pages.isError && !pages.data) return { items: null, stale: false, pending: false, failed: true, catalogFailed: false, refetch: pages.refetch };
    if (!paged || pages.isPlaceholderData) return null;
    const moreFailed = pages.isFetchNextPageError;
    const catalogPending = pages.data?.pages.some(page => page.catalogStatus === 'pending') ?? false;
    return {
      items: paged, stale: false, pending: pages.isFetchingNextPage || (catalogPending && !pages.isError), failed: false,
      catalogFailed: (pages.data?.pages.some(page => page.catalogStatus === 'failed') ?? false) || (catalogPending && pages.isRefetchError), refetch: pages.refetch,
      retrying: pages.isRefetching && !pages.isFetchingNextPage,
      // A page that failed is asked for again only from its Try again, not as the list's end comes into view.
      loadMore: pages.hasNextPage && !pages.isFetchingNextPage && !moreFailed ? () => void pages.fetchNextPage() : undefined,
      moreFailed, retryMore: () => void pages.fetchNextPage(),
    };
  }, [term, filter, all, paged, pageTerm, pages, answered, search, response, pending, catalogFailed]);

  // The last results shown stand in, faded, while the next ones are on their way: for the same
  // filter and the same search typed on or deleted back (any search on iOS, `acrossScopes`).
  // Kept by what it lists, not by identity: the query results it is built from are new objects
  // on most renders, and storing each would render again without end.
  const [shown, setShown] = useState<{ term: string; filter: SearchFilter; signature: string; list: SearchList } | null>(null);
  const signature = current?.items ? `${term}\n${filter}\n${current.items.map(searchItemKey).join(',')}` : null;
  if (current && signature !== null && signature !== shown?.signature) setShown({ term, filter, signature, list: current });
  if (offline && term && local) {
    const items = filter === 'all' ? local : local.filter(item => item.type === filter);
    return { items, stale: false, pending: false, failed: false, catalogFailed: false, local: true, refetch: async () => {} };
  }
  if (!term) return { items: null, stale: false, pending: false, failed: false, catalogFailed: false, refetch: async () => {} };
  if (current) return current;
  if (shown?.list.items && shown.filter === filter && (acrossScopes || continuesQuery(term, shown.term))) {
    return { ...shown.list, stale: true, pending: true, loadMore: undefined, moreFailed: false };
  }
  const ofKind = acrossScopes && shown?.list.items && shown.filter === 'all' && continuesQuery(term, shown.term)
    ? shown.list.items.filter(item => item.type === filter) : [];
  return ofKind.length
    ? { ...shown!.list, items: ofKind, stale: true, pending: true, loadMore: undefined, moreFailed: false }
    : { items: null, stale: false, pending: true, failed: false, catalogFailed: false, refetch: async () => {} };
}

/** A listener per subscriber, told when this device's recently viewed results change. */
const listeners = new Set<() => void>();
const storage = () => (globalThis as { localStorage?: Storage }).localStorage;
/**
 * What storage holds under each key, read once: a render reads it from here rather than from
 * storage (SQLite, synchronously) every time. Every write goes through `useRecentSearches`.
 */
const stored = new Map<string, string | null>();
function read(key: string): string | null {
  if (!stored.has(key)) stored.set(key, storage()?.getItem(key) ?? null);
  return stored.get(key)!;
}

/**
 * Results opened or played from Search, kept on this device per server and
 * account (the app's local storage), newest first.
 */
export function useRecentSearches() {
  const account = useAccountKey();
  const key = account ? recentSearchesStorageKey(account) : null;
  const subscribe = useCallback((listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
  const json = useSyncExternalStore(useShownSubscription(subscribe), () => (key ? read(key) : null));
  const list = useMemo(() => parseRecentSearches(json), [json]);
  const write = useCallback((next: (list: RecentSearch[]) => RecentSearch[] | null) => {
    if (!key) return;
    const value = next(parseRecentSearches(read(key)));
    const text = value === null ? null : JSON.stringify(value);
    if (text === null) storage()?.removeItem(key);
    else storage()?.setItem(key, text);
    stored.set(key, text);
    for (const listener of listeners) listener();
  }, [key]);
  return {
    list,
    add: useCallback((entry: RecentSearch) => write(current => addRecentSearch(current, entry)), [write]),
    clear: useCallback(() => write(() => null), [write]),
  };
}
