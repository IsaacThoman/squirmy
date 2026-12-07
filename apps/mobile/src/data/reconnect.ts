import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';
import { isHeld, queryVisibility } from '../screenVisibility';

/** Answers that do not change while the app is away, or that are asked again anyway. */
const unchanging = new Set(['search', 'lyrics', 'track']);

const isPaged = (data: unknown): data is InfiniteData<unknown> =>
  Boolean(data && typeof data === 'object' && Array.isArray((data as InfiniteData<unknown>).pages));

/**
 * The socket was down, so `invalidate` messages may have been missed. Everything is marked
 * stale, so each screen refetches when it is next shown; front screens refetch at once, except
 * searches and lyrics; mounted hidden root tabs (`warm`) are handed to `onWarm` to refresh calmly
 * in the background; frozen pushed screens refetch when they come back (`showScreen`). A list no
 * screen shows keeps just its first page, so showing it again is one request rather than one per
 * page loaded before; one a mounted screen holds keeps its pages, so that screen's list does not
 * shrink under it.
 * Pages `covered` by the library store are left to it: it asks for what changed meanwhile.
 */
export function refreshAfterReconnect(
  queryClient: QueryClient,
  covered: (key: readonly unknown[]) => boolean = () => false,
  onWarm?: (queries: Query[]) => void,
): Promise<void> {
  for (const query of queryClient.getQueryCache().getAll()) {
    const data = query.state.data;
    if (query.isActive() || isHeld(query.queryHash) || !isPaged(data) || data.pages.length <= 1) continue;
    queryClient.setQueryData(query.queryKey, { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
      { updatedAt: query.state.dataUpdatedAt });
  }
  const shouldRefresh = (query: Query) => !unchanging.has(String(query.queryKey[0])) && !covered(query.queryKey);
  // Pages the library store keeps current get the changes they missed from it.
  return queryClient.invalidateQueries({
    refetchType: 'none',
    predicate: (query: Query) => !covered(query.queryKey),
  }).then(() => {
    const front = queryClient.refetchQueries({
      type: 'active',
      predicate: (query: Query) => shouldRefresh(query) && queryVisibility(query.queryHash) === 'front',
    });
    if (onWarm) {
      const warm = queryClient.getQueryCache().findAll({
        type: 'active',
        predicate: (query: Query) => shouldRefresh(query) && queryVisibility(query.queryHash) === 'warm',
      });
      if (warm.length) onWarm(warm);
    }
    return front;
  });
}
