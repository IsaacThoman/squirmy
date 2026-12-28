import type { ChangePlan, PlayedCollection } from '@squirmy/client-core';
import type {
  AlbumDetail, AlbumSummary, ArtistSummary, HomeItem, LibraryItem, LibraryItemsSort, MixDetail, MixSummary, PlaylistDetail, PlaylistSummary,
  SyncAlbum, SyncArtist, SyncChanges, SyncLibrary, SyncLibraryChange, SyncLike, SyncMix, SyncPlaylist, SyncSnapshotPage, TrackSummary,
} from '@squirmy/contracts';
import { LIKED_SONGS_ID, syncTrackKey } from '@squirmy/contracts/runtime';

/**
 * What the index keeps of a playlist apart from its songs: the Library lists it from this
 * alone, so a launch reads the songs of every playlist only after the lists are up.
 */
export type PlaylistHead = Omit<SyncPlaylist, 'items'>;

/** Rows changed since the last write, by table, so a save writes only those. */
export type Dirty = {
  albums: Set<string>;
  artists: Set<string>;
  playlists: Set<string>;
  mixes: Set<string>;
  tracks: Set<string>;
  likes: Set<string>;
  /** `seq`, `snapshotCursor` or `syncedAt` changed. */
  meta: boolean;
  /** The serialized `library` blob (pins, orders, playedAt) changed. */
  library: boolean;
};

/** Newly added or updated entities whose track keys need checking for missing track rows. */
export type MissingKeyScope = {
  albums?: readonly SyncAlbum[];
  playlists?: readonly SyncPlaylist[];
  mixes?: readonly SyncMix[];
  likes?: readonly { key: string; likedAt: string | null }[];
};

const emptyDirty = (): Dirty => ({
  albums: new Set(), artists: new Set(), playlists: new Set(), mixes: new Set(), tracks: new Set(), likes: new Set(),
  meta: false, library: false,
});

/** Likes newest first, as the server lists Liked Songs. */
const newestFirst = (a: SyncLike, b: SyncLike) => (a.likedAt < b.likedAt ? 1 : a.likedAt > b.likedAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** Playlists most recently updated first, matching the server's `playlistOrdering`. */
const playlistUpdatedFirst = (a: PlaylistHead, b: PlaylistHead) =>
  (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

const albumSummaryOf = (row: SyncAlbum): AlbumSummary => ({
  id: row.id, mbid: row.mbid, title: row.title, artistCredit: row.artistCredit, artists: row.artists, year: row.year, type: row.type,
  artwork: row.artwork, availability: row.availability, trackCount: row.trackCount, ownedTrackCount: row.ownedTrackCount,
});

const artistSummaryOf = (row: SyncArtist): ArtistSummary => ({
  id: row.id, mbid: row.mbid, name: row.name, image: row.image, inLibrary: row.inLibrary, blocked: row.blocked,
});

const playlistSummaryOf = (row: PlaylistHead): PlaylistSummary => {
  const { collaborative: _collaborative, ...summary } = row;
  return summary;
};

const mixSummaryOf = (row: SyncMix): MixSummary => {
  const { tracks: _tracks, ...summary } = row;
  return summary;
};

/** A cached composition and what it was made from, so it is made again only when one of those changed. */
type Composed<T> = {
  from: readonly unknown[];
  value: T;
  v1: number;
  v2: number;
  v3: number;
  v4: number;
  trackKeys?: readonly string[];
  trackDirty?: boolean;
};

const sameInputs = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((value, index) => value === b[index]);
const noArtists: TrackSummary['artists'] = [];
/** Maximum cached detail compositions (`album:`, `playlist:`, `mix:`, `artist:`), bounding long-session memory. */
const maxDetailComposed = 64;

/**
 * Track map that notifies `LibraryIndex` on every key mutation (including direct test/caller
 * `tracks.delete` / `tracks.set` / `tracks.clear`) so detail caches can invalidate per key
 * without depending on global `tracks.size`.
 */
class TrackMap extends Map<string, TrackSummary> {
  constructor(
    private readonly onMutate: (key: string, prev: TrackSummary | undefined, next: TrackSummary | undefined) => void,
    private readonly onClear: () => void,
  ) {
    super();
  }

  override set(key: string, value: TrackSummary): this {
    const prev = super.get(key);
    if (prev !== value) {
      super.set(key, value);
      this.onMutate(key, prev, value);
    }
    return this;
  }

  override delete(key: string): boolean {
    const prev = super.get(key);
    if (!super.delete(key)) return false;
    this.onMutate(key, prev, undefined);
    return true;
  }

  override clear(): void {
    if (this.size === 0) return;
    super.clear();
    this.onClear();
  }
}

/**
 * The user's library as the server synced it: library albums with their songs, library
 * artists, the playlists they can see with their items, liked songs, and the Library's
 * order. Pages are composed from rows (`album`, `playlist`, `likedTracks`, `libraryItems`)
 * as the server answers them, and the same object comes back while nothing it is made of
 * changed, so a screen re-renders only for a change it shows.
 *
 * Pure: the database and the network are elsewhere. Every change bumps `version` and is
 * remembered in `dirty` until it is written.
 */
export class LibraryIndex {
  seq: string | null = null;
  library: SyncLibrary | null = null;
  /** A first snapshot is being read: the cursor of its next page, so a launch that ends meanwhile resumes it. */
  snapshotCursor: string | null = null;
  /** When the index was last persisted as synced, in epoch milliseconds (`sync_state.synced_at`). */
  syncedAt: number | null = null;
  readonly albums = new Map<string, SyncAlbum>();
  readonly artists = new Map<string, SyncArtist>();
  readonly playlists = new Map<string, PlaylistHead>();
  readonly mixes = new Map<string, SyncMix>();
  /** Items of each playlist, read after the rest at launch. */
  readonly items = new Map<string, SyncPlaylist['items']>();
  /** Track rows by `syncTrackKey`. */
  readonly tracks: Map<string, TrackSummary> = new TrackMap(
    (key, prev, next) => {
      if (prev) this.touchTrack(prev.id, key);
      if (next && next.id !== prev?.id) this.touchTrack(next.id, key);
    },
    () => {
      this.bulkTracksVersion += 1;
      this.likedTracksVersion += 1;
    },
  );
  /** Row keys of each recording: a string for the common single-album case, promoted to a Set only when shared across albums. */
  private readonly keysOf = new Map<string, string | Set<string>>();
  /** Liked songs by recording id. */
  readonly likes = new Map<string, SyncLike>();
  /** Everything the store holds has been read: pages may be composed from it. */
  loaded = false;
  version = 0;
  dirty: Dirty = emptyDirty();
  private likesVersion = 0;
  private bulkTracksVersion = 0;
  private likedTracksVersion = 0;
  private playlistsVersion = 0;
  private mixesVersion = 0;
  private rowsVersion = 0;
  private libraryVersion = 0;
  private likedOrder: { version: number; size: number; value: SyncLike[] } | null = null;
  private localPlays: ReadonlyMap<string, string> = new Map();
  private localPins: ReadonlyMap<string, boolean> = new Map();
  private readonly composed = new Map<string, Composed<unknown>>();
  private readonly detailComposed = new Map<string, Composed<unknown>>();
  /** Track keys watched by currently cached detail compositions (`album:*`, `playlist:*`, `mix:*`). */
  private readonly trackRefs = new Map<string, Set<string>>();
  private readonly listeners = new Set<() => void>();

  /** Whether a snapshot has been taken: `seq` says where the next changes start. */
  get synced(): boolean {
    return this.seq !== null && this.library !== null && this.snapshotCursor === null;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getVersion = () => this.version;

  /** Tells subscribers once per batch of changes. */
  changed(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }

  /** Marks every composition's fast-path versions dirty after bulk direct map writes (SQLite load). */
  invalidateCache(): void {
    this.likesVersion += 1;
    this.bulkTracksVersion += 1;
    this.likedTracksVersion += 1;
    this.playlistsVersion += 1;
    this.mixesVersion += 1;
    this.rowsVersion += 1;
    this.libraryVersion += 1;
  }

  /** Marks only cached compositions referencing `key` (and Liked Songs, if liked under `key`) dirty. */
  private touchTrack(trackId: string, key: string): void {
    if (this.trackRefs.size > 0) {
      const affected = this.trackRefs.get(key);
      if (affected) {
        for (const detailKey of affected) {
          const entry = this.detailComposed.get(detailKey);
          if (entry) entry.trackDirty = true;
        }
      }
    }
    if (this.likes.size > 0 && this.likes.get(trackId)?.key === key) this.likedTracksVersion += 1;
  }

  private linkDetail(detailKey: string, trackKeys: readonly string[] | undefined): void {
    if (!trackKeys?.length) return;
    for (const trackKey of trackKeys) {
      let watchers = this.trackRefs.get(trackKey);
      if (!watchers) this.trackRefs.set(trackKey, watchers = new Set());
      watchers.add(detailKey);
    }
  }

  private unlinkDetail(detailKey: string, trackKeys: readonly string[] | undefined): void {
    if (!trackKeys?.length) return;
    for (const trackKey of trackKeys) {
      const watchers = this.trackRefs.get(trackKey);
      if (!watchers) continue;
      watchers.delete(detailKey);
      if (watchers.size === 0) this.trackRefs.delete(trackKey);
    }
  }

  /** Takes what was dirty, for a save; a save that fails puts it back with `restoreDirty`. */
  takeDirty(): Dirty {
    const dirty = this.dirty;
    this.dirty = emptyDirty();
    return dirty;
  }

  restoreDirty(dirty: Dirty): void {
    for (const table of ['albums', 'artists', 'playlists', 'mixes', 'tracks', 'likes'] as const) for (const id of dirty[table]) this.dirty[table].add(id);
    this.dirty.meta ||= dirty.meta;
    this.dirty.library ||= dirty.library;
  }

  /** A synced copy of the recording under any album, for fields shared by all its rows. */
  recording(id: string): TrackSummary | undefined {
    const keys = this.keysOf.get(id);
    if (keys === undefined) return undefined;
    const key = typeof keys === 'string' ? keys : keys.values().next().value;
    return key === undefined ? undefined : this.tracks.get(key);
  }

  /** Refresh a saved recording without moving it to a different album or disc. */
  currentTrack(track: TrackSummary): TrackSummary {
    const exact = this.tracks.get(syncTrackKey(track));
    if (exact) return exact;
    const shared = this.recording(track.id);
    return shared ? { ...shared, album: track.album, disc: track.disc, position: track.position } : track;
  }

  // Rows in.

  putTrack(track: TrackSummary, markDirty = true): void {
    const key = syncTrackKey(track);
    if (same(this.tracks.get(key), track)) return;
    // An album's songs carry the same album and, mostly, the same artists: one copy of each
    // is held for all of them, which is most of what thousands of rows would take apart.
    const album = this.sharedAlbum(track.album);
    const artists = this.sharedArtists(track.artists);
    const row = album === track.album && artists === track.artists ? track : { ...track, album, artists };
    this.tracks.set(key, row);
    const prevKeys = this.keysOf.get(track.id);
    if (prevKeys === undefined) {
      this.keysOf.set(track.id, key);
    } else if (typeof prevKeys === 'string') {
      if (prevKeys !== key) this.keysOf.set(track.id, new Set([prevKeys, key]));
    } else {
      prevKeys.add(key);
    }
    if (markDirty) this.dirty.tracks.add(key);
  }

  putAlbum(album: SyncAlbum): void {
    if (same(this.albums.get(album.id), album)) return;
    this.albums.set(album.id, album);
    this.rowsVersion += 1;
    this.dirty.albums.add(album.id);
  }

  putArtist(artist: SyncArtist): void {
    if (same(this.artists.get(artist.id), artist)) return;
    this.artists.set(artist.id, artist);
    this.rowsVersion += 1;
    this.dirty.artists.add(artist.id);
  }

  putPlaylist(playlist: SyncPlaylist): void {
    const { items, ...head } = playlist;
    if (same(this.playlists.get(playlist.id), head) && same(this.items.get(playlist.id), items)) return;
    this.playlists.set(playlist.id, head);
    this.items.set(playlist.id, items);
    this.playlistsVersion += 1;
    this.rowsVersion += 1;
    this.dirty.playlists.add(playlist.id);
  }

  putMix(mix: SyncMix): void {
    if (same(this.mixes.get(mix.id), mix)) return;
    this.mixes.set(mix.id, mix);
    this.mixesVersion += 1;
    this.rowsVersion += 1;
    this.dirty.mixes.add(mix.id);
  }

  putLike(like: SyncLike): void {
    const prev = this.likes.get(like.id);
    if (prev && prev.key === like.key && prev.likedAt === like.likedAt) return;
    const prevVersion = this.likesVersion;
    const prevSize = this.likes.size;
    this.likes.set(like.id, like);
    this.dirty.likes.add(like.id);
    this.likesVersion += 1;
    if (this.likedOrder && this.likedOrder.version === prevVersion && this.likedOrder.size === prevSize) {
      const order = this.likedOrder.value;
      if (prev) {
        const existing = order.findIndex(item => item.id === like.id);
        if (existing !== -1) order.splice(existing, 1);
      }
      if (order.length === 0 || newestFirst(like, order[0]!) <= 0) {
        order.unshift(like);
      } else {
        let lo = 1;
        let hi = order.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (newestFirst(order[mid]!, like) < 0) lo = mid + 1;
          else hi = mid;
        }
        order.splice(lo, 0, like);
      }
      this.likedOrder.version = this.likesVersion;
      this.likedOrder.size = this.likes.size;
    }
  }

  dropLike(id: string): void {
    const prevVersion = this.likesVersion;
    const prevSize = this.likes.size;
    if (!this.likes.delete(id)) return;
    this.dirty.likes.add(id);
    this.likesVersion += 1;
    if (this.likedOrder && this.likedOrder.version === prevVersion && this.likedOrder.size === prevSize) {
      const order = this.likedOrder.value;
      const existing = order.findIndex(item => item.id === id);
      if (existing !== -1) order.splice(existing, 1);
      this.likedOrder.version = this.likesVersion;
      this.likedOrder.size = this.likes.size;
    }
  }

  setLibrary(library: SyncLibrary): void {
    this.library = library;
    this.libraryVersion += 1;
    this.dirty.library = true;
    this.dirty.meta = true;
  }

  setSeq(seq: string): void {
    this.seq = seq;
    this.dirty.meta = true;
  }

  /** One page of a snapshot, into an index being filled for it. */
  addSnapshotPage(page: SyncSnapshotPage): void {
    this.seq = page.seq;
    if (page.library) {
      this.library = page.library;
      this.libraryVersion += 1;
      this.dirty.library = true;
    }
    for (const track of page.tracks) this.putTrack(track);
    for (const album of page.albums) this.putAlbum(album);
    for (const artist of page.artists) this.putArtist(artist);
    for (const playlist of page.playlists) this.putPlaylist(playlist);
    for (const mix of page.mixes) this.putMix(mix);
    for (const like of page.likes) this.putLike(like);
    this.dirty.meta = true;
  }

  /**
   * The server's answer to `GET /sync/changes`. Track rows first, so pages composed from the
   * albums, playlists and mixes here find them. The Library's order, when it came, says what is in
   * the library: rows it no longer lists are dropped. Returns whether any change could have left
   * track rows unreferenced (so `dropUnlisted` is skipped when nothing left or shrank).
   */
  applyChanges(changes: SyncChanges): boolean {
    let mayHaveUnlistedTracks = false;
    for (const track of changes.tracks) this.putTrack(track);
    for (const album of changes.albums) {
      const prev = this.albums.get(album.id);
      if (prev && !same(prev.discs, album.discs)) mayHaveUnlistedTracks = true;
      this.putAlbum(album);
    }
    for (const artist of changes.artists) this.putArtist(artist);
    for (const playlist of changes.playlists) {
      const prevItems = this.items.get(playlist.id);
      if (prevItems && !same(prevItems, playlist.items)) mayHaveUnlistedTracks = true;
      this.putPlaylist(playlist);
    }
    for (const mix of changes.mixes) {
      const prev = this.mixes.get(mix.id);
      if (prev && !same(prev.tracks, mix.tracks)) mayHaveUnlistedTracks = true;
      this.putMix(mix);
    }
    for (const id of changes.removedAlbums) if (this.dropRow('albums', id)) mayHaveUnlistedTracks = true;
    for (const id of changes.removedArtists) this.dropRow('artists', id);
    for (const id of changes.removedPlaylists) if (this.dropRow('playlists', id)) mayHaveUnlistedTracks = true;
    for (const id of changes.removedMixes) if (this.dropRow('mixes', id)) mayHaveUnlistedTracks = true;
    for (const like of changes.likes) {
      if (like.likedAt) {
        const prev = this.likes.get(like.id);
        if (prev && prev.key !== like.key) mayHaveUnlistedTracks = true;
        this.putLike({ id: like.id, key: like.key, likedAt: like.likedAt });
      } else {
        if (this.likes.has(like.id)) mayHaveUnlistedTracks = true;
        this.dropLike(like.id);
      }
    }
    if (changes.library && this.library) {
      const library = mergeLibrary(this.library, changes.library);
      this.setLibrary(library);
      if (this.keepListed(library)) mayHaveUnlistedTracks = true;
    }
    this.setSeq(changes.seq);
    return mayHaveUnlistedTracks;
  }

  private dropRow(table: 'albums' | 'artists' | 'playlists' | 'mixes', id: string): boolean {
    if (!this[table].delete(id)) return false;
    if (table === 'playlists') {
      this.items.delete(id);
      this.playlistsVersion += 1;
    } else if (table === 'mixes') {
      this.mixesVersion += 1;
    }
    this.rowsVersion += 1;
    this.dirty[table].add(id);
    return true;
  }

  /** Drops albums, artists, playlists and mixes the Library no longer lists; returns true if any row was dropped. */
  private keepListed(library: SyncLibrary): boolean {
    const orders = Object.values(library.order).filter((ids): ids is string[] => Array.isArray(ids) && ids.length > 0);
    // All sort orders carry the same unpinned library items; check pins + the first order first
    // and only union the remaining orders if any held entity appears missing.
    const listed = new Set<string>(library.pins);
    const firstOrder = orders[0];
    if (firstOrder) for (let i = 0; i < firstOrder.length; i++) listed.add(firstOrder[i]!);
    let missing: { table: 'albums' | 'artists' | 'playlists' | 'mixes'; id: string }[] | null = null;
    for (const table of ['albums', 'artists', 'playlists', 'mixes'] as const) {
      for (const id of this[table].keys()) {
        if (!listed.has(id)) (missing ??= []).push({ table, id });
      }
    }
    if (!missing) return false;
    for (let o = 1; o < orders.length; o++) {
      const arr = orders[o]!;
      for (let i = 0; i < arr.length; i++) listed.add(arr[i]!);
    }
    let dropped = false;
    for (const { table, id } of missing) {
      if (!listed.has(id) && this.dropRow(table, id)) dropped = true;
    }
    return dropped;
  }

  /**
   * Albums, artists, playlists and mixes the Library's order lists that the index holds no row of.
   * When `change` is supplied, scans only the pins/orders carried by that delta.
   */
  missingRows(change?: SyncLibraryChange): string[] {
    if (!this.library) return [];
    let missing: Set<string> | null = null;
    const scan = (ids: readonly string[] | undefined) => {
      if (!ids) return;
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i]!;
        if (id !== LIKED_SONGS_ID && !this.albums.has(id) && !this.artists.has(id) && !this.playlists.has(id) && !this.mixes.has(id)) {
          (missing ??= new Set()).add(id);
        }
      }
    };
    if (change) {
      scan(change.pins);
      if (change.order) for (const ids of Object.values(change.order)) scan(ids);
    } else {
      scan(this.library.pins);
      for (const ids of Object.values(this.library.order)) scan(ids);
    }
    return missing ? [...missing] : [];
  }

  /**
   * Track rows a playlist, album, mix or like lists that the index does not hold, to ask the
   * server for. When `scope` is supplied, inspects only the touched entities instead of scanning
   * every track reference in the entire library.
   */
  missingKeys(scope?: MissingKeyScope): string[] {
    let missing: Set<string> | null = null;
    const check = (key: string) => {
      if (!this.tracks.has(key)) (missing ??= new Set()).add(key);
    };
    if (scope) {
      if (scope.playlists) for (const playlist of scope.playlists) for (const item of playlist.items) check(item.key);
      if (scope.albums) for (const album of scope.albums) for (const disc of album.discs) for (const track of disc.tracks) check(track.key);
      if (scope.mixes) for (const mix of scope.mixes) for (const key of mix.tracks) check(key);
      if (scope.likes) for (const like of scope.likes) if (like.likedAt) check(like.key);
      return missing ? [...missing] : [];
    }
    for (const items of this.items.values()) for (const item of items) check(item.key);
    for (const album of this.albums.values()) for (const disc of album.discs) for (const track of disc.tracks) check(track.key);
    for (const mix of this.mixes.values()) for (const key of mix.tracks) check(key);
    for (const like of this.likes.values()) check(like.key);
    return missing ? [...missing] : [];
  }

  /** Track rows no album, playlist, mix or like lists any more, so they are not kept for nothing. */
  dropUnlisted(): void {
    const listed = new Set<string>();
    for (const items of this.items.values()) for (const item of items) listed.add(item.key);
    for (const album of this.albums.values()) for (const disc of album.discs) for (const track of disc.tracks) listed.add(track.key);
    for (const mix of this.mixes.values()) for (const key of mix.tracks) listed.add(key);
    for (const like of this.likes.values()) listed.add(like.key);
    let dropped = false;
    for (const [key, track] of this.tracks) {
      if (listed.has(key)) continue;
      this.tracks.delete(key);
      const keys = this.keysOf.get(track.id);
      if (typeof keys === 'string') {
        if (keys === key) this.keysOf.delete(track.id);
      } else if (keys) {
        keys.delete(key);
        if (keys.size === 0) this.keysOf.delete(track.id);
        else if (keys.size === 1) this.keysOf.set(track.id, keys.values().next().value!);
      }
      this.dirty.tracks.add(key);
      dropped = true;
    }
    if (dropped) {
      this.albumCopies.clear();
      this.artistCopies.clear();
    }
  }

  /**
   * An album page the server answered, when the album is in the library: its rows take the
   * answer's place, so the page opens as the server last showed it.
   */
  absorbAlbum(detail: AlbumDetail): boolean {
    if (!this.albums.has(detail.id) || detail.detailPending) return false;
    const { discs, versions: _versions, moreBy: _moreBy, detailPending: _pending, ...head } = detail;
    for (const disc of discs) for (const track of disc.tracks) this.putTrack(track);
    this.putAlbum({
      ...head,
      discs: discs.map(disc => ({ disc: disc.disc, title: disc.title, tracks: disc.tracks.map(track => ({ key: syncTrackKey(track), position: track.position })) })),
    });
    return true;
  }

  /** A playlist page the server answered, when the playlist is in the library. */
  absorbPlaylist(detail: PlaylistDetail): boolean {
    if (!this.playlists.has(detail.id)) return false;
    const { items, ...head } = detail;
    for (const item of items) this.putTrack(item.track);
    this.putPlaylist({
      ...head,
      items: items.map(({ track, ...item }) => ({ ...item, key: syncTrackKey(track) })),
    });
    return true;
  }

  /** A mix page the server answered, when the mix is saved in the library. */
  absorbMix(detail: MixDetail): boolean {
    if (!this.mixes.has(detail.id)) return false;
    const { tracks, ...head } = detail;
    for (const track of tracks) this.putTrack(track);
    this.putMix({ ...head, tracks: tracks.map(syncTrackKey) });
    return true;
  }

  /**
   * The socket's patches (a heart, a rating, a block, availability), set on every row that
   * carries the field, as `patchEntities` does on cached answers. A heart on a song also
   * puts it in Liked Songs or takes it out at once; the changes that follow give its time.
   */
  patch(plan: Pick<ChangePlan, 'patches'>): boolean {
    let changed = false;
    for (const [id, fields] of plan.patches) {
      const keys = this.keysOf.get(id);
      if (keys !== undefined) {
        if (typeof keys === 'string') {
          const track = this.tracks.get(keys)!;
          const next = withFields(track, fields);
          if (next !== track) {
            this.tracks.set(keys, next);
            this.dirty.tracks.add(keys);
            changed = true;
          }
        } else {
          for (const key of keys) {
            const track = this.tracks.get(key)!;
            const next = withFields(track, fields);
            if (next !== track) {
              this.tracks.set(key, next);
              this.dirty.tracks.add(key);
              changed = true;
            }
          }
        }
        if (typeof fields.liked === 'boolean') {
          if (!fields.liked && this.likes.has(id)) {
            this.dropLike(id);
            changed = true;
          } else if (fields.liked && !this.likes.has(id)) {
            const key = typeof keys === 'string' ? keys : keys.values().next().value!;
            this.putLike({ id, key, likedAt: new Date().toISOString() });
            changed = true;
          }
        }
      }
      for (const table of ['albums', 'artists', 'mixes'] as const) {
        const row = this[table].get(id);
        if (!row) continue;
        const next = withFields(row, fields);
        if (next !== row) {
          (this[table] as Map<string, typeof row>).set(id, next);
          this.dirty[table].add(id);
          this.rowsVersion += 1;
          if (table === 'mixes') this.mixesVersion += 1;
          changed = true;
        }
      }
    }
    return changed;
  }

  /** Plays awaiting sync, in tap order. Only the displayed list uses them. */
  setLocalPlays(plays: ReadonlyMap<string, string>): void {
    this.localPlays = plays;
  }

  setLocalPins(pins: ReadonlyMap<string, boolean>): void {
    this.localPins = pins;
  }

  // Pages out.

  private keepDetail<T>(key: string, entry: Composed<T>): T {
    this.detailComposed.delete(key);
    if (this.detailComposed.size >= maxDetailComposed) {
      const oldestKey = this.detailComposed.keys().next().value!;
      const oldest = this.detailComposed.get(oldestKey);
      this.detailComposed.delete(oldestKey);
      this.unlinkDetail(oldestKey, oldest?.trackKeys);
    }
    this.detailComposed.set(key, entry);
    return entry.value;
  }

  private compose<T>(
    key: string,
    from: readonly unknown[],
    v1: number,
    v2: number,
    v3: number,
    v4: number,
    make: () => T,
    detail = false,
    trackKeys?: readonly string[],
  ): T {
    const store = detail ? this.detailComposed : this.composed;
    const cached = store.get(key) as Composed<T> | undefined;
    if (cached && sameInputs(cached.from, from)) {
      cached.v1 = v1;
      cached.v2 = v2;
      cached.v3 = v3;
      cached.v4 = v4;
      cached.trackDirty = false;
      return detail ? this.keepDetail(key, cached) : cached.value;
    }
    if (detail) {
      this.unlinkDetail(key, cached?.trackKeys);
      this.linkDetail(key, trackKeys);
    }
    const entry: Composed<T> = { from, value: make(), v1, v2, v3, v4, trackKeys, trackDirty: false };
    if (detail) return this.keepDetail(key, entry);
    store.set(key, entry);
    return entry.value;
  }

  /** The album page as the server answers it, less its other versions; undefined unless the album is in the library and every song is held. */
  album(id: string): AlbumDetail | undefined {
    if (!this.loaded) return undefined;
    const row = this.albums.get(id);
    if (!row) return undefined;
    const key = `album:${id}`;
    const v1 = this.bulkTracksVersion;
    const cached = this.detailComposed.get(key) as Composed<AlbumDetail> | undefined;
    if (cached && cached.from[0] === row && !cached.trackDirty && cached.v1 === v1) return this.keepDetail(key, cached);
    const tracks: TrackSummary[] = [];
    const trackKeys: string[] = [];
    for (const disc of row.discs) {
      for (const entry of disc.tracks) {
        const track = this.tracks.get(entry.key);
        if (!track) return undefined;
        tracks.push(track);
        trackKeys.push(entry.key);
      }
    }
    return this.compose(key, [row, ...tracks], v1, 0, 0, 0, () => {
      let index = 0;
      const { discs, ...head } = row;
      return {
        ...head,
        versions: [],
        moreBy: null,
        discs: discs.map(disc => ({
          disc: disc.disc,
          title: disc.title,
          tracks: disc.tracks.map(entry => ({ ...tracks[index++]!, disc: disc.disc, position: entry.position })),
        })),
      };
    }, true, trackKeys);
  }

  /** The playlist page as the server answers it; undefined unless the user can see it and every song is held. */
  playlist(id: string): PlaylistDetail | undefined {
    if (!this.loaded) return undefined;
    const head = this.playlists.get(id);
    const items = this.items.get(id);
    if (!head || !items) return undefined;
    const key = `playlist:${id}`;
    const v1 = this.bulkTracksVersion;
    const cached = this.detailComposed.get(key) as Composed<PlaylistDetail> | undefined;
    if (cached && cached.from[0] === head && cached.from[1] === items && !cached.trackDirty && cached.v1 === v1) return this.keepDetail(key, cached);
    const tracks: TrackSummary[] = [];
    const trackKeys: string[] = [];
    for (const item of items) {
      const track = this.tracks.get(item.key);
      if (!track) return undefined;
      tracks.push(track);
      trackKeys.push(item.key);
    }
    return this.compose(key, [head, items, ...tracks], v1, 0, 0, 0, () => ({
      ...head,
      items: items.map(({ key: _key, ...item }, index) => ({ ...item, track: tracks[index]! })),
    }), true, trackKeys);
  }

  /** A saved mix's page as the server answers it; undefined unless it is saved and every song is held. */
  mix(id: string): MixDetail | undefined {
    if (!this.loaded) return undefined;
    const row = this.mixes.get(id);
    if (!row) return undefined;
    const key = `mix:${id}`;
    const v1 = this.bulkTracksVersion;
    const cached = this.detailComposed.get(key) as Composed<MixDetail> | undefined;
    if (cached && cached.from[0] === row && !cached.trackDirty && cached.v1 === v1) return this.keepDetail(key, cached);
    const tracks: TrackSummary[] = [];
    for (const trackKey of row.tracks) {
      const track = this.tracks.get(trackKey);
      if (!track) return undefined;
      tracks.push(track);
    }
    return this.compose(key, [row, ...tracks], v1, 0, 0, 0, () => {
      const { tracks: _keys, ...head } = row;
      return { ...head, tracks };
    }, true, row.tracks);
  }

  /** Liked Songs, newest first, whole; undefined until synced or while a song is missing. */
  likedTracks(): readonly TrackSummary[] | undefined {
    if (!this.loaded || !this.synced) return undefined;
    const v1 = this.likesVersion;
    const v2 = this.likes.size;
    const v3 = this.likedTracksVersion;
    const cached = this.composed.get('liked') as Composed<readonly TrackSummary[]> | undefined;
    if (cached && cached.v1 === v1 && cached.v2 === v2 && cached.v3 === v3) return cached.value;
    if (!this.likedOrder || this.likedOrder.version !== v1 || this.likedOrder.size !== v2) {
      this.likedOrder = { version: v1, size: v2, value: [...this.likes.values()].sort(newestFirst) };
    }
    const tracks: TrackSummary[] = [];
    for (const like of this.likedOrder.value) {
      const track = this.tracks.get(like.key);
      if (!track) return undefined;
      tracks.push(track);
    }
    return this.compose('liked', tracks, v1, v2, v3, 0, () => tracks);
  }

  /** The Library's All in `sort`'s order, pins first, as `GET /library/items` pages it. */
  libraryItems(sort: LibraryItemsSort): readonly LibraryItem[] | undefined {
    const library = this.library;
    if (!library || !this.synced) return undefined;
    const key = `items:${sort}`;
    const v1 = this.rowsVersion;
    const v2 = this.albums.size;
    const v3 = this.artists.size;
    const v4 = this.playlists.size + this.mixes.size;
    const cached = this.composed.get(key) as Composed<readonly LibraryItem[]> | undefined;
    if (cached && cached.from[0] === library && cached.from[1] === this.localPlays && cached.from[2] === this.localPins && cached.v1 === v1 && cached.v2 === v2 && cached.v3 === v3 && cached.v4 === v4) return cached.value;
    const order = library.order[sort] ?? [];
    let effectivePins = library.pins;
    let baseOrder = order;
    if (this.localPins.size) {
      const keptPins = library.pins.filter(id => this.localPins.get(id) !== false);
      const addedPins = [...this.localPins.entries()].filter(([, pinned]) => pinned).map(([id]) => id).reverse().filter(id => !keptPins.includes(id));
      effectivePins = [...addedPins, ...keptPins];
      const pinSet = new Set(effectivePins);
      const unpinned = library.pins.filter(id => this.localPins.get(id) === false && !order.includes(id));
      baseOrder = [...unpinned, ...order.filter(id => !pinSet.has(id))];
    }
    const recent = sort === 'played' ? [...this.localPlays.keys()].reverse().filter(id => baseOrder.includes(id)) : [];
    const ids = recent.length
      ? [...effectivePins, ...recent, ...baseOrder.filter(id => !this.localPlays.has(id))]
      : [...effectivePins, ...baseOrder];
    const pins = new Set(effectivePins);
    const rows = ids.map(id => this.albums.get(id) ?? this.artists.get(id) ?? this.playlists.get(id) ?? this.mixes.get(id) ?? id);
    return this.compose(key, [library, this.localPlays, this.localPins, ...rows], v1, v2, v3, v4, () => rows.flatMap((row, index): LibraryItem[] => {
      const id = ids[index]!;
      const playedAt = this.localPlays.get(id) ?? library.playedAt[id] ?? null;
      const pinned = pins.has(id);
      if (typeof row === 'string') return id === LIKED_SONGS_ID ? [this.libraryItem(this.likedRow, playedAt, pinned, () => ({ kind: 'liked', playedAt, pinned }))] : [];
      // Each row keeps its item while it and its place in the Library stay, so the Library
      // redraws only the tiles that changed.
      return [this.libraryItem(row, playedAt, pinned, (): LibraryItem => {
        if ('discs' in row) return { kind: 'album', album: albumSummaryOf(row), playedAt, pinned };
        if ('ownerId' in row) return { kind: 'playlist', playlist: playlistSummaryOf(row), playedAt, pinned };
        if ('generatedAt' in row) return { kind: 'mix', mix: mixSummaryOf(row), playedAt, pinned };
        return { kind: 'artist', artist: artistSummaryOf(row), playedAt, pinned };
      })];
    }));
  }

  /** One copy of each album reference and artist list the track rows carry, keyed without JSON.stringify. */
  private readonly albumCopies = new Map<string, NonNullable<TrackSummary['album']>>();
  private readonly artistCopies = new Map<string, TrackSummary['artists']>();

  private sharedAlbum(album: TrackSummary['album']): TrackSummary['album'] {
    if (!album) return album;
    const held = this.albumCopies.get(album.id);
    if (held && sameAlbumRef(held, album)) return held;
    this.albumCopies.set(album.id, album);
    return album;
  }

  private sharedArtists(artists: TrackSummary['artists']): TrackSummary['artists'] {
    if (artists.length === 0) return noArtists;
    const key = artists.length === 1 ? artists[0]!.id : artists.map(artist => artist.id).join('\0');
    const held = this.artistCopies.get(key);
    if (held && sameArtistsRef(held, artists)) return held;
    this.artistCopies.set(key, artists);
    return artists;
  }

  /** Library items by the row they were made from (`likedRow` stands for Liked Songs, which has none). */
  private readonly rowItems = new WeakMap<object, { playedAt: string | null; pinned: boolean; item: LibraryItem }>();
  private readonly likedRow = {};

  /** The Library item made for `row`, made again only when the row or its place changed. */
  private libraryItem(row: object, playedAt: string | null, pinned: boolean, make: () => LibraryItem): LibraryItem {
    const held = this.rowItems.get(row);
    if (held && held.playedAt === playedAt && held.pinned === pinned) return held.item;
    const item = make();
    this.rowItems.set(row, { playedAt, pinned, item });
    return item;
  }

  /** Visible playlists, newest updated first, as `GET /playlists` pages them. */
  playlistSummaries(): readonly PlaylistSummary[] | undefined {
    if (!this.synced) return undefined;
    const v1 = this.playlistsVersion;
    const v2 = this.playlists.size;
    const cached = this.composed.get('playlists') as Composed<readonly PlaylistSummary[]> | undefined;
    if (cached && cached.v1 === v1 && cached.v2 === v2) return cached.value;
    const rows = [...this.playlists.values()].sort(playlistUpdatedFirst);
    return this.compose('playlists', rows, v1, v2, 0, 0, () => rows.map(row => this.playlistSummary(row)));
  }

  /** Saved mixes, pinned then newest saved first, matching `GET /me/likes/mix`. */
  mixSummaries(): readonly MixSummary[] | undefined {
    const library = this.library;
    if (!this.loaded || !this.synced || !library) return undefined;
    const v1 = this.mixesVersion;
    const v2 = this.mixes.size;
    const v3 = this.libraryVersion;
    const cached = this.composed.get('mixes') as Composed<readonly MixSummary[]> | undefined;
    if (cached && cached.from[0] === this.localPins && cached.v1 === v1 && cached.v2 === v2 && cached.v3 === v3) return cached.value;
    let effectivePins = library.pins;
    if (this.localPins.size) {
      const keptPins = library.pins.filter(id => this.localPins.get(id) !== false);
      const addedPins = [...this.localPins.entries()].filter(([, pinned]) => pinned).map(([id]) => id).reverse().filter(id => !keptPins.includes(id));
      effectivePins = [...addedPins, ...keptPins];
    }
    const seen = new Set<string>();
    const rows: SyncMix[] = [];
    for (const id of [...effectivePins, ...(library.order.recent ?? []), ...this.mixes.keys()]) {
      if (seen.has(id)) continue;
      const row = this.mixes.get(id);
      if (!row) continue;
      seen.add(id);
      rows.push(row);
    }
    return this.compose('mixes', [this.localPins, ...rows], v1, v2, v3, 0, () => rows.map(row => this.mixSummary(row)));
  }

  /** Cached per-row playlist and mix summaries so unchanged entries keep object identity. */
  private readonly rowPlaylists = new WeakMap<PlaylistHead, PlaylistSummary>();
  private readonly rowMixes = new WeakMap<SyncMix, MixSummary>();

  private playlistSummary(row: PlaylistHead): PlaylistSummary {
    let summary = this.rowPlaylists.get(row);
    if (!summary) this.rowPlaylists.set(row, summary = playlistSummaryOf(row));
    return summary;
  }

  private mixSummary(row: SyncMix): MixSummary {
    let summary = this.rowMixes.get(row);
    if (!summary) this.rowMixes.set(row, summary = mixSummaryOf(row));
    return summary;
  }

  /** A library collection as a `HomeItem`, for optimistic Jump back in updates. */
  homeItem(played: PlayedCollection): HomeItem | undefined {
    switch (played.kind) {
      case 'liked': return { kind: 'liked' };
      case 'album': {
        const row = this.albums.get(played.id);
        return row && { kind: 'album', album: albumSummaryOf(row) };
      }
      case 'artist': {
        const row = this.artists.get(played.id);
        return row && { kind: 'artist', artist: artistSummaryOf(row) };
      }
      case 'playlist': {
        const row = this.playlists.get(played.id);
        return row && { kind: 'playlist', playlist: playlistSummaryOf(row) };
      }
      case 'mix': {
        const row = this.mixes.get(played.id);
        return row && { kind: 'mix', mix: mixSummaryOf(row) };
      }
    }
  }

  /** A library artist's summary, for the header of its page while the page loads. */
  artistSummary(id: string): ArtistSummary | undefined {
    const row = this.artists.get(id);
    if (!row) return undefined;
    const key = `artist:${id}`;
    const cached = this.detailComposed.get(key) as Composed<ArtistSummary> | undefined;
    if (cached && cached.from[0] === row) return this.keepDetail(key, cached);
    return this.compose(key, [row], 0, 0, 0, 0, () => artistSummaryOf(row), true);
  }

  /** Drops what was composed, for a new index taking this one's place. */
  forgetComposed(): void {
    this.composed.clear();
    this.detailComposed.clear();
    this.trackRefs.clear();
    this.albumCopies.clear();
    this.artistCopies.clear();
    this.likedOrder = null;
  }
}

/** The Library's All once a change's parts (the ones that differ from what is held) are in. */
export function mergeLibrary(held: SyncLibrary, change: SyncLibraryChange): SyncLibrary {
  return {
    hash: change.hash,
    pins: change.pins ?? held.pins,
    order: { ...held.order, ...change.order },
    playedAt: change.playedAt ?? held.playedAt,
  };
}

/**
 * Whether a row the server sent again is the one held: then the held object stays, so pages
 * and the Library made from it are not made again (an album page's answer is taken in on
 * every open). Only compared when a row is held: a snapshot into an empty store costs nothing.
 */
function sameAlbumRef(a: NonNullable<TrackSummary['album']>, b: NonNullable<TrackSummary['album']>): boolean {
  return a.id === b.id && a.title === b.title
    && (a.artwork === b.artwork || (a.artwork !== null && b.artwork !== null
      && a.artwork.id === b.artwork.id && a.artwork.color === b.artwork.color && a.artwork.thumbhash === b.artwork.thumbhash));
}

function sameArtistsRef(a: TrackSummary['artists'], b: TrackSummary['artists']): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i]!.id !== b[i]!.id || a[i]!.name !== b[i]!.name) return false;
  return true;
}

function same(held: unknown, next: unknown): boolean {
  return held === next || (held !== undefined && deepEqual(held, next));
}

/** Structural JSON-equivalent equality without allocating serialized strings. */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let leftCount = 0;
  for (const key in left) {
    const value = left[key];
    if (value === undefined) continue;
    leftCount += 1;
    if (!deepEqual(value, right[key])) return false;
  }
  let rightCount = 0;
  for (const key in right) {
    if (right[key] !== undefined) rightCount += 1;
  }
  return leftCount === rightCount;
}

/** `row` with the fields of `fields` it carries set, or `row` itself when none differ. */
function withFields<T extends object>(row: T, fields: Readonly<Record<string, unknown>>): T {
  let next: Record<string, unknown> | null = null;
  const record = row as Record<string, unknown>;
  for (const [key, value] of Object.entries(fields)) {
    if (key in record && record[key] !== value) (next ??= { ...record })[key] = value;
  }
  return (next ?? row) as T;
}
