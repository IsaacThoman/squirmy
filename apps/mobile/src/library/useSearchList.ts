import { FAST_SEARCH_LIMIT, mergeSearch, continuesQuery, filterKind, progressiveOrder, searchItemKey, searchItemsOfKind, tooShortToSearch, type SearchFilter, type SearchItem } from '@squirmy/client-core';
import {
  addRecentSearch, parseRecentSearches, type RecentSearch,
} from '@squirmy/client-core';
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { useAccountKey } from '../account/AccountProvider';
import { useSearch, useSearchPages } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { recentSearchesJson, saveRecentSearches, subscribeRecentSearches } from '../data/recentSearches';
import { useAvailability, useDownloadManager, useViewer } from '../downloads/DownloadsProvider';
import { useLibraryStore } from '../library-store/hooks';
import { useStreamingCache } from '../streamingCache/context';
import { useShownSubscription } from '../screenVisibility';
import { needsSearchServer, searchItems } from './search';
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

/** The Search tab shows fast local/library hits immediately and fills in broader catalog matches underneath without moving them. */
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
  // Search what the phone already holds while online too, so synced library matches can show
  // immediately ahead of the server and stay anchored as broader results arrive underneath.
  const localAllowed = Boolean(term) && !needsSearchServer(filter) && (offline || filter === 'playlist' || !tooShortToSearch(term));
  const local = useLocalSearch(localAllowed ? text : '', 'all', localAllowed);
  const localMatches = useMemo(() => {
    if (!local) return local;
    return filter === 'all' ? local : local.filter(item => item.type === filter);
  }, [local, filter]);
  // The server may be down even when the phone has a network. Don't send a request for
  // every edit while searching the device. Reconnecting restores the same text and scope.
  const onlineText = offline ? '' : text;
  const { term: asked, query: search } = useSearch(filter === 'all' ? onlineText : '');
  const { term: pageTerm, query: pages } = useSearchPages(onlineText, filterKind(filter));
  const answered = asked === term && term.length > 0;
  const response = answered && !search.isPlaceholderData ? search.data : undefined;
  const catalogFailed = response?.catalogStatus === 'failed' || (response?.catalogStatus === 'pending' && search.isError);
  const pending = response?.catalogStatus === 'pending' && !search.isError;

  // The order rows were shown in for this query and filter: locked from the first fast batch so
  // broader server/catalog matches and later refreshes append underneath without shifting rows.
  const shownOrder = useRef<{ term: string; filter: SearchFilter; order: string[] } | null>(null);
  const all = useMemo(() => {
    if (!response) return null;
    const items = searchItems(response.library, response.catalog ?? undefined, viewer, term);
    const previous = shownOrder.current?.term === term && shownOrder.current.filter === 'all' ? shownOrder.current.order : null;
    const kept = progressiveOrder(items, previous, { pending });
    shownOrder.current = { term, filter: 'all', order: kept.order };
    return kept.items;
  }, [response, pending, viewer, term]);

  const paged = useMemo(() => {
    const kind = filterKind(filter);
    if (!kind || !pages.data || pageTerm !== term || pages.isPlaceholderData) return null;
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
    const catalogPending = pages.data.pages.some(page => page.catalogStatus === 'pending') && !pages.isError;
    const previous = shownOrder.current?.term === term && shownOrder.current.filter === filter ? shownOrder.current.order : null;
    const limit = pages.data.pages.length > 1 ? (previous?.length ?? 0) + FAST_SEARCH_LIMIT : FAST_SEARCH_LIMIT;
    const kept = progressiveOrder(items, previous, { pending: catalogPending, limit });
    shownOrder.current = { term, filter, order: kept.order };
    return kept.items;
  }, [filter, pages.data, pages.isError, pages.isPlaceholderData, pageTerm, viewer, term]);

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

  // Show the top local library matches immediately while the online request is still in flight.
  const localPreview = useMemo((): SearchList | null => {
    if (offline || !term || current || !localMatches?.length) return null;
    const previous = shownOrder.current?.term === term && shownOrder.current.filter === filter ? shownOrder.current.order : null;
    const kept = progressiveOrder(localMatches, previous, { pending: true });
    shownOrder.current = { term, filter, order: kept.order };
    return {
      items: kept.items, stale: false, pending: true, failed: false, catalogFailed: false,
      refetch: filter === 'all' ? search.refetch : pages.refetch,
    };
  }, [offline, term, current, localMatches, filter, search.refetch, pages.refetch]);

  const live = current ?? localPreview;

  // The last results shown stand in, faded, while the next ones are on their way: for the same
  // filter and the same search typed on or deleted back (any search on iOS, `acrossScopes`).
  // Kept in a ref so recording an answer does not force an extra render pass.
  const shownRef = useRef<{ term: string; filter: SearchFilter; signature: string; list: SearchList } | null>(null);
  const signature = live?.items ? `${term}\n${filter}\n${live.items.map(searchItemKey).join(',')}` : null;
  if (live && signature !== null && signature !== shownRef.current?.signature) {
    shownRef.current = { term, filter, signature, list: live };
  }
  const shown = shownRef.current;
  // A query the local index cannot answer must never fall through to cached online results.
  if (offline && term) {
    const items = localMatches ?? [];
    return { items, stale: false, pending: local === undefined, failed: false, catalogFailed: false, local: true, refetch: async () => {} };
  }
  if (!term) {
    // The landing page is back. A new search must not briefly resurrect the cleared rows.
    shownRef.current = null;
    shownOrder.current = null;
    return { items: null, stale: false, pending: false, failed: false, catalogFailed: false, refetch: async () => {} };
  }
  if (live) return live;
  if (shown?.list.items && shown.filter === filter && (acrossScopes || continuesQuery(term, shown.term))) {
    return { ...shown.list, stale: true, pending: true, loadMore: undefined, moreFailed: false };
  }
  const ofKind = acrossScopes && shown?.list.items && shown.filter === 'all' && continuesQuery(term, shown.term)
    ? shown.list.items.filter(item => item.type === filter) : [];
  return ofKind.length
    ? { ...shown!.list, items: ofKind, stale: true, pending: true, loadMore: undefined, moreFailed: false }
    : { items: null, stale: false, pending: true, failed: false, catalogFailed: false, refetch: async () => {} };
}

const noSubscription = () => () => undefined;
const noVersion = () => 0;

/**
 * Results opened or played from Search, kept on this device per server and
 * account (the app's local storage), newest first.
 */
export function useRecentSearches() {
  const account = useAccountKey();
  const json = useSyncExternalStore(useShownSubscription(subscribeRecentSearches), () => account ? recentSearchesJson(account) : null);
  // A recent result remembers where the song was found, not whether it can still
  // play. A newer block can live in the library or just on a standalone file.
  const stored = useMemo(() => parseRecentSearches(json), [json]);
  const hasTrack = useMemo(() => stored.some(entry => entry.type === 'track'), [stored]);
  const library = useLibraryStore();
  const downloads = useDownloadManager();
  const cache = useStreamingCache();
  const availability = useAvailability(hasTrack);
  const store = hasTrack ? library : null;
  const version = useSyncExternalStore(useShownSubscription(store?.subscribe ?? noSubscription), store?.getVersion ?? noVersion);
  const list = useMemo(() => {
    if (availability.offline && store && !store.index.loaded) return stored.filter(entry => entry.type !== 'track');
    return stored.map((entry): RecentSearch => {
      if (entry.type !== 'track') return entry;
      const { track } = entry;
      const saved = downloads?.savedTrack(track.id) ?? cache?.savedTrack(track.id);
      const row = saved ? { ...track, blocked: saved.blocked, explicit: saved.explicit, artists: saved.artists } : track;
      const current = store?.index.loaded ? store.index.currentTrack(row) : row;
      return current === track ? entry : { ...entry, track: current };
    });
  }, [availability, cache, downloads, store, stored, version]);
  const write = useCallback((next: (list: RecentSearch[]) => RecentSearch[] | null) => {
    if (account) saveRecentSearches(account, next(parseRecentSearches(recentSearchesJson(account))));
  }, [account]);
  const add = useCallback((entry: RecentSearch) => write(current => addRecentSearch(current, entry)), [write]);
  const clear = useCallback(() => write(() => null), [write]);
  return useMemo(() => ({ list, add, clear }), [add, clear, list]);
}
