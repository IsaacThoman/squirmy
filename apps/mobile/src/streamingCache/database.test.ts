import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CacheRow } from './model';

function createFakeDb() {
  const rows = new Map<string, {
    account: string; track_id: string; quality: CacheRow['quality']; file: string; art: string | null;
    bytes: number; added_at: number; played_at: number | null; data: string;
  }>();
  const db = {
    execAsync: vi.fn(async () => undefined),
    execSync: vi.fn(() => undefined),
    getAllAsync: vi.fn(async (sql: string, ...params: unknown[]) => {
      const account = params[0] as string;
      if (sql.includes('SELECT data FROM cached_tracks WHERE account = ?')) {
        return [...rows.values()].filter(row => row.account === account).map(row => ({ data: row.data }));
      }
      if (sql.includes('WHERE account != ?')) {
        return [...rows.values()].filter(row => row.account !== account);
      }
      if (sql.includes('SELECT file, art FROM cached_tracks')) {
        return [...rows.values()].map(row => ({ file: row.file, art: row.art }));
      }
      return [];
    }),
    runAsync: vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT OR REPLACE INTO cached_tracks')) {
        const [account, trackId, quality, file, , art, bytes, addedAt, playedAt, data] = params as [
          string, string, CacheRow['quality'], string, string, string | null, number, number, number | null, string,
        ];
        rows.set(`${account}:${trackId}:${quality}`, {
          account, track_id: trackId, quality, file, art, bytes, added_at: addedAt, played_at: playedAt, data,
        });
      } else if (sql.includes('DELETE FROM cached_tracks')) {
        const [account, trackId, quality] = params as [string, string, string];
        rows.delete(`${account}:${trackId}:${quality}`);
      }
    }),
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
vi.mock('./files', () => ({ cacheFiles: () => ({ remove: vi.fn() }) }));

function cacheRow(n: number): CacheRow {
  return {
    trackId: `t-${n}`, albumId: null, quality: 'original', file: `c-${n}.flac`, fileId: `f-${n}`, bytes: 1000, art: null,
    descriptor: {
      trackId: `t-${n}`, albumId: null, fileId: `f-${n}`, profile: 'original', transcoded: false, mime: 'audio/flac',
      codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, durationMs: 1000, bytes: 1000,
      normalization: null, transcodeReason: null, timing: null,
      source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 1000, versionId: null },
    },
    track: null, addedAt: n, playedAt: null, checkedAt: n,
  };
}

describe('cacheIndex async I/O and time-sliced load', () => {
  let fakeDb: ReturnType<typeof createFakeDb>;

  beforeEach(() => {
    fakeDb = createFakeDb();
    openDatabaseAsync.mockReset().mockResolvedValue(fakeDb);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serializes async writes in exact call order and awaits them before reads', async () => {
    vi.resetModules();
    const { cacheIndex } = await import('./database');
    const a = cacheIndex('acct-a');
    const b = cacheIndex('acct-b');

    b.put([cacheRow(10)]);
    a.put([cacheRow(1), cacheRow(2)]);
    a.remove([{ trackId: 't-1', quality: 'original' }]);
    const others = await a.others();
    expect(others.map(row => row.trackId)).toEqual(['t-10']);
    a.removeOthers(others);

    expect((await a.load()).map(row => row.trackId)).toEqual(['t-2']);
    expect(await a.others()).toEqual([]);
    expect(fakeDb.withTransactionSync).not.toHaveBeenCalled();
    expect(fakeDb.runSync).not.toHaveBeenCalled();
  });

  it('time-slices JSON parsing during load() when the frame budget is exceeded', async () => {
    vi.resetModules();
    const { cacheIndex } = await import('./database');
    const idx = cacheIndex('acct-large');
    idx.put(Array.from({ length: 96 }, (_, i) => cacheRow(i + 1)));

    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 10));
    const realSetTimeout = globalThis.setTimeout;
    let yields = 0;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 0) yields += 1;
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);

    const loaded = await idx.load();
    expect(loaded).toHaveLength(96);
    expect(yields).toBe(2);
  });
});
