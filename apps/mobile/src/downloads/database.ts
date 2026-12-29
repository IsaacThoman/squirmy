import { openDatabaseAsync, openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';
import { otherAccountsBytes } from '../account/accounts';
import type { DownloadIndex } from './manager';
import type { CollectionRow, DownloadRow } from './model';

const name = 'downloads.db';
const schema = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS downloads (
    account TEXT NOT NULL,
    track_id TEXT NOT NULL,
    album_id TEXT,
    state TEXT NOT NULL,
    quality TEXT NOT NULL,
    file TEXT,
    art TEXT,
    bytes INTEGER,
    added_at INTEGER NOT NULL,
    done_at INTEGER,
    data TEXT NOT NULL,
    PRIMARY KEY (account, track_id)
  );
  CREATE TABLE IF NOT EXISTS download_collections (
    account TEXT NOT NULL,
    id TEXT NOT NULL,
    kind TEXT NOT NULL,
    art TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (account, id)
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
const removalListeners = new Set<(account: string, usage: ReturnType<typeof usageOf>, removed: ReadonlySet<string>) => void>();
/** Latest known per-account download usage, kept current across async reads and removals. */
let cachedUsage: Map<string, { bytes: number; count: number }> | null = null;

/** Target JS time budget per JSON parsing slice during launch load. */
const parseBudgetMs = 6;
const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

async function parseAll<T, R>(rows: readonly T[], parse: (row: T) => R, checkStride: number): Promise<R[]> {
  const out = new Array<R>(rows.length);
  let started = nowMs();
  for (let i = 0; i < rows.length; i++) {
    if (i > 0 && i % checkStride === 0 && nowMs() - started >= parseBudgetMs) {
      await nextTask();
      started = nowMs();
    }
    out[i] = parse(rows[i]!);
  }
  return out;
}

/**
 * The downloads index. Each recording has one row per account: its file, quality, size,
 * album context and when it was added, in columns, with the rest (the track and album as
 * last seen, retries, the server's descriptor) as JSON so it shows with no connection.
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

type FileColumns = { file: string | null; art: string | null };

async function namesOfAsync(downloads: readonly FileColumns[], collections: readonly { art: string }[]): Promise<Set<string>> {
  const names = new Set<string>();
  for (const row of downloads) {
    if (row.file) names.add(row.file);
    if (row.art) names.add(row.art);
  }
  const artLists = await parseAll(collections, row => JSON.parse(row.art) as string[], 32);
  for (const list of artLists) for (const name of list) names.add(name);
  return names;
}

const allDownloadFiles = 'SELECT file, art FROM downloads';
const allCollectionArt = 'SELECT art FROM download_collections';
const putDownloadPrefix = 'INSERT OR REPLACE INTO downloads (account, track_id, album_id, state, quality, file, art, bytes, added_at, done_at, data) VALUES ';
const putDownloadPlaceholder = '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
/** Rows written per multi-row INSERT/DELETE statement (well under SQLite's parameter limit). */
const putChunk = 100;
const removeChunk = 200;
/** Cap serialized JSON per SQL statement so rows with embedded lyrics stay bounded in memory. */
const maxWriteBatchChars = 512 * 1024;
type SqlParam = string | number | null;

/**
 * The index of `account` (a server and user). Reads and writes run asynchronously off the
 * JavaScript thread, serialized in call order so rows stay consistent across mutations and relaunches.
 */
export function downloadIndex(account: string): DownloadIndex {
  return {
    subscribeOtherUsage: listener => {
      // Measure in parallel with load. A deletion can commit before this initial read returns.
      let initial = true;
      void downloadUsageAsync().then(usage => {
        if (initial) listener(otherAccountsBytes(usage, account));
      }, () => undefined);
      const changed = (key: string, usage: ReturnType<typeof usageOf>, removed: ReadonlySet<string>) => {
        if (key === account) return;
        initial = false;
        listener(otherAccountsBytes(usage, account), removed);
      };
      removalListeners.add(changed);
      return () => {
        initial = false;
        removalListeners.delete(changed);
      };
    },
    load: async () => {
      await writeQueue;
      const db = await openAsync();
      const [downloadRows, collectionRows, foreignFiles, foreignArt] = await Promise.all([
        db.getAllAsync<{ data: string }>('SELECT data FROM downloads WHERE account = ?', account),
        db.getAllAsync<{ data: string }>('SELECT data FROM download_collections WHERE account = ?', account),
        db.getAllAsync<FileColumns>('SELECT file, art FROM downloads WHERE account != ?', account),
        db.getAllAsync<{ art: string }>('SELECT art FROM download_collections WHERE account != ?', account),
      ]);
      // Download rows may embed full synced lyrics, so check the frame budget frequently.
      const downloads = await parseAll(downloadRows, row => JSON.parse(row.data) as DownloadRow, 8);
      const collections = await parseAll(collectionRows, row => JSON.parse(row.data) as CollectionRow, 16);
      const foreignReferenced = await namesOfAsync(foreignFiles, foreignArt);
      const referenced = new Set(foreignReferenced);
      for (const row of downloads) {
        if (row.file) referenced.add(row.file);
        if (row.art) referenced.add(row.art);
      }
      for (const row of collections) for (const name of row.art) referenced.add(name);
      return { downloads, collections, referenced, foreignReferenced };
    },
    putDownloads: rows => {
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
            ? (fullSql ??= putDownloadPrefix + Array.from({ length: putChunk }, () => putDownloadPlaceholder).join(', '))
            : putDownloadPrefix + Array.from({ length: count }, () => putDownloadPlaceholder).join(', ');
          const values = params;
          params = [];
          count = 0;
          chars = 0;
          await txn.runAsync(sql, values);
        };
        for (const row of batch) {
          const json = JSON.stringify(row);
          params.push(account, row.trackId, row.albumId, row.state, row.quality, row.file, row.art, row.bytes, row.addedAt, row.doneAt, json);
          count += 1;
          chars += json.length;
          if (count === putChunk || chars >= maxWriteBatchChars) await flush();
        }
        await flush();
      }));
    },
    removeDownloads: trackIds => {
      if (!trackIds.length) return;
      const batch = [...trackIds];
      enqueueWrite(db => db.withExclusiveTransactionAsync(async txn => {
        let fullSql: string | undefined;
        for (let start = 0; start < batch.length; start += removeChunk) {
          const end = Math.min(start + removeChunk, batch.length);
          const count = end - start;
          const sql = count === removeChunk
            ? (fullSql ??= `DELETE FROM downloads WHERE account = ? AND track_id IN (${Array.from({ length: removeChunk }, () => '?').join(', ')})`)
            : `DELETE FROM downloads WHERE account = ? AND track_id IN (${Array.from({ length: count }, () => '?').join(', ')})`;
          const params: string[] = new Array(count + 1);
          params[0] = account;
          for (let i = 0; i < count; i++) params[i + 1] = batch[start + i]!;
          await txn.runAsync(sql, params);
        }
      }));
    },
    putCollection: row => {
      enqueueWrite(async db => {
        await db.runAsync('INSERT OR REPLACE INTO download_collections (account, id, kind, art, data) VALUES (?, ?, ?, ?, ?)',
          [account, row.id, row.kind, JSON.stringify(row.art), JSON.stringify(row)]);
      });
    },
    removeCollection: id => {
      enqueueWrite(async db => {
        await db.runAsync('DELETE FROM download_collections WHERE account = ? AND id = ?', [account, id]);
      });
    },
    referencedFiles: async () => {
      await writeQueue;
      const db = await openAsync();
      const [downloads, collections] = await Promise.all([
        db.getAllAsync<FileColumns>(allDownloadFiles),
        db.getAllAsync<{ art: string }>(allCollectionArt),
      ]);
      return namesOfAsync(downloads, collections);
    },
  };
}

const usageQuery = 'SELECT account, SUM(bytes) AS bytes, COUNT(*) AS count FROM downloads WHERE file IS NOT NULL GROUP BY account';
type UsageColumns = { account: string; bytes: number | null; count: number };
const usageOf = (rows: readonly UsageColumns[]) => new Map(rows.map(row => [row.account, { bytes: row.bytes ?? 0, count: row.count }]));

function snapshotUsage(source: ReadonlyMap<string, { bytes: number; count: number }>): Map<string, { bytes: number; count: number }> {
  const result = new Map<string, { bytes: number; count: number }>();
  for (const [account, entry] of source) {
    if (!pendingRemovals.has(account)) result.set(account, { bytes: entry.bytes, count: entry.count });
  }
  return result;
}

/**
 * Bytes and songs each account has downloaded, by account. Avoids issuing sync SQLite reads
 * while async writes or opening are active on the shared connection.
 */
export function downloadUsage(): Map<string, { bytes: number; count: number }> {
  if (pendingWrites > 0 || opening !== undefined) {
    if (cachedUsage === null) void downloadUsageAsync().catch(() => undefined);
    return cachedUsage ? snapshotUsage(cachedUsage) : new Map();
  }
  const usage = usageOf(open().getAllSync<UsageColumns>(usageQuery));
  cachedUsage = snapshotUsage(usage);
  return snapshotUsage(usage);
}

/** `downloadUsage`, read off the JavaScript thread after queued writes finish. */
export async function downloadUsageAsync(): Promise<Map<string, { bytes: number; count: number }>> {
  await writeQueue;
  const version = removalVersion;
  const usage = usageOf(await (await openAsync()).getAllAsync<UsageColumns>(usageQuery));
  if (version !== removalVersion && cachedUsage) return snapshotUsage(cachedUsage);
  cachedUsage = new Map(usage);
  return snapshotUsage(usage);
}

/**
 * Removes the downloads of an account without a running manager.
 * Rows go first, then only the files they named that no other account
 * uses, so the running manager's transfers are left alone. Serialized on `writeQueue` so
 * it never races queued async mutations on the shared SQLite handle.
 */
export function removeAccountDownloads(account: string, remove: (name: string) => void): Promise<void> {
  pendingRemovals.set(account, (pendingRemovals.get(account) ?? 0) + 1);
  cachedUsage?.delete(account);
  return enqueueWrite(async db => {
    let names: Set<string> = new Set();
    let referenced: Set<string> = new Set();
    let usage: ReturnType<typeof usageOf> = new Map();
    try {
      await db.withExclusiveTransactionAsync(async txn => {
        const [downloads, collections] = await Promise.all([
          txn.getAllAsync<FileColumns>('SELECT file, art FROM downloads WHERE account = ?', account),
          txn.getAllAsync<{ art: string }>('SELECT art FROM download_collections WHERE account = ?', account),
        ]);
        names = await namesOfAsync(downloads, collections);
        await txn.runAsync('DELETE FROM downloads WHERE account = ?', [account]);
        await txn.runAsync('DELETE FROM download_collections WHERE account = ?', [account]);
        const [remainingDownloads, remainingCollections, usageRows] = await Promise.all([
          txn.getAllAsync<FileColumns>(allDownloadFiles),
          txn.getAllAsync<{ art: string }>(allCollectionArt),
          txn.getAllAsync<UsageColumns>(usageQuery),
        ]);
        referenced = await namesOfAsync(remainingDownloads, remainingCollections);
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
    // Publish the transaction's result. An older usage read may have finished during commit.
    removalVersion += 1;
    cachedUsage = usage;
    for (const name of names) {
      if (referenced.has(name)) names.delete(name);
      else remove(name);
    }
    const current = snapshotUsage(usage);
    for (const listener of removalListeners) listener(account, current, names);
  });
}
