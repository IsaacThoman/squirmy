import type { DehydratedState, Query, QueryClient } from '@tanstack/react-query';

// Query identity changes when the account is cleared, even if the next account has the same keys.
const pending = new WeakMap<Query, () => unknown>();

/** While an edit is optimistic, only the last confirmed value can survive a restart or switch. */
export function persistConfirmed(client: QueryClient, key: readonly unknown[], confirmed: () => unknown): () => void {
  const query = client.getQueryCache().find({ queryKey: key, exact: true });
  if (query) pending.set(query, confirmed);
  return () => {
    if (query && pending.get(query) === confirmed) pending.delete(query);
  };
}

/** Keep optimistic values on screen. A saved snapshot needs a refresh in case the edit went through. */
export function confirmedState(client: QueryClient, state: DehydratedState): DehydratedState {
  const cache = client.getQueryCache();
  state.queries = state.queries.filter(saved => {
    const query = cache.get(saved.queryHash);
    const confirmed = query && pending.get(query);
    if (!confirmed) return true;
    const data = confirmed();
    if (data === undefined) return false;
    saved.state = { ...saved.state, data, isInvalidated: true };
    return true;
  });
  return state;
}
