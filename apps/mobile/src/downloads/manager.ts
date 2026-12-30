import { ApiError, startsPreparing, type Viewer } from '@squirmy/client-core';
import { redactMediaUrls } from '../player/engine/state';
import type {
  AcquireQuery, AcquireResponse, AlbumDetail, Artwork, Lyrics, PlaybackDescriptor, PlaylistDetail, StreamQuality, TrackSummary,
} from '@squirmy/contracts';
import {
  acquireOutcome, afterAcquire, afterFailure, albumCollectionId, albumSnapshot, checkIntervalMs, collectionDownload, collectionMark, concurrency, deepEqual, dueFetches,
  extensionFor, fetchGapMs, fetchPauseMs, isCodecStale, markKey, nextToStart, playlistSnapshot, reconcile, sizeMatches, songsId, trackDownload, unreferenced, waitReason,
  withTrack, type AcquireOutcome, type CollectionDownload, type CollectionKind, type CollectionRow, type DownloadMark, type DownloadRow,
  type NetworkKind, type TrackDownload, type WaitReason,
} from './model';

/**
 * The index of downloads, for one account. Reads and writes run off the JavaScript thread
 * in call order so the UI thread stays responsive during downloads and removals.
 */
export type DownloadIndex = {
  /** The account's rows, with every file any account's rows use (`referencedFiles`). */
  load(): Promise<{ downloads: DownloadRow[]; collections: CollectionRow[]; referenced: Set<string>; foreignReferenced?: Set<string> }>;
  /** Other accounts' bytes at startup and after removal, with any files deleted. */
  subscribeOtherUsage?(listener: (bytes: number, removed?: ReadonlySet<string>) => void): () => void;
  putDownloads(rows: readonly DownloadRow[]): void;
  removeDownloads(trackIds: readonly string[]): void;
  putCollection(row: CollectionRow): void;
  removeCollection(id: string): void;
  /** Every file any account's rows use; the rest of the folder can go. */
  referencedFiles(): Set<string> | Promise<Set<string>>;
};

/** One file being downloaded. */
export type Transfer = {
  /** Starts, or resumes after `pause`. Resolves with the bytes on disk, or null when paused. */
  run(): Promise<number | null>;
  pause(): Promise<void>;
  cancel(): void;
  /** Tells the system the app is done with a download that may have completed in the background. */
  finish(): void;
};

/** The downloads folder. */
export type DownloadFiles = {
  /** Reject a non-audio response saved by an external media server or its reverse proxy. */
  verifyAudio?(name: string): Promise<void>;
  /** A paused transfer of `url` into `name`; `total` is -1 when the server sends no length. */
  transfer(url: string, name: string, onProgress: (written: number, total: number) => void): Transfer;
  /** Fetches a small file, such as a cover, in one go. */
  fetch(url: string, name: string): Promise<void>;
  remove(name: string): void;
  /** Every file in the folder, with its size, read off the JavaScript thread. */
  list(): Promise<Map<string, number>>;
  uri(name: string): string;
  /** A name no other file has or will have. */
  newName(extension: string): string;
  /** Moves a whole file from elsewhere on the device (`uri`) into the folder as `name`, and gives its size. */
  adopt(uri: string, name: string): number;
};

/**
 * The streaming cache, as downloads need it: a whole cached file of the very stream a
 * download asks for is moved into downloads instead of fetched again.
 */
export type CachedStreams = {
  /** Gives up the cached file of exactly this stream (the same file in the same profile), or null. */
  take(trackId: string, stream: Pick<PlaybackDescriptor, 'fileId' | 'profile'>): { uri: string; bytes: number } | null;
};

export type DownloadNetwork = { kind(): NetworkKind; subscribe(listener: () => void): () => void };

export type CollectionContent = { tracks: readonly TrackSummary[]; album?: AlbumDetail; playlist?: PlaylistDetail };

/** The server, as downloads need it. */
export type DownloadSource = {
  /** `GET /tracks/:id/playback?download=1` with this device's codecs. */
  describe(trackId: string, albumId: string | null, quality: StreamQuality): Promise<PlaybackDescriptor>;
  url(descriptor: PlaybackDescriptor): string;
  artworkUrl(artwork: Artwork): string | null;
  /** A collection's current tracks. Throws a 404 `ApiError` when the server no longer has it. */
  collection(kind: Exclude<CollectionKind, 'songs'>, id: string): Promise<CollectionContent>;
  summaries(tracks: readonly { id: string; albumId: string | null }[]): Promise<TrackSummary[]>;
  /** `POST /tracks/:id/acquire`: asks the server to get a song it does not have. */
  acquireTrack(trackId: string, query: AcquireQuery): Promise<AcquireResponse>;
  /** `POST /albums/:id/acquire`: the same for an album's missing songs. */
  acquireAlbum(albumId: string, query: Omit<AcquireQuery, 'albumId'>): Promise<AcquireResponse>;
  /** `GET /tracks/:id/lyrics`, null when the server has none (a 404). */
  lyrics(trackId: string): Promise<Lyrics | null>;
};

/** `canFetch`: the user may have the server get songs it does not have (client-core's `canFetch`). */
/**
 * `capBytes` is the device's storage limit, for every account's downloads together:
 * `otherBytes` is what the other accounts on the device have downloaded.
 */
export type DownloadOptions = { quality: StreamQuality; wifiOnly: boolean; capBytes: number | null; canFetch: boolean; otherBytes?: number; viewer?: Viewer | null };

/** What `addCollection` needs to know about the album, playlist or Liked Songs. */
export type CollectionMeta = Pick<CollectionRow, 'id' | 'kind' | 'title' | 'subtitle' | 'artworks'> & Partial<Pick<CollectionRow, 'album' | 'playlist'>>;

type Job = {
  transfer: Transfer | null;
  descriptor: PlaybackDescriptor | null;
  name: string | null;
  total: number;
  paused: boolean;
  cancelled: boolean;
};

export type DownloadsSummary = {
  usedBytes: number;
  /** Downloaded tracks. */
  count: number;
  /** Tracks waiting or downloading, including those the server is still getting. */
  pending: number;
  failed: number;
  /** Tracks the server could not get. */
  unavailable: number;
  wait: WaitReason | null;
  collections: readonly CollectionRow[];
};

const progressIntervalMs = 250;
const checkConcurrency = 2;
const summaryBatch = 500;
/** Flush buffered metadata-only file checks after this many rows (one SQLite transaction per batch). */
const metaCheckFlushBatch = 5000;
const farFuture = '2100-01-01T00:00:00.000Z';
const artSuffix = '.webp';
/** Max files deleted synchronously in one turn before yielding between chunks. */
const deleteChunk = 16;
const emptyTracks: TrackSummary[] = [];

type CollectionCacheEntry = {
  row: CollectionRow;
  wait: WaitReason | null;
  dirty: boolean;
  running: readonly string[];
  value: CollectionDownload;
};

/**
 * Downloads for one account on one server. Each recording is downloaded once, whatever
 * albums and playlists list it, and stays while at least one of them is downloaded. A
 * few run at a time; a failed one is retried with backoff, and pauses (keeping what it
 * has) on cellular when only Wi-Fi is allowed. Downloaded collections follow the server
 * on `sync`: new tracks are added, removed ones dropped, and files the server replaced
 * or lost are refreshed or flagged. Songs the server does not have yet are asked for, for
 * a user who may have them fetched, and downloaded once the server says it has them.
 */
export class DownloadManager {
  private rows = new Map<string, DownloadRow>();
  private collections = new Map<string, CollectionRow>();
  private readonly progress = new Map<string, number>();
  private readonly jobs = new Map<string, Job>();
  private readonly art = new Set<string>();
  /** Bumped when a cover is kept or dropped, so readers of `artworkUri` can skip the other changes. */
  private artVersion = 0;
  private readonly artFetches = new Map<string, Promise<string | null>>();
  private readonly listeners = new Set<() => void>();
  private readonly stateListeners = new Set<() => void>();
  private readonly fileListeners = new Set<() => void>();
  /** Per-track listeners for `useTrackDownload`: 4 Hz progress ticks notify only the downloading track(s). */
  private readonly trackListeners = new Map<string, Set<() => void>>();
  /** Per-collection listeners for `useCollectionDownload`: progress ticks notify only collections currently downloading. */
  private readonly collectionListeners = new Map<string, Set<() => void>>();
  /** Coarse mark listeners for `useCollectionMarks`: notified only when a quantized collection mark changes. */
  private readonly markListeners = new Set<() => void>();
  private lastMarkKeys = new Map<string, string>();
  private marksMap: ReadonlyMap<string, DownloadMark> = new Map();
  private marksInitialized = false;
  private allMarksDirty = true;
  private marksWait: WaitReason | null = null;
  private marksProgressVersion = -1;
  private lastWait: WaitReason | null | undefined = undefined;
  /** Reverse index from trackId to collections listing it, so updates touch only affected collections. */
  private readonly trackCollections = new Map<string, Set<string>>();
  /** Collections whose download state changed since `refreshMarks` last ran. */
  private readonly dirtyCollections = new Set<string>();
  /** Files referenced by other accounts (captured at load so art pruning avoids sync SQLite reads). */
  private foreignFiles: Set<string> | null = null;
  private readonly pendingDeletions: { name: string; check?: () => boolean }[] = [];
  private deletionTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly dirtyProgress = new Set<string>();
  private readonly trackCache = new Map<string, { row: DownloadRow | undefined; progress: number | undefined; wait: WaitReason | null; value: TrackDownload | undefined }>();
  /**
   * Each collection's sums, dirtied only when that collection, one of its tracks, or `wait()`
   * changes; while only progress moves, `running` tracks alone are summed again.
   */
  private readonly collectionCache = new Map<string, CollectionCacheEntry>();
  /** Cached snapshots for `tracks()` and `collectionTracks()`, invalidated on track/collection mutations. */
  private tracksCache: TrackSummary[] | null = null;
  private readonly collectionTracksCache = new Map<string, TrackSummary[]>();
  private summaryCache: { stateVersion: number; value: DownloadsSummary } | null = null;
  private usedBytes = 0;
  private version = 0;
  /** Like `version`, without the progress of the downloads under way: what the counts depend on. */
  private stateVersion = 0;
  private filesVersion = 0;
  private blockRevision = 0;
  private readonly lastBlock = new Map<string, number>();
  private online = false;
  private disposed = false;
  /** The index has been read; until then there are no downloads, and nothing starts. */
  private loaded = false;
  private markReady: () => void = () => undefined;
  /**
   * Settles once `start` has read the index (or the manager was disposed first). Until then
   * no download plays, so playback waits for it before choosing where a song plays from.
   */
  readonly ready = new Promise<void>(resolve => { this.markReady = resolve; });
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private progressTimer: ReturnType<typeof setTimeout> | undefined;
  private syncing: Promise<void> | null = null;
  private checkingFiles: Promise<void> | null = null;
  private recheckPending = false;
  /** Acquire requests go one at a time, paced, so a long playlist stays under the server's rate limit. */
  private fetching: Promise<void> | null = null;
  private fetchPausedUntil = 0;
  private stopUsage: (() => void) | undefined;
  private stopNetwork: (() => void) | undefined;
  private cached: CachedStreams | null = null;

  constructor(private readonly ports: {
    index: DownloadIndex;
    files: DownloadFiles;
    network: DownloadNetwork;
    source: DownloadSource;
    options: DownloadOptions;
    /** Revoked permission leaves saved files playable and removable on this device. */
    canDownload?: boolean;
    /** The codecs this device currently decodes natively, so codec-transcoded downloads refresh after upgrades. */
    codecs?: () => ReadonlySet<string>;
    now?: () => number;
  }) {}

  get canDownload(): boolean {
    return this.ports.canDownload !== false;
  }

  private get now() {
    return this.ports.now?.() ?? Date.now();
  }

  /**
   * Loads the index, reconciles it with the folder, and starts what is queued. Both are read
   * off the JavaScript thread, so launch does not wait for them.
   */
  async start(): Promise<void> {
    const { index, files, network } = this.ports;
    let removedDuringLoad: Set<string> | undefined;
    this.stopUsage = index.subscribeOtherUsage?.((otherBytes, removed) => {
      if (removed) {
        // Even a surviving shared cover may no longer have a foreign reference.
        this.foreignFiles = null;
        if (!this.loaded) removedDuringLoad ??= new Set();
        for (const name of removed) {
          if (this.loaded) this.dropArt(name);
          else removedDuringLoad?.add(name);
        }
      }
      this.setOptions({ otherBytes });
    });
    try {
      const [{ downloads, collections, referenced, foreignReferenced }, onDisk] = await Promise.all([index.load(), files.list()]);
      if (this.disposed) return;
      this.foreignFiles = removedDuringLoad ? null : foreignReferenced ?? null;
      this.rows = new Map(downloads.map(row => [row.trackId, row]));
      this.usedBytes = 0;
      for (const row of this.rows.values()) this.usedBytes += fileBytes(row);
      // Earlier builds downloaded whole artists. Forget those, so songs kept only for one go.
      const artists = collections.filter(row => row.id.startsWith('artist:'));
      for (const row of artists) index.removeCollection(row.id);
      this.collections = new Map(collections.filter(row => !artists.includes(row)).map(row => [row.id, row]));
      this.rebuildCollectionIndex();
      this.lastWait = this.wait();
      const { orphans, updates } = reconcile(downloads, onDisk, referenced);
      if (updates.length) this.put(updates);
      this.removeFiles(orphans);
      const orphanNames = new Set(orphans);
      for (const name of onDisk.keys()) {
        if (name.endsWith(artSuffix) && !orphanNames.has(name) && !removedDuringLoad?.has(name)) this.addArt(name);
      }
      removedDuringLoad = undefined;
      this.loaded = true;
      if (artists.length) this.dropUnreferenced();
      this.stopNetwork = network.subscribe(() => {
        this.changed();
        this.pump();
      });
      // Readers see the manager from the start, empty until now: only downloads are news.
      if (this.rows.size || this.collections.size || this.art.size) {
        this.changed();
        this.filesChanged();
      }
      this.pump();
      if (this.online && this.hasUrgentChecks()) void this.checkDueFiles();
    } finally {
      this.markReady();
    }
  }

  /** Stops the transfers. They start again from the index next time. */
  dispose(): void {
    this.disposed = true;
    this.markReady();
    this.stopUsage?.();
    this.stopNetwork?.();
    clearTimeout(this.retryTimer);
    clearTimeout(this.progressTimer);
    clearTimeout(this.deletionTimer);
    this.deletionTimer = undefined;
    this.pendingDeletions.length = 0;
    for (const job of this.jobs.values()) this.cancelJob(job);
    this.jobs.clear();
  }

  /** Whether the server can be reached. Nothing starts without it. */
  setOnline(online: boolean): void {
    if (!this.canDownload || online === this.online) return;
    this.online = online;
    this.changed();
    this.pump();
    if (online && this.loaded && this.hasUrgentChecks()) void this.checkDueFiles();
  }

  /** The streaming cache whose whole files a download takes instead of fetching, or null. */
  setStreamingCache(cached: CachedStreams | null): void {
    this.cached = cached;
  }

  setOptions(options: Partial<DownloadOptions>): void {
    Object.assign(this.ports.options, options);
    this.changed();
    this.pump();
  }

  // Reading

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Called when download state or counts change, skipping 4 Hz progress ticks. */
  subscribeState = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };

  /** Called when a download arrives, goes away or its playback restrictions change. */
  onFilesChanged(listener: () => void): () => void {
    this.fileListeners.add(listener);
    return () => this.fileListeners.delete(listener);
  }

  /** Stable `useSyncExternalStore` subscription for offline availability (skips 4 Hz progress ticks). */
  subscribeFiles = (listener: () => void): (() => void) => this.onFilesChanged(listener);

  /** Subscribes to changes of one track's download state or progress. */
  subscribeTrack(trackId: string, listener: () => void): () => void {
    let set = this.trackListeners.get(trackId);
    if (!set) this.trackListeners.set(trackId, set = new Set());
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.trackListeners.delete(trackId);
    };
  }

  /** Subscribes to changes of one collection's download state or progress. */
  subscribeCollection(collectionId: string, listener: () => void): () => void {
    let set = this.collectionListeners.get(collectionId);
    if (!set) this.collectionListeners.set(collectionId, set = new Set());
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.collectionListeners.delete(collectionId);
    };
  }

  /** Subscribes to quantized collection download mark changes, skipping sub-step 4 Hz progress noise. */
  subscribeMarks = (listener: () => void): (() => void) => {
    if (this.markListeners.size === 0) this.refreshMarks();
    this.markListeners.add(listener);
    return () => this.markListeners.delete(listener);
  };

  /** Current quantized download marks by collection id; keeps referential identity until a mark changes. */
  collectionMarks = (): ReadonlyMap<string, DownloadMark> => {
    this.refreshMarks();
    return this.marksMap;
  };

  /** Bumped on every change, progress included. */
  getVersion = (): number => this.version;

  /** Bumped when download state or counts change, skipping progress-only ticks. */
  getStateVersion = (): number => this.stateVersion;

  /** Bumped when a file arrives, goes away or changes whether it can play. */
  getFilesVersion = (): number => this.filesVersion;

  /** The track has a file on the device. */
  isDownloaded = (trackId: string): boolean => Boolean(this.rows.get(trackId)?.file);

  track(trackId: string): TrackDownload | undefined {
    const row = this.rows.get(trackId);
    const progress = this.progress.get(trackId);
    const wait = this.wait();
    const cached = this.trackCache.get(trackId);
    if (cached && cached.row === row && cached.progress === progress && cached.wait === wait) return cached.value;
    const value: TrackDownload | undefined = !this.canDownload && row && !row.file
      ? { state: 'failed', error: 'This account can’t download new music.', unavailable: true }
      : trackDownload(row, progress, wait);
    this.trackCache.set(trackId, { row, progress, wait, value });
    return value;
  }

  collection(id: string): CollectionDownload | undefined {
    const row = this.collections.get(id);
    if (!row) {
      this.collectionCache.delete(id);
      return undefined;
    }
    const wait = this.wait();
    const cached = this.collectionCache.get(id);
    if (cached && !cached.dirty && cached.row === row && cached.wait === wait) {
      if (!cached.running.length) return cached.value;
      const progress = collectionProgress(cached.value, cached.running, this.progress);
      if (progress === cached.value.progress) return cached.value;
      const value = { ...cached.value, progress };
      cached.value = value;
      return value;
    }
    const fresh = collectionDownload(row, this.rows, this.progress, wait);
    // Keep the queue intact for restored permission, without promising a retry now.
    if (!this.canDownload && fresh.state !== 'done') {
      fresh.state = 'incomplete';
      fresh.wait = null;
      fresh.retryable = false;
    }
    const value = cached && shallowEqual(cached.value, fresh) ? cached.value : fresh;
    const running = row.trackIds.filter(trackId => {
      const track = this.rows.get(trackId);
      return track !== undefined && !track.file && track.state === 'downloading';
    });
    this.collectionCache.set(id, { row, wait, dirty: false, running, value });
    return value;
  }

  collectionRow(id: string): CollectionRow | undefined {
    return this.collections.get(id);
  }

  /** Downloaded tracks of a collection, in its order, as last seen. */
  collectionTracks(id: string): TrackSummary[] {
    const row = this.collections.get(id);
    if (!row) return emptyTracks;
    let cached = this.collectionTracksCache.get(id);
    if (!cached) {
      cached = [];
      for (const trackId of row.trackIds) {
        const track = this.rows.get(trackId)?.track;
        if (track) cached.push(track);
      }
      this.collectionTracksCache.set(id, cached);
    }
    return cached;
  }

  /** The recording as the device last knew it, including songs outside the synced library. */
  savedTrack(id: string): TrackSummary | undefined {
    return this.rows.get(id)?.track;
  }

  /** A block changes whether a file plays, never its bytes or download state. */
  setBlocked(id: string, blocked: boolean): void {
    if (this.afterLoad(() => this.setBlocked(id, blocked))) return;
    const row = this.rows.get(id);
    if (!row) return;
    // A sync begun after the optimistic edit can still predate its server echo.
    this.lastBlock.set(id, ++this.blockRevision);
    if (row.track.blocked === blocked) return;
    this.put([{ ...row, track: { ...row.track, blocked } }]);
  }

  /** An answer already in flight when a block changed cannot undo that edit. */
  private keepBlock(track: TrackSummary, at: number): TrackSummary {
    if ((this.lastBlock.get(track.id) ?? 0) <= at) return track;
    const current = this.savedTrack(track.id);
    return current && current.blocked !== track.blocked ? { ...track, blocked: current.blocked } : track;
  }

  /** Slice before dropping missing recordings so a missing song cannot shift the next disc. */
  downloadedAlbum(id: string): AlbumDetail | null {
    const row = this.collections.get(id);
    if (!row?.album) return null;
    const { discHeaders, ...album } = row.album;
    const headers = discHeaders ?? [{ disc: 1, title: null, count: row.trackIds.length }];
    let offset = 0;
    const discs = headers.map(({ disc, title, count }) => {
      const ids = row.trackIds.slice(offset, offset + count);
      offset += count;
      return { disc, title, tracks: ids.flatMap(trackId => this.rows.get(trackId)?.track ?? []) };
    });
    return { ...album, discs };
  }

  downloadedPlaylist(id: string): PlaylistDetail | null {
    const row = this.collections.get(id);
    if (!row?.playlist) return null;
    const { itemIds, ...playlist } = row.playlist;
    const items = row.trackIds.flatMap((trackId, index) => {
      const track = this.rows.get(trackId)?.track;
      return track ? [{ itemId: itemIds?.[index] ?? trackId, addedAt: playlist.updatedAt, track }] : [];
    });
    return { ...playlist, items };
  }

  /** Every downloaded track, for hydrating queue rows with no connection. */
  tracks(): TrackSummary[] {
    if (!this.tracksCache) {
      const list: TrackSummary[] = [];
      for (const row of this.rows.values()) list.push(row.track);
      this.tracksCache = list;
    }
    return this.tracksCache;
  }

  summary(): DownloadsSummary {
    // Progress changes none of it.
    if (this.summaryCache?.stateVersion === this.stateVersion) return this.summaryCache.value;
    let count = 0;
    let pending = 0;
    let failed = 0;
    let unavailable = 0;
    for (const row of this.rows.values()) {
      if (row.file) count += 1;
      else if (row.state === 'failed') failed += 1;
      else if (row.state === 'unavailable') unavailable += 1;
      else pending += 1;
    }
    const value = {
      usedBytes: this.usedBytes, count, pending, failed, unavailable, wait: pending ? this.wait() : null, collections: [...this.collections.values()],
    };
    this.summaryCache = { stateVersion: this.stateVersion, value };
    return value;
  }

  /**
   * A descriptor for the downloaded file, or null when the track is not downloaded. With
   * `any: false` (online playback), passes over a download known to be stale (transcoded for
   * a codec this device now decodes, marked for re-check, or being replaced) so playback can
   * stream the new format while the download refreshes.
   */
  playback(trackId: string, any = true): PlaybackDescriptor | null {
    const row = this.rows.get(trackId);
    if (!row?.file || !row.descriptor) return null;
    if (!any && (row.state !== 'done' || row.checkedAt === 0 || isCodecStale(row.descriptor, this.ports.codecs?.()))) return null;
    return { ...row.descriptor, url: this.ports.files.uri(row.file), expiresAt: farFuture };
  }

  /**
   * Confirms a server descriptor against a downloaded file that was skipped for a check:
   * keeps and returns the local file when `fileId` and `profile` still match, or queues a
   * replacement download when they differ.
   */
  confirm(trackId: string, descriptor: PlaybackDescriptor): PlaybackDescriptor | null {
    if (this.disposed) return null;
    const row = this.rows.get(trackId);
    if (!row?.file || !row.descriptor) return null;
    const { url: _url, expiresAt: _expiresAt, ...kept } = descriptor;
    if (row.descriptor.fileId === descriptor.fileId && row.descriptor.profile === descriptor.profile) {
      if (row.state === 'done') this.put([{ ...row, descriptor: kept, checkedAt: this.now }]);
      return { ...kept, url: this.ports.files.uri(row.file), expiresAt: farFuture };
    }
    if (row.state === 'done' && !row.gone) {
      this.put([{ ...row, state: 'queued', attempts: 0, retryAt: null, checkedAt: this.now }]);
      this.pump();
    }
    return null;
  }

  /**
   * The lyrics kept with a downloaded track: null when the server has none, undefined when
   * the track is not downloaded or its lyrics were never asked for.
   */
  lyrics(trackId: string): Lyrics | null | undefined {
    const row = this.rows.get(trackId);
    return row?.file ? row.lyrics : undefined;
  }

  /**
   * Keeps lyrics read elsewhere (the Lyrics page, online) with a downloaded track, so they are
   * there offline and follow the server's latest. Nothing for a track that is not downloaded.
   */
  keepLyrics(trackId: string, lyrics: Lyrics | null): void {
    if (this.afterLoad(() => this.keepLyrics(trackId, lyrics))) return;
    const row = this.rows.get(trackId);
    if (!row?.file || deepEqual(row.lyrics, lyrics)) return;
    this.put([{ ...row, lyrics }]);
  }

  /** Changes when `artworkUri` may answer differently for some cover. */
  getArtVersion = (): number => this.artVersion;

  private addArt(name: string): void {
    if (this.art.has(name)) return;
    this.art.add(name);
    this.artVersion += 1;
  }

  private dropArt(name: string): void {
    if (this.art.delete(name)) this.artVersion += 1;
  }

  /** The kept cover, when one is on the device. */
  artworkUri(artworkId: string): string | null {
    const name = artName(artworkId);
    return this.art.has(name) ? this.ports.files.uri(name) : null;
  }

  // Changing

  /**
   * Downloads the tracks of an album, playlist or Liked Songs, and keeps them in step with
   * it: what the server has, and for a user who may have songs fetched, what it can get.
   * Every track is listed, so the rest count as not available rather than vanish.
   */
  addCollection(meta: CollectionMeta, tracks: readonly TrackSummary[]): void {
    if (!this.canDownload || this.afterLoad(() => this.addCollection(meta, tracks))) return;
    this.applyCollection(meta, tracks, true);
  }

  private applyCollection(meta: CollectionMeta, tracks: readonly TrackSummary[], settle: boolean): void {
    const { canFetch } = this.ports.options;
    const wanted = tracks.filter(track => track.availability === 'server' || this.isDownloaded(track.id)
      || track.availability === 'remote' || (canFetch && track.availability === 'on_demand'));
    const previous = this.collections.get(meta.id);
    const row: CollectionRow = {
      album: null, playlist: null, ...previous, ...meta, trackIds: tracks.map(track => track.id),
      art: previous?.art ?? [], gone: false, addedAt: previous?.addedAt ?? this.now, syncedAt: this.now,
    };
    // Repeated playlist entries share one file. Keep every occurrence in playback order.
    this.ensureRows([...new Map(wanted.map(track => [track.id, track])).values()]);
    this.putCollection(row);
    void this.fetchCollectionArt(row);
    if (settle) {
      this.dropUnreferenced();
      this.pump();
    }
  }

  /** Downloads one track on its own. */
  addTrack(track: TrackSummary): void {
    if (!this.canDownload || this.afterLoad(() => this.addTrack(track))) return;
    const songs = this.collections.get(songsId);
    this.ensureRows([track]);
    this.putCollection({
      id: songsId, kind: 'songs', title: 'Songs', subtitle: '', artworks: [], album: null, playlist: null, art: [], gone: false,
      addedAt: songs?.addedAt ?? this.now, syncedAt: this.now, trackIds: unique([...songs?.trackIds ?? [], track.id]),
    });
    this.pump();
  }

  removeCollection(id: string): void {
    if (this.afterLoad(() => this.removeCollection(id))) return;
    if (!this.collections.has(id)) return;
    this.deleteCollection(id);
    this.ports.index.removeCollection(id);
    this.dropUnreferenced();
    this.changed(false, { collections: [id] });
    this.pump();
  }

  /** Removes a track downloaded on its own. Tracks of a downloaded album or playlist stay with it. */
  removeTrack(trackId: string): void {
    if (this.afterLoad(() => this.removeTrack(trackId))) return;
    const songs = this.collections.get(songsId);
    if (!songs?.trackIds.includes(trackId)) return;
    const trackIds = songs.trackIds.filter(id => id !== trackId);
    if (trackIds.length) this.putCollection({ ...songs, trackIds });
    else {
      this.deleteCollection(songsId);
      this.ports.index.removeCollection(songsId);
    }
    this.dropUnreferenced();
    this.changed(false, { collections: [songsId] });
    this.pump();
  }

  /** Every download of this account, files and rows. */
  removeAll(): void {
    if (this.afterLoad(() => this.removeAll())) return;
    for (const id of [...this.collections.keys()]) this.ports.index.removeCollection(id);
    this.collections.clear();
    this.trackCollections.clear();
    this.collectionCache.clear();
    this.collectionTracksCache.clear();
    this.dirtyCollections.clear();
    this.allMarksDirty = true;
    this.dropUnreferenced();
    this.changed();
  }

  /** Queues failed downloads again, and asks the server again for the songs it could not get. */
  retry(): void {
    if (!this.canDownload || this.afterLoad(() => this.retry())) return;
    const { canFetch } = this.ports.options;
    this.put([...this.rows.values()].flatMap((row): DownloadRow[] => {
      if (row.state === 'failed') return [{ ...row, state: 'queued', attempts: 0, retryAt: null, error: null }];
      if (row.state !== 'unavailable') return [];
      // Someone who may not ask has only what the server has; the next sync queues it once it does.
      // A provider's holding (`remote`) is fetched for anyone.
      const asks = canFetch || row.track.availability === 'remote';
      if (!asks && row.track.availability !== 'server') return [];
      return [{ ...row, state: asks ? 'fetching' : 'queued', attempts: 0, retryAt: null, error: null }];
    }));
    this.pump();
  }

  /** A saved song can rehydrate the player before any of the server's pages load. */
  keepFavorite(trackId: string, liked: boolean): void {
    if (this.afterLoad(() => this.keepFavorite(trackId, liked))) return;
    const row = this.rows.get(trackId);
    if (row && row.track.liked !== liked) this.put([{ ...row, track: { ...row.track, liked } }]);
  }

  /** The server is getting the track for this device: an `invalidate` of it may mean it has it now. */
  awaits = (trackId: string): boolean => this.rows.get(trackId)?.state === 'fetching';

  /** Asks the server about tracks it was getting, e.g. after an `invalidate` named them; the ones it has start downloading. */
  async refreshTracks(trackIds: readonly string[]): Promise<void> {
    await this.ready;
    if (!this.online || this.disposed) return;
    const waiting = trackIds.flatMap(id => {
      const row = this.rows.get(id);
      return row?.state === 'fetching' ? [{ id, albumId: row.albumId }] : [];
    });
    for (let start = 0; start < waiting.length; start += summaryBatch) {
      const at = this.blockRevision;
      let found: TrackSummary[];
      try {
        found = await this.ports.source.summaries(waiting.slice(start, start + summaryBatch));
      } catch {
        return;
      }
      if (this.disposed) return;
      this.ensureRows(found.filter(track => this.rows.has(track.id)).map(track => this.keepBlock(track, at)));
    }
    this.pump();
  }

  /**
   * Brings downloaded collections in step with the server, flags tracks it no longer has,
   * and re-downloads files it replaced. Runs once at a time; does nothing offline.
   */
  async sync(): Promise<void> {
    await this.ready;
    if (!this.online || this.disposed || !this.loaded) return;
    this.syncing ??= (async () => {
      let syncedCollections = false;
      try {
        for (const collection of [...this.collections.values()]) {
          if (collection.kind !== 'songs') {
            syncedCollections = true;
            await this.syncCollection(collection, false);
          }
        }
      } finally {
        if (syncedCollections && !this.disposed) this.dropUnreferenced();
      }
      await this.checkSongs();
      await this.checkDueFiles();
      await this.fetchMissingLyrics();
    })().finally(() => {
      this.syncing = null;
      this.pump();
    });
    return this.syncing;
  }

  /**
   * Marks downloaded files (all of them, or the named tracks) for an immediate server check,
   * e.g. after a version pick or a Dolby Atmos setting change. Existing files stay on disk for
   * offline playback and are re-downloaded only when the server now serves a different file or profile.
   */
  recheck(trackIds?: readonly string[]): void {
    if (!this.canDownload || this.afterLoad(() => this.recheck(trackIds))) return;
    const filter = trackIds ? new Set(trackIds) : null;
    const stale = [...this.rows.values()].flatMap(row => {
      if (!row.file || row.gone || (filter && !filter.has(row.trackId))) return [];
      if (row.state === 'done' && row.checkedAt === 0) return [];
      return [{ ...row, checkedAt: 0 }];
    });
    if (stale.length) this.put(stale);
    if (this.online && !this.disposed) void this.checkDueFiles();
  }

  /** Re-reads the downloaded collections whose server data changed, e.g. after an `invalidate`. */
  async syncKinds(kinds: readonly CollectionKind[]): Promise<void> {
    await this.ready;
    if (!this.online || this.disposed) return;
    let syncedCollections = false;
    try {
      for (const collection of [...this.collections.values()]) {
        if (kinds.includes(collection.kind) && collection.kind !== 'songs') {
          syncedCollections = true;
          await this.syncCollection(collection, false);
        }
      }
    } finally {
      if (syncedCollections && !this.disposed) this.dropUnreferenced();
      this.pump();
    }
  }

  // Internals

  /**
   * Returns true when the caller should stop. Defer changes until the index loads and
   * ignore late changes after disposal so they cannot recreate a deleted account's rows.
   */
  private afterLoad(change: () => void): boolean {
    if (this.disposed) return true;
    if (this.loaded) return false;
    void this.ready.then(() => {
      if (this.loaded && !this.disposed) change();
    });
    return true;
  }

  private wait(): WaitReason | null {
    const { wifiOnly, capBytes, otherBytes } = this.ports.options;
    const usedBytes = (otherBytes ?? 0) + this.usedBytes;
    return waitReason({ online: this.online, network: this.ports.network.kind(), wifiOnly, usedBytes, capBytes });
  }

  /** Adds rows for new tracks, and moves existing ones on by what the server now says of them (`withTrack`). */
  private ensureRows(tracks: readonly TrackSummary[]): void {
    const { canFetch, quality } = this.ports.options;
    const changed: DownloadRow[] = [];
    for (const track of tracks) {
      const row = this.rows.get(track.id);
      if (row) {
        const next = withTrack(row, track, canFetch);
        if (next !== row) changed.push(next);
        continue;
      }
      changed.push({
        trackId: track.id, albumId: track.album?.id ?? null, state: startsPreparing(track) ? 'fetching' : 'queued', quality,
        file: null, art: null, bytes: null, descriptor: null, track, attempts: 0, retryAt: null, error: null, gone: false,
        addedAt: this.now, doneAt: null, checkedAt: null,
      });
    }
    // A transfer paused for Wi-Fi has nothing to resume once the server let the file go.
    for (const row of changed) {
      const job = row.state === 'fetching' ? this.jobs.get(row.trackId) : undefined;
      if (!job) continue;
      this.cancelJob(job);
      this.jobs.delete(row.trackId);
      this.progress.delete(row.trackId);
    }
    if (changed.length) this.put(changed);
  }

  private rebuildCollectionIndex(): void {
    this.trackCollections.clear();
    for (const row of this.collections.values()) this.updateCollectionIndex(row.id, undefined, row.trackIds);
    this.collectionCache.clear();
    this.collectionTracksCache.clear();
    this.tracksCache = null;
    this.dirtyCollections.clear();
    this.allMarksDirty = true;
  }

  private updateCollectionIndex(collectionId: string, previousTrackIds: readonly string[] | undefined, nextTrackIds: readonly string[] | undefined): void {
    if (previousTrackIds === nextTrackIds) return;
    if (previousTrackIds) {
      for (const trackId of previousTrackIds) {
        const set = this.trackCollections.get(trackId);
        if (!set) continue;
        set.delete(collectionId);
        if (set.size === 0) this.trackCollections.delete(trackId);
      }
    }
    if (nextTrackIds) {
      for (const trackId of nextTrackIds) {
        let set = this.trackCollections.get(trackId);
        if (!set) this.trackCollections.set(trackId, set = new Set());
        set.add(collectionId);
      }
    }
  }

  private deleteCollection(id: string): void {
    const previous = this.collections.get(id);
    if (!previous) return;
    this.collections.delete(id);
    this.updateCollectionIndex(id, previous.trackIds, undefined);
    this.collectionCache.delete(id);
    this.collectionTracksCache.delete(id);
    this.dirtyCollections.add(id);
  }

  private put(rows: readonly DownloadRow[]): void {
    if (!rows.length) return;
    // A sync can be the first word of a restriction changed on another device.
    let restrictionsChanged = false;
    let trackSnapshotChanged = false;
    let affectedCollections: Set<string> | undefined;
    const affectedTracks: string[] = [];
    for (const row of rows) {
      const previous = this.rows.get(row.trackId);
      const old = previous?.track;
      const { track } = row;
      if (old && old !== track) {
        restrictionsChanged ||= old.blocked !== track.blocked || old.explicit !== track.explicit
          || old.artists.length !== track.artists.length || old.artists.some((artist, i) => artist.id !== track.artists[i]!.id);
      }
      this.usedBytes += fileBytes(row) - fileBytes(previous);
      this.rows.set(row.trackId, row);
      affectedTracks.push(row.trackId);
      const trackChanged = !previous || old !== track;
      if (trackChanged) trackSnapshotChanged = true;
      const statusChanged = !previous
        || Boolean(previous.file) !== Boolean(row.file)
        || previous.bytes !== row.bytes
        || previous.state !== row.state;
      if (trackChanged || statusChanged) {
        const collections = this.trackCollections.get(row.trackId);
        if (collections) {
          for (const collectionId of collections) {
            if (trackChanged) this.collectionTracksCache.delete(collectionId);
            if (statusChanged) {
              const cached = this.collectionCache.get(collectionId);
              if (cached) cached.dirty = true;
              this.dirtyCollections.add(collectionId);
              (affectedCollections ??= new Set()).add(collectionId);
            }
          }
        }
      }
    }
    if (trackSnapshotChanged) this.tracksCache = null;
    this.ports.index.putDownloads(rows);
    this.changed(false, { tracks: affectedTracks, collections: affectedCollections });
    if (restrictionsChanged) this.filesChanged();
  }

  private putCollection(row: CollectionRow): void {
    const previous = this.collections.get(row.id);
    this.collections.set(row.id, row);
    // Syncing an unchanged collection only advances `syncedAt`, which no visible summary, mark or
    // offline view depends on, so skip both the redundant SQLite write and subscriber fan-out.
    if (previous && sameCollectionContent(previous, row)) {
      const cached = this.collectionCache.get(row.id);
      if (cached) cached.row = row;
      return;
    }
    this.updateCollectionIndex(row.id, previous?.trackIds, row.trackIds);
    this.collectionTracksCache.delete(row.id);
    const cached = this.collectionCache.get(row.id);
    if (cached) cached.dirty = true;
    this.dirtyCollections.add(row.id);
    this.ports.index.putCollection(row);
    this.changed(false, { collections: [row.id] });
  }

  /** Removes rows no collection lists: the index first, so a crash leaves only files for the sweep. */
  private dropUnreferenced(): void {
    const ids = unreferenced(this.rows.values(), this.collections.values());
    if (!ids.length) return this.pruneArt();
    const files = ids.flatMap(id => this.rows.get(id)?.file ?? []);
    for (const id of ids) {
      const job = this.jobs.get(id);
      if (job) this.cancelJob(job);
      this.jobs.delete(id);
      this.progress.delete(id);
      this.usedBytes -= fileBytes(this.rows.get(id));
      this.rows.delete(id);
      this.trackCache.delete(id);
      this.lastBlock.delete(id);
    }
    this.tracksCache = null;
    this.ports.index.removeDownloads(ids);
    this.removeFiles(files);
    this.pruneArt();
    this.changed(false, { tracks: ids });
    this.filesChanged();
  }

  private pruneArt(): void {
    if (this.foreignFiles !== null) {
      const referenced = new Set(this.foreignFiles);
      for (const row of this.rows.values()) {
        if (row.file) referenced.add(row.file);
        if (row.art) referenced.add(row.art);
      }
      for (const row of this.collections.values()) for (const name of row.art) referenced.add(name);
      this.pruneArtWith(referenced);
      return;
    }
    const result = this.ports.index.referencedFiles();
    if (result instanceof Promise) {
      void result.then(referenced => {
        if (this.disposed) return;
        for (const row of this.rows.values()) {
          if (row.file) referenced.add(row.file);
          if (row.art) referenced.add(row.art);
        }
        for (const row of this.collections.values()) for (const name of row.art) referenced.add(name);
        this.pruneArtWith(referenced);
      }, () => undefined);
      return;
    }
    this.pruneArtWith(result);
  }

  private pruneArtWith(referenced: ReadonlySet<string>): void {
    const stale: string[] = [];
    for (const name of [...this.art]) {
      if (referenced.has(name)) continue;
      this.dropArt(name);
      stale.push(name);
    }
    this.removeFiles(stale, name => !this.art.has(name) && !this.artFetches.has(name));
  }

  /** Removes a small batch synchronously and yields between chunks for large evictions. */
  private removeFiles(names: readonly string[], check?: (name: string) => boolean): void {
    if (!names.length) return;
    const immediate = Math.min(names.length, deleteChunk);
    for (let i = 0; i < immediate; i++) this.ports.files.remove(names[i]!);
    if (names.length <= deleteChunk) return;
    for (let i = immediate; i < names.length; i++) {
      const name = names[i]!;
      this.pendingDeletions.push(check ? { name, check: () => check(name) } : { name });
    }
    this.drainDeletions();
  }

  private drainDeletions(): void {
    if (this.disposed || this.deletionTimer !== undefined || !this.pendingDeletions.length) return;
    this.deletionTimer = setTimeout(() => {
      this.deletionTimer = undefined;
      if (this.disposed) return;
      const batch = this.pendingDeletions.splice(0, deleteChunk);
      for (const entry of batch) {
        if (!entry.check || entry.check()) this.ports.files.remove(entry.name);
      }
      if (this.pendingDeletions.length) this.drainDeletions();
    }, 0);
  }

  /** Whether `collectionId` currently has any downloading track in `dirtyIds`. */
  private collectionAffectedBy(collectionId: string, dirtyIds: ReadonlySet<string>): boolean {
    const cached = this.collectionCache.get(collectionId);
    if (cached && !cached.dirty && cached.row === this.collections.get(collectionId)) {
      return cached.running.some(trackId => dirtyIds.has(trackId));
    }
    const row = this.collections.get(collectionId);
    return Boolean(row?.trackIds.some(trackId => dirtyIds.has(trackId)));
  }

  /** Updates cached quantized collection marks; returns true only when a visible mark changed. */
  private refreshMarks(dirtyProgressIds?: ReadonlySet<string>): boolean {
    const currentWait = this.wait();
    if (this.allMarksDirty || this.marksWait !== currentWait) {
      const nextKeys = new Map<string, string>();
      const nextMap = new Map<string, DownloadMark>();
      for (const id of this.collections.keys()) {
        const mark = collectionMark(this.collection(id));
        if (!mark) continue;
        nextKeys.set(id, markKey(mark));
        nextMap.set(id, mark);
      }
      let changed = nextKeys.size !== this.lastMarkKeys.size;
      if (!changed) {
        for (const [id, key] of nextKeys) {
          if (this.lastMarkKeys.get(id) !== key) {
            changed = true;
            break;
          }
        }
      }
      const firstBuild = !this.marksInitialized;
      this.marksInitialized = true;
      this.allMarksDirty = false;
      this.marksWait = currentWait;
      this.dirtyCollections.clear();
      this.marksProgressVersion = this.version;
      if (changed || firstBuild) {
        this.lastMarkKeys = nextKeys;
        this.marksMap = nextMap;
      }
      return changed;
    }

    let candidates: Set<string> | undefined;
    if (this.dirtyCollections.size) {
      candidates = new Set(this.dirtyCollections);
      this.dirtyCollections.clear();
    }
    if (dirtyProgressIds) {
      for (const trackId of dirtyProgressIds) {
        const collections = this.trackCollections.get(trackId);
        if (!collections) continue;
        for (const id of collections) {
          if (this.collectionAffectedBy(id, dirtyProgressIds)) (candidates ??= new Set()).add(id);
        }
      }
    } else if (this.marksProgressVersion !== this.version && this.progress.size) {
      for (const trackId of this.progress.keys()) {
        const collections = this.trackCollections.get(trackId);
        if (!collections) continue;
        for (const id of collections) (candidates ??= new Set()).add(id);
      }
    }
    this.marksProgressVersion = this.version;
    if (!candidates) return false;

    let nextMap: Map<string, DownloadMark> | null = null;
    for (const id of candidates) {
      const mark = collectionMark(this.collection(id));
      const key = markKey(mark);
      if (key === (this.lastMarkKeys.get(id) ?? '')) continue;
      nextMap ??= new Map(this.marksMap);
      if (mark) {
        this.lastMarkKeys.set(id, key);
        nextMap.set(id, mark);
      } else {
        this.lastMarkKeys.delete(id);
        nextMap.delete(id);
      }
    }
    if (!nextMap) return false;
    this.marksMap = nextMap;
    return true;
  }

  /** `progressOnly`: only the bytes of downloads under way moved, which no count depends on. */
  private changed(progressOnly = false, scope?: { tracks?: Iterable<string>; collections?: Iterable<string> }): void {
    if (!progressOnly) this.stateVersion += 1;
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
    if (progressOnly) {
      if (this.dirtyProgress.size) {
        const dirtySet = new Set(this.dirtyProgress);
        this.dirtyProgress.clear();
        for (const id of dirtySet) {
          const set = this.trackListeners.get(id);
          if (set) for (const listener of [...set]) listener();
        }
        if (this.collectionListeners.size) {
          const notified = new Set<string>();
          for (const trackId of dirtySet) {
            const collections = this.trackCollections.get(trackId);
            if (!collections) continue;
            for (const collectionId of collections) {
              if (notified.has(collectionId)) continue;
              const set = this.collectionListeners.get(collectionId);
              if (!set || !this.collectionAffectedBy(collectionId, dirtySet)) continue;
              notified.add(collectionId);
              for (const listener of [...set]) listener();
            }
          }
        }
        if (this.markListeners.size && this.refreshMarks(dirtySet)) {
          for (const listener of [...this.markListeners]) listener();
        }
      }
      return;
    }
    const currentWait = this.wait();
    const waitChanged = this.lastWait !== undefined && currentWait !== this.lastWait;
    this.lastWait = currentWait;
    const global = !scope || waitChanged;
    if (waitChanged) this.allMarksDirty = true;
    for (const listener of [...this.stateListeners]) listener();
    if (global) {
      this.dirtyProgress.clear();
      for (const set of [...this.trackListeners.values()]) {
        for (const listener of [...set]) listener();
      }
      for (const set of [...this.collectionListeners.values()]) {
        for (const listener of [...set]) listener();
      }
    } else {
      if (scope.tracks) {
        for (const id of scope.tracks) {
          this.dirtyProgress.delete(id);
          const set = this.trackListeners.get(id);
          if (set) for (const listener of [...set]) listener();
        }
      }
      if (scope.collections) {
        for (const id of scope.collections) {
          const set = this.collectionListeners.get(id);
          if (set) for (const listener of [...set]) listener();
        }
      }
    }
    if (this.markListeners.size && this.refreshMarks()) {
      for (const listener of [...this.markListeners]) listener();
    }
  }

  private filesChanged(): void {
    this.filesVersion += 1;
    for (const listener of [...this.fileListeners]) listener();
  }

  private pump(): void {
    if (this.disposed || !this.loaded) return;
    const wait = this.wait();
    // Asking the server to get a song is a small request: only a connection is needed.
    if (wait !== 'offline') void this.runFetches();
    if (wait === 'wifi') {
      for (const job of this.jobs.values()) if (!job.paused && job.transfer) void job.transfer.pause().catch(() => undefined);
    }
    if (!wait) {
      const running = new Set([...this.jobs].filter(([, job]) => !job.paused).map(([id]) => id));
      for (const row of nextToStart(this.rows.values(), running, this.now, concurrency)) {
        const job = this.jobs.get(row.trackId);
        if (job?.paused && job.transfer) void this.resume(row.trackId, job);
        else void this.download(row);
      }
    }
    this.schedule(wait);
  }

  /** Wakes `pump` for the next retry, or the next time to ask the server about a song it is getting. */
  private schedule(wait = this.wait()): void {
    clearTimeout(this.retryTimer);
    if (this.disposed) return;
    // A full queue wakes when a slot opens. A due retry would otherwise keep waking it at 0 ms.
    const retries = !wait && [...this.jobs.values()].filter(job => !job.paused).length < concurrency;
    // While requests run, the loop itself goes on to the next due song, and schedules when it stops.
    const fetches = wait !== 'offline' && !this.fetching;
    if (!retries && !fetches) return;
    let next = Infinity;
    for (const row of this.rows.values()) {
      if (row.state === 'queued' && row.retryAt !== null && retries) next = Math.min(next, row.retryAt);
      if (row.state === 'fetching' && fetches) next = Math.min(next, Math.max(row.retryAt ?? this.now, this.fetchPausedUntil));
    }
    if (Number.isFinite(next)) this.retryTimer = setTimeout(() => this.pump(), Math.max(0, next - this.now));
  }

  /**
   * Asks the server, one request at a time, to get the songs waiting for it: an album's at
   * once when the album is downloaded, else each on its own. Stops while the server says
   * it is busy, and when nothing is due.
   */
  private runFetches(): Promise<void> {
    this.fetching ??= (async () => {
      while (!this.disposed && this.wait() !== 'offline' && this.now >= this.fetchPausedUntil) {
        const due = dueFetches(this.rows.values(), this.now);
        if (!due.length) break;
        await this.requestFetch(due);
        this.pump();
        await new Promise(resolve => setTimeout(resolve, fetchGapMs));
      }
    })().finally(() => {
      this.fetching = null;
      this.schedule();
    });
    return this.fetching;
  }

  private async requestFetch(due: readonly DownloadRow[]): Promise<void> {
    const first = due[0]!;
    // An album downloaded as a whole is asked for in one request, which a provider may take
    // whole; asking again (or after that request failed) goes song by song.
    const together = first.albumId && first.attempts === 0 && this.collections.has(albumCollectionId(first.albumId))
      ? due.filter(row => row.albumId === first.albumId && row.attempts === 0) : [];
    const album = together.length > 1 ? first.albumId! : null;
    const rows = album ? together : [first];
    const { source } = this.ports;
    let outcome: AcquireOutcome;
    try {
      // `download` fetches without adding to the library, and waits behind what is being played.
      const answer = album ? await source.acquireAlbum(album, { origin: 'download' })
        : await source.acquireTrack(first.trackId, { albumId: first.albumId ?? undefined, origin: 'download' });
      outcome = acquireOutcome({ jobs: answer.items });
    } catch (error) {
      outcome = acquireOutcome({ error });
    }
    if (this.disposed) return;
    if (outcome === 'busy') {
      this.fetchPausedUntil = this.now + fetchPauseMs;
      return;
    }
    const answer = outcome;
    this.put(rows.flatMap(row => {
      const current = this.rows.get(row.trackId);
      // Removed meanwhile, or the server announced it first.
      if (current?.state !== 'fetching') return [];
      // Each song is then asked for on its own, which answers for that song.
      if (album && answer !== 'ready' && answer !== 'requested') return [{ ...current, attempts: current.attempts + 1 }];
      return [afterAcquire(current, answer, this.now)];
    }));
  }

  private setState(trackId: string, state: DownloadRow['state']): void {
    const row = this.rows.get(trackId);
    if (row && row.state !== state) this.put([{ ...row, state, retryAt: null }]);
  }

  private async download(row: DownloadRow): Promise<void> {
    const { files, source } = this.ports;
    const job: Job = { transfer: null, descriptor: null, name: null, total: -1, paused: false, cancelled: false };
    this.jobs.set(row.trackId, job);
    this.setState(row.trackId, 'downloading');
    try {
      const descriptor = await source.describe(row.trackId, row.albumId, row.quality);
      if (job.cancelled) return;
      job.descriptor = descriptor;
      job.name = files.newName(extensionFor(descriptor));
      const moved = this.fromCache(row.trackId, descriptor, job.name);
      if (moved !== null) {
        job.total = moved;
        return await this.finish(row.trackId, job, moved);
      }
      job.transfer = files.transfer(source.url(descriptor), job.name, (written, total) => {
        if (job.cancelled) return;
        job.total = total;
        const size = total > 0 ? total : descriptor.bytes ?? 0;
        this.setProgress(row.trackId, size > 0 ? Math.min(1, written / size) : 0);
      });
      // Wi-Fi went while the server was asked: wait for it before starting.
      if (this.wait() === 'wifi') return await this.finish(row.trackId, job, null);
      await this.finish(row.trackId, job, await job.transfer.run());
    } catch (error) {
      this.failed(row.trackId, job, error);
    }
  }

  /** Moves the streaming cache's whole copy of this very stream into the folder as `name`: its size, or null when there is none. */
  private fromCache(trackId: string, descriptor: PlaybackDescriptor, name: string): number | null {
    const copy = this.cached?.take(trackId, descriptor);
    if (!copy) return null;
    try {
      return this.ports.files.adopt(copy.uri, name);
    } catch {
      // Left in the cache's folder without a row, which its next launch sweeps away.
      return null;
    }
  }

  private async resume(trackId: string, job: Job): Promise<void> {
    job.paused = false;
    this.setState(trackId, 'downloading');
    try {
      await this.finish(trackId, job, await job.transfer!.run());
    } catch (error) {
      this.failed(trackId, job, error);
    }
  }

  private async finish(trackId: string, job: Job, written: number | null): Promise<void> {
    if (written === null) {
      if (job.cancelled) return this.discardPartial(job);
      job.paused = true;
      this.setState(trackId, 'queued');
      this.pump();
      return;
    }
    try {
      await this.commitDownload(trackId, job, written);
    } finally {
      // iOS waits for acknowledgment even if the completed transfer failed validation.
      job.transfer?.finish();
    }
  }

  private async commitDownload(trackId: string, job: Job, written: number): Promise<void> {
    if (job.cancelled) return this.discardPartial(job);
    const descriptor = job.descriptor!;
    if (!sizeMatches(written, [job.total, descriptor.transcoded ? null : descriptor.bytes])) throw new Error('The download was incomplete.');
    if (this.ports.files.verifyAudio) await this.ports.files.verifyAudio(job.name!);
    const row = this.rows.get(trackId);
    if (!row || job.cancelled) return this.discardPartial(job);
    const art = row.track.album?.artwork ? await this.fetchArt(row.track.album.artwork) : null;
    const current = this.rows.get(trackId);
    if (job.cancelled || !current) return this.discardPartial(job);
    const { url: _url, expiresAt: _expiresAt, ...kept } = descriptor;
    this.jobs.delete(trackId);
    this.progress.delete(trackId);
    this.put([{
      ...current, state: 'done', file: job.name, art: art ?? current.art, bytes: written, descriptor: kept, attempts: 0,
      retryAt: null, error: null, gone: false, doneAt: this.now, checkedAt: this.now,
    }]);
    if (current.file && current.file !== job.name) this.ports.files.remove(current.file);
    this.filesChanged();
    this.pump();
    if (current.lyrics === undefined) void this.fetchLyrics(trackId);
  }

  /**
   * Asks for a downloaded track's lyrics and keeps them with it. A failure, or lyrics the server
   * is still looking up, leaves them unasked, for the next sync; a track the server says has none
   * is not asked about. One whose lyrics were never looked up (`hasLyrics: null`) is: kept as none
   * from its summary alone, it would say "No lyrics" before the server ever looked.
   */
  private async fetchLyrics(trackId: string): Promise<void> {
    const row = this.rows.get(trackId);
    if (!row?.file || this.disposed) return;
    if (row.track.hasLyrics === false) {
      if (row.lyrics !== null) this.put([{ ...row, lyrics: null }]);
      return;
    }
    let lyrics: Lyrics | null;
    try {
      lyrics = await this.ports.source.lyrics(trackId);
    } catch {
      return;
    }
    if (lyrics?.pending) return;
    const current = this.rows.get(trackId);
    if (!current?.file || this.disposed) return;
    this.put([{ ...current, lyrics }]);
  }

  /** Lyrics for downloads made before lyrics were kept, or whose request failed: a few at a time. */
  private async fetchMissingLyrics(): Promise<void> {
    const due = [...this.rows.values()].filter(row => row.file && row.lyrics === undefined).map(row => row.trackId);
    for (let start = 0; start < due.length; start += checkConcurrency) {
      if (!this.online || this.disposed) return;
      await Promise.all(due.slice(start, start + checkConcurrency).map(trackId => this.fetchLyrics(trackId)));
    }
  }

  private failed(trackId: string, job: Job, error: unknown): void {
    const row = this.rows.get(trackId);
    // A native writer can finish after cancellation. Only the uncommitted attempt's file can go.
    if (row?.file !== job.name) this.discardPartial(job);
    if (job.cancelled) return;
    this.jobs.delete(trackId);
    this.progress.delete(trackId);
    if (row) {
      const missing = error instanceof ApiError && error.status === 404;
      const message = missing ? 'This song is no longer on the server.' : error instanceof Error ? redactMediaUrls(error.message) : 'The download failed.';
      this.put([{ ...afterFailure(row, message, this.now, missing), gone: missing || row.gone }]);
    }
    this.pump();
  }

  private cancelJob(job: Job): void {
    job.cancelled = true;
    job.transfer?.cancel();
    // Nothing else will settle for an already paused transfer.
    this.discardPartial(job);
  }

  /** Android writes straight to the destination, even if the transfer later rejects. */
  private discardPartial(job: Job): void {
    if (!job.name) return;
    try {
      this.ports.files.remove(job.name);
    } catch {
      // The launch sweep retries orphan cleanup. Keep the queue moving meanwhile.
    }
  }

  private setProgress(trackId: string, value: number): void {
    this.progress.set(trackId, value);
    this.dirtyProgress.add(trackId);
    this.progressTimer ??= setTimeout(() => {
      this.progressTimer = undefined;
      this.changed(true);
    }, progressIntervalMs);
  }

  private fetchArt(artwork: Artwork): Promise<string | null> {
    const name = artName(artwork.id);
    if (this.art.has(name)) return Promise.resolve(name);
    const url = this.ports.source.artworkUrl(artwork);
    if (!url) return Promise.resolve(null);
    let fetch = this.artFetches.get(name);
    if (!fetch) {
      fetch = this.ports.files.fetch(url, name).then(() => {
        this.addArt(name);
        return name;
      }, () => null).finally(() => this.artFetches.delete(name));
      this.artFetches.set(name, fetch);
    }
    return fetch;
  }

  private async fetchCollectionArt(row: CollectionRow): Promise<void> {
    const names = (await Promise.all(row.artworks.map(artwork => this.fetchArt(artwork)))).filter((name): name is string => name !== null);
    const current = this.collections.get(row.id);
    if (current && !this.disposed && names.join() !== current.art.join()) this.putCollection({ ...current, art: names });
  }

  private async syncCollection(collection: CollectionRow, settle = true): Promise<void> {
    const { kind, id } = collection;
    if (kind === 'songs' || this.disposed || !this.online || !this.collections.has(id)) return;
    const latest = () => this.disposed ? undefined : this.collections.get(id);
    const at = this.blockRevision;
    let content: CollectionContent;
    try {
      content = await this.ports.source.collection(kind, id.slice(id.indexOf(':') + 1));
    } catch (error) {
      const current = latest();
      if (current && error instanceof ApiError && error.status === 404) this.putCollection({ ...current, gone: true });
      return;
    }
    const { album, playlist, tracks } = content;
    const current = latest();
    if (!current) return;
    const meta: Partial<CollectionRow> = album
      ? { title: album.title, subtitle: album.artistCredit, artworks: album.artwork ? [album.artwork] : [], album: albumSnapshot(album) }
      : playlist ? { title: playlist.name, artworks: playlist.artworks, playlist: playlistSnapshot(playlist) } : {};
    this.applyCollection({ ...current, ...meta }, at === this.blockRevision ? tracks : tracks.map(track => this.keepBlock(track, at)), settle);
  }

  /** Flags songs downloaded on their own that the server no longer has. */
  private async checkSongs(): Promise<void> {
    const ids = this.collections.get(songsId)?.trackIds ?? [];
    for (let start = 0; start < ids.length; start += summaryBatch) {
      if (this.disposed) return;
      const batch = ids.slice(start, start + summaryBatch).flatMap(id => {
        const row = this.rows.get(id);
        return row ? [{ id, albumId: row.albumId }] : [];
      });
      const at = this.blockRevision;
      let found: TrackSummary[];
      try {
        found = await this.ports.source.summaries(batch);
      } catch {
        return;
      }
      if (this.disposed) return;
      const byId = new Map(found.map(track => [track.id, this.keepBlock(track, at)]));
      this.put(batch.flatMap(({ id }) => {
        const row = this.rows.get(id);
        const track = byId.get(id);
        if (!row) return [];
        if (track) {
          const next = withTrack(row, track, this.ports.options.canFetch);
          return next === row ? [] : [next];
        }
        return row.gone ? [] : [{ ...row, gone: true }];
      }));
    }
  }

  private hasUrgentChecks(): boolean {
    const codecs = this.ports.codecs?.();
    for (const row of this.rows.values()) {
      if (row.file && row.state === 'done' && !row.gone && (row.checkedAt === 0 || isCodecStale(row.descriptor, codecs))) return true;
    }
    return false;
  }

  private checkDueFiles(): Promise<void> {
    if (this.checkingFiles) {
      this.recheckPending = true;
      return this.checkingFiles;
    }
    this.checkingFiles = (async () => {
      do {
        this.recheckPending = false;
        await this.checkFiles();
      } while (this.recheckPending && this.online && !this.disposed);
    })().finally(() => {
      this.checkingFiles = null;
      this.pump();
    });
    return this.checkingFiles;
  }

  /** Asks the server, at most daily per file (or immediately when stale), which file it would serve now; a different one is downloaded again. */
  private async checkFiles(): Promise<void> {
    const codecs = this.ports.codecs?.();
    const due = [...this.rows.values()].filter(row => row.file && row.state === 'done' && !row.gone
      && (row.checkedAt === null || row.checkedAt === 0 || this.now - row.checkedAt >= checkIntervalMs || isCodecStale(row.descriptor, codecs)));
    // Buffer metadata-only checkedAt/descriptor refreshes so 3,000 unchanged checks persist in
    // one batched SQLite transaction without bumping stateVersion or recomputing collection marks.
    const pendingMeta = new Map<string, DownloadRow>();
    const flushMeta = () => {
      if (!pendingMeta.size) return;
      if (this.disposed) {
        pendingMeta.clear();
        return;
      }
      const toWrite: DownloadRow[] = [];
      for (const [id, expected] of pendingMeta) {
        // Only write rows that were not deleted or overwritten by a newer full put() meanwhile.
        if (this.rows.get(id) === expected) toWrite.push(expected);
      }
      pendingMeta.clear();
      if (toWrite.length) this.ports.index.putDownloads(toWrite);
    };
    const check = async (row: DownloadRow) => {
      let descriptor: PlaybackDescriptor;
      try {
        descriptor = await this.ports.source.describe(row.trackId, row.albumId, row.quality);
      } catch (error) {
        if (this.disposed) return;
        const current = this.rows.get(row.trackId);
        if (current && error instanceof ApiError && error.status === 404) this.put([{ ...current, gone: true, checkedAt: this.now }]);
        return;
      }
      if (this.disposed) return;
      const current = this.rows.get(row.trackId);
      if (!current || current.state !== 'done') return;
      const replaced = descriptor.fileId !== current.descriptor?.fileId || descriptor.profile !== current.descriptor?.profile;
      const { url: _url, expiresAt: _expiresAt, ...kept } = descriptor;
      if (replaced) {
        pendingMeta.delete(current.trackId);
        this.put([{ ...current, state: 'queued', attempts: 0, retryAt: null, checkedAt: this.now }]);
        return;
      }
      const next: DownloadRow = { ...current, descriptor: kept, checkedAt: this.now };
      this.rows.set(current.trackId, next);
      pendingMeta.set(current.trackId, next);
      if (pendingMeta.size >= metaCheckFlushBatch) flushMeta();
    };
    try {
      for (let start = 0; start < due.length; start += checkConcurrency) {
        if (!this.online || this.disposed) return;
        await Promise.all(due.slice(start, start + checkConcurrency).map(check));
      }
    } finally {
      flushMeta();
    }
  }
}

function sameCollectionContent(a: CollectionRow, b: CollectionRow): boolean {
  return a.id === b.id && a.kind === b.kind && a.title === b.title && a.subtitle === b.subtitle
    && a.gone === b.gone && a.addedAt === b.addedAt
    && deepEqual(a.trackIds, b.trackIds) && deepEqual(a.art, b.art)
    && deepEqual(a.artworks, b.artworks) && deepEqual(a.album, b.album) && deepEqual(a.playlist, b.playlist);
}

function fileBytes(row: DownloadRow | undefined): number {
  return row?.file ? row.bytes ?? 0 : 0;
}

function artName(artworkId: string): string {
  return `art-${artworkId}${artSuffix}`;
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/** A collection's progress with the songs it is downloading at `progress`, as `collectionDownload` sums it. */
function collectionProgress(download: CollectionDownload, running: readonly string[], progress: ReadonlyMap<string, number>): number {
  let partial = 0;
  for (const trackId of running) partial += progress.get(trackId) ?? 0;
  return download.total ? (download.done + partial) / download.total : 1;
}

function shallowEqual<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every(key => Object.is(a[key], b[key]));
}
