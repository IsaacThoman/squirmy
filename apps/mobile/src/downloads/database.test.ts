import type { TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DownloadManager } from './manager';
import type { CollectionRow, DownloadRow } from './model';

type FakeState = {
  downloads: Map<string, { account: string; track_id: string; file: string | null; art: string | null; bytes: number | null; data: string }>;
  collections: Map<string, { account: string; id: string; art: string; data: string }>;
};

function createFakeDb() {
  const state: FakeState = { downloads: new Map(), collections: new Map() };
  const calls: string[] = [];
  const usageRows = () => {
    const byAccount = new Map<string, { bytes: number; count: number }>();
    for (const row of state.downloads.values()) {
      if (row.file === null) continue;
      const entry = byAccount.get(row.account) ?? { bytes: 0, count: 0 };
      entry.bytes += row.bytes ?? 0;
      entry.count += 1;
      byAccount.set(row.account, entry);
    }
    return [...byAccount.entries()].map(([account, { bytes, count }]) => ({ account, bytes, count }));
  };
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
    } else if (sql.includes('DELETE FROM downloads WHERE account = ?')) {
      const account = params[0] as string;
      for (const [key, row] of [...state.downloads]) if (row.account === account) state.downloads.delete(key);
    } else if (sql.includes('INSERT OR REPLACE INTO download_collections')) {
      const [account, id, , art, data] = params as [string, string, unknown, string, string];
      state.collections.set(`${account}:${id}`, { account, id, art, data });
    } else if (sql.includes('DELETE FROM download_collections WHERE account = ? AND id = ?')) {
      const [account, id] = params as [string, string];
      state.collections.delete(`${account}:${id}`);
    } else if (sql.includes('DELETE FROM download_collections WHERE account = ?')) {
      const account = params[0] as string;
      for (const [key, row] of [...state.collections]) if (row.account === account) state.collections.delete(key);
    }
  };
  const query = (sql: string, params: unknown[]) => {
    const account = params[0] as string;
    if (sql.includes('SUM(bytes)')) return usageRows();
    if (sql.includes('SELECT data FROM downloads WHERE account = ?')) {
      return [...state.downloads.values()].filter(row => row.account === account).map(row => ({ data: row.data }));
    }
    if (sql.includes('SELECT data FROM download_collections WHERE account = ?')) {
      return [...state.collections.values()].filter(row => row.account === account).map(row => ({ data: row.data }));
    }
    if (sql.includes('SELECT file, art FROM downloads WHERE account != ?')) {
      return [...state.downloads.values()].filter(row => row.account !== account).map(row => ({ file: row.file, art: row.art }));
    }
    if (sql.includes('SELECT file, art FROM downloads WHERE account = ?')) {
      return [...state.downloads.values()].filter(row => row.account === account).map(row => ({ file: row.file, art: row.art }));
    }
    if (sql.includes('SELECT file, art FROM downloads')) {
      return [...state.downloads.values()].map(row => ({ file: row.file, art: row.art }));
    }
    if (sql.includes('SELECT art FROM download_collections WHERE account != ?')) {
      return [...state.collections.values()].filter(row => row.account !== account).map(row => ({ art: row.art }));
    }
    if (sql.includes('SELECT art FROM download_collections WHERE account = ?')) {
      return [...state.collections.values()].filter(row => row.account === account).map(row => ({ art: row.art }));
    }
    if (sql.includes('SELECT art FROM download_collections')) {
      return [...state.collections.values()].map(row => ({ art: row.art }));
    }
    return [];
  };
  const db = {
    state,
    calls,
    execAsync: vi.fn(async () => undefined),
    execSync: vi.fn(() => undefined),
    getAllAsync: vi.fn(async (sql: string, ...params: unknown[]) => query(sql, params)),
    getAllSync: vi.fn((sql: string, ...params: unknown[]) => query(sql, params)),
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

  it.each(['confirm', 'replace', 'keepLyrics', 'keepFavorite', 'recheck'] as const)('ignores a late %s after account removal', async action => {
    vi.resetModules();
    const { downloadIndex, removeAccountDownloads } = await import('./database');
    const index = downloadIndex('acct-a');
    const row = downloadRow(1, 'song.flac', null);
    const { trackId } = row;
    const source = { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, bytes: 1000 };
    row.descriptor = {
      ...source, trackId, albumId: null, fileId: 'original', durationMs: 1000, profile: 'original', transcoded: false,
      mime: 'audio/flac', source: { ...source, channels: 2, versionId: null }, normalization: null, transcodeReason: null, timing: null,
    };
    index.putDownloads([row]);
    const remove = vi.fn();
    const manager = new DownloadManager({
      index, options: { quality: 'original', wifiOnly: true, capBytes: null, canFetch: false },
      files: {
        list: async () => new Map([['song.flac', 1000]]), uri: name => `file:///${name}`, remove,
        transfer: vi.fn(), fetch: vi.fn(), adopt: vi.fn(), newName: vi.fn(),
      },
      network: { kind: () => 'wifi', subscribe: () => () => {} },
      source: {
        describe: vi.fn(), url: vi.fn(), artworkUrl: vi.fn(), collection: vi.fn(), summaries: vi.fn(),
        acquireTrack: vi.fn(), acquireAlbum: vi.fn(), lyrics: vi.fn(),
      },
    });
    await manager.start();
    expect(manager.playback(trackId)?.url).toBe('file:///song.flac');
    const descriptor = { ...row.descriptor, url: '/stream', expiresAt: '2030-01-01T00:00:00.000Z' };
    const complete = {
      confirm: () => manager.confirm(trackId, descriptor),
      replace: () => manager.confirm(trackId, { ...descriptor, fileId: 'replacement' }),
      keepLyrics: () => manager.keepLyrics(trackId, null),
      keepFavorite: () => manager.keepFavorite(trackId, true),
      recheck: () => manager.recheck([trackId]),
    }[action];

    manager.dispose();
    await removeAccountDownloads('acct-a', remove);
    expect(remove).toHaveBeenCalledExactlyOnceWith('song.flac');
    fakeDb.calls.length = 0;
    const result = complete();
    // load waits for the database write queue, including any late INSERT.
    const loaded = await index.load();
    expect(fakeDb.calls).toEqual([]);
    expect(loaded.downloads).toEqual([]);
    if (action === 'confirm' || action === 'replace') expect(result).toBeNull();
  });

  it.each(['loading', 'running'])('releases space and cover references for an account removed while B is %s', async phase => {
    vi.resetModules();
    const { downloadIndex, removeAccountDownloads } = await import('./database');
    const index = downloadIndex('acct-b');
    const a = downloadIndex('acct-a');
    a.putDownloads([downloadRow(1, 'a.flac', 'art-shared.webp')]);
    a.putCollection(collectionRow('album:a', ['art-a.webp']));
    index.putDownloads([downloadRow(2, 'b.flac', 'art-shared.webp')]);
    const listing = Promise.withResolvers<Map<string, number>>();
    const remove = vi.fn();
    const describeTrack = vi.fn(() => new Promise<never>(() => {}));
    const manager = new DownloadManager({
      index, options: { quality: 'original', wifiOnly: true, capBytes: 2000, otherBytes: 1000, canFetch: false },
      files: {
        list: () => listing.promise, uri: name => `file:///${name}`, remove,
        transfer: vi.fn(), fetch: vi.fn(), adopt: vi.fn(), newName: vi.fn(),
      },
      network: { kind: () => 'wifi', subscribe: () => () => {} },
      source: {
        describe: describeTrack, url: vi.fn(), artworkUrl: vi.fn(), collection: vi.fn(), summaries: vi.fn(),
        acquireTrack: vi.fn(), acquireAlbum: vi.fn(), lyrics: vi.fn(),
      },
    });
    const read = vi.spyOn(index, 'load');
    const start = manager.start();
    await read.mock.results[0]!.value;
    if (phase === 'loading') await removeAccountDownloads('acct-a', remove);
    listing.resolve(new Map([['a.flac', 1000], ['b.flac', 1000], ['art-a.webp', 10], ['art-shared.webp', 10]]));
    await start;
    manager.setOnline(true);
    manager.addTrack(downloadRow(3).track);
    if (phase === 'running') {
      expect(manager.summary().wait).toBe('storage');
      await removeAccountDownloads('acct-a', remove);
    }
    expect.soft(manager.summary().wait).toBeNull();
    expect.soft(describeTrack).toHaveBeenCalledWith('t-3', null, 'original');
    expect.soft(manager.artworkUri('a')).toBeNull();
    expect(manager.artworkUri('shared')).toBe('file:///art-shared.webp');
    expect(remove).not.toHaveBeenCalledWith('art-shared.webp');
    manager.removeAll();
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('art-shared.webp'));
    manager.dispose();
  });

  it('publishes committed usage even when the startup query returns during the removal transaction', async () => {
    vi.resetModules();
    const { downloadIndex, removeAccountDownloads } = await import('./database');
    const b = downloadIndex('acct-b');
    downloadIndex('acct-a').putDownloads([downloadRow(1)]);
    downloadIndex('acct-c').putDownloads([downloadRow(2)]);
    await b.load();

    const read = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const query = fakeDb.getAllAsync.getMockImplementation()!;
    fakeDb.getAllAsync.mockImplementationOnce(async (sql, ...args) => {
      const before = await query(sql, ...args);
      read.resolve();
      await resume.promise;
      return before;
    });
    const listener = vi.fn();
    const stop = b.subscribeOtherUsage!(listener);
    await read.promise;
    const txn = fakeDb.withExclusiveTransactionAsync.getMockImplementation()!;
    fakeDb.withExclusiveTransactionAsync.mockImplementationOnce(async work => {
      await txn(work);
      resume.resolve();
      await vi.waitFor(() => expect(listener).toHaveBeenCalled());
    });
    await removeAccountDownloads('acct-a', vi.fn());
    expect(listener).toHaveBeenLastCalledWith(1000, new Set(['f-1.flac', 'art-1.webp']));
    stop();
  });

  it('does not restore deleted usage when an older read finishes after commit', async () => {
    vi.resetModules();
    const { downloadIndex, downloadUsage, downloadUsageAsync, removeAccountDownloads } = await import('./database');
    downloadIndex('acct-a').putDownloads([downloadRow(1)]);
    await downloadUsageAsync();
    const read = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const query = fakeDb.getAllAsync.getMockImplementation()!;
    fakeDb.getAllAsync.mockImplementationOnce(async (sql, ...args) => {
      const before = await query(sql, ...args);
      read.resolve();
      await resume.promise;
      return before;
    });
    const startup = downloadUsageAsync();
    await read.promise;
    await removeAccountDownloads('acct-a', vi.fn());
    resume.resolve();
    expect.soft((await startup).has('acct-a')).toBe(false);
    // While B writes, the Storage screen has to use the in-memory snapshot.
    downloadIndex('acct-b').putDownloads([downloadRow(1)]);
    expect(downloadUsage().has('acct-a')).toBe(false);
    await downloadUsageAsync();
  });

  it('serializes removeAccountDownloads and referencedFiles through writeQueue without racing queued async writes', async () => {
    vi.resetModules();
    const { downloadIndex, downloadUsage, downloadUsageAsync, removeAccountDownloads } = await import('./database');
    const a = downloadIndex('acct-a');
    const b = downloadIndex('acct-b');

    b.putDownloads([downloadRow(1, 'b-1.flac', 'art-shared.webp')]);
    b.putCollection(collectionRow('album:b', ['art-b-only.webp']));
    await downloadUsageAsync();

    // Hold acct-a's queued write so we can prove removeAccountDownloads waits behind it and
    // downloadUsage() avoids sync SQLite while writeQueue is busy.
    const gate = Promise.withResolvers<void>();
    const realTxn = fakeDb.withExclusiveTransactionAsync.getMockImplementation()!;
    fakeDb.withExclusiveTransactionAsync.mockImplementationOnce(async fn => {
      await gate.promise;
      await realTxn(fn);
    });

    a.putDownloads([downloadRow(1, 'a-1.flac', 'art-shared.webp')]);
    const removedFiles: string[] = [];
    const removal = removeAccountDownloads('acct-b', name => removedFiles.push(name));

    // Sync downloadUsage() immediately reflects the queued removal without issuing getAllSync.
    fakeDb.getAllSync.mockClear();
    const duringQueue = downloadUsage();
    expect(fakeDb.getAllSync).not.toHaveBeenCalled();
    expect(duringQueue.has('acct-b')).toBe(false);

    gate.resolve();
    await removal;

    // acct-a committed BEFORE acct-b was removed, so shared art was preserved and only acct-b's files went.
    expect(removedFiles.sort()).toEqual(['art-b-only.webp', 'b-1.flac']);
    expect([...await a.referencedFiles()].sort()).toEqual(['a-1.flac', 'art-shared.webp']);
    expect(fakeDb.withTransactionSync).not.toHaveBeenCalled();
    expect(fakeDb.runSync).not.toHaveBeenCalled();

    // Once writeQueue drains, downloadUsage() and downloadUsageAsync() match the committed DB.
    const afterAsync = await downloadUsageAsync();
    expect(afterAsync.get('acct-a')).toEqual({ bytes: 1000, count: 1 });
    expect(afterAsync.has('acct-b')).toBe(false);
    expect(downloadUsage().get('acct-a')).toEqual({ bytes: 1000, count: 1 });
  });
});
