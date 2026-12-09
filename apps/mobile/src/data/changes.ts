import { patchEntities, type ChangePlan } from '@squirmy/client-core';
import type { QueryClient } from '@tanstack/react-query';
import { libraryStoreOf } from '../library-store/registry';

/**
 * Applies the server's `changes` (planned by client-core's `planChanges`) to the query
 * cache: values they carry are set on every cached copy of the entity in place, so rows
 * turn gray or playable and hearts and library marks follow without a list moving or being
 * fetched again; an entity's own page is refetched when only it shows what changed; a page
 * whose entity is gone is reset, so it says so instead of keeping the old copy. The library
 * store takes the patches too.
 */
export function applyChanges(
  queryClient: QueryClient,
  plan: ChangePlan,
  { own, refetch }: { own: boolean; refetch?: (keys: readonly (readonly unknown[])[]) => void },
): void {
  // The library kept on the device shows the same hearts, ratings and availability.
  if (plan.patches.size > 0) libraryStoreOf(queryClient)?.patch(plan);
  if (plan.patches.size > 0) {
    for (const query of queryClient.getQueryCache().getAll()) {
      const data = query.state.data;
      if (data === undefined) continue;
      const patched = patchEntities(data, plan.patches);
      // Keeps the time the data was loaded: a patch does not make the rest of it fresh.
      if (patched !== data) queryClient.setQueryData(query.queryKey, patched, { updatedAt: query.state.dataUpdatedAt });
    }
  }
  // As with invalidations, this device's own change is only marked stale; another device's
  // updates go through `ChangeRefetch` when supplied so off-screen screens wait until shown.
  if (!own && refetch && plan.refetch.length) refetch(plan.refetch);
  else for (const queryKey of plan.refetch) void queryClient.invalidateQueries({ queryKey, refetchType: own ? 'none' : 'active' });
  for (const queryKey of plan.gone) void queryClient.resetQueries({ queryKey });
}
