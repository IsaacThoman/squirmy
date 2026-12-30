import { planChanges } from '@squirmy/client-core';
import { syncTrackKey, type SyncChanges, type SyncRows, type SyncSnapshotPage } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryStorage } from './database';
import type { Dirty, LibraryIndex } from './model';
import { LibraryStore, seqAfter, type SyncApi } from './store';
import { album, changes, id, library, LIKED_SONGS_ID, mix, page, playlist, track } from './testRows';

const timings = { snapshotDelayMs: 100, pullDelayMs: 10, saveDelayMs: 50, retryMs: 1000, retryMaxMs: 4000, likesResyncMs: 60_000 };

/** Storage that keeps what was written in memory, and can hand a saved index back. */
function memoryStorage(saved?: (index: LibraryIndex) => void) {
  const writes: { kind: 'save' | 'replace'; dirty?: Dirty; tracks: number }[] = [];
  const storage: LibraryStorage = {
    load: async index => {
      saved?.(index);
      index.takeDirty();
      return true;
    },
    save: async (index, dirty) => { writes.push({ kind: 'save', dirty, tracks: index.tracks.size }); },
    replace: async index => {
      index.takeDirty();
      writes.push({ kind: 'replace', tracks: index.tracks.size });
    },
    remove: async () => undefined,
  };
  return { storage, writes };
}

function fakeApi(pages: SyncSnapshotPage[], answers: SyncChanges[] = [], rows: SyncRows = { albums: [], artists: [], playlists: [], mixes: [], tracks: [] }) {
  const calls: string[] = [];
  const api: SyncApi = {
    snapshot: vi.fn(async ({ cursor }) => {
      calls.push(`snapshot ${cursor ?? ''}`);
      return pages[cursor ? Number(cursor) : 0]!;
    }),
    changes: vi.fn(async ({ since }) => {
      calls.push(`changes ${since}`);
      return answers.shift() ?? changes({ seq: since });
    }),
    tracks: vi.fn(async ({ keys }) => {
      calls.push(`tracks ${keys.length}`);
      return { tracks: keys.map((key: string) => track(key.split('|')[0]!.slice(-12).replace(/^0+/, ''), null)) };
    }),
    rows: vi.fn(async ({ albums }) => {
      calls.push(`rows ${albums.length}`);
      return rows;
    }),
  };
  return { api, calls };
}

const one = track('t1', 'al1');
const two = track('t2', null);
const firstPage = page({
  seq: '10', nextCursor: '1',
  library: library([id('al1'), id('pl1'), LIKED_SONGS_ID]),
  albums: [album('al1', [one])], tracks: [one],
});
const secondPage = page({
  seq: '10', playlists: [playlist('pl1', [two])], tracks: [two],
  likes: [{ id: two.id, key: syncTrackKey(two), likedAt: '2026-11-01T00:00:00.000Z' }],
});

describe('LibraryStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('compares log positions as numbers', () => {
    expect(seqAfter('10', '9')).toBe(true);
    expect(seqAfter('9', '10')).toBe(false);
    expect(seqAfter('10', '10')).toBe(false);
    expect(seqAfter('1', null)).toBe(true);
  });

  it('takes a snapshot a while after a first launch, then asks for what changed meanwhile', async () => {
    const { api, calls } = fakeApi([firstPage, secondPage]);
    const { storage, writes } = memoryStorage();
    const store = new LibraryStore(api, storage, timings);
    await store.start();
    expect(store.index.loaded).toBe(true);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toEqual(['snapshot ', 'snapshot 1', 'changes 10']);
    expect(store.index.album(id('al1'))!.discs[0]!.tracks[0]!.id).toBe(one.id);
    expect(store.index.playlist(id('pl1'))!.items[0]!.track).toEqual(two);
    expect(store.index.likedTracks()).toEqual([two]);
    expect(store.lastSync).toMatchObject({ kind: 'snapshot', pages: 2, tracks: 2 });
    // Written page by page, so a launch that ends meanwhile carries on from there.
    expect(writes.map(write => write.kind)).toEqual(['save', 'save', 'save']);
    store.stop();
  });

  it('carries on with a first snapshot a launch left unfinished', async () => {
    const { api, calls } = fakeApi([firstPage, secondPage]);
    const { storage } = memoryStorage(index => {
      index.addSnapshotPage(firstPage);
      index.snapshotCursor = '1';
    });
    const store = new LibraryStore(api, storage, timings);
    await store.start();
    expect(store.index.synced).toBe(false);
    // What the first page held opens already.
    expect(store.index.album(id('al1'))).toBeDefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toEqual(['snapshot 1', 'changes 10']);
    expect(store.index.synced).toBe(true);
    expect(store.index.likedTracks()).toEqual([two]);
    store.stop();
  });

  it('asks for changes when a message is past its position, once for a burst', async () => {
    const { api, calls } = fakeApi([firstPage, secondPage], [changes({ seq: '10' }), changes({ seq: '14' })]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    calls.length = 0;
    store.behind('9');
    store.behind(undefined);
    expect(calls).toEqual([]);
    store.behind('12');
    store.behind('13');
    store.behind('14');
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toEqual(['changes 10']);
    expect(store.index.seq).toBe('14');
    store.stop();
  });

  it('asks for the rows of new playlist items and tells open pages what a pull brought', async () => {
    const added = track('t7', null);
    const { api, calls } = fakeApi([firstPage, secondPage], [changes({ seq: '10' }), changes({ seq: '15', playlists: [playlist('pl1', [two, added])] })]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    const pulled: unknown[] = [];
    store.onPulled(value => pulled.push(value));
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    calls.length = 0;
    await store.pull();
    expect(calls).toEqual(['changes 10', 'tracks 1']);
    expect(store.index.playlist(id('pl1'))!.items.map(item => item.track.id)).toEqual([two.id, added.id]);
    expect(pulled.at(-1)).toEqual({ albums: [], playlists: [id('pl1')], mixes: [], askedAt: expect.any(Number) });
    store.stop();
  });

  it('takes a new snapshot when the server says the store is too far behind', async () => {
    const { api, calls } = fakeApi([firstPage, secondPage], [changes({ seq: '10' }), changes({ seq: '99', resync: true }), changes({ seq: '10' })]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    const before = store.index;
    calls.length = 0;
    const pulling = store.pull();
    await vi.advanceTimersByTimeAsync(10);
    await pulling;
    expect(calls).toEqual(['changes 10', 'snapshot ', 'snapshot 1', 'changes 10']);
    expect(store.index).not.toBe(before);
    store.stop();
  });

  it('saves the replacement rows before a failed catch-up can retry from the new sequence', async () => {
    const { api } = fakeApi([firstPage, secondPage]);
    vi.mocked(api.changes)
      .mockResolvedValueOnce(changes({ resync: true }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(changes({ seq: '12' }));
    const { storage, writes } = memoryStorage(index => index.addSnapshotPage(page({ seq: '1', library: library([]) })));
    const store = new LibraryStore(api, storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(1200);
    expect(store.index.seq).toBe('12');
    expect(api.changes).toHaveBeenLastCalledWith({ since: '10', library: firstPage.library!.hash });
    // Saving only the retry's delta would mark the empty library as up to date on relaunch.
    expect(writes[0]).toEqual({ kind: 'replace', tracks: 2 });
    expect(writes[1]).toMatchObject({ kind: 'save', dirty: { meta: true } });
    store.stop();
  });

  it('retries a failed full replacement before saving incremental changes', async () => {
    const { api } = fakeApi([firstPage, secondPage], [changes({ resync: true }), changes({ seq: '12' })]);
    const { storage, writes } = memoryStorage(index => index.addSnapshotPage(page({ seq: '1', library: library([]) })));
    vi.spyOn(storage, 'replace').mockImplementationOnce(async index => {
      index.takeDirty();
      throw new Error('database locked');
    });
    const store = new LibraryStore(api, storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(storage.replace).toHaveBeenCalledTimes(2);
    expect(writes).toEqual([{ kind: 'replace', tracks: 2 }]);
    expect(store.index.seq).toBe('12');
    store.stop();
  });

  it('includes an unsaved snapshot page in the next checkpoint after a write failure', async () => {
    const { api } = fakeApi([firstPage, secondPage]);
    const { storage, writes } = memoryStorage();
    vi.spyOn(storage, 'save').mockRejectedValueOnce(new Error('database locked'));
    const store = new LibraryStore(api, storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    const dirty = writes[0]!.dirty!;
    expect(dirty.library).toBe(true);
    expect(dirty.albums).toEqual(new Set([id('al1')]));
    expect(dirty.playlists).toEqual(new Set([id('pl1')]));
    expect(dirty.tracks).toEqual(new Set([syncTrackKey(one), syncTrackKey(two)]));
    store.stop();
  });

  it('still syncs when the socket opened before the saved rows were read', async () => {
    const { api, calls } = fakeApi([firstPage, secondPage]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    store.setLive(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toEqual([]);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toEqual(['snapshot ', 'snapshot 1', 'changes 10']);
    expect(store.index.synced).toBe(true);
    store.stop();
  });

  it('reads a saved library and only catches up', async () => {
    const { api, calls } = fakeApi([firstPage, secondPage], [changes({ seq: '20' })]);
    const { storage } = memoryStorage(index => {
      index.addSnapshotPage(firstPage);
      index.addSnapshotPage(secondPage);
    });
    const store = new LibraryStore(api, storage, timings);
    await store.start();
    store.setLive(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toEqual(['changes 10']);
    expect(store.freshAt()).toBe(Date.now());
    store.setLive(false);
    expect(store.freshAt()).toBeLessThanOrEqual(Date.now());
    store.stop();
  });

  it('patches at once and writes what changed a moment later', async () => {
    const { api } = fakeApi([firstPage, secondPage]);
    const { storage, writes } = memoryStorage();
    const store = new LibraryStore(api, storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    const listener = vi.fn();
    store.subscribe(listener);
    store.patch(planChanges([{ kind: 'patch', entity: 'track', id: one.id, fields: { rating: 5 } }]));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.index.album(id('al1'))!.discs[0]!.tracks[0]!.rating).toBe(5);
    await vi.advanceTimersByTimeAsync(60);
    expect(writes.at(-1)).toMatchObject({ kind: 'save' });
    expect([...writes.at(-1)!.dirty!.tracks]).toEqual([syncTrackKey(one)]);
    store.stop();
  });

  it('tries the first snapshot again after a failure', async () => {
    const { api } = fakeApi([firstPage, secondPage]);
    vi.mocked(api.snapshot).mockRejectedValueOnce(new Error('offline'));
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(store.index.synced).toBe(false);
    await vi.advanceTimersByTimeAsync(1100);
    expect(store.index.synced).toBe(true);
    store.stop();
  });

  it('asks for the rows of what the Library lists anew, once', async () => {
    const back = track('t9', 'al9');
    const { api, calls } = fakeApi([firstPage, secondPage], [
      changes({ seq: '10' }),
      // A scan re-added an album's files: the order names it, the change carries no row.
      changes({ seq: '11', library: { hash: 'h2', order: { recent: [id('al1'), id('pl1'), id('al9'), id('gone'), LIKED_SONGS_ID] } } }),
      changes({ seq: '12' }),
    ], { albums: [album('al9', [back])], artists: [], playlists: [], mixes: [], tracks: [back] });
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    calls.length = 0;
    await store.pull();
    expect(calls).toEqual(['changes 10', 'rows 2']);
    expect(api.rows).toHaveBeenLastCalledWith({ albums: [id('al9'), id('gone')], artists: [id('al9'), id('gone')], playlists: [id('al9'), id('gone')], mixes: [id('al9'), id('gone')] });
    expect(store.index.libraryItems('recent')!.map(item => item.kind)).toEqual(['album', 'playlist', 'album', 'liked']);
    expect(store.index.album(id('al9'))!.discs[0]!.tracks[0]!.id).toBe(back.id);
    // What the server would not answer is not asked for on every pull.
    calls.length = 0;
    await store.pull();
    expect(calls).toEqual(['changes 11']);
    store.stop();
  });

  it('hands the lists back to the server while its pulls fail, and tries again later', async () => {
    const { api, calls } = fakeApi([firstPage, secondPage]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    store.setLive(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(store.serves()).toBe(true);
    const fresh = store.freshAt();
    vi.mocked(api.changes).mockImplementation(async ({ since }) => {
      calls.push(`changes ${since}`);
      throw new Error('500');
    });
    calls.length = 0;
    await store.pull();
    expect(calls).toEqual(['changes 10']);
    expect(store.serves()).toBe(false);
    expect(store.freshAt()).toBeLessThanOrEqual(fresh);
    // Offline, what it holds is all there is.
    store.setLive(false);
    expect(store.serves()).toBe(true);
    store.setLive(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toEqual(['changes 10', 'changes 10']);
    // Each failure doubles the wait (2 s after the second, then 4 s), never past 4 s here.
    await vi.advanceTimersByTimeAsync(2000 + 4000 + 4000 + 20);
    expect(calls).toHaveLength(5);
    vi.mocked(api.changes).mockImplementation(async ({ since }) => changes({ seq: since }));
    await vi.advanceTimersByTimeAsync(4100);
    expect(store.serves()).toBe(true);
    store.stop();
  });

  it('takes a snapshot for likes that do not add up at most once an hour', async () => {
    const liked = { count: 5, latest: '2026-12-01T00:00:00.000Z' };
    const { api, calls } = fakeApi([firstPage, secondPage], [changes({ seq: '10' }), changes({ seq: '11', liked }), changes({ seq: '11' }), changes({ seq: '12', liked })]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    calls.length = 0;
    const first = store.pull();
    await vi.advanceTimersByTimeAsync(20);
    await first;
    expect(calls).toEqual(['changes 10', 'snapshot ', 'snapshot 1', 'changes 10']);
    // The counts still disagree an instant later: no second snapshot within the hour.
    calls.length = 0;
    await store.pull();
    expect(calls).toEqual(['changes 11']);
    store.stop();
  });

  it('is not current after a first snapshot the server already calls too old, and asks again', async () => {
    const { api, calls } = fakeApi([firstPage, secondPage], [changes({ seq: '99', resync: true })]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toEqual(['snapshot ', 'snapshot 1', 'changes 10']);
    expect(store.checkedAt).toBe(0);
    // It asks again on its own; a store that is too far behind then takes a new snapshot.
    await vi.advanceTimersByTimeAsync(1100);
    expect(calls.slice(3)).toEqual(['changes 10']);
    expect(store.checkedAt).toBeGreaterThan(0);
    store.stop();
  });

  it('asks once for song rows the server does not answer', async () => {
    const missing = track('t8', null);
    const { api, calls } = fakeApi([firstPage, secondPage], [changes({ seq: '10' }), changes({ seq: '11', playlists: [playlist('pl1', [two, missing])] })]);
    vi.mocked(api.tracks).mockResolvedValue({ tracks: [] });
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    calls.length = 0;
    await store.pull();
    await store.pull();
    expect(api.tracks).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['changes 10', 'changes 11']);
    store.stop();
  });

  it('says which pages it keeps current', async () => {
    const { api } = fakeApi([firstPage, secondPage]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    expect(store.covers(['album', id('al1')])).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(store.covers(['album', id('al1')])).toBe(true);
    expect(store.covers(['playlists', id('pl1')])).toBe(true);
    expect(store.covers(['playlists', 'list'])).toBe(false);
    expect(store.covers(['album', id('al1'), 'versions'])).toBe(false);
    store.stop();
  });

  it('syncs saved mixes, reports them in onPulled, and covers their query keys', async () => {
    const saved = mix('m1', [one]);
    const { api } = fakeApi([firstPage, secondPage], [
      changes({ seq: '10' }),
      changes({ seq: '11', mixes: [saved], library: { hash: 'h-mix', order: { played: [id('al1'), id('pl1'), saved.id, LIKED_SONGS_ID] } } }),
    ]);
    const pulled: string[][] = [];
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    store.onPulled(event => pulled.push(event.mixes));
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(store.covers(['home', 'mix', saved.id])).toBe(false);
    await store.pull();
    expect(store.covers(['home', 'mix', saved.id])).toBe(true);
    expect(store.index.mix(saved.id)?.tracks).toEqual([one]);
    expect(pulled.at(-1)).toEqual([saved.id]);
    store.stop();
  });

  it('keeps a local play above a stale sync response and reconciles after acknowledgment', async () => {
    const at = '2026-12-01T00:00:00.000Z';
    const confirmedAt = '2026-12-01T00:00:01.000Z';
    const { api } = fakeApi([firstPage, secondPage], [
      changes({ seq: '10' }),
      changes({ seq: '11', library: { hash: 'h-before', order: { played: [LIKED_SONGS_ID, id('al1'), id('pl1')] } } }),
      changes({ seq: '12', library: { hash: 'h-played', order: { played: [id('pl1'), LIKED_SONGS_ID, id('al1')] }, playedAt: { [id('pl1')]: confirmedAt } } }),
    ]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);
    let emits = 0;
    store.subscribe(() => { emits += 1; });

    const stale = store.pull();
    const settle = store.markPlayed({ context: { type: 'playlist', id: id('pl1'), title: 'pl1' }, at });
    expect(emits).toBe(1);
    expect(store.index.libraryItems('played')!.map(item => item.kind)).toEqual(['playlist', 'album', 'liked']);

    settle?.(true);
    await stale;
    expect(store.index.library!.hash).toBe('h-before');
    expect(store.index.libraryItems('played')!.map(item => item.kind)).toEqual(['playlist', 'liked', 'album']);
    expect(store.index.libraryItems('played')?.[0]?.playedAt).toBe(at);

    await store.pull();
    expect(store.index.library!.hash).toBe('h-played');
    expect(store.index.libraryItems('played')!.map(item => item.kind)).toEqual(['playlist', 'liked', 'album']);
    expect(store.index.libraryItems('played')?.[0]?.playedAt).toBe(confirmedAt);
    store.stop();
  });

  it('optimistically pins and unpins items and rolls back on failure', async () => {
    const { api } = fakeApi([firstPage, secondPage], [
      changes({ seq: '10' }),
      changes({ seq: '11', library: { hash: 'h-pinned', pins: [id('pl1')], order: { played: [id('al1'), LIKED_SONGS_ID] } } }),
    ]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);

    // Pinning moves the playlist to the front immediately with pinned: true.
    const settleFail = store.markPinned(id('pl1'), true);
    expect(store.index.libraryItems('played')!.map(item => [item.kind, item.pinned])).toEqual([
      ['playlist', true], ['album', false], ['liked', false],
    ]);

    // Rolling back restores the original order and unpinned state.
    settleFail?.(false);
    expect(store.index.libraryItems('played')!.map(item => [item.kind, item.pinned])).toEqual([
      ['album', false], ['playlist', false], ['liked', false],
    ]);

    // Confirmed pin stays pinned and reconciles cleanly with the pull.
    const settleOk = store.markPinned(id('pl1'), true);
    settleOk?.(true);
    await store.pull();
    expect(store.index.libraryItems('played')!.map(item => [item.kind, item.pinned])).toEqual([
      ['playlist', true], ['album', false], ['liked', false],
    ]);
    store.stop();
  });

  it('skips dropUnlisted and full scans on pure play-order and heart deltas, and recovers after interrupted hydration', async () => {
    const missingTrack = track('t8', null);
    const { api } = fakeApi([firstPage, secondPage], [
      changes({ seq: '10' }),
      // 1-play delta: reorders played without dropping any entity.
      changes({ seq: '11', library: { hash: 'h-played', order: { played: [id('pl1'), id('al1'), LIKED_SONGS_ID] } } }),
      // 1-heart delta: library is null, new like comes with its track.
      changes({ seq: '12', tracks: [one], likes: [{ id: one.id, key: syncTrackKey(one), likedAt: '2026-12-01T00:00:00.000Z' }] }),
      // Playlist updated with an unhydrated track; first api.tracks call fails, next pull recovers via full check.
      changes({ seq: '13', playlists: [playlist('pl1', [two, missingTrack])] }),
      changes({ seq: '13' }),
    ]);
    const store = new LibraryStore(api, memoryStorage().storage, timings);
    await store.start();
    await vi.advanceTimersByTimeAsync(200);

    const dropSpy = vi.spyOn(store.index, 'dropUnlisted');
    const missingRowsSpy = vi.spyOn(store.index, 'missingRows');

    // Play reorder: zero rows dropped -> dropUnlisted skipped.
    await store.pull();
    expect(dropSpy).not.toHaveBeenCalled();

    // Heart delta: library === null -> missingRows and dropUnlisted both skipped.
    missingRowsSpy.mockClear();
    await store.pull();
    expect(missingRowsSpy).not.toHaveBeenCalled();
    expect(dropSpy).not.toHaveBeenCalled();

    // Interrupted track hydration retries and recovers the missing track on the next pull.
    vi.mocked(api.tracks).mockRejectedValueOnce(new Error('network blip'));
    await store.pull();
    expect(store.index.playlist(id('pl1'))).toBeUndefined();
    await store.pull();
    expect(store.index.playlist(id('pl1'))?.items.map(item => item.track.id)).toEqual([two.id, missingTrack.id]);
    store.stop();
  });

  it('hydrates checkedAt from persisted syncedAt on cold launch before the first delta pull finishes', async () => {
    vi.setSystemTime(10_000_000);
    const persistedAt = 9_950_000;
    const { api, calls } = fakeApi([firstPage, secondPage], [changes({ seq: '20' })]);
    const { storage } = memoryStorage(index => {
      index.addSnapshotPage(firstPage);
      index.addSnapshotPage(secondPage);
      index.syncedAt = persistedAt;
    });
    const store = new LibraryStore(api, storage, timings);
    // Even if the socket connected before start() finished, freshAt() must report the persisted timestamp
    // (not now) until the startup catch-up pull completes.
    store.setLive(true);
    const observedFreshAt: number[] = [];
    store.subscribe(() => observedFreshAt.push(store.freshAt()));

    await store.start();
    expect(calls).toEqual([]);
    expect(store.checkedAt).toBe(persistedAt);
    expect(store.freshAt()).toBe(persistedAt);
    expect(observedFreshAt).toEqual([persistedAt]);

    // Once the delta pull completes, checkedAt advances to the pull completion time and freshAt tracks now.
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toEqual(['changes 10']);
    expect(store.checkedAt).toBe(10_000_000 + timings.pullDelayMs);
    expect(store.index.syncedAt).toBe(10_000_000 + timings.pullDelayMs);
    expect(store.freshAt()).toBe(Date.now());
    store.stop();
  });

  it.each([null, 0, -100, Number.NaN, 20_000_000])('ignores invalid persisted syncedAt (%s) on cold launch', async syncedAt => {
    vi.setSystemTime(10_000_000);
    const { api } = fakeApi([firstPage, secondPage]);
    const { storage } = memoryStorage(index => {
      index.addSnapshotPage(firstPage);
      index.addSnapshotPage(secondPage);
      index.syncedAt = syncedAt;
    });
    const store = new LibraryStore(api, storage, timings);
    await store.start();
    expect(store.checkedAt).toBe(0);
    expect(store.freshAt()).toBe(0);
    store.stop();
  });

  it('does not hydrate checkedAt from syncedAt when a first snapshot is still incomplete', async () => {
    vi.setSystemTime(10_000_000);
    const { api } = fakeApi([firstPage, secondPage]);
    const { storage } = memoryStorage(index => {
      index.addSnapshotPage(firstPage);
      index.snapshotCursor = '1';
      index.syncedAt = 9_950_000;
    });
    const store = new LibraryStore(api, storage, timings);
    await store.start();
    expect(store.index.synced).toBe(false);
    expect(store.checkedAt).toBe(0);
    store.stop();
  });
});
