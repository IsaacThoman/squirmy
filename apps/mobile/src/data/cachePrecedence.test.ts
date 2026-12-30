import { planChanges } from '@squirmy/client-core';
import { queryKeys, type AlbumDetail } from '@squirmy/contracts';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachLibraryStore } from '../library-store/registry';
import { applyChanges } from './changes';

const kept = vi.hoisted(() => new Map<string, string>());
const write = vi.hoisted(() => vi.fn(async (key: string, value: string) => { kept.set(key, value); }));
vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItemAsync: async (key: string) => kept.get(key) ?? null,
    getItemSync: (key: string) => kept.get(key) ?? null,
    setItemAsync: write,
    removeItemAsync: async (key: string) => { kept.delete(key); },
    // As on the phone, where their exclusive transaction finds the database locked by the lists' write.
    multiSet: async () => { throw new Error('Error code 5: database is locked'); },
    multiRemove: async () => { throw new Error('Error code 5: database is locked'); },
    getAllKeysAsync: async () => [...kept.keys()],
  },
}));
vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) } }));

const { cacheMaxAgeMs, forgetSavedPageKeys, forgetSavedPages, removeCache, restoreCache, restorePages, saveCache, stopRestoring } = await import('./cache');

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

/** Hold one SQLite write while a switch or a second save is queued. */
function delayWrite() {
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  write.mockImplementationOnce(async (key, value) => {
    started.resolve();
    await gate.promise;
    kept.set(key, value);
  });
  return { started: started.promise, finish: gate.resolve };
}

/** Fail before releasing the gate if a list read waits on the held write. */
async function restoreWhileWriting(client: QueryClient, account: string) {
  const nextTurn = new Promise(resolve => setImmediate(() => resolve('still waiting')));
  expect(await Promise.race([restoreCache(client, account), nextTurn])).toBeUndefined();
}

/** The album's answer, saved on an earlier launch. */
function saveAnswer() {
  kept.set(`squirmy.query-cache.v4.index:${buster}`, JSON.stringify({ buster, pages: [[hashOf(keptAlbum), Date.now() - 60_000, 10]] }));
  kept.set(savedKey, JSON.stringify({ queryKey: keptAlbum, queryHash: hashOf(keptAlbum), state: { data: answer, dataUpdatedAt: Date.now() - 60_000, status: 'success' } }));
}

describe('the persisted page cache and the library store', () => {
  afterEach(() => {
    stopRestoring();
    kept.clear();
    write.mockClear();
    vi.useRealTimers();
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

  it('can reopen a new page offline after switching away before the scheduled save', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    await restorePages(client, buster);
    const saver = saveCache(client, buster);
    client.setQueryData(keptAlbum, answer);

    // AccountProvider releases the old account synchronously before opening another one.
    saver.flush();
    stopRestoring();
    client.clear();
    await vi.advanceTimersByTimeAsync(0);
    expect(kept.has(savedKey)).toBe(true);
    await restorePages(client, 'server|other');
    expect(await open(client, 'kept')).toBeUndefined();

    stopRestoring();
    client.clear();
    await restorePages(client, buster);
    expect(await open(client, 'kept')).toEqual(answer);
  });

  it('finishes queued writes before reopening or removing the same account', async () => {
    const client = new QueryClient();
    await restorePages(client, buster);
    client.setQueryData(keptAlbum, answer);
    saveCache(client, buster).flush();
    stopRestoring();
    client.clear();
    await restorePages(client, buster);
    expect(await open(client, 'kept')).toEqual(answer);

    client.setQueryData(queryKeys.album('second'), album('second', 'Another page'));
    saveCache(client, buster).flush();
    stopRestoring();
    client.clear();
    removeCache(buster);
    await restorePages(client, buster);
    expect(kept.size).toBe(0);
  });

  it('restores Home on an immediate switch back without waiting for a delayed flush', async () => {
    const client = new QueryClient();
    const home = { sections: [{ id: 'jump-back-in', items: [] }] };
    const delayed = delayWrite();
    client.setQueryData(queryKeys.home(), home);
    saveCache(client, buster).flush();
    stopRestoring();
    client.clear();
    await delayed.started;
    try {
      await restoreWhileWriting(client, 'server|other');
      expect(client.getQueryData(queryKeys.home())).toBeUndefined();
      await restoreWhileWriting(client, buster);
      expect(kept.size).toBe(0);
      expect(client.getQueryData(queryKeys.home())).toEqual(home);
    } finally {
      delayed.finish();
      await restorePages(client, buster);
    }
    client.clear();
    await restoreCache(client, buster);
    expect(client.getQueryData(queryKeys.home())).toEqual(home);
  });

  it('uses the latest queued lists and immediately hides them when the account is removed', async () => {
    const client = new QueryClient();
    const first = delayWrite();
    const second = delayWrite();
    client.setQueryData(queryKeys.home(), { revision: 1 });
    saveCache(client, buster).flush();
    await first.started;
    client.setQueryData(queryKeys.home(), { revision: 2 });
    saveCache(client, buster).flush();
    first.finish();
    await second.started;
    try {
      // Finishing the older write cannot discard the newer snapshot or a queued removal.
      client.clear();
      await restoreWhileWriting(client, buster);
      expect.soft(client.getQueryData(queryKeys.home())).toEqual({ revision: 2 });
      client.clear();
      removeCache(buster);
      await restoreWhileWriting(client, buster);
      expect(client.getQueryData(queryKeys.home())).toBeUndefined();
    } finally {
      second.finish();
      await restorePages(client, buster);
    }
    expect(kept.size).toBe(0);
  });

  it('falls back to disk once a queued list write fails', async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.home(), { revision: 1 });
    saveCache(client, buster).flush();
    await restorePages(client, buster);
    write.mockRejectedValueOnce(new Error('Disk full'));
    client.setQueryData(queryKeys.home(), { revision: 2 });
    saveCache(client, buster).flush();
    client.clear();
    await restorePages(client, buster);
    await restoreCache(client, buster);
    expect(client.getQueryData(queryKeys.home())).toEqual({ revision: 1 });
  });

  it('writes the index for each save and drop before publishing later pages', async () => {
    const client = new QueryClient();
    const second = queryKeys.album('second');
    await restorePages(client, buster);
    const delayed = delayWrite();
    client.setQueryData(keptAlbum, answer);
    saveCache(client, buster).flush();
    await delayed.started;
    client.removeQueries({ queryKey: keptAlbum });
    forgetSavedPageKeys([keptAlbum]);
    client.setQueryData(second, album('second', 'Second page'));
    saveCache(client, buster).flush();
    delayed.finish();
    await restorePages(client, buster);

    const indexes = write.mock.calls
      .filter(([key]) => key === `squirmy.query-cache.v4.index:${buster}`)
      .map(([, value]) => JSON.parse(value).pages.map(([hash]: [string]) => hash));
    expect(indexes).toEqual([[hashOf(keptAlbum)], [], [hashOf(second)]]);
    expect(pageKeys()).toEqual([`squirmy.query-cache.v4.page:${buster}:${hashOf(second)}`]);
  });

  it('saves a realtime heart patch without changing the page’s original fetch time', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    await restorePages(client, buster);
    const saver = saveCache(client, buster);
    client.setQueryData(keptAlbum, { ...answer, liked: false });
    const fetchedAt = client.getQueryState(keptAlbum)!.dataUpdatedAt;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kept.get(savedKey)).toContain('"liked":false');
    applyChanges(client, planChanges([
      { kind: 'patch', entity: 'album', id: 'kept', fields: { liked: true } },
    ]), { own: false });
    expect(client.getQueryData(keptAlbum)).toMatchObject({ liked: true });
    expect(client.getQueryState(keptAlbum)?.dataUpdatedAt).toBe(fetchedAt);
    await vi.advanceTimersByTimeAsync(10_000);
    saver.stop();

    stopRestoring();
    client.clear();
    await restorePages(client, buster);
    expect(await open(client, 'kept')).toMatchObject({ liked: true });
    expect(client.getQueryState(keptAlbum)?.dataUpdatedAt).toBe(fetchedAt);
  });

  it.each([true, false])('keeps an unconfirmed block change (%s) off disk while saving a confirmed heart', async blocked => {
    const client = new QueryClient();
    const key = queryKeys.track('track');
    const song = { id: 'track', blocked: !blocked, liked: false };
    await restorePages(client, buster);
    client.setQueryData(key, song);
    saveCache(client, buster).flush();
    stopRestoring();
    client.clear();
    await restorePages(client, buster);
    client.getQueryCache().build(client, { queryKey: key });
    expect(client.getQueryData(key)).toEqual(song);

    applyChanges(client, planChanges([
      { kind: 'patch', entity: 'track', id: song.id, fields: { blocked } },
    ]), { own: true, provisional: true });
    applyChanges(client, planChanges([
      { kind: 'patch', entity: 'track', id: song.id, fields: { liked: true } },
    ]), { own: false });
    saveCache(client, buster).flush();
    expect(client.getQueryData(key)).toEqual({ ...song, blocked, liked: true });
    stopRestoring();
    client.clear();
    await restorePages(client, buster);
    client.getQueryCache().build(client, { queryKey: key });
    expect(client.getQueryData(key)).toEqual({ ...song, liked: true });
  });

  it('persists a block once confirmed, even if a background save ran while two songs were pending', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const songs = [{ id: 'one', blocked: false }, { id: 'two', blocked: false }];
    const block = (id: string) => planChanges([{ kind: 'patch', entity: 'track', id, fields: { blocked: true } }]);
    await restorePages(client, buster);
    const saver = saveCache(client, buster);
    client.setQueryData(keptAlbum, { ...answer, songs });
    applyChanges(client, block('one'), { own: true, provisional: true });
    applyChanges(client, block('two'), { own: true, provisional: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect.soft(JSON.parse(kept.get(savedKey)!).state.data.songs).toEqual(songs);
    applyChanges(client, block('one'), { own: true });
    saver.flush();
    stopRestoring();
    client.clear();
    await restorePages(client, buster);
    expect(await open(client, 'kept')).toMatchObject({ songs: [{ id: 'one', blocked: true }, { id: 'two', blocked: false }] });
  });

  it('never writes the guest link or its QR code to offline storage', async () => {
    const client = new QueryClient();
    await restorePages(client, buster);
    client.setQueryData(queryKeys.home(), { sections: [] });
    client.setQueryData(queryKeys.jamLink('session'), { url: 'https://host/jam/secret', qrCodeDataUrl: 'data:secret-code' });
    saveCache(client, buster).flush();
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    expect([...kept.values()].join('')).not.toContain('secret');
  });

  it('forgets a saved page when asked', async () => {
    const queryClient = new QueryClient();
    saveAnswer();
    await restorePages(queryClient, buster);
    forgetSavedPages(key => key[0] === 'album' && key[1] === 'kept');
    await vi.waitFor(() => expect(kept.has(savedKey)).toBe(false));
  });

  it('forgets exact saved page keys without JSON-parsing every cached hash', async () => {
    const queryClient = new QueryClient();
    saveAnswer();
    await restorePages(queryClient, buster);
    const parse = vi.spyOn(JSON, 'parse');
    forgetSavedPageKeys([queryKeys.playlist('missing'), keptAlbum]);
    expect(parse).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(kept.has(savedKey)).toBe(false));
    parse.mockRestore();
  });

  it('skips list writes on detail-only saves, keeps hydration state, and renews the list cache at expiry', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const homeKey = queryKeys.home();
    const home = { sections: [{ id: 'jump-back-in', items: [{ kind: 'liked' }] }] };
    const listsKey = `squirmy.query-cache.v3.lists:${buster}`;
    const listWrites = () => write.mock.calls.filter(([key]) => key === listsKey);
    await restorePages(client, buster);
    const saver = saveCache(client, buster);
    try {
      client.setQueryData(homeKey, home);
      const updatedAt = client.getQueryState(homeKey)?.dataUpdatedAt;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(listWrites()).toHaveLength(1);
      const [header, line] = kept.get(listsKey)!.split('\n').map(value => JSON.parse(value));
      expect(line).toMatchObject({ dehydratedAt: header.timestamp, state: { data: home, dataUpdatedAt: updatedAt } });

      client.setQueryData(queryKeys.album('first'), album('first', 'New page'));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(pageKeys()).toHaveLength(1);
      expect(listWrites()).toHaveLength(1);
      const restored = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
      await restoreCache(restored, buster);
      expect(restored.getQueryData(homeKey)).toEqual(home);

      client.setQueryData(homeKey, { sections: [] });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(listWrites()).toHaveLength(2);
      vi.setSystemTime(Date.now() + cacheMaxAgeMs);
      client.setQueryData(queryKeys.album('second'), album('second', 'Another page'));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(listWrites()).toHaveLength(3);
    } finally {
      saver.stop();
    }
  });

  it('skips re-serializing unchanged detail pages already persisted in the index', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    await restorePages(client, buster);
    const first = album('first', 'Unchanged Album Sentinel');
    const second = album('second', 'Changed Album');
    client.setQueryData(queryKeys.album('first'), first);
    client.setQueryData(queryKeys.album('second'), second);
    saveCache(client, buster).flush();
    await vi.waitFor(() => expect(pageKeys()).toHaveLength(2));

    // Only `second` changes on a subsequent save; `first` must not be re-stringified or rewritten.
    write.mockClear();
    const realStringify = JSON.stringify;
    let firstSerializations = 0;
    const stringifySpy = vi.spyOn(JSON, 'stringify').mockImplementation((value, replacer, space) => {
      if (value === first) firstSerializations += 1;
      return realStringify(value, replacer as never, space as never);
    });
    try {
      client.setQueryData(queryKeys.album('second'), album('second', 'Changed Album v2'));
      saveCache(client, buster).flush();
      await vi.waitFor(() => expect(write).toHaveBeenCalled());
      expect(firstSerializations).toBe(0);
      expect(pageKeys()).toHaveLength(2);
      expect(kept.get(`squirmy.query-cache.v4.page:${buster}:${hashOf(queryKeys.album('first'))}`)).toContain('Unchanged Album Sentinel');
      expect(kept.get(`squirmy.query-cache.v4.page:${buster}:${hashOf(queryKeys.album('second'))}`)).toContain('Changed Album v2');
    } finally {
      stringifySpy.mockRestore();
    }
  });
});
