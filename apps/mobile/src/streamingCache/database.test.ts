import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamingCache } from './manager';
import type { CacheRow } from './model';

const removedFiles: string[] = [];

function createFakeDb() {
  const rows = new Map<string, {
    account: string; track_id: string; quality: CacheRow['quality']; file: string; art: string | null;
    bytes: number; added_at: number; played_at: number | null; data: string;
  }>();
  const calls: string[] = [];
  const usageRows = () => {
    const byAccount = new Map<string, { bytes: number; count: number }>();
    for (const row of rows.values()) {
      const entry = byAccount.get(row.account) ?? { bytes: 0, count: 0 };
      entry.bytes += row.bytes;
      entry.count += 1;
      byAccount.set(row.account, entry);
    }
    return [...byAccount.entries()].map(([account, { bytes, count }]) => ({ account, bytes, count }));
  };
  const query = (sql: string, params: unknown[]) => {
    const account = params[0] as string;
    if (sql.includes('SUM(bytes)')) return usageRows();
    if (sql.includes('SELECT data FROM cached_tracks WHERE account = ?')) {
      return [...rows.values()].filter(row => row.account === account).map(row => ({ data: row.data }));
    }
    if (sql.includes('WHERE account != ?')) {
      return [...rows.values()].filter(row => row.account !== account);
    }
    if (sql.includes('SELECT file, art FROM cached_tracks WHERE account = ?')) {
      return [...rows.values()].filter(row => row.account === account).map(row => ({ file: row.file, art: row.art }));
    }
    if (sql.includes('SELECT file, art FROM cached_tracks')) {
      return [...rows.values()].map(row => ({ file: row.file, art: row.art }));
    }
    return [];
  };
  const db = {
    rows,
    calls,
    execAsync: vi.fn(async () => undefined),
    execSync: vi.fn(() => undefined),
    getAllAsync: vi.fn(async (sql: string, ...params: unknown[]) => query(sql, params)),
    getAllSync: vi.fn((sql: string, ...params: unknown[]) => query(sql, params)),
    runAsync: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push(sql.trim().split(/\s+/).slice(0, 4).join(' '));
      if (sql.includes('INSERT OR REPLACE INTO cached_tracks')) {
        const cols = 10;
        expect(params.length % cols).toBe(0);
        for (let i = 0; i < params.length; i += cols) {
          const account = params[i] as string;
          const trackId = params[i + 1] as string;
          const quality = params[i + 2] as CacheRow['quality'];
          const file = params[i + 3] as string;
          const art = params[i + 5] as string | null;
          const bytes = params[i + 6] as number;
          const addedAt = params[i + 7] as number;
          const playedAt = params[i + 8] as number | null;
          const data = params[i + 9] as string;
          rows.set(`${account}:${trackId}:${quality}`, {
            account, track_id: trackId, quality, file, art, bytes, added_at: addedAt, played_at: playedAt, data,
          });
        }
      } else if (sql.includes('DELETE FROM cached_tracks WHERE account = ? AND quality = ? AND track_id IN')) {
        const account = params[0] as string;
        const quality = params[1] as string;
        for (let i = 2; i < params.length; i++) rows.delete(`${account}:${params[i] as string}:${quality}`);
      } else if (sql.includes('DELETE FROM cached_tracks WHERE account = ? AND track_id = ? AND quality = ?')) {
        const [account, trackId, quality] = params as [string, string, string];
        rows.delete(`${account}:${trackId}:${quality}`);
      } else if (sql.includes('DELETE FROM cached_tracks WHERE account = ?')) {
        const account = params[0] as string;
        for (const [key, row] of [...rows]) if (row.account === account) rows.delete(key);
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
vi.mock('./files', () => ({ cacheFiles: () => ({ remove: (name: string) => removedFiles.push(name) }) }));

function cacheRow(n: number, overrides: Partial<CacheRow> = {}): CacheRow {
  return {
    trackId: `t-${n}`, albumId: null, quality: 'original', file: `c-${n}.flac`, fileId: `f-${n}`, bytes: 1000, art: null,
    descriptor: {
      trackId: `t-${n}`, albumId: null, fileId: `f-${n}`, profile: 'original', transcoded: false, mime: 'audio/flac',
      codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, durationMs: 1000, bytes: 1000,
      normalization: null, transcodeReason: null, timing: null,
      source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 1000, versionId: null },
    },
    track: null, addedAt: n, playedAt: null, checkedAt: n, ...overrides,
  };
}

describe('cacheIndex async I/O and time-sliced load', () => {
  let fakeDb: ReturnType<typeof createFakeDb>;

  beforeEach(() => {
    removedFiles.length = 0;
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

  it('batches put, remove and removeOthers into multi-row SQL statements', async () => {
    vi.resetModules();
    const { cacheIndex } = await import('./database');
    const a = cacheIndex('acct-a');
    const b = cacheIndex('acct-b');

    const aRows = Array.from({ length: 250 }, (_, i) => cacheRow(i + 1, { quality: i < 210 ? 'original' : 'high' }));
    const bRows = Array.from({ length: 220 }, (_, i) => cacheRow(i + 500, { quality: 'original' }));

    fakeDb.calls.length = 0;
    a.put(aRows);
    expect(await a.load()).toHaveLength(250);
    // 250 rows in chunks of 100 -> 3 multi-row INSERT statements instead of 250.
    expect(fakeDb.calls.filter(c => c.startsWith('INSERT OR REPLACE INTO'))).toHaveLength(3);

    fakeDb.calls.length = 0;
    a.remove(aRows.map(row => ({ trackId: row.trackId, quality: row.quality })));
    expect(await a.load()).toHaveLength(0);
    // 210 'original' (2 chunks: 200 + 10) + 40 'high' (1 chunk) -> 3 grouped DELETE statements instead of 250.
    expect(fakeDb.calls.filter(c => c.startsWith('DELETE FROM cached_tracks WHERE'))).toHaveLength(3);

    b.put(bRows);
    const others = await a.others();
    expect(others).toHaveLength(220);
    fakeDb.calls.length = 0;
    a.removeOthers(others);
    expect(await a.others()).toHaveLength(0);
    // 220 rows for acct-b at 'original' -> 2 grouped DELETE statements (200 + 20) instead of 220.
    expect(fakeDb.calls.filter(c => c.startsWith('DELETE FROM cached_tracks WHERE'))).toHaveLength(2);
  });

  it.each(['loading', 'running'])('does not evict B for an account removed while B is %s', async phase => {
    vi.resetModules();
    const { cacheIndex, removeStreamingCache } = await import('./database');
    const index = cacheIndex('acct-b');
    // B owns the older of two copies. Counting A after removal would evict B first.
    index.put([cacheRow(1)]);
    cacheIndex('acct-a').put([cacheRow(2, { art: 'art-a.webp' })]);
    const listing = Promise.withResolvers<Map<string, number>>();
    const cache = new StreamingCache({
      account: 'acct-b', index,
      settings: { limitBytes: phase === 'loading' ? 1000 : 2000, wifiQuality: 'original', cellularQuality: 'original' },
      files: {
        list: () => listing.promise, uri: name => `file:///${name}`, remove: name => removedFiles.push(name),
        exists: () => true, freeBytes: () => 1e9, fetch: vi.fn(), fetchSmall: vi.fn(), adopt: vi.fn(),
        discardOutside: vi.fn(), newName: vi.fn(),
      },
      network: { kind: () => 'wifi', subscribe: () => () => {} },
      source: { describe: vi.fn(), url: vi.fn(), track: vi.fn(), artworkUrl: vi.fn() },
      downloaded: () => false,
    });
    const read = vi.spyOn(index, 'others');
    const start = cache.start();
    // SQLite has returned A, but the directory listing can still be in flight.
    await read.mock.results[0]!.value;
    if (phase === 'loading') await removeStreamingCache('acct-a');
    listing.resolve(new Map([['c-1.flac', 1000], ['c-2.flac', 1000], ['art-a.webp', 10]]));
    await start;
    if (phase === 'running') {
      await removeStreamingCache('acct-a');
      cache.setSettings({ limitBytes: 1000 });
    }
    expect(cache.has('t-1')).toBe(true);
    expect((await index.load()).map(row => row.trackId)).toEqual(['t-1']);
    expect(removedFiles).not.toContain('c-1.flac');
    expect(cache.artworkUri('a')).toBeNull();
    cache.dispose();
  });

  it.each(['usage', 'current', 'others'])('ignores an older %s read finishing after deletion commits', async kind => {
    vi.resetModules();
    const { cacheIndex, cacheUsage, cacheUsageAsync, removeStreamingCache } = await import('./database');
    cacheIndex('acct-a').put([cacheRow(1)]);
    await cacheUsageAsync();
    const read = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const query = fakeDb.getAllAsync.getMockImplementation()!;
    fakeDb.getAllAsync.mockImplementationOnce(async (sql, ...args) => {
      const before = await query(sql, ...args);
      read.resolve();
      await resume.promise;
      return before;
    });
    const startup = kind === 'usage' ? cacheUsageAsync()
      : kind === 'current' ? cacheIndex('acct-a').load() : cacheIndex('acct-b').others();
    await read.promise;
    await removeStreamingCache('acct-a');
    resume.resolve();
    const result = await startup;
    if (result instanceof Map) expect.soft(result.has('acct-a')).toBe(false);
    // While B writes, the Storage screen has to use the in-memory snapshot.
    cacheIndex('acct-b').put([cacheRow(1)]);
    expect(cacheUsage().has('acct-a')).toBe(false);
    await cacheUsageAsync();
  });

  it('serializes removeStreamingCache and referencedCacheFiles through writeQueue without racing queued async writes', async () => {
    vi.resetModules();
    const { cacheIndex, cacheUsage, cacheUsageAsync, referencedCacheFiles, removeStreamingCache } = await import('./database');
    const a = cacheIndex('acct-a');
    const b = cacheIndex('acct-b');

    b.put([cacheRow(1, { file: 'b-1.flac', art: 'art-shared.webp' }), cacheRow(2, { file: 'b-2.flac', art: 'art-b.webp' })]);
    await cacheUsageAsync();

    // Hold acct-a's queued write so removeStreamingCache must wait behind it and cacheUsage() avoids sync SQLite.
    const gate = Promise.withResolvers<void>();
    const realTxn = fakeDb.withExclusiveTransactionAsync.getMockImplementation()!;
    fakeDb.withExclusiveTransactionAsync.mockImplementationOnce(async fn => {
      await gate.promise;
      await realTxn(fn);
    });

    a.put([cacheRow(1, { file: 'a-1.flac', art: 'art-shared.webp' })]);
    const removal = removeStreamingCache('acct-b');

    fakeDb.getAllSync.mockClear();
    const duringQueue = cacheUsage();
    expect(fakeDb.getAllSync).not.toHaveBeenCalled();
    expect(duringQueue.has('acct-b')).toBe(false);

    gate.resolve();
    await removal;

    // acct-a committed before acct-b was removed, so shared art is preserved.
    expect(removedFiles.sort()).toEqual(['art-b.webp', 'b-1.flac', 'b-2.flac']);
    expect([...await referencedCacheFiles()].sort()).toEqual(['a-1.flac', 'art-shared.webp']);
    expect(fakeDb.withTransactionSync).not.toHaveBeenCalled();
    expect(fakeDb.runSync).not.toHaveBeenCalled();

    const afterAsync = await cacheUsageAsync();
    expect(afterAsync.get('acct-a')).toEqual({ bytes: 1000, count: 1 });
    expect(afterAsync.has('acct-b')).toBe(false);
    expect(cacheUsage().get('acct-a')).toEqual({ bytes: 1000, count: 1 });
  });
});
