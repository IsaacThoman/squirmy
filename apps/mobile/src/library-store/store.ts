import type { ChangePlan } from '@squirmy/client-core';
import { SYNC_TRACKS_LIMIT, type AlbumDetail, type PlaylistDetail, type SyncChanges, type SyncSnapshotPage, type SyncTracks } from '@squirmy/contracts';
import type { LibraryStorage } from './database';
import { LibraryIndex, type Dirty } from './model';

/** The sync routes the store calls (client-core's `api.sync`). */
export type SyncApi = {
  snapshot: (query: { cursor?: string }) => Promise<SyncSnapshotPage>;
  changes: (query: { since: string; library?: string }) => Promise<SyncChanges>;
  tracks: (body: { keys: string[] }) => Promise<SyncTracks>;
};

export type StoreTimings = {
  /** After the saved library is read, how long a store that never synced waits before its first snapshot. */
  snapshotDelayMs: number;
  /** Socket messages that say the store is behind are gathered for this long before one request. */
  pullDelayMs: number;
  /** Changes are written this long after the last one. */
  saveDelayMs: number;
  /** After a failed request, the next try waits this long. */
  retryMs: number;
};

export const storeTimings: StoreTimings = { snapshotDelayMs: 3000, pullDelayMs: 250, saveDelayMs: 1000, retryMs: 30_000 };

/** Whether log position `a` is after `b`. Positions are decimal strings that may outgrow a double's integers. */
export function seqAfter(a: string, b: string | null): boolean {
  if (b === null) return true;
  return a.length !== b.length ? a.length > b.length : a > b;
}

/** The albums and playlists a pull brought. */
export type Pulled = { albums: string[]; playlists: string[] };

/** What a sync took, for the bench and the logs. */
export type SyncReport = { kind: 'snapshot' | 'changes'; ms: number; pages: number; tracks: number };

/**
 * One account's library on the device: the index pages read synchronously, kept in step
 * with the server. A launch reads what was saved (`start`), off the first screen's way;
 * a store that never synced takes a snapshot in the background. After that it asks only
 * for changes: when the socket connects, and when a socket message carries a log position
 * past the store's (`behind`). Patches the socket and this device's hearts make apply at
 * once (`patch`); the changes that follow fill in the rest. A snapshot fills an index of its
 * own and takes the live one's place when complete, so pages never see half of one.
 */
export class LibraryStore {
  index = new LibraryIndex();
  /** When the store last heard from the server that it was up to date. */
  checkedAt = 0;
  /** The socket is open: every change reaches the store as it happens. */
  private live = false;
  /** A pull was asked for and has not started yet. */
  private pending = false;
  private stopped = false;
  private pulling: Promise<void> | null = null;
  private again = false;
  private pullTimer: ReturnType<typeof setTimeout> | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly pulledListeners = new Set<(pulled: Pulled) => void>();
  private unsubscribeIndex: () => void;
  private version = 0;
  lastSync: SyncReport | null = null;

  constructor(
    private readonly api: SyncApi,
    private readonly storage: LibraryStorage,
    private readonly timings: StoreTimings = storeTimings,
    private readonly now: () => number = Date.now,
  ) {
    this.unsubscribeIndex = this.index.subscribe(this.emit);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getVersion = () => this.version;

  /** Calls `listener` with the albums and playlists each pull brought (all of them, after a snapshot). */
  onPulled(listener: (pulled: Pulled) => void): () => void {
    this.pulledListeners.add(listener);
    return () => { this.pulledListeners.delete(listener); };
  }

  private tellPulled(pulled: Pulled): void {
    for (const listener of [...this.pulledListeners]) listener(pulled);
  }

  private emit = () => {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  };

  /** Reads the saved library, then brings it up to date. */
  async start(): Promise<void> {
    const started = this.now();
    const loaded = await this.storage.load(this.index, () => this.stopped).catch(() => false);
    if (this.stopped) return;
    this.index.loaded = true;
    this.index.changed();
    console.info(`[library] read ${this.index.albums.size} albums, ${this.index.playlists.size} playlists and ${this.index.tracks.size} songs in ${this.now() - started} ms`);
    if (!loaded || !this.index.synced) {
      clearTimeout(this.pullTimer);
      this.pullTimer = setTimeout(() => this.requestPull(), this.timings.snapshotDelayMs);
      return;
    }
    // What changed while the app was closed, also when the socket opened before the rows were read.
    this.requestPull();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.pullTimer);
    clearTimeout(this.retryTimer);
    this.unsubscribeIndex();
    this.listeners.clear();
    this.pulledListeners.clear();
    // What changed is still written: the next launch reads it.
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer);
      this.save();
    }
  }

  /** The socket opened (it asks for what it missed) or closed. */
  setLive(live: boolean): void {
    this.live = live;
    if (live) this.requestPull();
  }

  /**
   * As of when what the store holds is known to be current, for data it hands React Query:
   * now while the socket is open and the store has caught up, else when it last did.
   */
  freshAt(): number {
    return this.live && this.checkedAt > 0 && !this.pending && !this.pulling ? this.now() : this.checkedAt;
  }

  /** A socket message was recorded at `seq`: the store asks for the changes when it is behind. */
  behind(seq: string | undefined): void {
    if (seq === undefined || !seqAfter(seq, this.index.seq)) return;
    this.requestPull();
  }

  /** Asks for what changed (or a snapshot, when never synced) once messages stop arriving for a moment. */
  requestPull(): void {
    if (this.stopped) return;
    clearTimeout(this.pullTimer);
    this.pending = true;
    this.pullTimer = setTimeout(() => {
      this.pending = false;
      void this.pull();
    }, this.timings.pullDelayMs);
  }

  /** Brings the store up to date; resolves when it is, or when the server could not be asked. */
  pull(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.pulling) {
      this.again = true;
      return this.pulling;
    }
    // Not loaded yet: `start` asks once it is.
    if (!this.index.loaded) return Promise.resolve();
    const run = (async () => {
      try {
        do {
          this.again = false;
          if (!this.index.synced) await this.snapshot();
          else await this.catchUp();
        } while (this.again && !this.stopped);
        this.checkedAt = this.now();
      } catch {
        // Offline or refused: the next socket message or reconnect asks again; a store that
        // was never filled tries again on its own.
        if (!this.stopped && !this.index.synced) {
          clearTimeout(this.retryTimer);
          this.retryTimer = setTimeout(() => this.requestPull(), this.timings.retryMs);
        }
      }
    })();
    // Cleared once the run is over, never before it is the one in `pulling`: a run that ends
    // before its first await would otherwise clear it first and leave itself there for good.
    const tracked: Promise<void> = run.finally(() => {
      if (this.pulling === tracked) this.pulling = null;
    });
    this.pulling = tracked;
    return tracked;
  }

  /**
   * A snapshot. The first one (nothing held yet) goes straight into the live index and is
   * written page by page, so a launch that ends before the last page carries on where it
   * stopped. A later one (the server said the store is too far behind) fills an index of its
   * own, which takes the live one's place once complete: pages keep showing the old rows
   * meanwhile, never half of each.
   */
  private async snapshot(): Promise<void> {
    if (this.index.seq === null || this.index.snapshotCursor !== null) return this.fill();
    const started = this.now();
    const next = new LibraryIndex();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await this.api.snapshot(cursor ? { cursor } : {});
      if (this.stopped) return;
      next.addSnapshotPage(page);
      pages += 1;
      cursor = page.nextCursor ?? undefined;
      // A page is parsed and filed in one task; the next waits for frames in between.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    } while (cursor);
    next.loaded = true;
    this.replaceIndex(next);
    // Changes made while the pages were read. Another resync then waits for the next pull.
    await this.catchUp(false);
    if (this.stopped || next !== this.index) return;
    this.lastSync = { kind: 'snapshot', ms: this.now() - started, pages, tracks: next.tracks.size };
    console.info(`[library] synced again: ${pages} pages, ${next.tracks.size} songs in ${this.lastSync.ms} ms`);
    this.tellPulled({ albums: [...next.albums.keys()], playlists: [...next.playlists.keys()] });
    await this.queueWrite(() => this.storage.replace(next));
  }

  /** The first snapshot, into the live index, saved after each page. */
  private async fill(): Promise<void> {
    const started = this.now();
    const index = this.index;
    let cursor = index.snapshotCursor ?? undefined;
    let pages = 0;
    do {
      const page = await this.api.snapshot(cursor ? { cursor } : {});
      if (this.stopped || index !== this.index) return;
      index.addSnapshotPage(page);
      cursor = page.nextCursor ?? undefined;
      index.snapshotCursor = cursor ?? null;
      pages += 1;
      // Albums and playlists open from the device as their pages arrive.
      index.changed();
      await this.queueWrite(() => this.storage.save(index, index.takeDirty()));
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    } while (cursor);
    await this.catchUp(false);
    if (this.stopped || index !== this.index) return;
    this.lastSync = { kind: 'snapshot', ms: this.now() - started, pages, tracks: index.tracks.size };
    console.info(`[library] synced ${pages} pages, ${index.tracks.size} songs in ${this.lastSync.ms} ms`);
    this.tellPulled({ albums: [...index.albums.keys()], playlists: [...index.playlists.keys()] });
  }

  private replaceIndex(next: LibraryIndex): void {
    this.unsubscribeIndex();
    this.index.forgetComposed();
    this.index = next;
    this.unsubscribeIndex = next.subscribe(this.emit);
    next.takeDirty();
    this.emit();
  }

  /** `resync`: whether the server's word that the store is too far behind may start a snapshot now. */
  private async catchUp(resync = true): Promise<void> {
    const started = this.now();
    const index = this.index;
    const changes = await this.api.changes({ since: index.seq!, ...index.library ? { library: index.library.hash } : {} });
    if (this.stopped || index !== this.index) return;
    if (changes.resync) {
      if (resync) await this.snapshot();
      return;
    }
    const removes = changes.removedAlbums.length + changes.removedArtists.length + changes.removedPlaylists.length > 0 || changes.library !== null;
    index.applyChanges(changes);
    if (resync && changes.liked && !likesMatch(index, changes.liked)) {
      // Likes changed in a way the log did not name (a merge, an import): only a snapshot says which.
      await this.snapshot();
      return;
    }
    const fetched = await this.fillMissing(index);
    if (this.stopped || index !== this.index) return;
    if (removes) index.dropUnlisted();
    this.lastSync = { kind: 'changes', ms: this.now() - started, pages: 1, tracks: changes.tracks.length + fetched };
    index.changed();
    this.scheduleSave();
    this.tellPulled({ albums: changes.albums.map(album => album.id), playlists: changes.playlists.map(playlist => playlist.id) });
  }

  /** Rows of new playlist items the changes listed without them. */
  private async fillMissing(index: LibraryIndex): Promise<number> {
    const missing = index.missingKeys();
    let fetched = 0;
    for (let start = 0; start < missing.length; start += SYNC_TRACKS_LIMIT) {
      const { tracks } = await this.api.tracks({ keys: missing.slice(start, start + SYNC_TRACKS_LIMIT) });
      if (this.stopped || index !== this.index) return fetched;
      for (const track of tracks) index.putTrack(track);
      fetched += tracks.length;
    }
    return fetched;
  }

  /** Whether the page under `key` is an album or playlist the store keeps current. */
  covers(key: readonly unknown[]): boolean {
    const [root, id] = key;
    if (key.length !== 2 || typeof id !== 'string' || !this.index.loaded || !this.index.synced) return false;
    if (root === 'album') return this.index.albums.has(id);
    return root === 'playlists' && this.index.playlists.has(id);
  }

  /** The socket's patches and this device's hearts, at once. */
  patch(plan: ChangePlan): void {
    if (this.stopped || !this.index.patch(plan)) return;
    this.index.changed();
    this.scheduleSave();
  }

  /** An album page the server just answered (the album is in the library): its rows follow it. */
  absorbAlbum(detail: AlbumDetail): void {
    if (this.stopped || !this.index.loaded || !this.index.absorbAlbum(detail)) return;
    this.index.changed();
    this.scheduleSave();
  }

  /** A playlist page the server just answered. */
  absorbPlaylist(detail: PlaylistDetail): void {
    if (this.stopped || !this.index.loaded || !this.index.absorbPlaylist(detail)) return;
    this.index.changed();
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.stopped || this.saveTimer !== undefined) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.save();
    }, this.timings.saveDelayMs);
  }

  private save(): void {
    const index = this.index;
    if (!index.synced && index.snapshotCursor === null) return;
    void this.queueWrite(async () => {
      const dirty = index.takeDirty();
      if (isEmpty(dirty)) return;
      try {
        await this.storage.save(index, dirty);
      } catch {
        index.restoreDirty(dirty);
      }
    });
  }

  /** Writes run one after another, so a save never lands under a snapshot's replace. */
  private queueWrite(write: () => Promise<void>): Promise<void> {
    this.saving = this.saving.then(write).catch(() => undefined);
    return this.saving;
  }
}

const isEmpty = (dirty: Dirty) => !dirty.state
  && dirty.albums.size + dirty.artists.size + dirty.playlists.size + dirty.tracks.size + dirty.likes.size === 0;

function likesMatch(index: LibraryIndex, liked: NonNullable<SyncChanges['liked']>): boolean {
  if (index.likes.size !== liked.count) return false;
  let latest: string | null = null;
  for (const like of index.likes.values()) if (latest === null || like.likedAt > latest) latest = like.likedAt;
  return latest === liked.latest || (latest !== null && liked.latest !== null && Date.parse(latest) === Date.parse(liked.latest));
}
