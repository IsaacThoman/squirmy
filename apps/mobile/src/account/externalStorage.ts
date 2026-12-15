import type { ExternalStorage } from '@squirmy/client-core';
import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';

let store: SQLiteDatabase | undefined;
function database() {
  if (store) return store;
  store = openDatabaseSync('external-music.db');
  store.execSync(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS entries (
      account TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (account, key)
    ) WITHOUT ROWID`);
  return store;
}

// One transaction per response instead of a disk commit for each artist, song and cover.
const pending = new Map<string, Map<string, string>>();
export function externalStorage(account: string): ExternalStorage {
  return {
    get(key) {
      return pending.get(account)?.get(key) ?? database().getFirstSync<{ value: string }>(
        'SELECT value FROM entries WHERE account = ? AND key = ?', account, key,
      )?.value ?? null;
    },
    set(key, value) {
      let batch = pending.get(account);
      if (!batch) {
        const entries = new Map<string, string>();
        batch = entries;
        pending.set(account, batch);
        queueMicrotask(() => {
          if (pending.get(account) !== entries) return;
          pending.delete(account);
          try {
            const db = database();
            db.withTransactionSync(() => {
              const write = db.prepareSync('INSERT OR REPLACE INTO entries VALUES (?, ?, ?)');
              try {
                for (const [name, data] of entries) write.executeSync(account, name, data);
              } finally {
                write.finalizeSync();
              }
            });
          } catch {
            console.warn('Could not save music server metadata on this device.');
          }
        });
      }
      batch.set(key, value);
    },
  };
}

export function forgetExternalStorage(account: string) {
  pending.delete(account);
  database().runSync('DELETE FROM entries WHERE account = ?', account);
}
