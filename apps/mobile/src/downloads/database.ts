import { openDatabaseAsync, openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';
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
    return database;
  }, error => {
    opening = undefined;
    throw error;
  });
  return opening;
}

function enqueueWrite(work: (db: SQLiteDatabase) => Promise<void>): void {
  writeQueue = writeQueue.then(async () => {
    const db = await openAsync();
    await work(db);
  }).catch(() => undefined);
}

type FileColumns = { file: string | null; art: string | null };

/** The files named by these rows of `downloads` and `download_collections`. */
function namesOf(downloads: readonly FileColumns[], collections: readonly { art: string }[]): Set<string> {
  const names = new Set<string>();
  for (const row of downloads) {
    if (row.file) names.add(row.file);
    if (row.art) names.add(row.art);
  }
  for (const row of collections) for (const name of JSON.parse(row.art) as string[]) names.add(name);
  return names;
}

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
    referencedFiles: () => {
      const db = open();
      return namesOf(db.getAllSync<FileColumns>(allDownloadFiles), db.getAllSync<{ art: string }>(allCollectionArt));
    },
  };
}

const usageQuery = 'SELECT account, SUM(bytes) AS bytes, COUNT(*) AS count FROM downloads WHERE file IS NOT NULL GROUP BY account';
type UsageColumns = { account: string; bytes: number | null; count: number };
const usageOf = (rows: readonly UsageColumns[]) => new Map(rows.map(row => [row.account, { bytes: row.bytes ?? 0, count: row.count }]));

/** Bytes and songs each account has downloaded, by account. */
export function downloadUsage(): Map<string, { bytes: number; count: number }> {
  return usageOf(open().getAllSync<UsageColumns>(usageQuery));
}

/** `downloadUsage`, read off the JavaScript thread. */
export async function downloadUsageAsync(): Promise<Map<string, { bytes: number; count: number }>> {
  await writeQueue;
  return usageOf(await (await openAsync()).getAllAsync<UsageColumns>(usageQuery));
}

/**
 * Removes the downloads of an account that is not the one in use (that one's manager
 * removes its own). Rows go first, then only the files they named that no other account
 * uses, so the running manager's transfers are left alone.
 */
export function removeAccountDownloads(account: string, remove: (name: string) => void): void {
  const db = open();
  const names = namesOf(
    db.getAllSync<FileColumns>('SELECT file, art FROM downloads WHERE account = ?', account),
    db.getAllSync<{ art: string }>('SELECT art FROM download_collections WHERE account = ?', account),
  );
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM downloads WHERE account = ?', account);
    db.runSync('DELETE FROM download_collections WHERE account = ?', account);
  });
  const referenced = downloadIndex(account).referencedFiles();
  for (const name of names) if (!referenced.has(name)) remove(name);
}
