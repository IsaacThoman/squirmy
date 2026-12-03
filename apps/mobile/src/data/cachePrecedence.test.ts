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
    // As on the phone, where their exclusive transaction finds the database locked by the lists' write.
    multiSet: async () => { throw new Error('Error code 5: database is locked'); },
    multiRemove: async () => { throw new Error('Error code 5: database is locked'); },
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

const keptAlbum = queryKeys.album('kept');
const savedKey = `squirmy.query-cache.v4.page:${buster}:${hashOf(keptAlbum)}`;
const answer = { ...album('kept', 'old'), versions: [album('other', 'Deluxe')], moreBy: { artist: { id: 'r', name: 'Low Hum' }, albums: [album('more', 'Later')] } };

/** The album's answer, saved on an earlier launch. */
function saveAnswer() {
  kept.set(`squirmy.query-cache.v4.index:${buster}`, JSON.stringify({ buster, pages: [[hashOf(keptAlbum), Date.now() - 60_000, 10]] }));
  kept.set(savedKey, JSON.stringify({ queryKey: keptAlbum, queryHash: hashOf(keptAlbum), state: { data: answer, dataUpdatedAt: Date.now() - 60_000, status: 'success' } }));
}

describe('the persisted page cache and the library store', () => {
  afterEach(() => {
    stopRestoring();
    kept.clear();
  });

  it('opens a library album with the store’s songs and the saved answer’s other versions and More by', async () => {
    const queryClient = new QueryClient();
    attachLibraryStore(queryClient, { patch: () => undefined, covers: key => key[0] === 'album' && key[1] === 'kept' });
    saveAnswer();
    await restorePages(queryClient, buster);

    const opened = await open(queryClient, 'kept', album('kept', 'from the store'));
    expect(opened?.title).toBe('from the store');
    expect(opened?.versions).toEqual(answer.versions);
    expect(opened?.moreBy).toEqual(answer.moreBy);
    // Still the store's time: the page asks the server as before.
    expect(queryClient.getQueryState(keptAlbum)?.dataUpdatedAt).toBe(0);
    // Without the store's page (not read yet), the saved copy opens the page whole.
    queryClient.removeQueries({ queryKey: keptAlbum });
    expect((await open(queryClient, 'kept'))?.title).toBe('old');
  });

  it('keeps a library album’s saved answer while the page holds only the store’s copy, and saves the next answer', async () => {
    const queryClient = new QueryClient();
    attachLibraryStore(queryClient, { patch: () => undefined, covers: key => key[0] === 'album' && key[1] === 'kept' });
    saveAnswer();
    await restorePages(queryClient, buster);
    await open(queryClient, 'kept', album('kept', 'from the store'));
    queryClient.setQueryData(queryKeys.album('elsewhere'), album('elsewhere', 'outside the library'));
    saveCache(queryClient, buster).flush();
    await vi.waitFor(() => expect(pageKeys().some(key => key.endsWith(hashOf(queryKeys.album('elsewhere'))))).toBe(true));
    expect(kept.get(savedKey)).toContain('"old"');

    // The server's answer is saved, for its versions, though the store keeps the album.
    queryClient.setQueryData(keptAlbum, { ...answer, title: 'from the server' });
    saveCache(queryClient, buster).flush();
    await vi.waitFor(() => expect(kept.get(savedKey)).toContain('"from the server"'));
  });

  it('forgets a saved page when asked', async () => {
    const queryClient = new QueryClient();
    saveAnswer();
    await restorePages(queryClient, buster);
    forgetSavedPages(key => key[0] === 'album' && key[1] === 'kept');
    await vi.waitFor(() => expect(kept.has(savedKey)).toBe(false));
  });
});
