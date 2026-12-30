import { continuesQuery, FAST_SEARCH_LIMIT, mergeSearch, progressiveOrder, SEARCH_WAIT_MS, searchItemKey, searchItemsOfKind, searchPageItems, searchPendingRetryMs, type MergedSearch, type SearchItem } from '@squirmy/client-core'
import { hasSearchFacets, queryKeys } from '@squirmy/contracts/runtime'
import type { PlaylistSummary, SearchFacets, SearchResultKind, SearchResponse } from '@squirmy/contracts'
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useIsExternal } from '@/auth/external-context'
import { useDebounced } from '@/lib/use-debounced'
import { useEventCallback } from '@/lib/use-event-callback'
import { useViewer } from '@/player/on-demand-context'
import { searchQuery } from './queries'
import { useApi } from './services'

/**
 * One search as the views show it: the library's answer and the catalog's, merged into one
 * ranked list for what is typed.
 */
export type SearchState = {
  /** Null until an answer that may be shown has arrived. */
  results: MergedSearch | null
  /**
   * The results answer an earlier query: kept on screen while the answer for what is typed
   * is on its way, so the list does not empty with every key, drawn faded, with nothing that
   * Enter would open.
   */
  stale: boolean
  /** The catalog's answer for what is typed is still on its way. */
  catalogPending: boolean
  /** The catalog could not be searched for what is typed; the library's results stand alone. */
  catalogFailed: boolean
  /** The search could not be made. */
  failed: boolean
  /** Asks again after a failure. */
  retry: () => void
  /** A search is being asked again (after Try again): its failure stays shown until the answer. */
  retrying: boolean
}

const noFacets: SearchFacets = {}
/** The library alone is cheap to search, so it is asked almost with every key; the catalog waits for a pause in typing. */
const LIBRARY_DEBOUNCE_MS = 60
const SEARCH_DEBOUNCE_MS = 250
const filterKey = ({ quality, decade, liked }: SearchFacets) => `${quality ?? ''}:${decade ?? ''}:${liked ? 'liked' : ''}`

/**
 * The library answers first, asked as the user types; the library and catalog together are asked
 * once typing pauses. Until an answer for what is typed arrives, the previous one stays, faded.
 */
export function useMergedSearch(typed: string, { active = true, playlists, facets = noFacets }: { active?: boolean; playlists?: readonly PlaylistSummary[]; facets?: SearchFacets } = {}): SearchState {
  const api = useApi()
  const queryClient = useQueryClient()
  const viewer = useViewer()
  const isExternal = useIsExternal()
  const filters = filterKey(facets)
  const term = typed.trim()
  // Initial deep links can use cached results immediately. Debounce the raw text before trimming.
  const asked = useDebounced(typed, SEARCH_DEBOUNCE_MS, typed).trim()
  const base = searchQuery(api, asked, facets)
  const query = useQuery({
    ...base,
    queryFn: ({ signal }) => {
      const wait = queryClient.getQueryData<SearchResponse>(base.queryKey)?.catalogStatus === 'pending' ? SEARCH_WAIT_MS : undefined
      return api.search.find({ q: asked, limit: 20, scope: 'server', ...facets, ...(wait ? { wait } : {}) }, { signal })
    },
    enabled: active && asked.length > 0,
    retry: 1,
    refetchInterval: ({ state }) => active && asked === term && state.data?.catalogStatus === 'pending' && !state.error && searchPendingRetryMs,
  })
  const exact = term.length > 0 && asked === term
  const combined = exact ? query.data : undefined
  const combinedFailed = exact && query.isError
  // Asked only ahead of the combined search. With facets that search is of the library alone, and
  // another kind of server has no catalog, so neither needs this one.
  const askedLibrary = useDebounced(typed, LIBRARY_DEBOUNCE_MS, typed).trim()
  const library = useQuery({
    queryKey: [...queryKeys.search(), 'library-first', askedLibrary],
    queryFn: ({ signal }) => api.search.find({ q: askedLibrary, limit: 20, scope: 'server', catalog: false }, { signal }),
    enabled: active && !isExternal && !hasSearchFacets(facets) && term.length > 0 && askedLibrary === term && asked !== term,
    staleTime: 60_000,
    retry: false,
  })
  const early = askedLibrary === term && !hasSearchFacets(facets) ? library.data : undefined
  const response = useMemo<SearchResponse | undefined>(
    () => combined ?? (term && early ? { ...early, catalogStatus: 'pending' } : undefined),
    [combined, early, term],
  )
  const failed = combinedFailed && !response
  const catalogPending = response?.catalogStatus === 'pending' && !combinedFailed
  const catalogFailed = response?.catalogStatus === 'failed' || (response?.catalogStatus === 'pending' && combinedFailed)
  const withPlaylists = !hasSearchFacets(facets)
  const current = useMemo(() => {
    if (!response) return null
    const options = { query: term, ...(playlists && withPlaylists ? { playlists: { query: term, items: playlists } } : {}) }
    return {
      term, filters, complete: !catalogPending,
      results: mergeSearch(response.library, response.catalog, viewer, options),
    }
  }, [term, response, catalogPending, playlists, viewer, filters, withPlaylists])

  // Show a small fast batch while the catalog is pending and lock those rows in place, so broader
  // catalog results (and any later refreshes for the same query) append underneath without jumping.
  const [order, setOrder] = useState<{ term: string; filters: string; keys: string[] } | null>(null)
  const steady = useMemo(() => {
    if (!current) return null
    const previous = order?.term === current.term && order.filters === current.filters ? order.keys : null
    const kept = progressiveOrder(current.results.items, previous, { pending: !current.complete, query: current.term })
    // Credits are listed under the results, which the catalog has yet to fill.
    const creditItems = current.complete ? current.results.creditItems : []
    return { ...current, results: { ...current.results, items: kept.items, creditItems }, order: kept.order }
  }, [current, order])
  if (steady && (order?.term !== steady.term || order.filters !== steady.filters || order.keys.join() !== steady.order.join())) {
    setOrder({ term: steady.term, filters: steady.filters, keys: steady.order })
  }

  // The last results shown, which stand in (faded) while the next query's are on their way.
  const [shown, setShown] = useState(steady)
  if (steady && steady !== shown) setShown(steady)

  const retry = useEventCallback(() => { void query.refetch() })
  const retrying = (failed || catalogFailed) && query.isFetching
  return useMemo(() => {
    const baseState = { catalogPending, retry, retrying, catalogFailed, failed }
    if (!term || failed) return { ...baseState, results: null, stale: false }
    if (steady) return { ...baseState, results: steady.results, stale: false }
    // An answer whose rows all waited for the catalog showed none, so the skeleton stays instead.
    const usable = shown && (shown.complete || shown.results.items.length > 0)
    if (usable && shown.filters === filters && shown.term !== term && continuesQuery(term, shown.term)) return { ...baseState, results: { ...shown.results, top: null }, stale: true }
    return { ...baseState, results: null, stale: false }
  }, [term, steady, shown, catalogPending, retry, retrying, filters, failed, catalogFailed])
}

/** Rows per page of one kind; the server answers at most 50. */
export const SEARCH_PAGE_SIZE = 30
/** The contract's largest offset. */
const lastOffset = 450

/** One page of a filter's results; it says what it answers, since another filter's or term's pages stand in while one loads. */
type Page = SearchResponse & { term: string; kind: SearchResultKind; filters: string; offset: number }

/**
 * One kind's results for a filter, page by page: each page is the library's and the
 * catalog's next `SEARCH_PAGE_SIZE` of that kind, ranked together. The last term's pages
 * stay (faded) while a new term's first page loads, when the new term is the old one typed on
 * or deleted back; another kind's pages or an unrelated term's never stand in. A page that
 * fails after the first stops the paging until it is asked for again (`moreFailed`).
 */
export function useSearchPages(typed: string, kind: SearchResultKind | null, facets: SearchFacets = noFacets) {
  const api = useApi()
  const queryClient = useQueryClient()
  const viewer = useViewer()
  const term = useDebounced(typed, SEARCH_DEBOUNCE_MS, typed).trim()
  const filters = filterKey(facets)
  const queryKey = useMemo(() => [...queryKeys.search(), 'combined-pages', kind, term, filters] as const, [kind, term, filters])
  const query = useInfiniteQuery({
    queryKey,
    enabled: kind !== null && term.length > 0,
    initialPageParam: 0,
    queryFn: async ({ pageParam: offset, signal }): Promise<Page> => {
      const existing = queryClient.getQueryData<InfiniteData<Page>>(queryKey)?.pages.find(page => page.offset === offset)
      const wait = existing?.catalogStatus === 'pending' ? SEARCH_WAIT_MS : undefined
      const params = { q: term, limit: SEARCH_PAGE_SIZE, type: kind!, offset, scope: 'server' as const, ...facets, ...(wait ? { wait } : {}) }
      return { ...await api.search.find(params, { signal }), term, kind: kind!, filters, offset }
    },
    getNextPageParam: (last: Page) => {
      const full = [last.library, last.catalog].some(answer => searchPageItems(answer, kind!).length >= SEARCH_PAGE_SIZE)
      const next = last.offset + SEARCH_PAGE_SIZE
      return last.catalogStatus !== 'pending' && full && next <= lastOffset ? next : undefined
    },
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) => term === typed.trim() && state.data?.pages.some(page => page.catalogStatus === 'pending') && !state.error && searchPendingRetryMs,
    staleTime: 60_000,
    retry: 1,
  })
  const answered = query.data?.pages[0]
  // Pages kept from another kind or an unrelated term answer nothing that is asked: none stand in.
  const related = answered !== undefined && answered.kind === kind && answered.filters === filters && (answered.term === typed.trim() || continuesQuery(typed.trim(), answered.term))
  const exact = related && answered.term === typed.trim() && !query.isPlaceholderData
  const catalogPending = query.data?.pages.some(page => page.catalogStatus === 'pending') ?? false
  const rawItems = useMemo(() => {
    const seen = new Set<string>()
    const list: SearchItem[] = []
    for (const page of query.data?.pages ?? []) {
      const merged = mergeSearch(page.library, page.catalog, viewer, { query: term })
      for (const item of searchItemsOfKind(merged, kind!)) {
        const key = searchItemKey(item)
        // The library's page and the catalog's are of separate lists: a later page can repeat a row.
        if (!seen.has(key)) {
          seen.add(key)
          list.push(item)
        }
      }
    }
    return list
  }, [query.data, viewer, kind, term])

  const [order, setOrder] = useState<{ kind: SearchResultKind; term: string; filters: string; keys: string[] } | null>(null)
  const steady = useMemo(() => {
    if (!exact || !kind) return null
    const previous = order?.kind === kind && order.term === term && order.filters === filters ? order.keys : null
    const pageCount = query.data?.pages.length ?? 1
    const limit = pageCount > 1 ? (previous?.length ?? 0) + FAST_SEARCH_LIMIT : FAST_SEARCH_LIMIT
    return progressiveOrder(rawItems, previous, { pending: catalogPending && !query.isError, limit, query: term })
  }, [exact, kind, order, term, filters, query.data?.pages.length, rawItems, catalogPending, query.isError])
  if (steady && kind && (order?.kind !== kind || order.term !== term || order.filters !== filters || order.keys.join() !== steady.order.join())) {
    setOrder({ kind, term, filters, keys: steady.order })
  }
  const items = steady ? steady.items : rawItems

  return {
    items: related ? items : null,
    /** The pages shown are another term's, kept while this one's load. */
    stale: query.isPlaceholderData || term !== typed.trim(),
    loading: query.isFetching && !query.isFetchingNextPage,
    loadingMore: query.isFetchingNextPage,
    hasMore: Boolean(query.hasNextPage),
    loadMore: () => void query.fetchNextPage(),
    failed: query.isError && !query.data,
    /**
     * The next page failed (after its one retry). The list stops asking for it as its end comes
     * into view, which would retry it without end, until `loadMore` is called again.
     */
    moreFailed: query.isFetchNextPageError,
    error: query.error,
    catalogPending: catalogPending && !query.isError,
    catalogFailed: (query.data?.pages.some(page => page.catalogStatus === 'failed') ?? false) || (catalogPending && query.isRefetchError),
    retry: () => void query.refetch(),
  }
}
