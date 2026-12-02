import { queryKeys, type AlbumDetail } from '@squirmy/contracts';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachLibraryStore } from '../library-store/registry';

const kept = vi.hoisted(() => new Map<string, string>());
vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItemAsync: async (key: string) => kept.get(key) ?? null,
    getItemSync: (key: string) => kept.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { kept.set(key, value); },
    removeItemAsync: async (key: string) => { kept.delete(key); },
    multiSet: async (pairs: [string, string][]) => { for (const [key, value] of pairs) kept.set(key, value); },
    multiRemove: async (keys: string[]) => { for (const key of keys) kept.delete(key); },
    getAllKeysAsync: async () => [...kept.keys()],
  },
}));
vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) } }));

const { forgetSavedPages, restorePages, saveCache, stopRestoring } = await import('./cache');

const buster = 'server|user';
const album = (id: string, title: string) => ({ id, title, discs: [], versions: [] }) as unknown as AlbumDetail;
const hashOf = (key: readonly unknown[]) => JSON.stringify(key);
const pageKeys = () => [...kept.keys()].filter(key => key.includes('.page:'));

/** A query made by a page: with the store's page as its initial data when the store has it. */
async function open(queryClient: QueryClient, id: string, stored?: AlbumDetail) {
  const observer = new QueryObserver(queryClient, {
    queryKey: queryKeys.album(id), queryFn: () => new Promise<AlbumDetail>(() => undefined),
    initialData: stored, initialDataUpdatedAt: 0,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  await Promise.resolve();
  unsubscribe();
  return queryClient.getQueryData<AlbumDetail>(queryKeys.album(id));
}

describe('the persisted page cache and the library store', () => {
  afterEach(() => {
    stopRestoring();
    kept.clear();
  });

  it('does not save the pages the store keeps, and the store’s page is the one a page opens with', async () => {
    const queryClient = new QueryClient();
    attachLibraryStore(queryClient, { patch: () => undefined, covers: key => key[0] === 'album' && key[1] === 'kept' });
    // An older copy of the store's album, saved before the store kept it, and another album.
    kept.set(`squirmy.query-cache.v4.index:${buster}`, JSON.stringify({ buster, pages: [[hashOf(queryKeys.album('kept')), Date.now() - 60_000, 10]] }));
    kept.set(`squirmy.query-cache.v4.page:${buster}:${hashOf(queryKeys.album('kept'))}`,
      JSON.stringify({ queryKey: queryKeys.album('kept'), queryHash: hashOf(queryKeys.album('kept')), state: { data: album('kept', 'old'), dataUpdatedAt: Date.now() - 60_000, status: 'success' } }));
    await restorePages(queryClient, buster);

    expect((await open(queryClient, 'kept', album('kept', 'from the store')))?.title).toBe('from the store');
    // Without the store's page (not read yet), the saved copy still opens the page.
    queryClient.removeQueries({ queryKey: queryKeys.album('kept') });
    expect((await open(queryClient, 'kept'))?.title).toBe('old');

    queryClient.setQueryData(queryKeys.album('elsewhere'), album('elsewhere', 'outside the library'));
    queryClient.setQueryData(queryKeys.album('kept'), album('kept', 'from the server'));
    saveCache(queryClient, buster).flush();
    await vi.waitFor(() => expect(pageKeys().some(key => key.endsWith(hashOf(queryKeys.album('elsewhere'))))).toBe(true));
    // The store's album is not written again: its page is the store's.
    const keptPage = `squirmy.query-cache.v4.page:${buster}:${hashOf(queryKeys.album('kept'))}`;
    expect(kept.get(keptPage)).toContain('"old"');
    // And the older copy goes once the store has it (the store's pulls do this).
    forgetSavedPages(key => key[0] === 'album' && key[1] === 'kept');
    await vi.waitFor(() => expect(kept.has(keptPage)).toBe(false));
  });
});
