import type { TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionRow, DownloadRow } from './model';

type FakeState = {
  downloads: Map<string, { account: string; track_id: string; file: string | null; art: string | null; bytes: number | null; data: string }>;
  collections: Map<string, { account: string; id: string; art: string; data: string }>;
};

function createFakeDb() {
  const state: FakeState = { downloads: new Map(), collections: new Map() };
  const calls: string[] = [];
  const run = (sql: string, params: unknown[]) => {
    calls.push(sql.trim().split(/\s+/).slice(0, 4).join(' '));
    if (sql.includes('INSERT OR REPLACE INTO downloads')) {
      const cols = 11;
      for (let i = 0; i < params.length; i += cols) {
        const account = params[i] as string;
        const trackId = params[i + 1] as string;
        const file = params[i + 5] as string | null;
        const art = params[i + 6] as string | null;
        const bytes = params[i + 7] as number | null;
        const data = params[i + 10] as string;
        state.downloads.set(`${account}:${trackId}`, { account, track_id: trackId, file, art, bytes, data });
      }
    } else if (sql.includes('DELETE FROM downloads WHERE account = ? AND track_id IN')) {
      const account = params[0] as string;
      for (let i = 1; i < params.length; i++) state.downloads.delete(`${account}:${params[i] as string}`);
    } else if (sql.includes('DELETE FROM downloads WHERE account = ? AND track_id = ?')) {
      const [account, trackId] = params as [string, string];
      state.downloads.delete(`${account}:${trackId}`);
    } else if (sql.includes('INSERT OR REPLACE INTO download_collections')) {
      const [account, id, , art, data] = params as [string, string, unknown, string, string];
      state.collections.set(`${account}:${id}`, { account, id, art, data });
    } else if (sql.includes('DELETE FROM download_collections WHERE account = ? AND id = ?')) {
      const [account, id] = params as [string, string];
      state.collections.delete(`${account}:${id}`);
    }
  };
  const db = {
    state,
    calls,
    execAsync: vi.fn(async () => undefined),
    execSync: vi.fn(() => undefined),
    getAllAsync: vi.fn(async (sql: string, ...params: unknown[]) => {
      const account = params[0] as string;
      if (sql.includes('SELECT data FROM downloads WHERE account = ?')) {
        return [...state.downloads.values()].filter(row => row.account === account).map(row => ({ data: row.data }));
      }
      if (sql.includes('SELECT data FROM download_collections WHERE account = ?')) {
        return [...state.collections.values()].filter(row => row.account === account).map(row => ({ data: row.data }));
      }
      if (sql.includes('SELECT file, art FROM downloads WHERE account != ?')) {
        return [...state.downloads.values()].filter(row => row.account !== account).map(row => ({ file: row.file, art: row.art }));
      }
      if (sql.includes('SELECT art FROM download_collections WHERE account != ?')) {
        return [...state.collections.values()].filter(row => row.account !== account).map(row => ({ art: row.art }));
      }
      return [];
    }),
    runAsync: vi.fn(async (sql: string, params: unknown[] = []) => run(sql, params)),
    withExclusiveTransactionAsync: vi.fn(async (fn: (txn: typeof db) => Promise<void>) => { await fn(db); }),
    withTransactionSync: vi.fn(() => { throw new Error('unexpected sync write transaction'); }),
    runSync: vi.fn(() => { throw new Error('unexpected sync write'); }),
  };
  return db;
}

const openDatabaseAsync = vi.fn();
vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: (...args: unknown[]) => openDatabaseAsync(...args),
  openDatabaseSync: () => { throw new Error('unexpected sync open'); },
}));

function downloadRow(n: number, file = `f-${n}.flac`, art: string | null = `art-${n}.webp`): DownloadRow {
  const track: TrackSummary = {
    id: `t-${n}`, mbid: null, title: `Song ${n}`, artistCredit: 'Artist', artists: [], durationMs: 1000,
    album: null, disc: 1, position: n, availability: 'server', liked: false, explicit: null, hasLyrics: false,
    inLibrary: false, rating: null, blocked: false,
  };
  return {
    trackId: track.id, albumId: null, state: 'done', quality: 'original', file, art, bytes: 1000,
    descriptor: null, track, attempts: 0, retryAt: null, error: null, gone: false, addedAt: n, doneAt: n, checkedAt: n,
  };
}

function collectionRow(id: string, art: string[] = []): CollectionRow {
  return { id, kind: 'album', title: id, subtitle: '', artworks: [], album: null, playlist: null, trackIds: [], art, gone: false, addedAt: 1, syncedAt: 1 };
}

describe('downloadIndex async I/O and time-sliced load', () => {
  let fakeDb: ReturnType<typeof createFakeDb>;

  beforeEach(() => {
    fakeDb = createFakeDb();
    openDatabaseAsync.mockReset().mockResolvedValue(fakeDb);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serializes async writes in exact order without sync SQLite transactions and preserves foreign art', async () => {
    vi.resetModules();
    const { downloadIndex } = await import('./database');
    const a = downloadIndex('acct-a');
    const b = downloadIndex('acct-b');

    b.putDownloads([downloadRow(1, 'b-1.flac', 'art-shared.webp')]);
    b.putCollection(collectionRow('album:b', ['art-b-only.webp']));
    a.putDownloads([downloadRow(1, 'a-1.flac', 'art-shared.webp'), downloadRow(2, 'a-2.flac', 'art-a.webp')]);
    a.removeDownloads(['t-2']);
    a.putCollection(collectionRow('album:a', ['art-col.webp']));

    const loaded = await a.load();
    expect(loaded.downloads.map(row => row.trackId)).toEqual(['t-1']);
    expect(loaded.collections.map(row => row.id)).toEqual(['album:a']);
    expect([...loaded.foreignReferenced!].sort()).toEqual(['art-b-only.webp', 'art-shared.webp', 'b-1.flac']);
    expect(loaded.referenced.has('a-1.flac')).toBe(true);
    expect(loaded.referenced.has('art-col.webp')).toBe(true);
    expect(loaded.referenced.has('art-shared.webp')).toBe(true);
    expect(fakeDb.withTransactionSync).not.toHaveBeenCalled();
    expect(fakeDb.runSync).not.toHaveBeenCalled();
  });

  it('time-slices JSON parsing during load() when the frame budget is exceeded', async () => {
    vi.resetModules();
    const { downloadIndex } = await import('./database');
    const idx = downloadIndex('acct-large');
    idx.putDownloads(Array.from({ length: 24 }, (_, i) => downloadRow(i + 1)));

    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 10));
    const realSetTimeout = globalThis.setTimeout;
    let yields = 0;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0) yields += 1;
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    const loaded = await idx.load();
    expect(loaded.downloads).toHaveLength(24);
    expect(yields).toBeGreaterThanOrEqual(2);
  });

  it('batches putDownloads and removeDownloads into multi-row SQL statements', async () => {
    vi.resetModules();
    const { downloadIndex } = await import('./database');
    const idx = downloadIndex('acct-batch');
    const rows = Array.from({ length: 250 }, (_, i) => downloadRow(i + 1));

    fakeDb.calls.length = 0;
    idx.putDownloads(rows);
    const loaded = await idx.load();
    expect(loaded.downloads).toHaveLength(250);
    // 250 rows in chunks of 100 -> 3 multi-row INSERT statements instead of 250.
    expect(fakeDb.calls.filter(c => c.startsWith('INSERT OR REPLACE INTO'))).toHaveLength(3);

    fakeDb.calls.length = 0;
    idx.removeDownloads(rows.map(r => r.trackId));
    const afterRemove = await idx.load();
    expect(afterRemove.downloads).toHaveLength(0);
    // 250 deletes in chunks of 200 -> 2 IN (...) DELETE statements instead of 250.
    expect(fakeDb.calls.filter(c => c.startsWith('DELETE FROM downloads WHERE'))).toHaveLength(2);
  });
});
