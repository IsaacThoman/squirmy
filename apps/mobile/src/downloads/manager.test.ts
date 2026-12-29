import { ApiError } from '@squirmy/client-core';
import type {
  AcquireQuery, AcquireResponse, AcquisitionJob, AlbumDetail, Lyrics, PlaybackDescriptor, PlaylistDetail, StreamQuality, TrackSummary,
} from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DownloadManager, type CollectionContent, type DownloadFiles, type DownloadIndex, type DownloadSource, type Transfer,
} from './manager';
import {
  albumCollectionId, albumSnapshot, downloadStatus, fetchGapMs, likedId, maxAttempts, playlistCollectionId, playlistSnapshot, type CollectionRow, type DownloadRow, type NetworkKind,
} from './model';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const albumId = id(900);

function track(n: number, availability: TrackSummary['availability'] = 'server'): TrackSummary {
  return {
    id: id(n), mbid: null, title: `Track ${n}`, artistCredit: 'Artist', artists: [], durationMs: 1000,
    album: { id: albumId, title: 'Album', artwork: { id: id(800), color: null, thumbhash: null } },
    disc: 1, position: n, availability, liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
  };
}

/** The index as SQLite would keep it, shared between accounts. */
class MemoryIndex implements DownloadIndex {
  static readonly accounts = new Map<string, { downloads: Map<string, DownloadRow>; collections: Map<string, CollectionRow> }>();
  readonly writes: string[] = [];
  constructor(private readonly account = 'a') {
    if (!MemoryIndex.accounts.has(account)) MemoryIndex.accounts.set(account, { downloads: new Map(), collections: new Map() });
  }
  private get data() {
    return MemoryIndex.accounts.get(this.account)!;
  }
  async load() {
    return { downloads: [...this.data.downloads.values()], collections: [...this.data.collections.values()], referenced: this.referencedFiles() };
  }
  /** What a launch would read. */
  stored() {
    return { downloads: [...this.data.downloads.values()], collections: [...this.data.collections.values()] };
  }
  putDownloads(rows: readonly DownloadRow[]) {
    for (const row of rows) this.data.downloads.set(row.trackId, row);
    this.writes.push('downloads');
  }
  removeDownloads(trackIds: readonly string[]) {
    for (const trackId of trackIds) this.data.downloads.delete(trackId);
    this.writes.push('remove');
  }
  putCollection(row: CollectionRow) {
    this.data.collections.set(row.id, row);
  }
  removeCollection(collection: string) {
    this.data.collections.delete(collection);
  }
  referencedFiles() {
    const names = new Set<string>();
    for (const { downloads, collections } of MemoryIndex.accounts.values()) {
      for (const row of downloads.values()) for (const name of [row.file, row.art]) if (name) names.add(name);
      for (const row of collections.values()) for (const name of row.art) names.add(name);
    }
    return names;
  }
  row(trackId: string) {
    return this.data.downloads.get(trackId);
  }
}

class FakeTransfer implements Transfer {
  runs = 0;
  cancelled = false;
  finished = false;
  private settle: ((bytes: number | null) => void) | null = null;
  private reject: ((error: Error) => void) | null = null;
  constructor(readonly url: string, readonly name: string, private readonly files: FakeFiles, private readonly onProgress: (written: number, total: number) => void) {}
  run() {
    this.runs += 1;
    return new Promise<number | null>((resolve, reject) => {
      this.settle = resolve;
      this.reject = reject;
    });
  }
  async pause() {
    this.settle?.(null);
  }
  cancel() {
    this.cancelled = true;
    this.reject?.(new Error('cancelled'));
  }
  finish() {
    this.finished = true;
  }
  progress(written: number, total: number) {
    this.onProgress(written, total);
  }
  complete(bytes = 1000, total = bytes) {
    this.onProgress(bytes, total);
    this.files.disk.set(this.name, bytes);
    this.settle?.(bytes);
  }
  fail(message = 'network down') {
    this.reject?.(new Error(message));
  }
}

class FakeFiles implements DownloadFiles {
  verifyAudio?: (name: string) => Promise<void>;
  readonly disk = new Map<string, number>();
  readonly transfers: FakeTransfer[] = [];
  readonly removed: string[] = [];
  private serial = 0;
  transfer(url: string, name: string, onProgress: (written: number, total: number) => void) {
    const transfer = new FakeTransfer(url, name, this, onProgress);
    this.transfers.push(transfer);
    return transfer;
  }
  async fetch(_url: string, name: string) {
    this.disk.set(name, 10);
  }
  remove(name: string) {
    this.removed.push(name);
    this.disk.delete(name);
  }
  async list() {
    return new Map(this.disk);
  }
  uri(name: string) {
    return `file:///downloads/${name}`;
  }
  newName(extension: string) {
    return `file-${(this.serial += 1)}.${extension}`;
  }
  /** Files moved in from elsewhere, such as the streaming cache's folder, by where they came from. */
  readonly adopted = new Map<string, string>();
  sizes = new Map<string, number>();
  adopt(uri: string, name: string) {
    const bytes = this.sizes.get(uri);
    if (bytes === undefined) throw new Error(`No file at ${uri}`);
    this.adopted.set(uri, name);
    this.disk.set(name, bytes);
    return bytes;
  }
  /** Transfers still running. */
  active() {
    return this.transfers.filter(transfer => !transfer.cancelled && !this.disk.has(transfer.name));
  }
}

class FakeNetwork {
  value: NetworkKind = 'wifi';
  private readonly listeners = new Set<() => void>();
  kind = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  set(value: NetworkKind) {
    this.value = value;
    for (const listener of this.listeners) listener();
  }
}

function descriptorFor(trackId: string, fileId = id(700), bytes: number | null = 1000): PlaybackDescriptor {
  return {
    trackId, albumId, fileId, url: `/api/v1/stream/${fileId}?sig=x&download=1`, expiresAt: '2030-01-01T00:00:00.000Z',
    profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100,
    bitDepth: 16, durationMs: 1000, bytes, normalization: { trackGainDb: -4, albumGainDb: -5, trackPeak: 0.9, albumPeak: 0.95 },
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes, versionId: null }, transcodeReason: null, timing: null,
  };
}

class FakeSource implements DownloadSource {
  fileIds = new Map<string, string>();
  missing = new Set<string>();
  collections = new Map<string, CollectionContent>();
  readonly describes: { trackId: string; quality: StreamQuality }[] = [];
  describe = vi.fn(async (trackId: string, _album: string | null, quality: StreamQuality) => {
    this.describes.push({ trackId, quality });
    if (this.missing.has(trackId)) throw new ApiError(404, 'not_available', 'No file');
    return descriptorFor(trackId, this.fileIds.get(trackId) ?? trackId);
  });
  url = (descriptor: PlaybackDescriptor) => `https://music.test${descriptor.url}`;
  artworkUrl = (artwork: { id: string }) => `https://music.test/api/v1/art/${artwork.id}/600`;
  collection = vi.fn(async (_kind: string, collectionId: string) => {
    const content = this.collections.get(collectionId);
    if (!content) throw new ApiError(404, 'not_found', 'Gone');
    return content;
  });
  /** What the server says of each track now; `server` when not set. */
  availability = new Map<string, TrackSummary['availability']>();
  summaries = vi.fn(async (tracks: readonly { id: string }[]) => tracks.filter(item => !this.missing.has(item.id))
    .map(item => track(Number(item.id.slice(-12)), this.availability.get(item.id) ?? 'server')));
  /** The answer to an acquire request: the statuses of the jobs working on it, or an error. */
  acquireAnswer: (kind: 'track' | 'album', target: string) => AcquisitionJob['status'][] | Error = () => ['queued'];
  readonly acquires: { kind: 'track' | 'album'; id: string; query: AcquireQuery }[] = [];
  /** Each track's lyrics; a track not listed has none (a 404), an error fails the request. */
  lyricsOf = new Map<string, Lyrics | Error>();
  lyrics = vi.fn(async (trackId: string) => {
    const lyrics = this.lyricsOf.get(trackId);
    if (lyrics instanceof Error) throw lyrics;
    return lyrics ?? null;
  });
  acquireTrack = vi.fn(async (trackId: string, query: AcquireQuery) => this.acquire('track', trackId, query));
  acquireAlbum = vi.fn(async (target: string, query: AcquireQuery) => this.acquire('album', target, query));
  private acquire(kind: 'track' | 'album', target: string, query: AcquireQuery): AcquireResponse {
    this.acquires.push({ kind, id: target, query });
    const answer = this.acquireAnswer(kind, target);
    if (answer instanceof Error) throw answer;
    return { items: answer.map(status => job(status, kind === 'track' ? target : null)) };
  }
}

function job(status: AcquisitionJob['status'], trackId: string | null): AcquisitionJob {
  return {
    id: id(990), providerId: id(991), providerName: 'Mock', requestedBy: 'me', trackId, albumId, title: 'Track', status, error: null,
    importId: null, origin: 'download', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', completedAt: null,
  };
}

async function setup({ account = 'a', online = true, canFetch = false, codecs }: {
  account?: string; online?: boolean; canFetch?: boolean; codecs?: () => ReadonlySet<string>;
} = {}) {
  const index = new MemoryIndex(account);
  const files = new FakeFiles();
  const network = new FakeNetwork();
  const source = new FakeSource();
  const options = { quality: 'original' as StreamQuality, wifiOnly: true, capBytes: null as number | null, canFetch };
  const create = (canDownload = true) => new DownloadManager({ index, files, network, source, canDownload, options: { ...options }, codecs });
  const manager = create();
  await manager.start();
  manager.setOnline(online);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  type Availability = (n: number) => TrackSummary['availability'];
  const album = (count: number, availability: Availability = () => 'server'): AlbumDetail => ({
    id: albumId, mbid: null, title: 'Album', artistCredit: 'Artist', artists: [], year: 2020, type: 'album',
    artwork: { id: id(800), color: '#112233', thumbhash: null }, availability: 'full', trackCount: count, ownedTrackCount: count,
    releaseDate: null, genres: [], description: null, label: null, durationMs: count * 1000,
    discs: [{ disc: 1, title: null, tracks: Array.from({ length: count }, (_, n) => track(n + 1, availability(n + 1))) }], liked: false, wanted: false,
    library: null, versions: [], moreBy: null, ownedVersions: [], versionId: null,
  });
  const addAlbum = (count: number, availability?: Availability) => {
    const detail = album(count, availability);
    manager.addCollection({ id: albumCollectionId(albumId), kind: 'album', title: 'Album', subtitle: 'Artist', artworks: [detail.artwork!] },
      detail.discs[0]!.tracks);
    return detail;
  };
  return { index, files, network, source, manager, create, settle, addAlbum, album };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  MemoryIndex.accounts.clear();
});
afterEach(() => vi.useRealTimers());


describe('DownloadManager queue', () => {
  it('keeps saved files playable and removable without syncing or adding downloads when permission is revoked', async () => {
    const { manager, create, files, addAlbum, settle, source } = await setup();
    addAlbum(2);
    await settle();
    files.transfers[0]!.complete();
    await settle();
    manager.dispose();
    const count = files.transfers.length;
    source.describe.mockClear();
    source.lyrics.mockClear();

    const restricted = create(false);
    restricted.setOnline(true);
    await restricted.start();
    expect(restricted.playback(id(1))?.url).toContain('file-1.flac');
    expect(restricted.track(id(2))).toMatchObject({ state: 'failed', unavailable: true });
    expect(restricted.collection(albumCollectionId(albumId))).toMatchObject({
      state: 'incomplete', done: 1, total: 2, wait: null, retryable: false,
    });
    restricted.addTrack(track(3));
    restricted.addCollection({ id: likedId, kind: 'liked', title: 'Liked Songs', subtitle: '', artworks: [] }, [track(4)]);
    restricted.retry();
    restricted.recheck();
    await restricted.sync();
    await restricted.syncKinds(['album']);
    await settle();
    expect(restricted.track(id(3))).toBeUndefined();
    expect(restricted.collection(likedId)).toBeUndefined();
    expect(source.collection).not.toHaveBeenCalled();
    expect(source.describe).not.toHaveBeenCalled();
    expect(source.lyrics).not.toHaveBeenCalled();
    expect(files.transfers).toHaveLength(count);
    restricted.removeCollection(albumCollectionId(albumId));
    expect(restricted.playback(id(1))).toBeNull();
    expect(files.disk.has('file-1.flac')).toBe(false);
    restricted.dispose();
  });

  it('reads the index off the launch path, and keeps what is asked for meanwhile until it has', async () => {
    const first = await setup();
    first.addAlbum(2);
    await first.settle();
    for (const transfer of [...first.files.transfers]) transfer.complete();
    await first.settle();
    first.manager.dispose();
    expect(first.index.row(id(1))).toMatchObject({ state: 'done', file: 'file-1.flac' });

    let read: () => void = () => undefined;
    const load = first.index.load.bind(first.index);
    first.index.load = () => new Promise(resolve => { read = () => void load().then(resolve); });
    const transfers = first.files.transfers.length;
    const manager = first.create();
    const started = manager.start();
    manager.setOnline(true);
    const syncing = manager.sync();
    // A track of the downloaded album, downloaded on its own as well: it must not start over.
    manager.addTrack(track(1));
    await first.settle();
    expect(manager.playback(id(1))).toBeNull();
    expect(manager.isDownloaded(id(1))).toBe(false);
    expect(first.files.transfers.length).toBe(transfers);

    read();
    await started;
    await syncing;
    await first.settle();
    expect(manager.playback(id(1))?.url).toBe('file:///downloads/file-1.flac');
    expect(first.index.row(id(1))).toMatchObject({ state: 'done', file: 'file-1.flac' });
    expect(manager.collectionRow('songs')?.trackIds).toEqual([id(1)]);
    expect(first.files.transfers.length).toBe(transfers);
    manager.dispose();
  });

  it('moves a collection’s progress on with its bytes, keeping its counts and the summary', async () => {
    const { manager, files, settle, addAlbum } = await setup();
    addAlbum(5);
    await settle();
    const key = albumCollectionId(albumId);
    const before = manager.collection(key)!;
    const summary = manager.summary();
    const version = manager.getVersion();
    files.transfers[0]!.progress(500, 1000);
    files.transfers[1]!.progress(250, 1000);
    await vi.advanceTimersByTimeAsync(300);
    expect(manager.getVersion()).toBeGreaterThan(version);
    expect(manager.summary()).toBe(summary);
    const moved = manager.collection(key)!;
    expect(moved).toEqual({ ...before, progress: 0.75 / 5 });
    expect(manager.collection(key)).toBe(moved);

    files.transfers[0]!.complete();
    await settle();
    expect(manager.summary()).not.toBe(summary);
    expect(manager.collection(key)).toMatchObject({ done: 1, total: 5, progress: 1.25 / 5 });
  });

  it('downloads an album three at a time, verifying sizes, with its cover', async () => {
    const { manager, files, index, source, settle, addAlbum } = await setup();
    addAlbum(5);
    expect(manager.collection(albumCollectionId(albumId))).toMatchObject({ state: 'downloading', done: 0, total: 5, progress: 0 });
    await settle();
    expect(files.active()).toHaveLength(3);
    expect(source.describes.every(call => call.quality === 'original')).toBe(true);
    expect(files.transfers[0]!.url).toContain('download=1');
    expect(manager.track(id(1))).toEqual({ state: 'downloading', progress: 0 });

    files.transfers[0]!.progress(500, 1000);
    await vi.advanceTimersByTimeAsync(300);
    expect(manager.track(id(1))).toEqual({ state: 'downloading', progress: 0.5 });

    for (const transfer of [...files.transfers]) transfer.complete();
    await settle();
    expect(files.active()).toHaveLength(2);
    for (const transfer of files.active()) transfer.complete();
    await settle();

    expect(manager.collection(albumCollectionId(albumId))).toMatchObject({ state: 'done', done: 5, total: 5, bytes: 5000, progress: 1 });
    expect(index.row(id(1))).toMatchObject({ state: 'done', file: 'file-1.flac', bytes: 1000, art: `art-${id(800)}.webp` });
    expect(index.row(id(1))!.descriptor).not.toHaveProperty('url');
    expect(files.transfers.every(transfer => transfer.finished)).toBe(true);
    expect(manager.summary()).toMatchObject({ usedBytes: 5000, count: 5, pending: 0 });
  });

  it('downloads a recording once, whatever lists it', async () => {
    const { manager, files, settle, addAlbum } = await setup();
    addAlbum(2);
    manager.addCollection({ id: playlistCollectionId(id(500)), kind: 'playlist', title: 'Mix', subtitle: '', artworks: [] }, [track(2), track(9)]);
    manager.addTrack(track(9));
    await settle();
    expect(files.transfers.map(transfer => transfer.name)).toHaveLength(3);
    expect(new Set(files.transfers.map(transfer => transfer.url)).size).toBe(3);
  });

  it('for someone who may not have music fetched, downloads what the server has and counts the rest as not available', async () => {
    const { manager, files, source, settle } = await setup();
    const mix = playlistCollectionId(id(500));
    manager.addCollection({ id: mix, kind: 'playlist', title: 'Mix', subtitle: '', artworks: [] },
      [track(1), track(2, 'none'), track(3, 'on_demand')]);
    await settle();
    expect(files.transfers).toHaveLength(1);
    expect(source.acquires).toEqual([]);
    expect(downloadStatus(manager.collection(mix)!).text).toBe('Downloading 1 of 3 · 2 not available');
    files.transfers[0]!.complete();
    await settle();
    expect(manager.collection(mix)).toMatchObject({ state: 'incomplete', done: 1, total: 3, unavailable: 2, retryable: false });
    expect(downloadStatus(manager.collection(mix)!)).toMatchObject({ text: '1 of 3 downloaded · 2 not available', retry: false });
  });

  it('retries a failed download with growing waits, then gives up until asked again', async () => {
    const { manager, files, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    files.transfers[0]!.fail();
    await settle();
    expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    await vi.advanceTimersByTimeAsync(14_000);
    expect(files.transfers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(files.transfers).toHaveLength(2);
    files.transfers[1]!.fail();
    await settle();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(files.transfers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(files.transfers).toHaveLength(3);

    for (let attempt = 3; attempt <= maxAttempts; attempt += 1) {
      files.transfers.at(-1)!.fail('server error');
      await vi.advanceTimersByTimeAsync(20 * 60_000);
    }
    expect(manager.track(id(1))).toEqual({ state: 'failed', error: 'server error' });
    expect(files.transfers).toHaveLength(maxAttempts);
    expect(manager.collection('songs')).toMatchObject({ state: 'failed' });

    manager.retry();
    await settle();
    files.transfers.at(-1)!.complete();
    await settle();
    expect(manager.track(id(1))).toMatchObject({ state: 'done' });
  });

  it('fails at once, flagged, when the server has no file of the track', async () => {
    const { manager, source, files, index, settle } = await setup();
    source.missing.add(id(1));
    manager.addTrack(track(1));
    await settle();
    expect(files.transfers).toHaveLength(0);
    expect(manager.track(id(1))).toEqual({ state: 'failed', error: 'This song is no longer on the server.' });
    expect(index.row(id(1))).toMatchObject({ gone: true });
  });

  it('removes a failed replacement without losing the playable download', async () => {
    const { manager, files, source, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    const saved = files.transfers[0]!;
    saved.complete();
    await settle();
    source.fileIds.set(id(1), id(701));
    manager.confirm(id(1), descriptorFor(id(1), id(701)));
    await settle();
    const replacement = files.transfers[1]!;
    files.disk.set(replacement.name, 400);
    replacement.fail();
    await settle();
    expect(files.disk.has(replacement.name)).toBe(false);
    expect(files.disk.get(saved.name)).toBe(1000);
    expect(manager.playback(id(1))?.url).toBe(files.uri(saved.name));
    expect(manager.summary().usedBytes).toBe(1000);
  });

  it.each(['remove', 'dispose', 'failed resume'])('keeps a Wi-Fi pause resumable and clears abandoned bytes on %s', async action => {
    const { manager, files, network, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    const transfer = files.transfers[0]!;
    files.disk.set(transfer.name, 400);
    network.set('cellular');
    await settle();
    expect(files.disk.get(transfer.name)).toBe(400);
    if (action === 'remove') manager.removeTrack(id(1));
    else if (action === 'dispose') manager.dispose();
    else {
      network.set('wifi');
      await settle();
      expect(transfer.runs).toBe(2);
      expect(files.disk.get(transfer.name)).toBe(400);
      transfer.fail();
      await settle();
      expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    }
    expect(files.disk.has(transfer.name)).toBe(false);
  });

  it('cleans up on cancel and ignores late native progress when the same song is added again', async () => {
    const { manager, files, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    const old = files.transfers[0]!;
    files.disk.set(old.name, 400);
    // The native writer has not acknowledged cancellation yet.
    old.cancel = () => { old.cancelled = true; };
    manager.removeTrack(id(1));
    expect(files.disk.has(old.name)).toBe(false);
    manager.addTrack(track(1));
    await settle();
    const next = files.transfers[1]!;
    files.disk.set(next.name, 200);
    next.progress(200, 1000);
    files.disk.set(old.name, 500);
    old.progress(500, 1000);
    old.fail();
    await settle();
    expect(files.disk.has(old.name)).toBe(false);
    expect(files.disk.get(next.name)).toBe(200);
    expect(manager.track(id(1))).toEqual({ state: 'downloading', progress: 0.2 });
  });

  it('still schedules a retry if the partial file cannot be removed', async () => {
    const { manager, files, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    const transfer = files.transfers[0]!;
    files.disk.set(transfer.name, 400);
    vi.spyOn(files, 'remove').mockImplementationOnce(() => { throw new Error('File busy'); });
    transfer.fail();
    await settle();
    expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(files.transfers).toHaveLength(2);
  });

  it('discards a transfer that is shorter than announced', async () => {
    const { manager, files, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    files.transfers[0]!.complete(600, 1000);
    await settle();
    expect(files.disk.has(files.transfers[0]!.name)).toBe(false);
    expect(files.transfers[0]!.finished).toBe(true);
    expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
  });

  it('discards an error document even with a successful transfer and matching byte counts', async () => {
    const { manager, files, settle } = await setup();
    files.verifyAudio = vi.fn().mockRejectedValue(new Error('The server did not send audio.'));
    manager.addTrack(track(1));
    await settle();
    const transfer = files.transfers[0]!;
    transfer.complete();
    await settle();
    expect(files.verifyAudio).toHaveBeenCalledWith(transfer.name);
    expect(transfer.finished).toBe(true);
    expect(files.disk.has(transfer.name)).toBe(false);
    expect(manager.isDownloaded(id(1))).toBe(false);
    expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
  });

  it('keeps credential-bearing URLs out of failed download records', async () => {
    const { manager, files, index, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    files.transfers[0]!.fail('Cannot open https://music.test/rest/download.view?apiKey=secret');
    await settle();
    expect(index.row(id(1))?.error).toBe('Cannot open [media URL]');
  });

  it('waits for Wi-Fi on cellular, pausing what runs, and resumes it', async () => {
    const { manager, files, network, settle, addAlbum } = await setup();
    addAlbum(4);
    await settle();
    files.transfers[0]!.progress(400, 1000);
    network.set('cellular');
    await settle();
    expect(manager.summary()).toMatchObject({ wait: 'wifi', pending: 4 });
    expect(manager.collection(albumCollectionId(albumId))).toMatchObject({ state: 'queued', wait: 'wifi' });
    expect(files.transfers).toHaveLength(3);

    network.set('wifi');
    await settle();
    expect(files.transfers).toHaveLength(3);
    expect(files.transfers.map(transfer => transfer.runs)).toEqual([2, 2, 2]);
    manager.setOptions({ wifiOnly: false });
    network.set('cellular');
    await settle();
    expect(manager.summary().wait).toBeNull();
  });

  it('starts nothing while the server cannot be reached, or past the storage limit', async () => {
    const offline = await setup({ online: false });
    offline.manager.addTrack(track(1));
    await offline.settle();
    expect(offline.files.transfers).toHaveLength(0);
    expect(offline.manager.track(id(1))).toEqual({ state: 'queued', wait: 'offline' });

    MemoryIndex.accounts.clear();
    const capped = await setup();
    capped.manager.setOptions({ capBytes: 1500 });
    capped.addAlbum(3);
    await capped.settle();
    for (const transfer of [...capped.files.transfers]) transfer.complete();
    await capped.settle();
    capped.manager.addTrack(track(4));
    await capped.settle();
    expect(capped.files.transfers).toHaveLength(3);
    expect(capped.manager.track(id(4))).toEqual({ state: 'queued', wait: 'storage' });
    capped.manager.removeCollection(albumCollectionId(albumId));
    expect(capped.manager.summary().usedBytes).toBe(0);
    await capped.settle();
    expect(capped.manager.track(id(4))?.state).toBe('downloading');
    expect(capped.files.transfers).toHaveLength(4);
  });

  it('fills slots freed by cancelling an album or a single song', async () => {
    const { manager, files, addAlbum, settle } = await setup();
    addAlbum(3);
    for (const n of [4, 5, 6, 7]) manager.addTrack(track(n));
    await settle();
    expect(files.active()).toHaveLength(3);
    manager.removeCollection(albumCollectionId(albumId));
    await settle();
    expect(files.active()).toHaveLength(3);
    expect(manager.track(id(4))?.state).toBe('downloading');
    expect(manager.track(id(7))?.state).toBe('queued');
    manager.removeTrack(id(4));
    await settle();
    expect(files.active()).toHaveLength(3);
    expect(manager.track(id(7))?.state).toBe('downloading');
  });

  it('waits for a transfer slot instead of polling an overdue retry', async () => {
    const { manager, files, network, settle, addAlbum } = await setup();
    addAlbum(4);
    await settle();
    files.transfers[0]!.fail();
    await settle();
    expect(files.transfers).toHaveLength(4);
    expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });

    // The fourth song took the slot. No work can start at the retry deadline.
    const reads = vi.spyOn(network, 'kind');
    await vi.advanceTimersByTimeAsync(15_100);
    expect(reads).not.toHaveBeenCalled();
    files.transfers[1]!.complete();
    await settle();
    expect(manager.track(id(1))?.state).toBe('downloading');
    expect(files.transfers).toHaveLength(5);
  });

  it('starts a waiting download when removing a single song frees storage', async () => {
    const { manager, files, settle } = await setup();
    manager.setOptions({ capBytes: 1000 });
    manager.addTrack(track(1));
    await settle();
    files.transfers[0]!.complete();
    await settle();
    manager.addTrack(track(2));
    expect(manager.track(id(2))).toEqual({ state: 'queued', wait: 'storage' });

    manager.removeTrack(id(1));
    await settle();
    expect(manager.track(id(2))?.state).toBe('downloading');
    expect(files.transfers).toHaveLength(2);
  });

  it('counts the other accounts’ downloads toward the device’s storage limit', async () => {
    const { manager, files, settle } = await setup();
    manager.setOptions({ capBytes: 1500, otherBytes: 1500 });
    manager.addTrack(track(1));
    await settle();
    expect(files.transfers).toHaveLength(0);
    expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'storage' });
    // That account's downloads were removed: there is room again.
    manager.setOptions({ otherBytes: 0 });
    await settle();
    expect(files.transfers).toHaveLength(1);
  });

  it('moves the streaming cache’s whole file of the same stream in instead of downloading it again', async () => {
    const { manager, files, index, settle } = await setup();
    const taken: string[] = [];
    files.sizes.set('file:///cache/one.flac', 1000);
    manager.setStreamingCache({
      take: (trackId, stream) => {
        taken.push(`${trackId}:${stream.fileId}:${stream.profile}`);
        return trackId === id(1) ? { uri: 'file:///cache/one.flac', bytes: 1000 } : null;
      },
    });
    manager.addTrack(track(1));
    manager.addTrack(track(2));
    await settle();
    // Asked with exactly the stream the download would fetch.
    expect(taken).toEqual([`${id(1)}:${id(1)}:original`, `${id(2)}:${id(2)}:original`]);
    expect(files.adopted.get('file:///cache/one.flac')).toBe('file-1.flac');
    expect(index.row(id(1))).toMatchObject({ state: 'done', file: 'file-1.flac', bytes: 1000 });
    expect(manager.playback(id(1))?.url).toBe('file:///downloads/file-1.flac');
    // The other is downloaded as ever.
    expect(files.transfers.map(transfer => transfer.name)).toEqual(['file-2.flac']);
  });

  it('downloads after all when the cached file cannot be moved', async () => {
    const { manager, files, settle } = await setup();
    manager.setStreamingCache({ take: () => ({ uri: 'file:///cache/gone.flac', bytes: 1000 }) });
    manager.addTrack(track(1));
    await settle();
    expect(files.transfers).toHaveLength(1);
    files.transfers[0]!.complete();
    await settle();
    expect(manager.isDownloaded(id(1))).toBe(true);
  });

  it.each(['edit', 'echo'])('ignores a sync started before a block %s and accepts a later server update', async event => {
    const { manager, source, index } = await setup();
    manager.addTrack(track(1));
    if (event === 'echo') manager.setBlocked(id(1), true);
    let finish!: (songs: TrackSummary[]) => void;
    source.summaries.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const syncing = manager.sync();
    await vi.waitFor(() => expect(source.summaries).toHaveBeenCalledOnce());
    const writes = index.writes.length;
    manager.setBlocked(id(1), true);
    if (event === 'echo') expect(index.writes).toHaveLength(writes);
    finish([track(1)]);
    await syncing;
    expect(manager.savedTrack(id(1))?.blocked).toBe(true);
    expect(index.row(id(1))?.track.blocked).toBe(true);
    await manager.sync();
    expect(manager.savedTrack(id(1))?.blocked).toBe(false);
    manager.dispose();
  });

  it('keeps a standalone recording’s block over a relaunch, before hydration and on refusal', async () => {
    const { manager, index, files, create, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    files.transfers[0]!.complete();
    await settle();
    const before = index.stored().downloads[0]!;
    manager.setBlocked(id(1), true);
    expect(index.stored().downloads).toEqual([{ ...before, track: { ...before.track, blocked: true } }]);
    const savedWrites = index.writes.length;
    manager.setBlocked(id(1), true);
    manager.setBlocked(id(2), true);
    expect(index.writes).toHaveLength(savedWrites);
    manager.dispose();
    manager.setBlocked(id(1), false);
    const next = create();
    await next.start();
    expect(next.isDownloaded(id(1))).toBe(true);
    expect(next.savedTrack(id(1))?.blocked).toBe(true);
    next.dispose();
    const last = create();
    last.setBlocked(id(1), false);
    await last.start();
    await settle();
    expect(last.savedTrack(id(1))).toEqual(before.track);
    expect(index.stored().downloads[0]?.file).toBe(before.file);
    last.dispose();
  });

  it('plays a download from its file with its normalization', async () => {
    const { manager, files, settle } = await setup();
    manager.addTrack(track(1));
    expect(manager.playback(id(1))).toBeNull();
    await settle();
    files.transfers[0]!.complete();
    await settle();
    expect(manager.playback(id(1))).toMatchObject({
      url: 'file:///downloads/file-1.flac', normalization: { trackGainDb: -4 }, fileId: id(1),
    });
    expect(manager.isDownloaded(id(1))).toBe(true);
    expect(manager.artworkUri(id(800))).toBe(`file:///downloads/art-${id(800)}.webp`);
  });
});

describe('DownloadManager songs the server does not have yet', () => {
  const mix = playlistCollectionId(id(500));
  const addMix = (manager: DownloadManager, tracks: TrackSummary[]) =>
    manager.addCollection({ id: mix, kind: 'playlist', title: 'Mix', subtitle: '', artworks: [] }, tracks);
  const status = (manager: DownloadManager, collection = mix) => downloadStatus(manager.collection(collection)!).text;

  it('asks the server for them as a download, and downloads each once the server has it', async () => {
    const { manager, files, source, settle } = await setup({ canFetch: true });
    addMix(manager, [track(1), track(2), track(3, 'on_demand')]);
    await settle();
    expect(source.acquires).toEqual([{ kind: 'track', id: id(3), query: { albumId, origin: 'download' } }]);
    expect(files.transfers).toHaveLength(2);
    expect(manager.collection(mix)).toMatchObject({ state: 'downloading', done: 0, total: 3 });
    expect(status(manager)).toBe('Downloading 1 of 3');
    expect(manager.track(id(3))).toEqual({ state: 'queued', wait: null });

    for (const transfer of [...files.transfers]) transfer.complete();
    await settle();
    // Two of three are here: still downloading, never "Downloaded".
    expect(manager.collection(mix)).toMatchObject({ state: 'downloading', done: 2, total: 3 });
    expect(status(manager)).toBe('Downloading 3 of 3');

    // The server says it has the song (an `invalidate` of the track).
    expect(manager.awaits(id(3))).toBe(true);
    source.availability.set(id(3), 'server');
    await manager.refreshTracks([id(3)]);
    await settle();
    expect(files.transfers).toHaveLength(3);
    expect(files.transfers[2]!.url).toContain(id(3));
    files.transfers[2]!.complete();
    await settle();
    expect(manager.collection(mix)).toMatchObject({ state: 'done', done: 3, total: 3 });
    expect(status(manager)).toBe('Downloaded · 2.9 KB');
    expect(source.acquires).toHaveLength(1);
  });

  it('asks for a downloaded album’s missing songs in one request', async () => {
    const { manager, files, source, settle, addAlbum } = await setup({ canFetch: true });
    addAlbum(3, n => n === 1 ? 'server' : 'on_demand');
    await settle();
    expect(source.acquires).toEqual([{ kind: 'album', id: albumId, query: { origin: 'download' } }]);
    expect(source.acquireTrack).not.toHaveBeenCalled();
    files.transfers[0]!.complete();
    await settle();
    expect(status(manager, albumCollectionId(albumId))).toBe('Downloading 2 of 3');

    source.availability.set(id(2), 'server');
    source.availability.set(id(3), 'on_demand');
    await manager.refreshTracks([id(2), id(3)]);
    await settle();
    expect(files.transfers).toHaveLength(2);
    expect(manager.awaits(id(3))).toBe(true);
  });

  it('downloads a single song the server does not have yet', async () => {
    const { manager, files, source, settle } = await setup({ canFetch: true });
    manager.addTrack(track(4, 'on_demand'));
    await settle();
    expect(source.acquires).toEqual([{ kind: 'track', id: id(4), query: { albumId, origin: 'download' } }]);
    expect(files.transfers).toHaveLength(0);
    // The job finished before the next look: asking again says so.
    source.acquireAnswer = () => ['completed'];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(source.acquires).toHaveLength(2);
    expect(files.transfers).toHaveLength(1);
  });

  it('reports a song the server could not get, never as downloaded, and asks again on retry', async () => {
    const { manager, files, source, settle } = await setup({ canFetch: true });
    source.acquireAnswer = () => new ApiError(404, 'not_available', 'No provider can supply this track right now');
    addMix(manager, [track(1), track(2), track(3, 'on_demand')]);
    await settle();
    for (const transfer of [...files.transfers]) transfer.complete();
    await settle();
    expect(manager.track(id(3))).toEqual({ state: 'failed', error: 'Not available', unavailable: true });
    expect(manager.collection(mix)).toMatchObject({ state: 'incomplete', done: 2, total: 3, unavailable: 1, retryable: true });
    expect(downloadStatus(manager.collection(mix)!)).toMatchObject({ text: '2 of 3 downloaded · 1 not available', retry: true });
    expect(manager.summary()).toMatchObject({ count: 2, pending: 0, unavailable: 1 });

    source.acquireAnswer = () => ['queued'];
    manager.retry();
    await vi.advanceTimersByTimeAsync(fetchGapMs);
    expect(source.acquires).toHaveLength(2);
    expect(status(manager)).toBe('Downloading 3 of 3');
  });

  it('gives up on a song when the server says no one can have it', async () => {
    const { manager, files, source, settle } = await setup({ canFetch: true });
    addMix(manager, [track(1), track(2, 'on_demand')]);
    await settle();
    files.transfers[0]!.complete();
    await settle();
    // A missed fetch grays the song out, and the server invalidates it.
    source.availability.set(id(2), 'none');
    await manager.refreshTracks([id(2)]);
    expect(manager.collection(mix)).toMatchObject({ state: 'incomplete', done: 1, unavailable: 1 });
    expect(status(manager)).toBe('1 of 2 downloaded · 1 not available');
  });

  it('counts a request refused outright as not available', async () => {
    const { manager, source, settle } = await setup({ canFetch: true });
    source.acquireAnswer = () => ['failed'];
    manager.addTrack(track(1, 'on_demand'));
    await settle();
    expect(manager.track(id(1))).toMatchObject({ state: 'failed', unavailable: true });
  });

  it('asks again later while no word comes, and gives up after a while', async () => {
    const { manager, source, settle } = await setup({ canFetch: true });
    manager.addTrack(track(1, 'on_demand'));
    await settle();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(source.acquires).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(source.acquires).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3 * 3600_000);
    expect(source.acquires).toHaveLength(8);
    expect(manager.track(id(1))).toMatchObject({ state: 'failed', unavailable: true });
  });

  it('paces its requests, and waits when the server says too many are running', async () => {
    const { manager, source, settle } = await setup({ canFetch: true });
    source.acquireAnswer = (_kind, target) => target === id(2) ? new ApiError(429, 'acquire_limit_reached', 'Too many') : ['queued'];
    addMix(manager, [1, 2, 3].map(n => track(n, 'on_demand')));
    await settle();
    expect(source.acquires.map(call => call.id)).toEqual([id(1)]);
    await vi.advanceTimersByTimeAsync(fetchGapMs);
    expect(source.acquires.map(call => call.id)).toEqual([id(1), id(2)]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(source.acquires).toHaveLength(2);
    source.acquireAnswer = () => ['queued'];
    await vi.advanceTimersByTimeAsync(20_000);
    expect(source.acquires.map(call => call.id)).toEqual([id(1), id(2), id(2)]);
    await vi.advanceTimersByTimeAsync(fetchGapMs);
    expect(source.acquires.map(call => call.id)).toEqual([id(1), id(2), id(2), id(3)]);
  });

  it('asks the server even on cellular with Wi-Fi only, and holds only the download', async () => {
    const { manager, network, source, files, settle } = await setup({ canFetch: true });
    network.set('cellular');
    addMix(manager, [track(1, 'on_demand')]);
    await settle();
    expect(source.acquires).toHaveLength(1);
    source.availability.set(id(1), 'server');
    await manager.refreshTracks([id(1)]);
    await settle();
    expect(files.transfers).toHaveLength(0);
    expect(status(manager)).toBe('Waiting for Wi-Fi');
  });

  it('keeps waiting for them across a relaunch', async () => {
    const first = await setup({ canFetch: true });
    addMix(first.manager, [track(1), track(2, 'on_demand')]);
    await first.settle();
    first.manager.dispose();
    expect(first.index.row(id(2))).toMatchObject({ state: 'fetching', attempts: 1 });

    const manager = new DownloadManager({
      index: first.index, files: first.files, network: first.network, source: first.source,
      options: { quality: 'original', wifiOnly: true, capBytes: null, canFetch: true },
    });
    await manager.start();
    manager.setOnline(true);
    expect(manager.collection(mix)).toMatchObject({ total: 2, state: 'downloading' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(first.source.acquires).toHaveLength(2);
  });

  it('picks up songs the server got for someone else on the next sync', async () => {
    const { manager, files, source, settle } = await setup();
    addMix(manager, [track(1), track(2, 'on_demand')]);
    await settle();
    files.transfers[0]!.complete();
    await settle();
    expect(manager.collection(mix)).toMatchObject({ state: 'incomplete' });
    source.collections.set(id(500), { tracks: [track(1), track(2)] });
    await manager.sync();
    await settle();
    expect(files.transfers).toHaveLength(2);
    expect(source.acquires).toEqual([]);
  });
});

describe('DownloadManager removal and reconciliation', () => {
  it('removes files and rows together, keeping tracks another list still has', async () => {
    const { manager, files, index, settle, addAlbum } = await setup();
    addAlbum(2);
    manager.addCollection({ id: playlistCollectionId(id(500)), kind: 'playlist', title: 'Mix', subtitle: '', artworks: [] }, [track(2)]);
    await settle();
    for (const transfer of [...files.transfers]) transfer.complete();
    await settle();
    const changed = vi.fn();
    manager.onFilesChanged(changed);

    manager.removeCollection(albumCollectionId(albumId));
    expect(index.row(id(1))).toBeUndefined();
    expect(files.disk.has('file-1.flac')).toBe(false);
    expect(manager.isDownloaded(id(2))).toBe(true);
    expect(files.disk.has(`art-${id(800)}.webp`)).toBe(true);
    expect(changed).toHaveBeenCalled();

    manager.removeCollection(playlistCollectionId(id(500)));
    expect(files.disk.size).toBe(0);
    expect(index.stored()).toEqual({ downloads: [], collections: [] });
  });

  it('on launch, forgets an artist an earlier build downloaded, with the songs kept only for it', async () => {
    const { manager, index, create, settle, addAlbum } = await setup();
    addAlbum(1);
    manager.addCollection({ id: 'artist:x', kind: 'artist' as never, title: 'Artist', subtitle: 'Artist', artworks: [] }, [track(1), track(2)]);
    await settle();
    expect(index.row(id(2))).toBeDefined();
    manager.dispose();

    const reopened = create();
    await reopened.start();
    expect(index.stored().collections.map(row => row.id)).toEqual([albumCollectionId(albumId)]);
    expect(index.row(id(1))).toBeDefined();
    expect(index.row(id(2))).toBeUndefined();
    expect(reopened.collectionRow('artist:x')).toBeUndefined();
    reopened.dispose();
  });

  it('cancels a running download when it is removed', async () => {
    const { manager, files, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    manager.removeTrack(id(1));
    await settle();
    expect(files.transfers[0]!.cancelled).toBe(true);
    expect(manager.track(id(1))).toBeUndefined();
  });

  it('removes every download of the account but not another account’s', async () => {
    const other = await setup({ account: 'b' });
    other.manager.addTrack(track(1));
    await other.settle();
    other.files.transfers[0]!.complete();
    await other.settle();

    const { manager, files, settle, addAlbum } = await setup({ account: 'a' });
    addAlbum(2);
    await settle();
    for (const transfer of [...files.transfers]) transfer.complete();
    await settle();
    files.disk.set('file-1.flac', 1000);
    manager.removeAll();
    expect(manager.summary()).toMatchObject({ count: 0, collections: [] });
    expect(MemoryIndex.accounts.get('b')!.downloads.size).toBe(1);
  });

  it('on launch, deletes stray files and downloads again what is missing or was cut off', async () => {
    const first = await setup();
    first.addAlbum(3);
    await first.settle();
    first.files.transfers[0]!.complete();
    first.files.transfers[1]!.complete();
    await first.settle();
    first.manager.dispose();

    const files = first.files;
    files.disk.delete('file-2.flac');
    files.disk.set('stray.flac', 5);
    const before = files.transfers.length;
    const manager = new DownloadManager({ index: first.index, files, network: first.network, source: first.source, options: { quality: 'original', wifiOnly: true, capBytes: null, canFetch: false } });
    await manager.start();
    expect(files.disk.has('stray.flac')).toBe(false);
    expect(manager.summary().usedBytes).toBe(1000);
    expect(first.index.row(id(1))).toMatchObject({ state: 'done' });
    expect(first.index.row(id(2))).toMatchObject({ state: 'queued', file: null });
    expect(first.index.row(id(3))).toMatchObject({ state: 'queued' });
    manager.setOnline(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(files.transfers.slice(before).map(transfer => transfer.url)).toEqual([
      `https://music.test/api/v1/stream/${id(2)}?sig=x&download=1`, `https://music.test/api/v1/stream/${id(3)}?sig=x&download=1`,
    ]);
  });
});

describe('DownloadManager sync', () => {
  const playlist = (tracks: TrackSummary[]): PlaylistDetail => ({
    id: id(500), name: 'Mix', description: null, ownerId: id(1), ownerName: 'me', isPublic: false, trackCount: tracks.length,
    durationMs: 0, artworks: [], updatedAt: '2026-01-01T00:00:00.000Z',
    items: tracks.map((item, n) => ({ itemId: id(600 + n), addedAt: '2026-01-01T00:00:00.000Z', track: item })),
  });

  async function downloaded(tracks: TrackSummary[]) {
    const context = await setup();
    context.manager.addCollection({ id: playlistCollectionId(id(500)), kind: 'playlist', title: 'Mix', subtitle: '', artworks: [] }, tracks);
    await context.settle();
    for (const transfer of [...context.files.transfers]) transfer.complete();
    await context.settle();
    return context;
  }

  it('notifies offline lists once when a batch changes restrictions, including a later unblock', async () => {
    const { manager, source, files, settle } = await setup();
    manager.addTrack(track(1));
    manager.addTrack(track(2));
    await settle();
    for (const transfer of files.transfers) transfer.complete();
    await settle();
    const before = manager.getFilesVersion();
    const changed = vi.fn();
    manager.subscribeFiles(changed);
    const blocked = [1, 2].map(n => ({ ...track(n), blocked: true }));
    source.summaries.mockResolvedValueOnce(blocked).mockResolvedValueOnce(blocked);
    await manager.sync();
    expect(manager.getFilesVersion()).toBe(before + 1);
    expect(changed).toHaveBeenCalledOnce();
    await manager.sync();
    expect(changed).toHaveBeenCalledOnce();
    await manager.sync();
    expect(manager.getFilesVersion()).toBe(before + 2);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(files.transfers).toHaveLength(2);
    expect(files.removed).toHaveLength(0);
    manager.dispose();
  });

  it('refreshes availability when a playlist sync changes explicit tags or artist credits', async () => {
    const { manager, source } = await downloaded([track(1)]);
    const changed = vi.fn();
    manager.subscribeFiles(changed);
    const sync = async (song: TrackSummary) => {
      source.collections.set(id(500), { tracks: [song], playlist: playlist([song]) });
      await manager.syncKinds(['playlist']);
    };
    const explicit = { ...track(1), explicit: true };
    await sync(explicit);
    expect(changed).toHaveBeenCalledOnce();
    const credited = { ...explicit, artists: [{ id: id(20), name: 'Singer' }] };
    await sync(credited);
    await sync({ ...credited, artists: [{ id: id(21), name: 'Singer' }] });
    expect(changed).toHaveBeenCalledTimes(3);
    await sync({ ...credited, rating: 4, artists: [{ id: id(21), name: 'Singer' }] });
    expect(changed).toHaveBeenCalledTimes(3);
    manager.dispose();
  });

  it('restores every playlist occurrence and its item id offline while keeping each file once', async () => {
    const { manager, files, settle, create, source } = await setup();
    const tracks = [track(1), track(2), track(1)];
    const detail = playlist(tracks);
    const key = playlistCollectionId(detail.id);
    manager.addCollection({ id: key, kind: 'playlist', title: 'Mix', subtitle: '', artworks: [], playlist: playlistSnapshot(detail) }, tracks);
    await settle();
    expect(files.transfers).toHaveLength(2);
    files.transfers.forEach(transfer => transfer.complete());
    await settle();
    expect(manager.collection(key)).toMatchObject({ done: 3, total: 3, bytes: 2000 });
    manager.dispose();
    const offline = create();
    await offline.start();
    expect(offline.collectionTracks(key)).toEqual(tracks);
    expect(offline.downloadedPlaylist(key)?.items).toEqual(detail.items);
    const reordered = [track(2), track(2), track(1)];
    source.collections.set(detail.id, { tracks: reordered, playlist: playlist(reordered) });
    offline.setOnline(true);
    await offline.sync();
    expect(offline.downloadedPlaylist(key)?.items).toEqual(playlist(reordered).items);
    expect(files.transfers).toHaveLength(2);
  });

  it('preserves disc numbers and titles when the first disc has an unavailable track', async () => {
    const { manager, files, settle, create, album } = await setup();
    const detail = album(3);
    detail.discs = [
      { disc: 1, title: 'Studio', tracks: [track(1), track(2, 'none')] },
      { disc: 2, title: 'Live', tracks: [{ ...track(3), disc: 2, position: 1 }] },
    ];
    const key = albumCollectionId(albumId);
    manager.addCollection({ id: key, kind: 'album', title: 'Album', subtitle: '', artworks: [], album: albumSnapshot(detail) },
      detail.discs.flatMap(disc => disc.tracks));
    await settle();
    files.transfers.forEach(transfer => transfer.complete());
    await settle();
    manager.dispose();
    const offline = create();
    await offline.start();
    expect(offline.downloadedAlbum(key)?.discs).toEqual([{ disc: 1, title: 'Studio', tracks: [track(1)] }, detail.discs[1]]);
  });

  it('picks up tracks added to a downloaded playlist and drops removed ones', async () => {
    const { manager, source, files, settle } = await downloaded([track(1), track(2)]);
    const content = playlist([track(2), track(3)]);
    source.collections.set(id(500), { tracks: content.items.map(item => item.track), playlist: content });
    await manager.sync();
    await settle();
    expect(manager.isDownloaded(id(1))).toBe(false);
    expect(files.disk.has('file-1.flac')).toBe(false);
    expect(manager.collection(playlistCollectionId(id(500)))).toMatchObject({ total: 2, done: 1, state: 'downloading' });
    expect(manager.collectionRow(playlistCollectionId(id(500)))?.playlist).toMatchObject({ name: 'Mix' });
  });

  it('downloads a file again when the server replaced it, playing the old one meanwhile', async () => {
    const { manager, source, files, settle } = await downloaded([track(1)]);
    source.collections.set(id(500), { tracks: [track(1)], playlist: playlist([track(1)]) });
    vi.setSystemTime(1_000_000 + 25 * 3600_000);
    source.fileIds.set(id(1), id(701));
    await manager.sync();
    await settle();
    expect(manager.track(id(1))).toMatchObject({ state: 'done' });
    expect(manager.playback(id(1))?.url).toBe('file:///downloads/file-1.flac');
    files.transfers.at(-1)!.complete();
    await settle();
    expect(manager.playback(id(1))).toMatchObject({ url: 'file:///downloads/file-2.flac', fileId: id(701) });
    expect(files.disk.has('file-1.flac')).toBe(false);
  });

  it('checks files at most once a day', async () => {
    const { manager, source } = await downloaded([track(1)]);
    source.collections.set(id(500), { tracks: [track(1)], playlist: playlist([track(1)]) });
    const before = source.describes.length;
    await manager.sync();
    expect(source.describes.length).toBe(before);
  });

  it('flags tracks and playlists the server no longer has, keeping their files', async () => {
    const { manager, source, index } = await downloaded([track(1), track(2)]);
    source.collections.set(id(500), { tracks: [track(1), track(2, 'none')], playlist: playlist([track(1)]) });
    await manager.sync();
    expect(index.row(id(2))).toMatchObject({ gone: true, state: 'done' });
    expect(manager.track(id(2))).toMatchObject({ state: 'done', gone: true });

    source.collections.delete(id(500));
    await manager.sync();
    expect(manager.collection(playlistCollectionId(id(500)))).toMatchObject({ gone: true, done: 2 });
  });

  it('flags songs downloaded on their own that are gone from the server', async () => {
    const { manager, source, files, settle } = await setup();
    manager.addTrack(track(4));
    await settle();
    files.transfers[0]!.complete();
    await settle();
    source.missing.add(id(4));
    await manager.sync();
    expect(manager.track(id(4))).toMatchObject({ state: 'done', gone: true });
  });

  it('does nothing offline', async () => {
    const { manager, source } = await setup({ online: false });
    await manager.sync();
    expect(source.collection).not.toHaveBeenCalled();
  });

  it('refreshes a codec-transcoded Atmos download immediately once E-AC-3 is decoded natively', async () => {
    const { manager, source, files, index, settle } = await setup({
      online: false,
      codecs: () => new Set(['flac', 'aac', 'opus', 'eac3']),
    });
    const staleAtmos: PlaybackDescriptor = {
      trackId: id(1), albumId, fileId: id(1), url: `/api/v1/stream/${id(1)}/opus_mp4_192?sig=x&download=1`, expiresAt: '2030-01-01T00:00:00.000Z',
      profile: 'opus_mp4_192', transcoded: true, mime: 'audio/mp4', codec: 'opus', lossless: false, bitrate: 192_000,
      sampleRate: 48_000, bitDepth: null, durationMs: 1000, bytes: null, normalization: null,
      source: { codec: 'eac3', lossless: false, bitrate: 781_000, sampleRate: 48_000, bitDepth: 16, channels: 6, bytes: 1000, versionId: null },
      transcodeReason: 'codec', timing: null,
    };
    const { url: _url, expiresAt: _expiresAt, ...kept } = staleAtmos;
    index.putDownloads([{
      trackId: id(1), albumId, state: 'done', quality: 'original', file: 'stale-opus.mp4', art: null, bytes: 1000,
      descriptor: kept, track: track(1), attempts: 0, retryAt: null, error: null, gone: false, addedAt: 1, doneAt: 1, checkedAt: Date.now(),
    }]);
    index.putCollection({
      id: playlistCollectionId(id(500)), kind: 'playlist', title: 'Mix', subtitle: '', artworks: [], album: null, playlist: null,
      trackIds: [id(1)], art: [], gone: false, addedAt: 1, syncedAt: 1,
    });
    files.disk.set('stale-opus.mp4', 1000);
    manager.dispose();

    const reopened = new DownloadManager({
      index, files, network: new FakeNetwork(), source,
      options: { quality: 'original', wifiOnly: true, capBytes: null, canFetch: false },
      codecs: () => new Set(['flac', 'aac', 'opus', 'eac3']),
    });
    await reopened.start();
    // Online playback skips the stale transcode, while offline playback keeps using it.
    expect(reopened.playback(id(1), false)).toBeNull();
    expect(reopened.playback(id(1), true)?.url).toBe('file:///downloads/stale-opus.mp4');

    source.describe.mockImplementation(async (trackId, album) => ({
      ...staleAtmos,
      trackId, albumId: album, url: `/api/v1/stream/${trackId}?sig=x&download=1`,
      profile: 'original', transcoded: false, codec: 'eac3', bitrate: 781_000, bytes: 1000, transcodeReason: null,
    }));
    reopened.setOnline(true);
    await settle();
    expect(files.transfers).toHaveLength(1);
    files.transfers[0]!.complete();
    await settle();
    expect(reopened.playback(id(1), false)).toMatchObject({ profile: 'original', transcoded: false, codec: 'eac3' });
    expect(files.disk.has('stale-opus.mp4')).toBe(false);
    reopened.dispose();
  });

  it('rechecks named downloads after a version pick and confirms unchanged ones locally', async () => {
    const { manager, source, files, settle } = await downloaded([track(1), track(2)]);
    manager.setOnline(false);
    manager.recheck([id(1), id(2)]);
    expect(manager.playback(id(1), false)).toBeNull();
    expect(manager.playback(id(1), true)?.url).toBe('file:///downloads/file-1.flac');

    // Track 1 unchanged: confirm keeps and returns the local file.
    const same = await source.describe(id(1), albumId, 'original');
    expect(manager.confirm(id(1), same)?.url).toBe('file:///downloads/file-1.flac');
    expect(manager.playback(id(1), false)?.url).toBe('file:///downloads/file-1.flac');

    // Track 2 now resolves to a new file (e.g. Dolby Atmos): confirm queues a re-download and returns null.
    source.fileIds.set(id(2), id(902));
    const changed = await source.describe(id(2), albumId, 'original');
    expect(manager.confirm(id(2), changed)).toBeNull();
    manager.setOnline(true);
    await settle();
    expect(files.transfers.at(-1)?.url).toContain(id(902));
    files.transfers.at(-1)!.complete();
    await settle();
    expect(manager.playback(id(2), false)).toMatchObject({ fileId: id(902) });
  });

  it('does not write to the index when checkSongs or checkFiles settles after dispose', async () => {
    const { manager, source, index, files, settle } = await setup();
    manager.addTrack(track(1));
    await settle();
    files.transfers[0]!.complete();
    await settle();

    // Force both checkSongs (via single-song collection) and checkFiles (via stale checkedAt).
    manager.recheck([id(1)]);
    const summaries = Promise.withResolvers<TrackSummary[]>();
    const describe = Promise.withResolvers<PlaybackDescriptor>();
    source.summaries.mockReturnValueOnce(summaries.promise);
    source.describe.mockReturnValueOnce(describe.promise);

    const syncing = manager.sync();
    await Promise.resolve();
    const putSpy = vi.spyOn(index, 'putDownloads');
    manager.dispose();

    summaries.resolve([]);
    describe.resolve({
      trackId: id(1), albumId, fileId: id(999), url: `/api/v1/stream/${id(999)}?download=1`,
      expiresAt: '2030-01-01T00:00:00.000Z', profile: 'original', transcoded: false, mime: 'audio/flac',
      codec: 'flac', lossless: true, bitrate: 900_000, sampleRate: 44_100, bitDepth: 16, durationMs: 1000,
      bytes: 1000, normalization: null, source: { codec: 'flac', lossless: true, bitrate: 900_000, sampleRate: 44_100, bitDepth: 16, channels: 2, bytes: 1000, versionId: null },
      transcodeReason: null, timing: null,
    });
    await syncing;
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('batches unchanged checkFiles metadata updates without bumping stateVersion or overwriting concurrent edits', async () => {
    const songs = [track(1), track(2), track(3)];
    const { manager, source, index, settle } = await downloaded(songs);
    source.collections.set(id(500), { tracks: songs, playlist: playlist(songs) });
    // First sync aligns the playlist snapshot with the server so the next sync has unchanged collection content.
    await manager.sync();
    await settle();

    // Advance clock past 24h so all 3 files are due for checkFiles().
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    const stateBefore = manager.getStateVersion();
    const stateListener = vi.fn();
    const markListener = vi.fn();
    const stopState = manager.subscribeState(stateListener);
    const stopMarks = manager.subscribeMarks(markListener);
    const putDownloadsSpy = vi.spyOn(index, 'putDownloads');
    const putCollectionSpy = vi.spyOn(index, 'putCollection');

    // Block track 1 mid-check after its describe() settles to ensure buffered metadata flush does not overwrite it.
    const realDescribe = source.describe.getMockImplementation()!;
    source.describe.mockImplementation(async (trackId, alb, quality) => {
      const result = await realDescribe(trackId, alb, quality);
      if (trackId === id(3)) manager.setBlocked(id(1), true);
      return result;
    });

    await manager.sync();
    await settle();

    // Unchanged collection skipped redundant putCollection write; checkFiles flushed tracks 2 and 3 in 1 batch.
    expect(putCollectionSpy).not.toHaveBeenCalled();
    expect(manager.getStateVersion()).toBe(stateBefore + 1);
    expect(stateListener).toHaveBeenCalledTimes(1);
    expect(markListener).not.toHaveBeenCalled();
    expect(putDownloadsSpy).toHaveBeenCalledTimes(2);
    expect(putDownloadsSpy.mock.calls[1]![0].map(row => row.trackId).sort()).toEqual([id(2), id(3)].sort());
    expect(index.row(id(1))?.track.blocked).toBe(true);
    expect(index.row(id(2))?.checkedAt).toBe(Date.now());
    stopState();
    stopMarks();
  });
});

describe('DownloadManager lyrics', () => {
  const lyricsFor = (trackId: string): Lyrics => ({ trackId, synced: '[00:01.00]Quiet tone', plain: 'Quiet tone', instrumental: false, source: 'lrclib', lines: [{ startMs: 1000, text: 'Quiet tone' }] });
  const withLyrics = (n: number) => ({ ...track(n), hasLyrics: true });
  const addSongs = (manager: DownloadManager, tracks: TrackSummary[]) => manager.addCollection(
    { id: playlistCollectionId(id(950)), kind: 'playlist', title: 'Mix', subtitle: 'Playlist', artworks: [] }, tracks);

  it('remembers an external favorite on the downloaded copy across offline restarts', async () => {
    const { manager, files, create, settle } = await setup();
    addSongs(manager, [track(1)]);
    await settle();
    files.transfers[0]!.complete();
    await settle();
    manager.keepFavorite(id(1), true);
    manager.dispose();
    const reopened = create();
    await reopened.start();
    expect(reopened.tracks()[0]?.liked).toBe(true);
    reopened.keepFavorite(id(1), false);
    expect(reopened.tracks()[0]?.liked).toBe(false);
    reopened.dispose();
  });

  it('keeps a downloaded song’s lyrics with it, and asks nothing for a song without', async () => {
    const { manager, files, index, source, settle } = await setup();
    source.lyricsOf.set(id(1), lyricsFor(id(1)));
    addSongs(manager, [withLyrics(1), track(2)]);
    await settle();
    expect(manager.lyrics(id(1))).toBeUndefined();
    for (const transfer of [...files.transfers]) transfer.complete();
    await settle();
    expect(manager.lyrics(id(1))).toEqual(lyricsFor(id(1)));
    expect(index.row(id(1))!.lyrics).toEqual(lyricsFor(id(1)));
    expect(manager.lyrics(id(2))).toBeNull();
    expect(source.lyrics.mock.calls).toEqual([[id(1)]]);
  });

  it('asks again on the next sync when the request failed, and for downloads made before lyrics were kept', async () => {
    const { manager, files, index, source, settle } = await setup();
    source.lyricsOf.set(id(1), new Error('network down'));
    addSongs(manager, [withLyrics(1)]);
    await settle();
    files.transfers[0]!.complete();
    await settle();
    expect(manager.lyrics(id(1))).toBeUndefined();

    source.lyricsOf.set(id(1), lyricsFor(id(1)));
    source.collections.set(id(950), { tracks: [withLyrics(1)] });
    await manager.sync();
    expect(index.row(id(1))!.lyrics).toEqual(lyricsFor(id(1)));
  });

  it('asks about a song whose lyrics were never looked up, and keeps nothing while the server is still looking', async () => {
    const { manager, files, index, source, settle } = await setup();
    const unasked = { ...track(1), hasLyrics: null };
    source.lyricsOf.set(id(1), { ...lyricsFor(id(1)), synced: null, plain: null, lines: [], pending: true });
    addSongs(manager, [unasked, { ...track(2), hasLyrics: null }]);
    await settle();
    for (const transfer of [...files.transfers]) transfer.complete();
    await settle();
    // Not "none": the summary said nothing yet, and the server is still looking.
    expect(manager.lyrics(id(1))).toBeUndefined();
    // The server looked and found none (a 404).
    expect(manager.lyrics(id(2))).toBeNull();
    expect(source.lyrics.mock.calls.map(([trackId]) => trackId).sort()).toEqual([id(1), id(2)]);

    source.lyricsOf.set(id(1), lyricsFor(id(1)));
    source.collections.set(id(950), { tracks: [unasked, { ...track(2), hasLyrics: false }] });
    await manager.sync();
    expect(index.row(id(1))!.lyrics).toEqual(lyricsFor(id(1)));
  });

  it('keeps lyrics read on the Lyrics page for a downloaded song only', async () => {
    const { manager, files, settle } = await setup();
    addSongs(manager, [track(1), track(2)]);
    await settle();
    files.transfers[0]!.complete();
    await settle();
    manager.keepLyrics(id(1), lyricsFor(id(1)));
    manager.keepLyrics(id(2), lyricsFor(id(2)));
    expect(manager.lyrics(id(1))).toEqual(lyricsFor(id(1)));
    expect(manager.lyrics(id(2))).toBeUndefined();
  });

  it('notifies only the downloading track on progress ticks, and subscribeFiles only when files change', async () => {
    const { manager, files, settle } = await setup();
    addSongs(manager, [track(1), track(2)]);
    await settle();
    const track1 = vi.fn();
    const track2 = vi.fn();
    const other = vi.fn();
    const onFiles = vi.fn();
    const stops = [
      manager.subscribeTrack(id(1), track1),
      manager.subscribeTrack(id(2), track2),
      manager.subscribeTrack(id(99), other),
      manager.subscribeFiles(onFiles),
    ];
    files.transfers[0]!.progress(500, 1000);
    await vi.advanceTimersByTimeAsync(250);
    expect(track1).toHaveBeenCalledTimes(1);
    expect(track2).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();

    files.transfers[0]!.complete();
    await settle();
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(track1.mock.calls.length).toBeGreaterThanOrEqual(2);
    stops.forEach(stop => stop());
  });

  it('notifies only affected collections on progress ticks and only marks when a quantized step changes', async () => {
    const { manager, files, settle, addAlbum } = await setup();
    const otherMix = playlistCollectionId(id(501));
    manager.addCollection({ id: otherMix, kind: 'playlist', title: 'Other', subtitle: '', artworks: [] }, [track(20)]);
    await settle();
    files.transfers.find(t => t.url.includes(id(20)))!.complete();
    await settle();

    addAlbum(10);
    await settle();
    const albumKey = albumCollectionId(albumId);
    const albumSub = vi.fn();
    const otherSub = vi.fn();
    const marksSub = vi.fn();
    const stops = [
      manager.subscribeCollection(albumKey, albumSub),
      manager.subscribeCollection(otherMix, otherSub),
      manager.subscribeMarks(marksSub),
    ];
    const initialMarks = manager.collectionMarks();

    // Small progress tick on album track 1: 10% of 1/10 = 1% overall (< 5% mark step).
    const albumTransfer = files.transfers.find(t => t.url.includes(id(1)))!;
    albumTransfer.progress(100, 1000);
    await vi.advanceTimersByTimeAsync(250);
    expect(albumSub).toHaveBeenCalledTimes(1);
    expect(otherSub).not.toHaveBeenCalled();
    expect(marksSub).not.toHaveBeenCalled();
    expect(manager.collectionMarks()).toBe(initialMarks);

    // Crossing 5% overall (500/1000 of 1/10 = 0.05) triggers the quantized marks channel once.
    albumTransfer.progress(500, 1000);
    await vi.advanceTimersByTimeAsync(250);
    expect(albumSub).toHaveBeenCalledTimes(2);
    expect(otherSub).not.toHaveBeenCalled();
    expect(marksSub).toHaveBeenCalledTimes(1);
    expect(manager.collectionMarks().get(albumKey)?.progress).toBe(0.05);
    stops.forEach(stop => stop());
  });

  it('resumes a download if Wi-Fi returns while its pause is still settling', async () => {
    const { manager, files, network, settle } = await setup();
    manager.setOptions({ wifiOnly: true });
    addSongs(manager, [track(1)]);
    await settle();
    const transfer = files.transfers[0]!;
    expect(transfer.runs).toBe(1);
    expect(manager.track(id(1))?.state).toBe('downloading');

    // Hold the async pause so Wi-Fi can flicker back before `transfer.run()` resolves with null.
    let finishPause!: () => void;
    const realPause = transfer.pause.bind(transfer);
    transfer.pause = () => new Promise<void>(resolve => {
      finishPause = () => {
        void realPause();
        resolve();
      };
    });

    network.set('cellular');
    // Wi-Fi comes back before the transfer finishes pausing.
    network.set('wifi');
    finishPause();
    await settle();

    // `finish()` calls `pump()` after marking paused, so the transfer resumes instead of stranding in `queued`.
    expect(transfer.runs).toBe(2);
    expect(manager.track(id(1))?.state).toBe('downloading');
    transfer.complete();
    await settle();
    expect(manager.track(id(1))?.state).toBe('done');
  });

  it('narrows collection recomputation and listener notifications to affected collections on track state transitions', async () => {
    const { manager, files, settle } = await setup();
    const colA = playlistCollectionId(id(601));
    const colB = playlistCollectionId(id(602));
    const colC = playlistCollectionId(id(603));
    manager.addCollection({ id: colA, kind: 'playlist', title: 'A', subtitle: '', artworks: [] }, [track(1), track(2)]);
    manager.addCollection({ id: colB, kind: 'playlist', title: 'B', subtitle: '', artworks: [] }, [track(3)]);
    manager.addCollection({ id: colC, kind: 'playlist', title: 'C', subtitle: '', artworks: [] }, [track(4)]);
    await settle();
    // Complete B and C first so only A continues transitioning.
    files.transfers.find(t => t.url.includes(id(3)))!.complete();
    await settle();
    files.transfers.find(t => t.url.includes(id(4)))!.complete();
    await settle();

    const subA = vi.fn();
    const subB = vi.fn();
    const subC = vi.fn();
    const marksSub = vi.fn();
    const stops = [
      manager.subscribeCollection(colA, subA),
      manager.subscribeCollection(colB, subB),
      manager.subscribeCollection(colC, subC),
      manager.subscribeMarks(marksSub),
    ];
    const snapB = manager.collection(colB)!;
    const snapC = manager.collection(colC)!;
    const collectionSpy = vi.spyOn(manager, 'collection');

    // Completing track 1 in colA only recomputes colA — never colB or colC.
    files.transfers.find(t => t.url.includes(id(1)))!.complete();
    await settle();
    expect(collectionSpy.mock.calls.map(([cid]) => cid)).toEqual([colA]);
    expect(subA).toHaveBeenCalled();
    expect(subB).not.toHaveBeenCalled();
    expect(subC).not.toHaveBeenCalled();

    // Reading colB and colC hits collectionCache with the same object references.
    collectionSpy.mockClear();
    expect(manager.collection(colB)).toBe(snapB);
    expect(manager.collection(colC)).toBe(snapC);

    // Metadata-only updates (favorite / block) do not recompute collection status or notify collection listeners.
    subB.mockClear();
    collectionSpy.mockClear();
    manager.keepFavorite(id(3), true);
    manager.setBlocked(id(3), true);
    expect(collectionSpy).not.toHaveBeenCalled();
    expect(subB).not.toHaveBeenCalled();
    expect(manager.collection(colB)).toBe(snapB);

    // Reaching capBytes inside put() changes wait() globally, refreshing unrelated queued collections.
    manager.setOptions({ capBytes: 3500 });
    const colD = playlistCollectionId(id(604));
    const colE = playlistCollectionId(id(605));
    manager.addCollection({ id: colD, kind: 'playlist', title: 'D', subtitle: '', artworks: [] }, [track(5), track(6)]);
    manager.addCollection({ id: colE, kind: 'playlist', title: 'E', subtitle: '', artworks: [] }, [track(7)]);
    await settle();
    expect(manager.collection(colE)).toMatchObject({ state: 'queued', wait: null });
    // Completing track 2 in colA pushes usedBytes from 3000 to 4000 (>= 3500), flipping colE to wait: 'storage'.
    files.transfers.find(t => t.url.includes(id(2)))!.complete();
    await settle();
    expect(manager.collection(colE)).toMatchObject({ state: 'queued', wait: 'storage' });
    stops.forEach(stop => stop());
  });

  it('memoizes tracks() and collectionTracks() snapshots and invalidates them on relevant mutations', async () => {
    const { manager, files, source, settle } = await setup();
    const colA = playlistCollectionId(id(701));
    const colB = playlistCollectionId(id(702));
    manager.addCollection({ id: colA, kind: 'playlist', title: 'A', subtitle: '', artworks: [] }, [track(1), track(2, 'none')]);
    manager.addCollection({ id: colB, kind: 'playlist', title: 'B', subtitle: '', artworks: [] }, [track(3)]);
    await settle();

    const tracksBefore = manager.tracks();
    const colABefore = manager.collectionTracks(colA);
    const colBBefore = manager.collectionTracks(colB);
    expect(manager.tracks()).toBe(tracksBefore);
    expect(manager.collectionTracks(colA)).toBe(colABefore);
    expect(manager.collectionTracks(colB)).toBe(colBBefore);

    // Completing track 1 changes download state/file only, keeping TrackSummary snapshots stable.
    files.transfers.find(t => t.url.includes(id(1)))!.complete();
    await settle();
    expect(manager.tracks()).toBe(tracksBefore);
    expect(manager.collectionTracks(colA)).toBe(colABefore);
    expect(manager.collectionTracks(colB)).toBe(colBBefore);

    // Mutating track 1 metadata invalidates tracks() and colA, leaving colB intact.
    manager.keepFavorite(id(1), true);
    const tracksAfterFav = manager.tracks();
    const colAAfterFav = manager.collectionTracks(colA);
    expect(tracksAfterFav).not.toBe(tracksBefore);
    expect(colAAfterFav).not.toBe(colABefore);
    expect(colAAfterFav[0]?.liked).toBe(true);
    expect(manager.collectionTracks(colB)).toBe(colBBefore);

    // Sync making previously unavailable track 2 available invalidates colA and tracks().
    source.collections.set(id(701), { tracks: [track(1), track(2)] });
    source.collections.set(id(702), { tracks: [track(3)] });
    await manager.sync();
    expect(manager.collectionTracks(colA).map(t => t.id)).toEqual([id(1), id(2)]);
    expect(manager.tracks().map(t => t.id).sort()).toEqual([id(1), id(2), id(3)].sort());

    // Removing a collection invalidates its snapshot and drops unreferenced tracks.
    manager.removeCollection(colB);
    expect(manager.collectionTracks(colB)).toEqual([]);
    expect(manager.tracks().map(t => t.id).sort()).toEqual([id(1), id(2)].sort());
  });

  it('preserves pending progress notifications for another track when a sibling track finishes first', async () => {
    const { manager, files, settle } = await setup();
    const colA = playlistCollectionId(id(711));
    const colB = playlistCollectionId(id(712));
    manager.addCollection({ id: colA, kind: 'playlist', title: 'A', subtitle: '', artworks: [] }, [track(1)]);
    manager.addCollection({ id: colB, kind: 'playlist', title: 'B', subtitle: '', artworks: [] }, [track(2)]);
    await settle();

    const subB = vi.fn();
    const trackBSub = vi.fn();
    const stopColB = manager.subscribeCollection(colB, subB);
    const stopTrackB = manager.subscribeTrack(id(2), trackBSub);

    const t1 = files.transfers.find(t => t.url.includes(id(1)))!;
    const t2 = files.transfers.find(t => t.url.includes(id(2)))!;
    // Report progress on track 2, then finish track 1 before the 250ms progress throttle fires.
    t2.progress(500, 1000);
    t1.complete();
    await settle();
    expect(subB).not.toHaveBeenCalled();
    expect(trackBSub).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(250);
    expect(trackBSub).toHaveBeenCalledTimes(1);
    expect(subB).toHaveBeenCalledTimes(1);
    expect(manager.collection(colB)?.progress).toBe(0.5);
    stopColB();
    stopTrackB();
  });

  it('supports async referencedFiles() when pruning stale cover art', async () => {
    const { manager, index, files, settle, addAlbum } = await setup();
    const syncRef = index.referencedFiles.bind(index);
    (index as DownloadIndex).referencedFiles = async () => syncRef();
    addAlbum(1);
    await settle();
    files.transfers[0]!.complete();
    await settle();
    const artFile = `art-${id(800)}.webp`;
    expect(files.disk.has(artFile)).toBe(true);

    manager.removeCollection(albumCollectionId(albumId));
    await settle();
    expect(files.disk.has(artFile)).toBe(false);
  });
});
