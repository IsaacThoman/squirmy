import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import type { SyncAlbum, SyncArtist, SyncLibrary, SyncMix, SyncPlaylist, TrackSummary } from '@squirmy/contracts';
import type { Dirty, LibraryIndex, PlaylistHead } from './model';

let opening: Promise<SQLiteDatabase> | undefined;

/** The tables' layout. A change of layout raises it. */
const schemaVersion = 2;

/**
 * The synced library, one row per entity and account: albums (with their songs' keys),
 * artists, playlists (their items in a column of their own, read after the rest), track
 * rows by key, likes, and where the sync stands. Rows are the server's JSON, so a page
 * reads as the server answers it. Album songs and playlist items stay inside their row's
 * JSON: they are only ever read whole, and as rows they would cost a launch thousands
 * more objects to read.
 */
function open(): Promise<SQLiteDatabase> {
  opening ??= (async () => {
    const db = await openDatabaseAsync('library.db');
    await db.execAsync('PRAGMA journal_mode = WAL');
    // Everything here is a copy of the server's: tables of another layout are dropped, and the
    // next launch takes a snapshot again.
    const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
    if (version?.user_version !== schemaVersion) {
      await db.execAsync(`
        DROP TABLE IF EXISTS sync_state; DROP TABLE IF EXISTS albums; DROP TABLE IF EXISTS artists;
        DROP TABLE IF EXISTS playlists; DROP TABLE IF EXISTS mixes; DROP TABLE IF EXISTS tracks; DROP TABLE IF EXISTS likes;
        PRAGMA user_version = ${schemaVersion};
      `);
    }
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS sync_state (account TEXT PRIMARY KEY NOT NULL, seq TEXT, library TEXT, snapshot_cursor TEXT, synced_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS albums (account TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (account, id));
      CREATE TABLE IF NOT EXISTS artists (account TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (account, id));
      CREATE TABLE IF NOT EXISTS playlists (account TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, items TEXT NOT NULL, PRIMARY KEY (account, id));
      CREATE TABLE IF NOT EXISTS mixes (account TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (account, id));
      CREATE TABLE IF NOT EXISTS tracks (account TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (account, key));
      CREATE TABLE IF NOT EXISTS likes (account TEXT NOT NULL, id TEXT NOT NULL, key TEXT NOT NULL, liked_at TEXT NOT NULL, PRIMARY KEY (account, id));
    `);
    return db;
  })();
  opening.catch(() => { opening = undefined; });
  return opening;
}

/** Rows read per query at launch, so the JS thread parses them a slice at a time. */
const readChunk = 1500;
/** Rows written per statement: SQLite takes at most 32,766 parameters in one. */
const writeChunk = 200;
/**
 * Serialized character cap per SQL write batch (~512 KiB ASCII) so wide rows such as large
 * playlists flush before one statement bloats memory or blocks the JS thread.
 */
const maxWriteBatchChars = 512 * 1024;
/** Target JS time budget per parsing slice before yielding back to the event loop. */
const parseBudgetMs = 6;
/** Hard cap on JSON-parsed rows per JS turn when the clock is fast or frozen. */
const parseRowChunk = readChunk;
/** Rows between clock checks for medium-sized JSON rows during load. */
const parseCheckStride = 32;
/** Hard cap on non-JSON rows (likes) per JS turn before yielding cooperatively. */
const plainRowChunk = 4000;
/** Rows between clock checks for non-JSON rows during load. */
const plainCheckStride = 256;

const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

type SqlParam = string | number | null;
type ParseBudget = { count: number; started: number };
type WriteTargets = {
  albums: Iterable<string>;
  artists: Iterable<string>;
  playlists: Iterable<string>;
  mixes: Iterable<string>;
  tracks: Iterable<string>;
  likes: Iterable<string>;
  meta: boolean;
  library: boolean;
};

// A later sync can update the index between SQL batches. Checkpoint only the
// changes covered by the dirty set so a restart replays anything newer.
function checkpoint(index: LibraryIndex) {
  return { seq: index.seq, library: index.library, snapshotCursor: index.snapshotCursor };
}

const createParseBudget = (): ParseBudget => ({ count: 0, started: nowMs() });

/**
 * Processes `rows` in order, yielding between slices only when a slice reaches `maxRows` or
 * `parseBudgetMs` and more rows remain. Small batches never yield.
 */
async function parseEach<T>(
  rows: readonly T[],
  budget: ParseBudget,
  stale: () => boolean,
  consume: (row: T) => void,
  maxRows = parseRowChunk,
  checkStride = parseCheckStride,
): Promise<boolean> {
  for (let i = 0; i < rows.length; i++) {
    if (budget.count > 0 && (budget.count >= maxRows || (budget.count % checkStride === 0 && nowMs() - budget.started >= parseBudgetMs))) {
      await nextTask();
      if (stale()) return false;
      budget.count = 0;
      budget.started = nowMs();
    }
    consume(rows[i]!);
    budget.count += 1;
  }
  return true;
}

/** Where the store stands for an account. */
export type LibraryStorage = {
  /**
   * Reads the account's library into `index`: where the sync stands, albums, artists and
   * playlists first, then playlist items, likes and track rows a slice per task. `stale` is
   * asked between slices: true drops the read (another account took over).
   */
  load: (index: LibraryIndex, stale: () => boolean) => Promise<boolean>;
  /** Writes the rows `dirty` names as `index` holds them now (absent ones are deleted). */
  save: (index: LibraryIndex, dirty: Dirty) => Promise<void>;
  /** Replaces everything kept for the account with `index`, as one transaction. */
  replace: (index: LibraryIndex) => Promise<void>;
  /** Removes everything kept for the account. */
  remove: () => Promise<void>;
};

export function libraryStorage(account: string): LibraryStorage {
  const loadHeaders = async (db: SQLiteDatabase, index: LibraryIndex, stale: () => boolean): Promise<boolean> => {
    let [albums, artists, playlists, mixes] = await Promise.all([
      db.getAllAsync<{ data: string }>('SELECT data FROM albums WHERE account = ?', account),
      db.getAllAsync<{ data: string }>('SELECT data FROM artists WHERE account = ?', account),
      db.getAllAsync<{ data: string }>('SELECT data FROM playlists WHERE account = ?', account),
      db.getAllAsync<{ data: string }>('SELECT data FROM mixes WHERE account = ?', account),
    ]) as [
      { data: string }[] | null,
      { data: string }[] | null,
      { data: string }[] | null,
      { data: string }[] | null,
    ];
    if (stale()) return false;
    const budget = createParseBudget();
    if (!await parseEach(albums!, budget, stale, row => {
      const album = JSON.parse(row.data) as SyncAlbum;
      index.albums.set(album.id, album);
    })) return false;
    albums = null;
    if (!await parseEach(artists!, budget, stale, row => {
      const artist = JSON.parse(row.data) as SyncArtist;
      index.artists.set(artist.id, artist);
    })) return false;
    artists = null;
    if (!await parseEach(playlists!, budget, stale, row => {
      const playlist = JSON.parse(row.data) as PlaylistHead;
      index.playlists.set(playlist.id, playlist);
    })) return false;
    playlists = null;
    if (!await parseEach(mixes!, budget, stale, row => {
      const mix = JSON.parse(row.data) as SyncMix;
      index.mixes.set(mix.id, mix);
    })) return false;
    mixes = null;
    return true;
  };

  const loadCollections = async (db: SQLiteDatabase, index: LibraryIndex, stale: () => boolean): Promise<boolean> => {
    let [playlistItems, likes] = await Promise.all([
      db.getAllAsync<{ id: string; items: string }>('SELECT id, items FROM playlists WHERE account = ?', account),
      db.getAllAsync<{ id: string; key: string; liked_at: string }>('SELECT id, key, liked_at FROM likes WHERE account = ?', account),
    ]) as [
      { id: string; items: string }[] | null,
      { id: string; key: string; liked_at: string }[] | null,
    ];
    if (stale()) return false;
    const budget = createParseBudget();
    // Each playlist's items array can hold thousands of entries, so check the clock per row.
    if (!await parseEach(playlistItems!, budget, stale, row => {
      index.items.set(row.id, JSON.parse(row.items) as SyncPlaylist['items']);
    }, parseRowChunk, 1)) return false;
    playlistItems = null;
    if (!await parseEach(likes!, budget, stale, row => {
      index.likes.set(row.id, { id: row.id, key: row.key, likedAt: row.liked_at });
    }, plainRowChunk, plainCheckStride)) return false;
    likes = null;
    return true;
  };

  const load: LibraryStorage['load'] = async (index, stale) => {
    const db = await open();
    const state = await db.getFirstAsync<{ seq: string | null; library: string | null; snapshot_cursor: string | null; synced_at: number | null }>(
      'SELECT seq, library, snapshot_cursor, synced_at FROM sync_state WHERE account = ?', account);
    if (stale()) return false;
    if (!state) return true;
    const library = state.library ? JSON.parse(state.library) as SyncLibrary : null;
    if (!await loadHeaders(db, index, stale)) return false;
    // Publish sync state with the parsed headers so readers never observe a half-loaded Library.
    index.seq = state.seq;
    index.library = library;
    index.snapshotCursor = state.snapshot_cursor;
    index.syncedAt = typeof state.synced_at === 'number' && Number.isFinite(state.synced_at) && state.synced_at > 0 ? state.synced_at : null;
    // The Library can be drawn from here on; the songs follow.
    index.invalidateCache();
    index.changed();
    await nextTask();
    if (stale()) return false;
    if (!await loadCollections(db, index, stale)) return false;
    // Paginate by the primary key `(account, key)` instead of `rowid`: avoids a full-account
    // scan + temp B-tree sort on every chunk while keeping the exact same slice size.
    // Give the first paint a turn after collections. Each subsequent SQLite query already
    // yields to native code, and parseEach yields again if decoding that page runs long.
    await nextTask();
    let after: string | null = null;
    for (;;) {
      if (stale()) return false;
      const rows: { key: string; data: string }[] = after === null
        ? await db.getAllAsync<{ key: string; data: string }>('SELECT key, data FROM tracks WHERE account = ? ORDER BY key LIMIT ?', account, readChunk)
        : await db.getAllAsync<{ key: string; data: string }>('SELECT key, data FROM tracks WHERE account = ? AND key > ? ORDER BY key LIMIT ?', account, after, readChunk);
      if (stale()) return false;
      const budget = createParseBudget();
      if (!await parseEach(rows, budget, stale, row => {
        index.putTrack(JSON.parse(row.data) as TrackSummary, false);
      })) return false;
      if (rows.length < readChunk) break;
      after = rows.at(-1)!.key;
    }
    index.invalidateCache();
    // Loading rows never marks them dirty. Keep any live changes made between read slices.
    return true;
  };

  const remove = async (db: SQLiteDatabase, table: string, column: string, ids: string[]) => {
    if (ids.length === 0) return;
    let fullSql: string | undefined;
    for (let start = 0; start < ids.length; start += writeChunk) {
      const end = Math.min(start + writeChunk, ids.length);
      const count = end - start;
      const sql = count === writeChunk
        ? (fullSql ??= `DELETE FROM ${table} WHERE account = ? AND ${column} IN (${Array.from({ length: writeChunk }, () => '?').join(', ')})`)
        : `DELETE FROM ${table} WHERE account = ? AND ${column} IN (${Array.from({ length: count }, () => '?').join(', ')})`;
      const params: string[] = new Array(count + 1);
      params[0] = account;
      for (let i = 0; i < count; i++) params[i + 1] = ids[start + i]!;
      await db.runAsync(sql, params);
    }
  };

  /**
   * Serializes and writes present rows of `ids` one SQL batch at a time so large writes bound
   * per-turn JS time and peak serialized allocations. Yields to the event loop when serializing
   * exceeds `parseBudgetMs` or after flushing a full batch so resyncs never freeze UI frames.
   * Absent ids are deleted afterwards.
   */
  const writeTable = async <T>(
    db: SQLiteDatabase,
    table: string,
    columns: readonly string[],
    idColumn: string,
    ids: Iterable<string>,
    get: (id: string) => T | undefined,
    append: (params: SqlParam[], id: string, value: T) => number,
    budget: ParseBudget,
  ) => {
    let gone: string[] | undefined;
    let params: SqlParam[] = [];
    let count = 0;
    let chars = 0;
    let rowPlaceholder: string | undefined;
    let prefix: string | undefined;
    let fullSql: string | undefined;

    const yieldIfNeeded = async () => {
      if (budget.count > 0 && nowMs() - budget.started >= parseBudgetMs) {
        await nextTask();
        budget.count = 0;
        budget.started = nowMs();
      }
    };

    const flush = async (hitCharCap: boolean) => {
      if (count === 0) return;
      rowPlaceholder ??= `(${columns.map(() => '?').join(', ')})`;
      prefix ??= `INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES `;
      const sql = count === writeChunk
        ? (fullSql ??= prefix + Array.from({ length: writeChunk }, () => rowPlaceholder).join(', '))
        : prefix + Array.from({ length: count }, () => rowPlaceholder).join(', ');
      const batch = params;
      params = [];
      count = 0;
      chars = 0;
      await db.runAsync(sql, batch);
      if (hitCharCap || nowMs() - budget.started >= parseBudgetMs) {
        await nextTask();
        budget.count = 0;
        budget.started = nowMs();
      }
    };

    for (const id of ids) {
      const value = get(id);
      if (value === undefined) {
        (gone ??= []).push(id);
        continue;
      }
      if (budget.count > 0 && budget.count % parseCheckStride === 0) await yieldIfNeeded();
      chars += append(params, id, value);
      count += 1;
      budget.count += 1;
      const hitCharCap = chars >= maxWriteBatchChars;
      if (count === writeChunk || hitCharCap) await flush(hitCharCap);
    }
    await flush(false);
    if (gone) await remove(db, table, idColumn, gone);
  };

  const appendJson = (params: SqlParam[], id: string, value: unknown): number => {
    const json = JSON.stringify(value);
    params.push(account, id, json);
    return json.length;
  };

  /** Writes the rows of `ids` in each table; ids the index no longer holds are deleted. */
  const write = async (db: SQLiteDatabase, index: LibraryIndex, dirty: WriteTargets, state: ReturnType<typeof checkpoint>) => {
    const budget = createParseBudget();
    await writeTable(db, 'albums', ['account', 'id', 'data'], 'id', dirty.albums, id => index.albums.get(id), appendJson, budget);
    await writeTable(db, 'artists', ['account', 'id', 'data'], 'id', dirty.artists, id => index.artists.get(id), appendJson, budget);
    await writeTable(db, 'playlists', ['account', 'id', 'data', 'items'], 'id', dirty.playlists, id => index.playlists.get(id), (params, id, head) => {
      const headJson = JSON.stringify(head);
      const itemsJson = JSON.stringify(index.items.get(id) ?? []);
      params.push(account, id, headJson, itemsJson);
      return headJson.length + itemsJson.length;
    }, budget);
    await writeTable(db, 'mixes', ['account', 'id', 'data'], 'id', dirty.mixes, id => index.mixes.get(id), appendJson, budget);
    await writeTable(db, 'tracks', ['account', 'key', 'data'], 'key', dirty.tracks, key => index.tracks.get(key), appendJson, budget);
    await writeTable(db, 'likes', ['account', 'id', 'key', 'liked_at'], 'id', dirty.likes, id => index.likes.get(id), (params, id, like) => {
      params.push(account, id, like.key, like.likedAt);
      return 0;
    }, budget);
    if (dirty.library) {
      await db.runAsync('INSERT OR REPLACE INTO sync_state (account, seq, library, snapshot_cursor, synced_at) VALUES (?, ?, ?, ?, ?)',
        [account, state.seq, state.library ? JSON.stringify(state.library) : null, state.snapshotCursor, Date.now()]);
    } else if (dirty.meta) {
      const updatedAt = Date.now();
      const result = await db.runAsync('UPDATE sync_state SET seq = ?, snapshot_cursor = ?, synced_at = ? WHERE account = ?',
        [state.seq, state.snapshotCursor, updatedAt, account]);
      if (!result?.changes) {
        await db.runAsync('INSERT OR REPLACE INTO sync_state (account, seq, library, snapshot_cursor, synced_at) VALUES (?, ?, ?, ?, ?)',
          [account, state.seq, state.library ? JSON.stringify(state.library) : null, state.snapshotCursor, updatedAt]);
      }
    }
  };

  return {
    load,
    save: async (index, dirty) => {
      const state = checkpoint(index);
      const db = await open();
      await db.withExclusiveTransactionAsync(async txn => write(txn, index, dirty, state));
    },
    replace: async index => {
      const db = await open();
      // Taken before the write: what changes while it runs is left for the next save.
      index.takeDirty();
      const state = checkpoint(index);
      await db.withExclusiveTransactionAsync(async txn => {
        for (const table of ['albums', 'artists', 'playlists', 'mixes', 'tracks', 'likes']) await txn.runAsync(`DELETE FROM ${table} WHERE account = ?`, [account]);
        await write(txn, index, {
          albums: index.albums.keys(), artists: index.artists.keys(), playlists: index.playlists.keys(),
          mixes: index.mixes.keys(), tracks: index.tracks.keys(), likes: index.likes.keys(), meta: true, library: true,
        }, state);
      });
    },
    remove: async () => {
      const db = await open();
      await db.withExclusiveTransactionAsync(async txn => {
        for (const table of ['sync_state', 'albums', 'artists', 'playlists', 'mixes', 'tracks', 'likes']) await txn.runAsync(`DELETE FROM ${table} WHERE account = ?`, [account]);
      });
    },
  };
}

/** Removes a library kept for an account that is no longer on the device. */
export function removeLibrary(account: string): void {
  void libraryStorage(account).remove().catch(() => undefined);
}

