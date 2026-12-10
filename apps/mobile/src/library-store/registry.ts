import type { ChangePlan, OptimisticCollectionPlay, PlayedCollection } from '@squirmy/client-core';
import type { HomeItem } from '@squirmy/contracts';
import type { QueryClient } from '@tanstack/react-query';

/** What the data layer asks of the library store that keeps the same account as a query client. */
export type PatchTarget = {
  /** Sets what `applyChanges` set on cached answers on the store's rows too. */
  patch: (plan: ChangePlan) => void;
  /** Whether the store keeps the page under `key` current itself, so a reconnect need not fetch it. */
  covers: (key: readonly unknown[]) => boolean;
  /** Optimistically bumps a library collection to the front of Recently played when playback starts here. */
  markPlayed?: (play: OptimisticCollectionPlay) => ((ok: boolean) => void) | undefined;
  /** Looks up a library collection as a `HomeItem` for optimistic Jump back in updates. */
  homeItem?: (played: PlayedCollection) => HomeItem | undefined;
};

const stores = new WeakMap<QueryClient, PatchTarget>();

/** Files `store` under `queryClient` until the returned function is called. */
export function attachLibraryStore(queryClient: QueryClient, store: PatchTarget): () => void {
  stores.set(queryClient, store);
  return () => {
    if (stores.get(queryClient) === store) stores.delete(queryClient);
  };
}

/** The library store running beside `queryClient`, if any. */
export function libraryStoreOf(queryClient: QueryClient): PatchTarget | undefined {
  return stores.get(queryClient);
}
