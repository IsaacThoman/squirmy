import { queryKeys } from '@squirmy/contracts/runtime';
import type { AlbumDetail } from '@squirmy/contracts';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { syncPulledQueries } from './LibraryStoreProvider';
import type { LibraryStorage } from './database';
import { LibraryStore } from './store';
import { album, changes, id, library, LIKED_SONGS_ID, page, playlist, track } from './testRows';

vi.mock('../account/AccountProvider', () => ({ useAccount: () => ({ state: { status: 'signedOut' }, api: null }) }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ socket: null, onInvalidate: () => () => undefined, onChanges: () => () => undefined }) }));
vi.mock('./database', () => ({ libraryStorage: vi.fn() }));
vi.mock('../data/cache', () => ({ forgetSavedPageKeys: vi.fn() }));

describe('syncPulledQueries', () => {
  it('walks open queries instead of hashing thousands of pulled IDs after a snapshot', async () => {
    const one = track('t1', 'al1');
    const two = track('t2', null);
    const snap = page({
      seq: '10',
      library: library([id('al1'), id('pl1'), LIKED_SONGS_ID]),
      albums: [album('al1', [one])],
      playlists: [playlist('pl1', [two])],
      tracks: [one, two],
    });
    const storage: LibraryStorage = {
      load: async index => {
        index.addSnapshotPage(snap);
        index.takeDirty();
        return true;
      },
      save: async () => undefined,
      replace: async () => undefined,
      remove: async () => undefined,
    };
    const store = new LibraryStore(
      { snapshot: async () => snap, changes: async () => changes({ seq: '10' }), tracks: async () => ({ tracks: [] }), rows: async () => ({ albums: [], artists: [], playlists: [], mixes: [], tracks: [] }) },
      storage,
      { snapshotDelayMs: 0, pullDelayMs: 0, saveDelayMs: 0, retryMs: 1000, retryMaxMs: 5000, likesResyncMs: 60_000 },
    );
    await store.start();

    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, staleTime: Infinity } } });
    const cachedKey = queryKeys.album(id('al1'));
    queryClient.setQueryData<AlbumDetail>(cachedKey, {
      ...store.index.album(id('al1'))!,
      title: 'Stale title',
      versions: [{ id: 'v1' } as never],
      moreBy: { artist: { id: 'a', name: 'A' }, albums: [] },
    }, { updatedAt: 100 });

    const getQueryStateSpy = vi.spyOn(queryClient, 'getQueryState');
    const manyAlbums = [id('al1'), ...Array.from({ length: 5000 }, (_, i) => `extra-${i}`)];
    syncPulledQueries(queryClient, store, { albums: manyAlbums, playlists: [], mixes: [], askedAt: 200 });

    // Walked open queries (1 query) instead of calling getQueryState 5,001 times.
    expect(getQueryStateSpy).not.toHaveBeenCalled();
    const updated = queryClient.getQueryData<AlbumDetail>(cachedKey);
    expect(updated?.title).toBe(store.index.album(id('al1'))?.title);
    expect(updated?.versions).toHaveLength(1);
    store.stop();
  });
});
