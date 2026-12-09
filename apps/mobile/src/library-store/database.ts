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

const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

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
  const load: LibraryStorage['load'] = async (index, stale) => {
    const db = await open();
    const state = await db.getFirstAsync<{ seq: string | null; library: string | null; snapshot_cursor: string | null }>(
      'SELECT seq, library, snapshot_cursor FROM sync_state WHERE account = ?', account);
    if (stale()) return false;
    if (!state) return true;
    index.seq = state.seq;
    index.library = state.library ? JSON.parse(state.library) as SyncLibrary : null;
    index.snapshotCursor = state.snapshot_cursor;
    const [albums, artists, playlists, mixes] = await Promise.all([
      db.getAllAsync<{ data: string }>('SELECT data FROM albums WHERE account = ?', account),
      db.getAllAsync<{ data: string }>('SELECT data FROM artists WHERE account = ?', account),
      db.getAllAsync<{ data: string }>('SELECT data FROM playlists WHERE account = ?', account),
      db.getAllAsync<{ data: string }>('SELECT data FROM mixes WHERE account = ?', account),
    ]);
    if (stale()) return false;
    for (const row of albums) {
      const album = JSON.parse(row.data) as SyncAlbum;
      index.albums.set(album.id, album);
    }
    for (const row of artists) {
      const artist = JSON.parse(row.data) as SyncArtist;
      index.artists.set(artist.id, artist);
    }
    for (const row of playlists) {
      const playlist = JSON.parse(row.data) as PlaylistHead;
      index.playlists.set(playlist.id, playlist);
    }
    for (const row of mixes) {
      const mix = JSON.parse(row.data) as SyncMix;
      index.mixes.set(mix.id, mix);
    }
    // The Library can be drawn from here on; the songs follow.
    index.invalidateCache();
    index.changed();
    await nextTask();
    if (stale()) return false;
    const [playlistItems, likes] = await Promise.all([
      db.getAllAsync<{ id: string; items: string }>('SELECT id, items FROM playlists WHERE account = ?', account),
      db.getAllAsync<{ id: string; key: string; liked_at: string }>('SELECT id, key, liked_at FROM likes WHERE account = ?', account),
    ]);
    if (stale()) return false;
    for (const row of playlistItems) {
      index.items.set(row.id, JSON.parse(row.items) as SyncPlaylist['items']);
    }
    for (const row of likes) {
      index.likes.set(row.id, { id: row.id, key: row.key, likedAt: row.liked_at });
    }
    // Paginate by the primary key `(account, key)` instead of `rowid`: avoids a full-account
    // scan + temp B-tree sort on every chunk while keeping the exact same slice size.
    let after: string | null = null;
    for (;;) {
      await nextTask();
      if (stale()) return false;
      const rows: { key: string; data: string }[] = after === null
        ? await db.getAllAsync<{ key: string; data: string }>('SELECT key, data FROM tracks WHERE account = ? ORDER BY key LIMIT ?', account, readChunk)
        : await db.getAllAsync<{ key: string; data: string }>('SELECT key, data FROM tracks WHERE account = ? AND key > ? ORDER BY key LIMIT ?', account, after, readChunk);
      for (const row of rows) index.putTrack(JSON.parse(row.data) as TrackSummary, false);
      if (rows.length < readChunk) break;
      after = rows.at(-1)!.key;
    }
    index.invalidateCache();
    // What was read is what is saved.
    index.takeDirty();
    return true;
  };

  /** Inserts or replaces `values` (one array of columns per row) in slices of `writeChunk`. */
  const insert = async (db: SQLiteDatabase, table: string, columns: string[], values: unknown[][]) => {
    const row = `(${columns.map(() => '?').join(', ')})`;
    for (let start = 0; start < values.length; start += writeChunk) {
      const slice = values.slice(start, start + writeChunk);
      await db.runAsync(`INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES ${slice.map(() => row).join(', ')}`,
        slice.flat() as (string | number | null)[]);
    }
  };

  const remove = async (db: SQLiteDatabase, table: string, column: string, ids: string[]) => {
    for (let start = 0; start < ids.length; start += writeChunk) {
      const slice = ids.slice(start, start + writeChunk);
      await db.runAsync(`DELETE FROM ${table} WHERE account = ? AND ${column} IN (${slice.map(() => '?').join(', ')})`, [account, ...slice]);
    }
  };

  /** Writes the rows of `ids` in each table; ids the index no longer holds are deleted. */
  const write = async (db: SQLiteDatabase, index: LibraryIndex, dirty: Dirty) => {
    const split = <T>(ids: Iterable<string>, get: (id: string) => T | undefined) => {
      const present: [string, T][] = [];
      const gone: string[] = [];
      for (const id of ids) {
        const value = get(id);
        if (value === undefined) gone.push(id);
        else present.push([id, value]);
      }
      return { present, gone };
    };
    const albums = split(dirty.albums, id => index.albums.get(id));
    await insert(db, 'albums', ['account', 'id', 'data'], albums.present.map(([id, album]) => [account, id, JSON.stringify(album)]));
    await remove(db, 'albums', 'id', albums.gone);
    const artists = split(dirty.artists, id => index.artists.get(id));
    await insert(db, 'artists', ['account', 'id', 'data'], artists.present.map(([id, artist]) => [account, id, JSON.stringify(artist)]));
    await remove(db, 'artists', 'id', artists.gone);
    const playlists = split(dirty.playlists, id => index.playlists.get(id));
    await insert(db, 'playlists', ['account', 'id', 'data', 'items'],
      playlists.present.map(([id, head]) => [account, id, JSON.stringify(head), JSON.stringify(index.items.get(id) ?? [])]));
    await remove(db, 'playlists', 'id', playlists.gone);
    const mixes = split(dirty.mixes, id => index.mixes.get(id));
    await insert(db, 'mixes', ['account', 'id', 'data'], mixes.present.map(([id, mix]) => [account, id, JSON.stringify(mix)]));
    await remove(db, 'mixes', 'id', mixes.gone);
    const tracks = split(dirty.tracks, key => index.tracks.get(key));
    await insert(db, 'tracks', ['account', 'key', 'data'], tracks.present.map(([key, track]) => [account, key, JSON.stringify(track)]));
    await remove(db, 'tracks', 'key', tracks.gone);
    const likes = split(dirty.likes, id => index.likes.get(id));
    await insert(db, 'likes', ['account', 'id', 'key', 'liked_at'], likes.present.map(([id, like]) => [account, id, like.key, like.likedAt]));
    await remove(db, 'likes', 'id', likes.gone);
    if (dirty.state) {
      await db.runAsync('INSERT OR REPLACE INTO sync_state (account, seq, library, snapshot_cursor, synced_at) VALUES (?, ?, ?, ?, ?)',
        [account, index.seq, index.library ? JSON.stringify(index.library) : null, index.snapshotCursor, Date.now()]);
    }
  };

  return {
    load,
    save: async (index, dirty) => {
      const db = await open();
      await db.withExclusiveTransactionAsync(async txn => write(txn, index, dirty));
    },
    replace: async index => {
      const db = await open();
      const all: Dirty = {
        albums: new Set(index.albums.keys()), artists: new Set(index.artists.keys()), playlists: new Set(index.playlists.keys()),
        mixes: new Set(index.mixes.keys()), tracks: new Set(index.tracks.keys()), likes: new Set(index.likes.keys()), state: true,
      };
      // Taken before the write: what changes while it runs is left for the next save.
      index.takeDirty();
      await db.withExclusiveTransactionAsync(async txn => {
        for (const table of ['albums', 'artists', 'playlists', 'mixes', 'tracks', 'likes']) await txn.runAsync(`DELETE FROM ${table} WHERE account = ?`, [account]);
        await write(txn, index, all);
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

