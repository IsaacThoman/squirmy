import type { DehydratedState } from '@tanstack/react-query';

type DehydratedQuery = DehydratedState['queries'][number];

/** Pages one item opens, as opposed to lists every launch shows. Each is saved under its own key. */
export function isDetailKey(key: readonly unknown[]): boolean {
  const [root, id] = key;
  return root === 'album' || root === 'artist' || root === 'track'
    || (root === 'playlists' && id !== 'list' && id !== 'folders')
    || (root === 'home' && (id === 'mix' || id === 'similar'));
}

export type CacheBudget = {
  /** Detail pages older than this are not kept. */
  detailMaxAgeMs: number;
  /** At most this many detail pages are kept, the most recently loaded first. */
  maxDetails: number;
  /** The kept pages' JSON together stays within this many characters (about bytes). */
  maxDetailsLength: number;
};

/** A saved detail page as the cache's index knows it: its query hash, when its data arrived, how long its JSON is. */
export type SavedPage = { hash: string; updatedAt: number; length: number };

/**
 * What to save for the next launch: each list with its first page only, so the saved lists stay
 * small enough to read before the first screen (the rest load as the user scrolls, as they do on
 * any refetch). Detail pages are left whole; `keptPages` says which stay saved.
 */
export function firstPagesOnly(state: DehydratedState): DehydratedState {
  return { ...state, queries: state.queries.map(query => isDetailKey(query.queryKey) ? query : firstPageOnly(query)) };
}

/**
 * Which detail pages stay saved: none older than the budget's age, then the most recently
 * loaded first, up to its count and its total length.
 */
export function keptPages(pages: readonly SavedPage[], now: number, budget: CacheBudget): SavedPage[] {
  const kept: SavedPage[] = [];
  let length = 0;
  for (const page of [...pages].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (now - page.updatedAt > budget.detailMaxAgeMs || kept.length >= budget.maxDetails) break;
    if (length + page.length > budget.maxDetailsLength) continue;
    length += page.length;
    kept.push(page);
  }
  return kept;
}

function firstPageOnly(query: DehydratedQuery): DehydratedQuery {
  const data = query.state.data as { pages?: unknown; pageParams?: unknown } | undefined;
  if (!data || !Array.isArray(data.pages) || !Array.isArray(data.pageParams) || data.pages.length <= 1) return query;
  return {
    ...query,
    state: { ...query.state, data: { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) } },
  };
}
