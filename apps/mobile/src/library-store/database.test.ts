import { planChanges } from '@squirmy/client-core';
import { syncTrackKey, type SyncAlbum, type SyncPlaylist, type TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryIndex } from './model';
import { LibraryStore } from './store';
import { album, artist, id, library, LIKED_SONGS_ID, mix, playlist, track } from './testRows';

type TableState = {
  sync_state: Map<string, { seq: string | null; library: string | null; snapshot_cursor: string | null; synced_at: number }>;
  albums: Map<string, Map<string, string>>;
  artists: Map<string, Map<string, string>>;
  playlists: Map<string, Map<string, { data: string; items: string }>>;
  mixes: Map<string, Map<string, string>>;
  tracks: Map<string, Map<string, string>>;
  likes: Map<string, Map<string, { id: string; key: string; liked_at: string }>>;
};

function emptyState(): TableState {
  return {
    sync_state: new Map(),
    albums: new Map(),
    artists: new Map(),
    playlists: new Map(),
    mixes: new Map(),
    tracks: new Map(),
    likes: new Map(),
  };
}

function cloneState(state: TableState): TableState {
  const cloneNested = <V>(src: Map<string, Map<string, V>>) =>
    new Map([...src.entries()].map(([account, rows]) => [account, new Map(rows)]));
  return {
    sync_state: new Map(state.sync_state),
    albums: cloneNested(state.albums),
    artists: cloneNested(state.artists),
    playlists: cloneNested(state.playlists),
    mixes: cloneNested(state.mixes),
    tracks: cloneNested(state.tracks),
    likes: cloneNested(state.likes),
  };
}

type FakeSqlite = {
  readonly state: TableState;
  readonly statements: { sql: string; params: unknown[] }[];
  readonly execCalls: string[];
  readonly userVersion: number;
  setOnRun: (fn: ((sql: string, params: unknown[]) => void) | null) => void;
  reset: () => void;
  execAsync: (sql: string) => Promise<void>;
  getFirstAsync: <T>(sql: string, ...params: unknown[]) => Promise<T | null>;
  getAllAsync: <T>(sql: string, ...params: unknown[]) => Promise<T[]>;
  runAsync: (sql: string, params?: unknown[]) => Promise<{ changes: number; lastInsertRowId: number }>;
  withExclusiveTransactionAsync: (fn: (txn: FakeSqlite) => Promise<void>) => Promise<void>;
};

function createFakeSqlite(initialVersion = 2): FakeSqlite {
  let state = emptyState();
  let userVersion = initialVersion;
  const statements: { sql: string; params: unknown[] }[] = [];
  let inTransaction = false;
  let onRun: ((sql: string, params: unknown[]) => void) | null = null;
  const execCalls: string[] = [];

  const tableMap = <K extends Exclude<keyof TableState, 'sync_state'>>(table: K, account: string) => {
    const outer = state[table] as Map<string, Map<string, unknown>>;
    let inner = outer.get(account);
    if (!inner) outer.set(account, inner = new Map());
    return inner;
  };

  const db: FakeSqlite = {
    get state() { return state; },
    get statements() { return statements; },
    get execCalls() { return execCalls; },
    get userVersion() { return userVersion; },
    setOnRun(fn: ((sql: string, params: unknown[]) => void) | null) { onRun = fn; },
    reset() {
      state = emptyState();
      statements.length = 0;
      execCalls.length = 0;
      onRun = null;
      inTransaction = false;
    },
    async execAsync(sql: string) {
      execCalls.push(sql);
      const match = sql.match(/PRAGMA user_version = (\d+)/);
      if (match) userVersion = Number(match[1]);
      if (sql.includes('DROP TABLE IF EXISTS sync_state')) state = emptyState();
    },
    async getFirstAsync<T>(sql: string, ...params: unknown[]): Promise<T | null> {
      const flat = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
      if (sql.includes('PRAGMA user_version')) return { user_version: userVersion } as T;
      if (sql.includes('FROM sync_state')) {
        const row = state.sync_state.get(flat[0] as string);
        if (!row) return null;
        return { seq: row.seq, library: row.library, snapshot_cursor: row.snapshot_cursor, synced_at: row.synced_at } as T;
      }
      return null;
    },
    async getAllAsync<T>(sql: string, ...params: unknown[]): Promise<T[]> {
      const flat = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
      const account = flat[0] as string;
      if (sql.includes('FROM albums')) return [...(state.albums.get(account)?.values() ?? [])].map(data => ({ data })) as T[];
      if (sql.includes('FROM artists')) return [...(state.artists.get(account)?.values() ?? [])].map(data => ({ data })) as T[];
      if (sql.includes('SELECT data FROM playlists')) return [...(state.playlists.get(account)?.values() ?? [])].map(v => ({ data: v.data })) as T[];
      if (sql.includes('SELECT id, items FROM playlists')) {
        return [...(state.playlists.get(account)?.entries() ?? [])].map(([rowId, v]) => ({ id: rowId, items: v.items })) as T[];
      }
      if (sql.includes('FROM mixes')) return [...(state.mixes.get(account)?.values() ?? [])].map(data => ({ data })) as T[];
      if (sql.includes('FROM likes')) return [...(state.likes.get(account)?.values() ?? [])] as T[];
      if (sql.includes('FROM tracks')) {
        const entries = [...(state.tracks.get(account)?.entries() ?? [])].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        if (sql.includes('key > ?')) {
          const after = flat[1] as string;
          const limit = flat[2] as number;
          return entries.filter(([key]) => key > after).slice(0, limit).map(([key, data]) => ({ key, data })) as T[];
        }
        const limit = flat[1] as number;
        return entries.slice(0, limit).map(([key, data]) => ({ key, data })) as T[];
      }
      return [];
    },
    async runAsync(sql: string, params: unknown[] = []) {
      onRun?.(sql, params);
      statements.push({ sql, params: [...params] });
      if (sql.startsWith('UPDATE sync_state SET')) {
        const [seq, snapshotCursor, syncedAt, account] = params as [string | null, string | null, number, string];
        const existing = state.sync_state.get(account);
        if (!existing) return { changes: 0, lastInsertRowId: 0 };
        state.sync_state.set(account, { ...existing, seq, snapshot_cursor: snapshotCursor, synced_at: syncedAt });
        return { changes: 1, lastInsertRowId: 0 };
      }
      if (sql.startsWith('DELETE FROM')) {
        const match = sql.match(/^DELETE FROM (\w+) WHERE account = \?(?: AND (\w+) IN \((.*)\))?$/);
        if (!match) throw new Error(`Unexpected DELETE SQL: ${sql}`);
        const table = match[1] as keyof TableState;
        const account = params[0] as string;
        if (!match[2]) {
          if (table === 'sync_state') state.sync_state.delete(account);
          else state[table].delete(account);
        } else {
          const inner = (state[table] as Map<string, Map<string, unknown>>).get(account);
          if (inner) for (let i = 1; i < params.length; i++) inner.delete(params[i] as string);
        }
        return { changes: 1, lastInsertRowId: 0 };
      }
      if (sql.startsWith('INSERT OR REPLACE INTO')) {
        const match = sql.match(/^INSERT OR REPLACE INTO (\w+) \(([^)]+)\) VALUES (.+)$/);
        if (!match) throw new Error(`Unexpected INSERT SQL: ${sql}`);
        const table = match[1] as keyof TableState;
        const cols = match[2]!.split(',').map(col => col.trim());
        const rowGroups = match[3]!.split('), (');
        expect(params.length).toBe(rowGroups.length * cols.length);
        for (let i = 0; i < params.length; i += cols.length) {
          const account = params[i] as string;
          if (table === 'sync_state') {
            state.sync_state.set(account, {
              seq: params[i + 1] as string | null,
              library: params[i + 2] as string | null,
              snapshot_cursor: params[i + 3] as string | null,
              synced_at: params[i + 4] as number,
            });
          } else if (table === 'playlists') {
            tableMap('playlists', account).set(params[i + 1] as string, {
              data: params[i + 2] as string,
              items: params[i + 3] as string,
            });
          } else if (table === 'likes') {
            tableMap('likes', account).set(params[i + 1] as string, {
              id: params[i + 1] as string,
              key: params[i + 2] as string,
              liked_at: params[i + 3] as string,
            });
          } else {
            tableMap(table, account).set(params[i + 1] as string, params[i + 2] as string);
          }
        }
        return { changes: rowGroups.length, lastInsertRowId: 0 };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    async withExclusiveTransactionAsync(fn: (txn: FakeSqlite) => Promise<void>) {
      expect(inTransaction).toBe(false);
      inTransaction = true;
      const snapshot = cloneState(state);
      try {
        await fn(db);
      } catch (err) {
        state = snapshot;
        throw err;
      } finally {
        inTransaction = false;
      }
    },
  };
  return db;
}

const openDatabaseAsync = vi.fn();

vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: (...args: unknown[]) => openDatabaseAsync(...args),
}));

async function importDatabase() {
  vi.resetModules();
  return import('./database');
}

describe('libraryStorage', () => {
  let fakeDb: ReturnType<typeof createFakeSqlite>;

  beforeEach(() => {
    fakeDb = createFakeSqlite(2);
    openDatabaseAsync.mockReset();
    openDatabaseAsync.mockResolvedValue(fakeDb);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('round-trips a full library, fires changed once after headers, and leaves dirty clean', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:one');
    const source = new LibraryIndex();
    const t1 = track('t1', 'al1');
    const t2 = track('t2', 'al1');
    const t3 = track('t3', null);
    const al = album('al1', [t1, t2]);
    const ar = artist('ar1');
    const pl = playlist('pl1', [t1, t3]);
    const mx = mix('mx1', [t2]);
    source.putTrack(t1);
    source.putTrack(t2);
    source.putTrack(t3);
    source.putAlbum(al);
    source.putArtist(ar);
    source.putPlaylist(pl);
    source.putMix(mx);
    source.putLike({ id: t3.id, key: syncTrackKey(t3), likedAt: '2026-12-01T00:00:00.000Z' });
    source.setLibrary(library([al.id, ar.id, pl.id, mx.id, LIKED_SONGS_ID], [pl.id]));
    source.setSeq('42');
    source.snapshotCursor = null;

    await storage.replace(source);
    // replace took dirty before writing.
    expect(source.dirty.meta).toBe(false);
    expect(source.dirty.library).toBe(false);
    expect(source.dirty.tracks.size).toBe(0);

    const loaded = new LibraryIndex();
    const changeSnapshots: { synced: boolean; albums: number; tracks: number; playlists: number | undefined }[] = [];
    loaded.subscribe(() => {
      changeSnapshots.push({
        synced: loaded.synced,
        albums: loaded.albums.size,
        tracks: loaded.tracks.size,
        playlists: loaded.playlistSummaries()?.length,
      });
    });

    const ok = await storage.load(loaded, () => false);
    expect(ok).toBe(true);
    loaded.loaded = true;

    expect(changeSnapshots).toEqual([{ synced: true, albums: 1, tracks: 0, playlists: 1 }]);
    expect(loaded.seq).toBe('42');
    expect(loaded.syncedAt).toBe(fakeDb.state.sync_state.get('acct:one')!.synced_at);
    expect(loaded.library).toEqual(source.library);
    expect(loaded.album(al.id)?.discs[0]?.tracks.map(t => t.id)).toEqual([t1.id, t2.id]);
    expect(loaded.playlist(pl.id)?.items.map(item => item.track.id)).toEqual([t1.id, t3.id]);
    expect(loaded.mix(mx.id)?.tracks.map(t => t.id)).toEqual([t2.id]);
    expect(loaded.likedTracks()?.map(t => t.id)).toEqual([t3.id]);
    expect(loaded.artistSummary(ar.id)?.name).toBe(ar.name);
    expect(loaded.dirty.meta).toBe(false);
    expect(loaded.dirty.library).toBe(false);
    expect(loaded.dirty.tracks.size).toBe(0);
    expect(loaded.dirty.albums.size).toBe(0);
  });

  it('returns true without mutating index when the account has no saved state', async () => {
    const { libraryStorage } = await importDatabase();
    const index = new LibraryIndex();
    const listener = vi.fn();
    index.subscribe(listener);

    expect(await libraryStorage('acct:empty').load(index, () => false)).toBe(true);
    expect(index.seq).toBeNull();
    expect(index.library).toBeNull();
    expect(listener).not.toHaveBeenCalled();
  });

  it('writes only dirty rows, deletes absent ones across chunks, and rolls back on error', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:delta');
    const index = new LibraryIndex();
    const tracks: TrackSummary[] = [];
    for (let i = 0; i < 250; i++) {
      const t = track(`t${i}`, null);
      tracks.push(t);
      index.putTrack(t);
    }
    index.setLibrary(library([LIKED_SONGS_ID]));
    index.setSeq('10');
    await storage.replace(index);

    // Delete 210 tracks (> writeChunk=200) and update 1 track.
    for (let i = 0; i < 210; i++) {
      const key = syncTrackKey(tracks[i]!);
      index.tracks.delete(key);
      index.dirty.tracks.add(key);
    }
    const updated = track('t249', null, { rating: 5 });
    index.putTrack(updated);
    index.setSeq('11');

    fakeDb.statements.length = 0;
    await storage.save(index, index.takeDirty());

    const trackInserts = fakeDb.statements.filter(s => s.sql.startsWith('INSERT OR REPLACE INTO tracks'));
    const trackDeletes = fakeDb.statements.filter(s => s.sql.startsWith('DELETE FROM tracks'));
    expect(trackInserts).toHaveLength(1);
    expect(trackDeletes).toHaveLength(2); // 200 + 10
    expect(fakeDb.state.tracks.get('acct:delta')?.size).toBe(40);

    // Failed save rolls back the whole transaction.
    const extra = track('t999', null);
    index.putTrack(extra);
    index.setSeq('12');
    fakeDb.setOnRun(sql => {
      if (sql.startsWith('UPDATE sync_state')) throw new Error('disk full');
    });
    await expect(storage.save(index, index.takeDirty())).rejects.toThrow('disk full');
    fakeDb.setOnRun(null);

    const check = new LibraryIndex();
    await storage.load(check, () => false);
    expect(check.seq).toBe('11');
    expect(check.tracks.size).toBe(40);
    expect(check.tracks.get(syncTrackKey(updated))?.rating).toBe(5);
  });

  it.each(['save', 'replace'] as const)('checkpoints only changes included at the start of a %s', async method => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:checkpoint');
    const index = new LibraryIndex();
    const original = track('first', null, { rating: 2 });
    index.putTrack(original);
    for (let i = 0; i < 200; i++) index.putTrack(track(`tr${i}`, null));
    index.setLibrary(library([LIKED_SONGS_ID]));
    index.setSeq('10');
    index.snapshotCursor = 'page-1';

    fakeDb.setOnRun(sql => {
      if (!sql.startsWith('INSERT OR REPLACE INTO tracks')) return;
      fakeDb.setOnRun(null);
      index.putTrack({ ...original, rating: 4 });
      index.setLibrary(library([]));
      index.setSeq('11');
      index.snapshotCursor = null;
    });
    if (method === 'save') await storage.save(index, index.takeDirty());
    else await storage.replace(index);

    // A restart before the next save must replay the change to the already-written row.
    const first = new LibraryIndex();
    await storage.load(first, () => false);
    expect(first.seq).toBe('10');
    expect(first.library).toEqual(library([LIKED_SONGS_ID]));
    expect(first.snapshotCursor).toBe('page-1');
    expect(first.tracks.get(syncTrackKey(original))?.rating).toBe(2);

    await storage.save(index, index.takeDirty());
    const second = new LibraryIndex();
    await storage.load(second, () => false);
    expect(second.seq).toBe('11');
    expect(second.library).toEqual(library([]));
    expect(second.snapshotCursor).toBeNull();
    expect(second.tracks.get(syncTrackKey(original))?.rating).toBe(4);
  });

  it('serializes rows lazily per SQL batch instead of serializing every dirty row up front', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:chunked');
    const index = new LibraryIndex();
    for (let i = 0; i < 450; i++) index.putTrack(track(`tr${i}`, null));
    index.setLibrary(library([LIKED_SONGS_ID]));
    index.setSeq('1');

    const realStringify = JSON.stringify;
    let stringifiedTracks = 0;
    vi.spyOn(JSON, 'stringify').mockImplementation((value, replacer, space) => {
      if (value && typeof value === 'object' && 'durationMs' in value && 'availability' in value) {
        stringifiedTracks += 1;
      }
      return realStringify(value, replacer as never, space as never);
    });

    const seenAtTrackRuns: number[] = [];
    fakeDb.setOnRun(sql => {
      if (sql.startsWith('INSERT OR REPLACE INTO tracks')) seenAtTrackRuns.push(stringifiedTracks);
    });

    await storage.save(index, index.takeDirty());
    // 450 tracks split into 200 + 200 + 50; only each SQL batch is serialized before its runAsync.
    expect(seenAtTrackRuns).toEqual([200, 400, 450]);

    // Same lazy chunking applies to replace().
    stringifiedTracks = 0;
    seenAtTrackRuns.length = 0;
    await storage.replace(index);
    expect(seenAtTrackRuns).toEqual([200, 400, 450]);
  });

  it('splits wide playlist batches by serialized size while preserving all playlist items', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:wide');
    const index = new LibraryIndex();
    const baseTracks: TrackSummary[] = [];
    for (let i = 0; i < 10; i++) {
      const t = track(`wt${i}`, null);
      baseTracks.push(t);
      index.putTrack(t);
    }
    // 6 playlists with 2,000 items each (~240 KB JSON per playlist -> > 512 KB total across 6).
    for (let p = 0; p < 6; p++) {
      const items: SyncPlaylist['items'] = [];
      for (let i = 0; i < 2000; i++) {
        items.push({ itemId: id(`wi${p}x${i}`), addedAt: '2026-11-30T10:00:00.000Z', key: syncTrackKey(baseTracks[i % baseTracks.length]!) });
      }
      index.putPlaylist({ ...playlist(`wp${p}`, []), trackCount: items.length, items });
    }
    index.setLibrary(library([LIKED_SONGS_ID]));
    index.setSeq('5');

    fakeDb.statements.length = 0;
    await storage.replace(index);

    const playlistInserts = fakeDb.statements.filter(s => s.sql.startsWith('INSERT OR REPLACE INTO playlists'));
    expect(playlistInserts.length).toBeGreaterThan(1);

    const reloaded = new LibraryIndex();
    await storage.load(reloaded, () => false);
    expect(reloaded.playlists.size).toBe(6);
    for (let p = 0; p < 6; p++) {
      expect(reloaded.items.get(id(`wp${p}`))?.length).toBe(2000);
    }
  });

  it('adds no extra cooperative yields when loading a small library', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:small');
    const source = new LibraryIndex();
    for (let i = 0; i < 20; i++) {
      const t = track(`st${i}`, `sa${i}`);
      source.putTrack(t);
      source.putAlbum(album(`sa${i}`, [t]));
    }
    source.putArtist(artist('sar1'));
    source.putPlaylist(playlist('spl1', [track('st0', 'sa0')]));
    source.setLibrary(library([id('sa0'), LIKED_SONGS_ID]));
    source.setSeq('3');
    await storage.replace(source);

    const realSetTimeout = globalThis.setTimeout;
    let zeroTimers = 0;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0) zeroTimers += 1;
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    const loaded = new LibraryIndex();
    expect(await storage.load(loaded, () => false)).toBe(true);
    // Only the two baseline yields: after headers and before the single track query.
    expect(zeroTimers).toBe(2);
    expect(loaded.albums.size).toBe(20);
    expect(loaded.tracks.size).toBe(20);
  });

  it('yields cooperatively during large header loads without exposing half-loaded sync state and honors stale()', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:headers');
    const source = new LibraryIndex();
    // 1,650 albums exceeds parseRowChunk (1,500), guaranteeing a cooperative yield inside headers.
    const albums: SyncAlbum[] = [];
    for (let i = 0; i < 1650; i++) {
      const al = album(`la${i}`, []);
      albums.push(al);
      source.putAlbum(al);
    }
    source.setLibrary(library([albums[0]!.id, LIKED_SONGS_ID]));
    source.setSeq('99');
    await storage.replace(source);

    const realSetTimeout = globalThis.setTimeout;
    const observedDuringYield: { albums: number; synced: boolean; seq: string | null }[] = [];
    const loaded = new LibraryIndex();
    // Exercise the row limit without the independent time budget yielding first on a busy machine.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const observeTimer = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0) observedDuringYield.push({ albums: loaded.albums.size, synced: loaded.synced, seq: loaded.seq });
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    expect(await storage.load(loaded, () => false)).toBe(true);
    // First yield happened mid-headers with synced still false so Library readers never see partial rows.
    expect(observedDuringYield[0]).toEqual({ albums: 1500, synced: false, seq: null });
    expect(loaded.albums.size).toBe(1650);
    expect(loaded.synced).toBe(true);

    // Account switch (stale becomes true) during that mid-header yield aborts before finishing headers or firing changed().
    observeTimer.mockRestore();
    const aborted = new LibraryIndex();
    const changed = vi.fn();
    aborted.subscribe(changed);
    let stale = false;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0 && aborted.albums.size > 0 && aborted.albums.size < 1650) stale = true;
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    expect(await storage.load(aborted, () => stale)).toBe(false);
    expect(aborted.albums.size).toBe(1500);
    expect(aborted.seq).toBeNull();
    expect(aborted.library).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it('persists live patches across already read, partly read and unread recordings during startup', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:opening');
    const source = new LibraryIndex();
    const first = track('a', null);
    const copies = Array.from({ length: 35 }, (_, i) => track('b', 'al' + i));
    const last = track('z', null);
    for (const song of [first, ...copies, last]) source.putTrack(song);
    source.setLibrary(library([LIKED_SONGS_ID]));
    source.setSeq('7');
    await storage.replace(source);

    const save = vi.spyOn(storage, 'save');
    const api = { snapshot: vi.fn(), changes: vi.fn(), rows: vi.fn(), tracks: vi.fn() };
    const store = new LibraryStore(api, storage);
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock += 10);
    // The socket can connect before the deferred read, then send more changes during it.
    store.patch(planChanges([{ kind: 'patch', entity: 'track', id: last.id, fields: { liked: true, rating: 1 } }]));
    const load = storage.load;
    let patched = false;
    storage.load = (index, stale) => load(index, () => {
      if (!patched && index.tracks.size === 32) {
        patched = true;
        store.patch(planChanges([
          { kind: 'patch', entity: 'track', id: first.id, fields: { blocked: true } },
          { kind: 'patch', entity: 'track', id: copies[0]!.id, fields: { rating: 5 } },
          { kind: 'patch', entity: 'track', id: last.id, fields: { rating: 4 } },
        ]));
      }
      return stale();
    });
    await store.start();
    store.stop(); // Flush before any network catch-up can repair a dropped patch.
    expect(patched).toBe(true);
    expect(api.changes).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(save).toHaveBeenCalledOnce();
    await save.mock.results[0]!.value;
    const reopened = new LibraryIndex();
    await load(reopened, () => false);
    for (const index of [store.index, reopened]) {
      expect(index.tracks.get(syncTrackKey(first))?.blocked).toBe(true);
      for (const copy of copies) expect(index.tracks.get(syncTrackKey(copy))?.rating).toBe(5);
      expect(index.tracks.get(syncTrackKey(last))).toMatchObject({ liked: true, rating: 4 });
      expect(index.likes.has(last.id)).toBe(true);
    }
  });

  it('yields inside a track chunk when the time budget is exceeded and aborts promptly when stale()', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:slow-tracks');
    const source = new LibraryIndex();
    for (let i = 0; i < 120; i++) source.putTrack(track(`bt${i}`, null));
    source.setLibrary(library([LIKED_SONGS_ID]));
    source.setSeq('7');
    await storage.replace(source);

    // Simulate a slow device where each performance.now() check jumps past the 6ms slice budget.
    let fakeClock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      fakeClock += 10;
      return fakeClock;
    });

    const loaded = new LibraryIndex();
    const realSetTimeout = globalThis.setTimeout;
    const trackCountsAtYield: number[] = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0 && loaded.tracks.size > 0) trackCountsAtYield.push(loaded.tracks.size);
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    expect(await storage.load(loaded, () => false)).toBe(true);
    // 120 tracks with parseCheckStride=32 yielded at 32, 64, 96 without a trailing yield at 120.
    expect(trackCountsAtYield).toEqual([32, 64, 96]);
    expect(loaded.tracks.size).toBe(120);

    // Flipping stale on the first mid-track yield stops parsing the rest of the chunk.
    const aborted = new LibraryIndex();
    let stale = false;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0 && aborted.tracks.size > 0) stale = true;
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    expect(await storage.load(aborted, () => stale)).toBe(false);
    expect(aborted.tracks.size).toBe(32);
  });

  it('yields per playlist when parsing wide playlist items exceeds the time budget and paginates >1500 tracks in key order', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:playlists-and-pages');
    const source = new LibraryIndex();
    for (let i = 0; i < 1605; i++) source.putTrack(track(`pt${String(i).padStart(4, '0')}`, null));
    const sampleTracks = [...source.tracks.values()].slice(0, 5);
    for (let p = 0; p < 4; p++) source.putPlaylist(playlist(`pp${p}`, sampleTracks));
    source.setLibrary(library([LIKED_SONGS_ID]));
    source.setSeq('12');
    await storage.replace(source);

    // Advance clock past parseBudgetMs only during playlist item parsing.
    const realParse = JSON.parse;
    let fakeNow = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
      const parsed = realParse(text, reviver);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed[0] && typeof parsed[0] === 'object' && 'itemId' in parsed[0]) {
        fakeNow += 10;
      }
      return parsed;
    });

    const realSetTimeout = globalThis.setTimeout;
    const playlistCountsAtYield: number[] = [];
    const loaded = new LibraryIndex();
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0 && loaded.items.size > 0 && loaded.items.size < 4) playlistCountsAtYield.push(loaded.items.size);
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    expect(await storage.load(loaded, () => false)).toBe(true);
    // checkStride=1 checks after each playlist row: yields after 1st, 2nd, 3rd playlist (no trailing yield after 4th).
    expect(playlistCountsAtYield).toEqual([1, 2, 3]);
    expect(loaded.items.size).toBe(4);
    expect(loaded.tracks.size).toBe(1605);
    const loadedKeys = [...loaded.tracks.keys()];
    expect(loadedKeys).toEqual([...loadedKeys].sort());
  });

  it('isolates accounts and removes only the targeted account', async () => {
    const { libraryStorage } = await importDatabase();
    const aStorage = libraryStorage('acct:a');
    const bStorage = libraryStorage('acct:b');

    const idxA = new LibraryIndex();
    idxA.putTrack(track('ta1', 'aa1'));
    idxA.putAlbum(album('aa1', [track('ta1', 'aa1')]));
    idxA.setLibrary(library([id('aa1')]));
    idxA.setSeq('1');
    await aStorage.replace(idxA);

    const idxB = new LibraryIndex();
    idxB.putTrack(track('tb1', 'ab1'));
    idxB.putAlbum(album('ab1', [track('tb1', 'ab1')]));
    idxB.setLibrary(library([id('ab1')]));
    idxB.setSeq('2');
    await bStorage.replace(idxB);

    await aStorage.remove();

    const loadedA = new LibraryIndex();
    const loadedB = new LibraryIndex();
    expect(await aStorage.load(loadedA, () => false)).toBe(true);
    expect(await bStorage.load(loadedB, () => false)).toBe(true);
    expect(loadedA.seq).toBeNull();
    expect(loadedA.albums.size).toBe(0);
    expect(loadedB.seq).toBe('2');
    expect(loadedB.albums.size).toBe(1);
    expect(loadedB.tracks.size).toBe(1);
  });

  it('rebuilds outdated schema versions and retries open() after an initial failure', async () => {
    const outdatedDb = createFakeSqlite(1);
    openDatabaseAsync.mockRejectedValueOnce(new Error('transient open error'));
    openDatabaseAsync.mockResolvedValueOnce(outdatedDb);

    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:upgrade');

    await expect(storage.load(new LibraryIndex(), () => false)).rejects.toThrow('transient open error');
    expect(await storage.load(new LibraryIndex(), () => false)).toBe(true);
    expect(outdatedDb.userVersion).toBe(2);
    expect(outdatedDb.execCalls.some(sql => sql.includes('DROP TABLE IF EXISTS sync_state'))).toBe(true);
  });

  it('yields cooperatively during large replace() serialization when the frame budget is exceeded', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:yield-write');
    const source = new LibraryIndex();
    for (let i = 0; i < 120; i++) source.putTrack(track(`yw${i}`, null));
    source.setLibrary(library([LIKED_SONGS_ID]));
    source.setSeq('20');

    let fakeNow = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      fakeNow += 10;
      return fakeNow;
    });
    const realSetTimeout = globalThis.setTimeout;
    let yields = 0;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0) yields += 1;
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    await storage.replace(source);
    expect(yields).toBeGreaterThanOrEqual(3);
    expect(fakeDb.state.tracks.get('acct:yield-write')?.size).toBe(120);
  });

  it('updates only sync_state metadata when library did not change, falling back to INSERT when row is absent', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:meta-only');
    const index = new LibraryIndex();
    const lib = library([LIKED_SONGS_ID]);
    index.setLibrary(lib);
    index.setSeq('10');
    await storage.save(index, index.takeDirty());

    // Only seq/snapshotCursor changed -> UPDATE sync_state without re-serializing library.
    fakeDb.statements.length = 0;
    index.setSeq('11');
    index.snapshotCursor = 'cursor-2';
    await storage.save(index, index.takeDirty());
    expect(fakeDb.statements.map(s => s.sql)).toEqual([
      'UPDATE sync_state SET seq = ?, snapshot_cursor = ?, synced_at = ? WHERE account = ?',
    ]);
    const loaded = new LibraryIndex();
    await storage.load(loaded, () => false);
    expect(loaded.seq).toBe('11');
    expect(loaded.snapshotCursor).toBe('cursor-2');
    expect(loaded.library).toEqual(lib);

    // If sync_state row is missing (0 rows updated), falls back to INSERT OR REPLACE.
    fakeDb.state.sync_state.delete('acct:meta-only');
    fakeDb.statements.length = 0;
    index.setSeq('12');
    await storage.save(index, index.takeDirty());
    expect(fakeDb.statements.map(s => s.sql)).toEqual([
      'UPDATE sync_state SET seq = ?, snapshot_cursor = ?, synced_at = ? WHERE account = ?',
      'INSERT OR REPLACE INTO sync_state (account, seq, library, snapshot_cursor, synced_at) VALUES (?, ?, ?, ?, ?)',
    ]);
    const reloaded = new LibraryIndex();
    await storage.load(reloaded, () => false);
    expect(reloaded.seq).toBe('12');
    expect(reloaded.library).toEqual(lib);
  });

  it('hydrates LibraryStore.checkedAt from SQLite sync_state.synced_at on cold launch', async () => {
    const { libraryStorage } = await importDatabase();
    const storage = libraryStorage('acct:cold-checked');
    const source = new LibraryIndex();
    const t1 = track('t1', 'al1');
    const pl = playlist('pl1', [t1]);
    source.putTrack(t1);
    source.putPlaylist(pl);
    source.setLibrary(library([pl.id, LIKED_SONGS_ID]));
    source.setSeq('50');
    await storage.replace(source);

    const savedRow = fakeDb.state.sync_state.get('acct:cold-checked')!;
    const persistedAt = Date.now() - 30_000;
    fakeDb.state.sync_state.set('acct:cold-checked', { ...savedRow, synced_at: persistedAt });

    const api = { snapshot: vi.fn(), changes: vi.fn(), rows: vi.fn(), tracks: vi.fn() };
    const store = new LibraryStore(api, storage);
    await store.start();
    expect(store.checkedAt).toBe(persistedAt);
    expect(store.freshAt()).toBe(persistedAt);
    expect(store.index.syncedAt).toBe(persistedAt);
    store.stop();

    // Non-positive persisted synced_at maps to null and leaves checkedAt at 0.
    fakeDb.state.sync_state.set('acct:cold-checked', { ...savedRow, synced_at: 0 });
    const zeroStore = new LibraryStore(api, storage);
    await zeroStore.start();
    expect(zeroStore.index.syncedAt).toBeNull();
    expect(zeroStore.checkedAt).toBe(0);
    zeroStore.stop();
  });
});
