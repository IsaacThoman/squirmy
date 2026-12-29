import { openDatabaseAsync, openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';
import { cacheFiles } from './files';
import type { CacheIndex } from './manager';
import type { CacheRow } from './model';

const name = 'streaming-cache.db';
const schema = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS cached_tracks (
    account TEXT NOT NULL,
    track_id TEXT NOT NULL,
    quality TEXT NOT NULL,
    file TEXT NOT NULL,
    file_id TEXT NOT NULL,
    art TEXT,
    bytes INTEGER NOT NULL,
    added_at INTEGER NOT NULL,
    played_at INTEGER,
    data TEXT NOT NULL,
    PRIMARY KEY (account, track_id, quality)
  );
`;

let database: SQLiteDatabase | undefined;
let opening: Promise<SQLiteDatabase> | undefined;
/** Serializes async SQLite mutations so writes land in exact call order off the JS hot path. */
let writeQueue: Promise<void> = Promise.resolve();
/** Queued or in-flight async writes; sync reads never touch the shared handle while non-zero. */
let pendingWrites = 0;
/** Accounts with a queued removal not yet committed, excluded from cached usage immediately. */
const pendingRemovals = new Map<string, number>();
// A read already running on the shared connection can finish after a removal commits.
let removalVersion = 0;
const removalListeners = new Set<(account: string) => void>();
/** Latest known per-account cache usage, kept current across async reads and removals. */
let cachedUsage: Map<string, { bytes: number; count: number }> | null = null;
/** Usage computed during `load()` for one account so `others()` can merge it in either order. */
let loadedAccountUsage: { account: string; bytes: number; count: number } | null = null;

/** Target JS time budget per JSON parsing slice during launch load. */
const parseBudgetMs = 6;
const parseCheckStride = 32;
/** Rows written per multi-row INSERT/DELETE statement (well under SQLite's parameter limit). */
const putChunk = 100;
const removeChunk = 200;
/** Cap serialized JSON per SQL statement so large batches stay bounded in memory. */
const maxWriteBatchChars = 512 * 1024;
const putCachePrefix = 'INSERT OR REPLACE INTO cached_tracks (account, track_id, quality, file, file_id, art, bytes, added_at, played_at, data) VALUES ';
const putCachePlaceholder = '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
const usageQuery = 'SELECT account, SUM(bytes) AS bytes, COUNT(*) AS count FROM cached_tracks GROUP BY account';
type SqlParam = string | number | null;
type UsageColumns = { account: string; bytes: number | null; count: number };
const usageOf = (rows: readonly UsageColumns[]) => new Map(rows.map(row => [row.account, { bytes: row.bytes ?? 0, count: row.count }]));
const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

async function parseAll<T, R>(rows: readonly T[], parse: (row: T) => R): Promise<R[]> {
  const out = new Array<R>(rows.length);
  let started = nowMs();
  for (let i = 0; i < rows.length; i++) {
    if (i > 0 && i % parseCheckStride === 0 && nowMs() - started >= parseBudgetMs) {
      await nextTask();
      started = nowMs();
    }
    out[i] = parse(rows[i]!);
  }
  return out;
}

/**
 * The streaming cache's index, in a database of its own so it never mixes with downloads.
 * It lives with the app's documents, not in the Caches folder, so it survives the system
 * emptying that folder and can tell what went. One row per account, recording and quality:
 * its file, the server's file id, size and times in columns, with the rest (the server's
 * descriptor, the track as last seen) as JSON.
 */
function open(): SQLiteDatabase {
  if (database) return database;
  database = openDatabaseSync(name);
  database.execSync(schema);
  return database;
}

/**
 * The same database, opened off the JavaScript thread for async reads and writes. expo-sqlite
 * shares one connection between the two ways of opening it.
 */
function openAsync(): Promise<SQLiteDatabase> {
  if (database) return Promise.resolve(database);
  opening ??= openDatabaseAsync(name).then(async db => {
    await db.execAsync(schema);
    database ??= db;
    opening = undefined;
    return database;
  }, error => {
    opening = undefined;
    throw error;
  });
  return opening;
}

function enqueueWrite(work: (db: SQLiteDatabase) => Promise<void>): Promise<void> {
  pendingWrites += 1;
  const next = writeQueue.then(async () => {
    const db = await openAsync();
    await work(db);
  }).catch(() => undefined).finally(() => {
    pendingWrites -= 1;
  });
  writeQueue = next;
  return next;
}

function snapshotUsage(source: ReadonlyMap<string, { bytes: number; count: number }>): Map<string, { bytes: number; count: number }> {
  const result = new Map<string, { bytes: number; count: number }>();
  for (const [account, entry] of source) {
    if (!pendingRemovals.has(account)) result.set(account, { bytes: entry.bytes, count: entry.count });
  }
  return result;
}

async function deleteGrouped(txn: SQLiteDatabase, byAccount: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>): Promise<void> {
  let fullSql: string | undefined;
  for (const [account, byQuality] of byAccount) {
    for (const [quality, trackIds] of byQuality) {
      for (let start = 0; start < trackIds.length; start += removeChunk) {
        const end = Math.min(start + removeChunk, trackIds.length);
        const count = end - start;
        const sql = count === removeChunk
          ? (fullSql ??= `DELETE FROM cached_tracks WHERE account = ? AND quality = ? AND track_id IN (${Array.from({ length: removeChunk }, () => '?').join(', ')})`)
          : `DELETE FROM cached_tracks WHERE account = ? AND quality = ? AND track_id IN (${Array.from({ length: count }, () => '?').join(', ')})`;
        const params: string[] = new Array(count + 2);
        params[0] = account;
        params[1] = quality;
        for (let i = 0; i < count; i++) params[i + 2] = trackIds[start + i]!;
        await txn.runAsync(sql, params);
      }
    }
  }
}

function namesOf(rows: readonly { file: string; art: string | null }[]): Set<string> {
  const names = new Set<string>();
  for (const row of rows) {
    names.add(row.file);
    if (row.art) names.add(row.art);
  }
  return names;
}

/** Every file any account's rows use, read after queued writes finish. */
export async function referencedCacheFiles(): Promise<Set<string>> {
  await writeQueue;
  return namesOf(await (await openAsync()).getAllAsync<{ file: string; art: string | null }>('SELECT file, art FROM cached_tracks'));
}

/**
 * Bytes and songs each account keeps in the cache, by account. Avoids issuing sync SQLite
 * reads while async writes or opening are active on the shared connection.
 */
export function cacheUsage(): Map<string, { bytes: number; count: number }> {
  if (pendingWrites > 0 || opening !== undefined) {
    if (cachedUsage === null) void cacheUsageAsync().catch(() => undefined);
    return cachedUsage ? snapshotUsage(cachedUsage) : new Map();
  }
  const usage = usageOf(open().getAllSync<UsageColumns>(usageQuery));
  cachedUsage = snapshotUsage(usage);
  return snapshotUsage(usage);
}

/** `cacheUsage`, read off the JavaScript thread after queued writes finish. */
export async function cacheUsageAsync(): Promise<Map<string, { bytes: number; count: number }>> {
  await writeQueue;
  const version = removalVersion;
  const usage = usageOf(await (await openAsync()).getAllAsync<UsageColumns>(usageQuery));
  if (version !== removalVersion && cachedUsage) return snapshotUsage(cachedUsage);
  cachedUsage = new Map(usage);
  return snapshotUsage(usage);
}

/**
 * Removes what an account keeps in the cache, even if another account started its cache
 * while deletion was pending. Only that account's files go, so a fetch in flight
 * for another account keeps its file. Serialized on `writeQueue` so it never races queued
 * async mutations on the shared SQLite handle.
 */
export function removeStreamingCache(account: string): Promise<void> {
  pendingRemovals.set(account, (pendingRemovals.get(account) ?? 0) + 1);
  cachedUsage?.delete(account);
  const removal = enqueueWrite(async db => {
    let rows: { file: string; art: string | null }[] = [];
    let referenced: Set<string> = new Set();
    let usage: ReturnType<typeof usageOf> = new Map();
    try {
      await db.withExclusiveTransactionAsync(async txn => {
        rows = await txn.getAllAsync<{ file: string; art: string | null }>('SELECT file, art FROM cached_tracks WHERE account = ?', account);
        await txn.runAsync('DELETE FROM cached_tracks WHERE account = ?', [account]);
        const [remainingRows, usageRows] = await Promise.all([
          txn.getAllAsync<{ file: string; art: string | null }>('SELECT file, art FROM cached_tracks'),
          txn.getAllAsync<UsageColumns>(usageQuery),
        ]);
        referenced = namesOf(remainingRows);
        usage = usageOf(usageRows);
      });
    } catch (error) {
      cachedUsage = null;
      throw error;
    } finally {
      const remaining = pendingRemovals.get(account) ?? 0;
      if (remaining <= 1) pendingRemovals.delete(account);
      else pendingRemovals.set(account, remaining - 1);
    }
    removalVersion += 1;
    cachedUsage = usage;
    if (loadedAccountUsage?.account === account) loadedAccountUsage = null;
    const files = cacheFiles();
    for (const row of rows) for (const name of [row.file, row.art]) if (name && !referenced.has(name)) files.remove(name);
  });
  // Stop counting these rows before another cache can evict its own files for them.
  for (const listener of removalListeners) listener(account);
  return removal;
}

type ForeignColumns = {
  account: string; track_id: string; quality: CacheRow['quality']; file: string; art: string | null; bytes: number; added_at: number; played_at: number | null;
};

/**
 * The index of `account` (a server and user). Reads and writes run asynchronously off the
 * JavaScript thread, serialized in call order so rows stay consistent across mutations and relaunches.
 */
export function cacheIndex(account: string): CacheIndex {
  return {
    onAccountRemoved: listener => {
      removalListeners.add(listener);
      return () => removalListeners.delete(listener);
    },
    load: async () => {
      await writeQueue;
      const version = removalVersion;
      const rows = await (await openAsync()).getAllAsync<{ data: string }>('SELECT data FROM cached_tracks WHERE account = ?', account);
      const parsed = await parseAll(rows, row => JSON.parse(row.data) as CacheRow);
      if (version !== removalVersion) return parsed;
      let bytes = 0;
      for (const row of parsed) bytes += row.bytes;
      loadedAccountUsage = { account, bytes, count: parsed.length };
      if (cachedUsage) {
        if (parsed.length) cachedUsage.set(account, { bytes, count: parsed.length });
        else cachedUsage.delete(account);
      }
      return parsed;
    },
    put: rows => {
      if (!rows.length) return;
      const batch = [...rows];
      enqueueWrite(db => db.withExclusiveTransactionAsync(async txn => {
        let params: SqlParam[] = [];
        let count = 0;
        let chars = 0;
        let fullSql: string | undefined;
        const flush = async () => {
          if (count === 0) return;
          const sql = count === putChunk
            ? (fullSql ??= putCachePrefix + Array.from({ length: putChunk }, () => putCachePlaceholder).join(', '))
            : putCachePrefix + Array.from({ length: count }, () => putCachePlaceholder).join(', ');
          const values = params;
          params = [];
          count = 0;
          chars = 0;
          await txn.runAsync(sql, values);
        };
        for (const row of batch) {
          const json = JSON.stringify(row);
          params.push(account, row.trackId, row.quality, row.file, row.fileId, row.art, row.bytes, row.addedAt, row.playedAt, json);
          count += 1;
          chars += json.length;
          if (count === putChunk || chars >= maxWriteBatchChars) await flush();
        }
        await flush();
      }));
    },
    remove: rows => {
      if (!rows.length) return;
      const batch = [...rows];
      enqueueWrite(db => db.withExclusiveTransactionAsync(async txn => {
        const byQuality = new Map<string, string[]>();
        for (const row of batch) {
          let ids = byQuality.get(row.quality);
          if (!ids) byQuality.set(row.quality, ids = []);
          ids.push(row.trackId);
        }
        await deleteGrouped(txn, new Map([[account, byQuality]]));
      }));
    },
    others: async () => {
      await writeQueue;
      const version = removalVersion;
      const rows = (await (await openAsync()).getAllAsync<ForeignColumns>(
        'SELECT account, track_id, quality, file, art, bytes, added_at, played_at FROM cached_tracks WHERE account != ?', account,
      )).map(row => ({
        account: row.account, trackId: row.track_id, quality: row.quality, file: row.file, art: row.art, bytes: row.bytes,
        addedAt: row.added_at, playedAt: row.played_at,
      }));
      if (version !== removalVersion) return rows;
      const next = new Map<string, { bytes: number; count: number }>();
      const current = cachedUsage?.get(account) ?? (loadedAccountUsage?.account === account && loadedAccountUsage.count > 0 ? loadedAccountUsage : undefined);
      if (current) next.set(account, { bytes: current.bytes, count: current.count });
      for (const row of rows) {
        const entry = next.get(row.account);
        if (entry) {
          entry.bytes += row.bytes;
          entry.count += 1;
        } else {
          next.set(row.account, { bytes: row.bytes, count: 1 });
        }
      }
      cachedUsage = next;
      return rows;
    },
    removeOthers: rows => {
      if (!rows.length) return;
      const batch = [...rows];
      if (cachedUsage) {
        for (const row of batch) {
          const entry = cachedUsage.get(row.account);
          if (!entry) continue;
          entry.bytes = Math.max(0, entry.bytes - row.bytes);
          entry.count -= 1;
          if (entry.count <= 0) cachedUsage.delete(row.account);
        }
      }
      enqueueWrite(db => db.withExclusiveTransactionAsync(async txn => {
        const byAccount = new Map<string, Map<string, string[]>>();
        for (const row of batch) {
          let byQuality = byAccount.get(row.account);
          if (!byQuality) byAccount.set(row.account, byQuality = new Map());
          let ids = byQuality.get(row.quality);
          if (!ids) byQuality.set(row.quality, ids = []);
          ids.push(row.trackId);
        }
        await deleteGrouped(txn, byAccount);
      }));
    },
    referencedFiles: referencedCacheFiles,
  };
}
