import { playedCollection, type ChangePlan, type OptimisticCollectionPlay, type PlayedCollection } from '@squirmy/client-core';
import type { AlbumDetail, HomeItem, MixDetail, PlaylistDetail, SyncAlbum, SyncChanges, SyncMix, SyncPlaylist, SyncRows, SyncSnapshotPage, SyncTracks } from '@squirmy/contracts';
import { SYNC_ROWS_LIMIT, SYNC_TRACKS_LIMIT } from '@squirmy/contracts/runtime';
import type { LibraryStorage } from './database';
import { LibraryIndex, type Dirty, type MissingKeyScope } from './model';

/** The sync routes the store calls (client-core's `api.sync`). */
export type SyncApi = {
  snapshot: (query: { cursor?: string }) => Promise<SyncSnapshotPage>;
  changes: (query: { since: string; library?: string }) => Promise<SyncChanges>;
  tracks: (body: { keys: string[] }) => Promise<SyncTracks>;
  rows: (body: { albums: string[]; artists: string[]; playlists: string[]; mixes: string[] }) => Promise<SyncRows>;
};

export type StoreTimings = {
  /** After the saved library is read, how long a store that never synced waits before its first snapshot. */
  snapshotDelayMs: number;
  /** Socket messages that say the store is behind are gathered for this long before one request. */
  pullDelayMs: number;
  /** Changes are written this long after the last one. */
  saveDelayMs: number;
  /** After a failed request, the next try waits this long, twice as long after each further failure, up to `retryMaxMs`. */
  retryMs: number;
  retryMaxMs: number;
  /** Likes that no longer add up take a new snapshot at most this often. */
  likesResyncMs: number;
};

export const storeTimings: StoreTimings = {
  snapshotDelayMs: 3000, pullDelayMs: 250, saveDelayMs: 1000, retryMs: 30_000, retryMaxMs: 5 * 60_000, likesResyncMs: 60 * 60_000,
};

/** Whether log position `a` is after `b`. Positions are decimal strings that may outgrow a double's integers. */
export function seqAfter(a: string, b: string | null): boolean {
  if (b === null) return true;
  return a.length !== b.length ? a.length > b.length : a > b;
}

/** The albums, playlists and mixes a pull brought, and when it asked the server for them. */
export type Pulled = { albums: string[]; playlists: string[]; mixes: string[]; askedAt: number };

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
  /** The last pull failed: the server may not be telling the store what changed. */
  private failing = false;
  private failures = 0;
  private likesResyncAt = 0;
  /** Rows and keys the server did not answer when asked: not asked for again until a snapshot. */
  private unanswered = new Set<string>();
  /** True after a snapshot or interrupted hydration so the next catchUp runs a full missing scan. */
  private needsFullHydrate = false;
  /** Newest values per field received before all copies of a recording are in memory. */
  private readonly openingPatches: ChangePlan['patches'] = new Map();
  private stopped = false;
  private startPromise: Promise<void> | null = null;
  private pulling: Promise<void> | null = null;
  private again = false;
  private pullTimer: ReturnType<typeof setTimeout> | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  /** Until this index replaces the old rows, no delta may advance their saved sequence. */
  private pendingReplacement: LibraryIndex | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly pulledListeners = new Set<(pulled: Pulled) => void>();
  private readonly localPlays = new Map<OptimisticCollectionPlay, { id: string; confirmed: boolean }>();
  private readonly localPins = new Map<symbol, { id: string; pinned: boolean; confirmed: boolean }>();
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

  /** Reads the saved library, then brings it up to date. Safe to call more than once. */
  start(): Promise<void> {
    if (this.startPromise) return this.startPromise;
    if (this.stopped) return Promise.resolve();
    this.startPromise = this.runStart();
    return this.startPromise;
  }

  private async runStart(): Promise<void> {
    const started = this.now();
    const loaded = await this.storage.load(this.index, () => this.stopped).catch(() => false);
    if (this.stopped) return;
    // A patch may have reached only some of a song's album rows, or none at all.
    // Apply it to the completed index before readers can use it as the offline source.
    if (this.openingPatches.size) {
      this.index.patch({ patches: this.openingPatches });
      this.openingPatches.clear();
      if (!isEmpty(this.index.dirty)) this.scheduleSave();
    }
    if (!loaded || !this.index.synced) {
      this.index.loaded = true;
      this.index.changed();
      console.info(`[library] read ${this.index.albums.size} albums, ${this.index.playlists.size} playlists and ${this.index.tracks.size} songs in ${this.now() - started} ms`);
      clearTimeout(this.pullTimer);
      this.pullTimer = setTimeout(() => this.requestPull(), this.timings.snapshotDelayMs);
      return;
    }
    const now = this.now();
    const persisted = this.index.syncedAt;
    if (this.checkedAt === 0 && typeof persisted === 'number' && Number.isFinite(persisted) && persisted > 0 && persisted <= now) {
      this.checkedAt = persisted;
    }
    // What changed while the app was closed, also when the socket opened before the rows were read.
    // Schedule before notifying subscribers so `freshAt()` reports `checkedAt` until catch-up finishes.
    this.requestPull();
    this.index.loaded = true;
    this.index.changed();
    console.info(`[library] read ${this.index.albums.size} albums, ${this.index.playlists.size} playlists and ${this.index.tracks.size} songs in ${now - started} ms`);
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
    if (this.live !== live) {
      this.live = live;
      this.emit();
    }
    if (live) this.requestPull();
  }

  /**
   * Whether lists may be read from the store rather than the server: not while the socket is
   * open and the store's last request failed, which leaves it behind with no end in sight.
   * Offline it serves whatever it holds, as nothing else can.
   */
  serves(): boolean {
    return !this.failing || !this.live;
  }

  private setFailing(failing: boolean): void {
    if (this.failing === failing) return;
    this.failing = failing;
    this.emit();
  }

  /**
   * As of when what the store holds is known to be current, for data it hands React Query:
   * now while the socket is open and the store has caught up, else when it last did.
   */
  freshAt(): number {
    return this.live && !this.failing && this.checkedAt > 0 && !this.pending && !this.pulling ? this.now() : this.checkedAt;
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
        let current = true;
        do {
          this.again = false;
          current = !this.index.synced ? await this.snapshot() : await this.catchUp();
        } while (this.again && !this.stopped);
        if (this.stopped) return;
        this.failures = 0;
        this.setFailing(false);
        // A snapshot whose catching up the server answered with `resync` is not current: the
        // next pull takes the new snapshot.
        if (current) {
          this.checkedAt = this.now();
          this.index.syncedAt = this.checkedAt;
        } else this.retryLater();
      } catch {
        // Offline or refused: tried again later, sooner if the socket says something new.
        if (this.stopped) return;
        this.failures += 1;
        this.setFailing(true);
        this.retryLater();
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

  private retryLater(): void {
    clearTimeout(this.retryTimer);
    const delay = Math.min(this.timings.retryMs * 2 ** Math.max(0, this.failures - 1), this.timings.retryMaxMs);
    this.retryTimer = setTimeout(() => this.requestPull(), delay);
  }

  /**
   * A snapshot. The first one (nothing held yet) goes straight into the live index and is
   * written page by page, so a launch that ends before the last page carries on where it
   * stopped. A later one (the server said the store is too far behind) fills an index of its
   * own, which takes the live one's place once complete: pages keep showing the old rows
   * meanwhile, never half of each.
   */
  private async snapshot(): Promise<boolean> {
    this.unanswered = new Set();
    if (this.index.seq === null || this.index.snapshotCursor !== null) return this.fill();
    const started = this.now();
    const next = new LibraryIndex();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await this.api.snapshot(cursor ? { cursor } : {});
      if (this.stopped) return false;
      next.addSnapshotPage(page);
      pages += 1;
      cursor = page.nextCursor ?? undefined;
      // A page is parsed and filed in one task; the next waits for frames in between.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (this.stopped) return false;
    } while (cursor);
    next.loaded = true;
    this.replaceIndex(next);
    this.needsFullHydrate = true;
    // A failed catch-up retries from this snapshot's sequence. Persist its rows first.
    await this.persist(next);
    if (this.stopped || next !== this.index) return false;
    // Changes made while the pages were read. Another resync then waits for the next pull.
    const current = await this.catchUp(false);
    if (this.stopped || next !== this.index) return false;
    this.lastSync = { kind: 'snapshot', ms: this.now() - started, pages, tracks: next.tracks.size };
    console.info(`[library] synced again: ${pages} pages, ${next.tracks.size} songs in ${this.lastSync.ms} ms`);
    this.tellPulled({ albums: [...next.albums.keys()], playlists: [...next.playlists.keys()], mixes: [...next.mixes.keys()], askedAt: started });
    return current;
  }

  /** The first snapshot, into the live index, saved after each page. */
  private async fill(): Promise<boolean> {
    const started = this.now();
    const index = this.index;
    let cursor = index.snapshotCursor ?? undefined;
    let pages = 0;
    do {
      const page = await this.api.snapshot(cursor ? { cursor } : {});
      if (this.stopped || index !== this.index) return false;
      index.addSnapshotPage(page);
      cursor = page.nextCursor ?? undefined;
      index.snapshotCursor = cursor ?? null;
      pages += 1;
      // Albums and playlists open from the device as their pages arrive.
      index.changed();
      await this.persist(index);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    } while (cursor);
    this.needsFullHydrate = true;
    const current = await this.catchUp(false);
    if (this.stopped || index !== this.index) return false;
    this.lastSync = { kind: 'snapshot', ms: this.now() - started, pages, tracks: index.tracks.size };
    console.info(`[library] synced ${pages} pages, ${index.tracks.size} songs in ${this.lastSync.ms} ms`);
    this.tellPulled({ albums: [...index.albums.keys()], playlists: [...index.playlists.keys()], mixes: [...index.mixes.keys()], askedAt: started });
    return current;
  }

  private replaceIndex(next: LibraryIndex): void {
    this.unsubscribeIndex();
    this.index.forgetComposed();
    this.index = next;
    this.applyLocalPlays();
    this.applyLocalPins();
    this.unsubscribeIndex = next.subscribe(this.emit);
    this.pendingReplacement = next;
    this.emit();
  }

  /**
   * The changes since the store's position. `resync`: whether the server's word that the store
   * is too far behind may start a snapshot now. Resolves with whether the store is current.
   */
  private async catchUp(resync = true): Promise<boolean> {
    const started = this.now();
    const index = this.index;
    const confirmed = [...this.localPlays].flatMap(([play, state]) => state.confirmed ? [play] : []);
    const confirmedPins = [...this.localPins].flatMap(([token, state]) => state.confirmed ? [token] : []);
    const changes = await this.api.changes({ since: index.seq!, ...index.library ? { library: index.library.hash } : {} });
    if (this.stopped || index !== this.index) return false;
    if (changes.resync) return resync ? this.snapshot() : false;
    const mayHaveUnlisted = index.applyChanges(changes);
    if (resync && changes.liked && !likesMatch(index, changes.liked) && this.now() - this.likesResyncAt >= this.timings.likesResyncMs) {
      // Likes changed in a way the log did not name (a merge, an import): only a snapshot says
      // which. Once in a while: should the two counts disagree for good, not on every pull.
      this.likesResyncAt = this.now();
      return this.snapshot();
    }
    const fullCheck = this.needsFullHydrate;
    this.needsFullHydrate = true;
    const filled = await this.fillMissing(index, fullCheck ? undefined : changes);
    if (this.stopped || index !== this.index) return false;
    this.needsFullHydrate = false;
    if (confirmed.length) {
      for (const play of confirmed) this.localPlays.delete(play);
      this.applyLocalPlays();
    }
    if (confirmedPins.length) {
      for (const token of confirmedPins) this.localPins.delete(token);
      this.applyLocalPins();
    }
    if (mayHaveUnlisted) index.dropUnlisted();
    this.lastSync = { kind: 'changes', ms: this.now() - started, pages: 1, tracks: changes.tracks.length + filled.tracks };
    index.changed();
    this.scheduleSave();
    this.tellPulled({
      albums: filled.albums.length ? [...new Set([...changes.albums.map(album => album.id), ...filled.albums])] : changes.albums.map(album => album.id),
      playlists: filled.playlists.length ? [...new Set([...changes.playlists.map(playlist => playlist.id), ...filled.playlists])] : changes.playlists.map(playlist => playlist.id),
      mixes: filled.mixes.length ? [...new Set([...changes.mixes.map(mix => mix.id), ...filled.mixes])] : changes.mixes.map(mix => mix.id),
      askedAt: started,
    });
    return true;
  }

  /**
   * Rows the store's lists name that it does not hold: albums, artists, playlists and mixes the
   * Library's order lists anew (one back after a scan re-added its files), then the songs of
   * new playlist items or mixes. The order does not say which kind an id is, so each is asked for
   * as all four; the server answers the one it is. What the server does not answer is not asked
   * for again until the next snapshot.
   */
  private async fillMissing(index: LibraryIndex, changes?: SyncChanges): Promise<{ tracks: number; albums: string[]; playlists: string[]; mixes: string[] }> {
    const ids = changes
      ? (changes.library ? index.missingRows(changes.library).filter(id => !this.unanswered.has(id)) : [])
      : index.missingRows().filter(id => !this.unanswered.has(id));
    const albums: string[] = [];
    const playlists: string[] = [];
    const mixes: string[] = [];
    let addedAlbums: SyncAlbum[] | undefined;
    let addedPlaylists: SyncPlaylist[] | undefined;
    let addedMixes: SyncMix[] | undefined;
    for (let start = 0; start < ids.length; start += SYNC_ROWS_LIMIT) {
      const slice = ids.slice(start, start + SYNC_ROWS_LIMIT);
      const rows = await this.api.rows({ albums: slice, artists: slice, playlists: slice, mixes: slice });
      if (this.stopped || index !== this.index) return { tracks: 0, albums, playlists, mixes };
      for (const track of rows.tracks) index.putTrack(track);
      for (const album of rows.albums) {
        index.putAlbum(album);
        albums.push(album.id);
        if (changes) (addedAlbums ??= []).push(album);
      }
      for (const artist of rows.artists) index.putArtist(artist);
      for (const playlist of rows.playlists) {
        index.putPlaylist(playlist);
        playlists.push(playlist.id);
        if (changes) (addedPlaylists ??= []).push(playlist);
      }
      for (const mix of rows.mixes) {
        index.putMix(mix);
        mixes.push(mix.id);
        if (changes) (addedMixes ??= []).push(mix);
      }
      for (const id of slice) if (!index.albums.has(id) && !index.artists.has(id) && !index.playlists.has(id) && !index.mixes.has(id)) this.unanswered.add(id);
    }
    let scope: MissingKeyScope | undefined;
    if (changes) {
      scope = {
        albums: addedAlbums ? [...changes.albums, ...addedAlbums] : changes.albums,
        playlists: addedPlaylists ? [...changes.playlists, ...addedPlaylists] : changes.playlists,
        mixes: addedMixes ? [...changes.mixes, ...addedMixes] : changes.mixes,
        likes: changes.likes,
      };
    }
    const keys = index.missingKeys(scope).filter(key => !this.unanswered.has(key));
    let fetched = 0;
    for (let start = 0; start < keys.length; start += SYNC_TRACKS_LIMIT) {
      const slice = keys.slice(start, start + SYNC_TRACKS_LIMIT);
      const { tracks } = await this.api.tracks({ keys: slice });
      if (this.stopped || index !== this.index) return { tracks: fetched, albums, playlists, mixes };
      for (const track of tracks) index.putTrack(track);
      for (const key of slice) if (!index.tracks.has(key)) this.unanswered.add(key);
      fetched += tracks.length;
    }
    return { tracks: fetched, albums, playlists, mixes };
  }

  /** Whether the page under `key` is an album, playlist or mix the store keeps current. */
  covers(key: readonly unknown[]): boolean {
    const [root, id] = key;
    if (!this.index.loaded || !this.index.synced) return false;
    if (key.length === 3 && root === 'home' && id === 'mix' && typeof key[2] === 'string') return this.index.mixes.has(key[2]);
    if (key.length !== 2 || typeof id !== 'string') return false;
    if (root === 'album') return this.index.albums.has(id);
    return root === 'playlists' && this.index.playlists.has(id);
  }

  /** The socket's patches and this device's hearts, at once. */
  patch(plan: ChangePlan): void {
    if (this.stopped) return;
    if (!this.index.loaded) {
      for (const [id, fields] of plan.patches) {
        this.openingPatches.set(id, { ...this.openingPatches.get(id), ...fields });
      }
    }
    if (!this.index.patch(plan)) return;
    this.index.changed();
    this.scheduleSave();
  }

  /** Optimistically moves a library collection to the front of Recently played when playback starts here. */
  markPlayed(play: OptimisticCollectionPlay): ((ok: boolean) => void) | undefined {
    const collection = playedCollection(play.context);
    if (this.stopped || !collection) return;
    const state = { id: collection.id, confirmed: false };
    this.localPlays.set(play, state);
    this.applyLocalPlays();
    this.index.changed();
    return ok => {
      if (this.stopped) return;
      if (ok) state.confirmed = true;
      else {
        this.localPlays.delete(play);
        this.applyLocalPlays();
        this.index.changed();
      }
      // Even a missed acknowledgment can have reached the server. The next read settles it.
      this.requestPull();
    };
  }

  private applyLocalPlays(): void {
    const byId = new Map<string, string>();
    for (const [play, { id }] of this.localPlays) {
      byId.delete(id);
      byId.set(id, play.at);
    }
    this.index.setLocalPlays(byId);
  }

  /** Optimistically pins or unpins a library collection so Library updates without waiting on the sync pull. */
  markPinned(id: string, pinned: boolean): ((ok: boolean) => void) | undefined {
    if (this.stopped || !this.index.synced) return;
    const token = Symbol('pin');
    const state = { id, pinned, confirmed: false };
    this.localPins.set(token, state);
    this.applyLocalPins();
    this.index.changed();
    return ok => {
      if (this.stopped) return;
      if (ok) state.confirmed = true;
      else {
        this.localPins.delete(token);
        this.applyLocalPins();
        this.index.changed();
      }
      this.requestPull();
    };
  }

  private applyLocalPins(): void {
    const byId = new Map<string, boolean>();
    for (const { id, pinned } of this.localPins.values()) {
      byId.delete(id);
      byId.set(id, pinned);
    }
    this.index.setLocalPins(byId);
  }

  /** Looks up a library collection as a `HomeItem` for optimistic Jump back in updates. */
  homeItem(played: PlayedCollection): HomeItem | undefined {
    return this.stopped || !this.index.loaded ? undefined : this.index.homeItem(played);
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

  /** A saved mix page the server just answered. */
  absorbMix(detail: MixDetail): void {
    if (this.stopped || !this.index.loaded || !this.index.absorbMix(detail)) return;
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
    void this.persist(index);
  }

  private persist(index: LibraryIndex): Promise<void> {
    return this.queueWrite(async () => {
      if (index !== this.index) return;
      if (this.pendingReplacement === index) {
        // A failed transaction leaves the replacement due on the next write.
        await this.storage.replace(index);
        if (this.pendingReplacement === index) this.pendingReplacement = null;
        return;
      }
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

const isEmpty = (dirty: Dirty) => !dirty.meta && !dirty.library
  && dirty.albums.size + dirty.artists.size + dirty.playlists.size + dirty.mixes.size + dirty.tracks.size + dirty.likes.size === 0;

function likesMatch(index: LibraryIndex, liked: NonNullable<SyncChanges['liked']>): boolean {
  if (index.likes.size !== liked.count) return false;
  let latest: string | null = null;
  for (const like of index.likes.values()) if (latest === null || like.likedAt > latest) latest = like.likedAt;
  return latest === liked.latest || (latest !== null && liked.latest !== null && Date.parse(latest) === Date.parse(liked.latest));
}
