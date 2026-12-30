import { ApiError } from '@squirmy/client-core';
import type { PlaybackDescriptor, StreamQuality, TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetworkKind } from '../downloads/model';
import {
  StreamingCache, streamKeyOf, type CacheFiles, type CacheIndex, type CacheSettings, type CacheSource, type EngineStreams, type StreamReport,
} from './manager';
import type { CacheRow, ForeignRow, Near, Outlook } from './model';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const numberOf = (trackId: string) => Number(trackId.slice(-12));
const fileIdOf = (trackId: string) => id(700 + numberOf(trackId));
const day = 24 * 3600_000;

function track(n: number): TrackSummary {
  return {
    id: id(n), mbid: null, title: `Track ${n}`, artistCredit: 'Artist', artists: [], durationMs: 1000,
    album: { id: id(900), title: 'Album', artwork: { id: id(800), color: null, thumbhash: null } },
    disc: 1, position: n, availability: 'server', liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
  };
}

function descriptorFor(trackId: string, quality: StreamQuality, fileId = fileIdOf(trackId), bytes: number | null = 1000): PlaybackDescriptor {
  const transcoded = quality !== 'original';
  return {
    trackId, albumId: id(900), fileId, url: `/api/v1/stream/${fileId}${transcoded ? '/aac_256' : ''}?sig=x`, expiresAt: '2030-01-01T00:00:00.000Z',
    profile: transcoded ? 'aac_256' : 'original', transcoded, mime: transcoded ? 'audio/aac' : 'audio/flac', codec: transcoded ? 'aac' : 'flac',
    lossless: !transcoded, bitrate: null, sampleRate: 44100, bitDepth: 16, durationMs: 1000, bytes: transcoded ? null : bytes,
    normalization: { trackGainDb: -4, albumGainDb: -5, trackPeak: 0.9, albumPeak: 0.95 },
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes, versionId: null },
    transcodeReason: transcoded ? 'quality' : null, timing: null,
  };
}

function row(n: number, values: Partial<CacheRow> = {}): CacheRow {
  const quality = values.quality ?? 'original';
  const { url: _url, expiresAt: _expiresAt, ...descriptor } = descriptorFor(id(n), quality);
  return {
    trackId: id(n), albumId: id(900), quality, file: `seed-${n}-${quality}.flac`, fileId: descriptor.fileId, bytes: 1000, art: null,
    descriptor, track: track(n), addedAt: Date.now(), playedAt: null, checkedAt: Date.now(), ...values,
  };
}

/** The index as SQLite would keep it, shared between accounts. */
class MemoryIndex implements CacheIndex {
  static readonly accounts = new Map<string, Map<string, CacheRow>>();
  constructor(private readonly account = 'a') {
    if (!MemoryIndex.accounts.has(account)) MemoryIndex.accounts.set(account, new Map());
  }
  private get data() {
    return MemoryIndex.accounts.get(this.account)!;
  }
  async load() {
    return [...this.data.values()];
  }
  put(rows: readonly CacheRow[]) {
    for (const item of rows) this.data.set(`${item.trackId}:${item.quality}`, item);
  }
  remove(rows: readonly Pick<CacheRow, 'trackId' | 'quality'>[]) {
    for (const item of rows) this.data.delete(`${item.trackId}:${item.quality}`);
  }
  async others(): Promise<ForeignRow[]> {
    return [...MemoryIndex.accounts].filter(([account]) => account !== this.account).flatMap(([account, rows]) => [...rows.values()].map(item => ({
      account, trackId: item.trackId, quality: item.quality, file: item.file, art: item.art, bytes: item.bytes, addedAt: item.addedAt, playedAt: item.playedAt,
    })));
  }
  removeOthers(rows: readonly ForeignRow[]) {
    for (const item of rows) MemoryIndex.accounts.get(item.account)?.delete(`${item.trackId}:${item.quality}`);
  }
  async referencedFiles() {
    const names = new Set<string>();
    for (const rows of MemoryIndex.accounts.values()) for (const item of rows.values()) for (const name of [item.file, item.art]) if (name) names.add(name);
    return names;
  }
  row(n: number, quality: StreamQuality = 'original') {
    return this.data.get(`${id(n)}:${quality}`);
  }
  tracks() {
    return [...this.data.values()].map(item => numberOf(item.trackId)).sort((a, b) => a - b);
  }
}

class FakeFetch {
  cancelled = false;
  failed = false;
  readonly done: Promise<{ written: number; total: number }>;
  private settle: (value: { written: number; total: number }) => void = () => undefined;
  private reject: (error: Error) => void = () => undefined;
  constructor(readonly url: string, readonly name: string, private readonly files: FakeFiles) {
    this.done = new Promise((resolve, reject) => {
      this.settle = resolve;
      this.reject = reject;
    });
  }
  complete(written = 1000, total = written) {
    this.files.disk.set(this.name, written);
    this.settle({ written, total });
  }
  fail(message = 'network down') {
    this.failed = true;
    this.reject(new Error(message));
  }
  cancel = () => {
    this.cancelled = true;
    this.reject(new Error('cancelled'));
  };
}

class FakeFiles implements CacheFiles {
  verifyAudio?: (name: string) => Promise<void>;
  readonly disk = new Map<string, number>();
  readonly fetches: FakeFetch[] = [];
  free = 10 * 1000 ** 3;
  private serial = 0;
  fetch(url: string, name: string): ReturnType<CacheFiles['fetch']> {
    const fetch = new FakeFetch(url, name, this);
    this.fetches.push(fetch);
    return fetch;
  }
  async fetchSmall(_url: string, name: string) {
    this.disk.set(name, 10);
  }
  remove(name: string) {
    this.disk.delete(name);
  }
  exists(name: string) {
    return this.disk.has(name);
  }
  async list() {
    return new Map(this.disk);
  }
  uri(name: string) {
    return `file:///cache/${name}`;
  }
  newName(extension: string) {
    return `file-${(this.serial += 1)}.${extension}`;
  }
  freeBytes() {
    return this.free;
  }
  /** Files outside the folder, such as the engine's streams, by URI. */
  readonly outside = new Map<string, number>();
  readonly discardedOutside: string[] = [];
  adopt(uri: string, name: string) {
    const bytes = this.outside.get(uri);
    if (bytes === undefined) throw new Error(`No file at ${uri}`);
    this.outside.delete(uri);
    this.disk.set(name, bytes);
    return bytes;
  }
  discardOutside(uri: string) {
    this.outside.delete(uri);
    this.discardedOutside.push(uri);
  }
  /** Fetches still running. */
  active() {
    return this.fetches.filter(fetch => !fetch.cancelled && !fetch.failed && !this.disk.has(fetch.name));
  }
  audio() {
    return [...this.disk.keys()].filter(name => !name.endsWith('.webp')).sort();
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

class FakeSource implements CacheSource {
  fileIds = new Map<string, string>();
  missing = new Set<string>();
  bytes: number | null = 1000;
  readonly describes: string[] = [];
  describe = vi.fn(async (trackId: string, _album: string | null, quality: StreamQuality) => {
    this.describes.push(`${numberOf(trackId)}:${quality}`);
    if (this.missing.has(trackId)) throw new ApiError(404, 'not_available', 'No file');
    return descriptorFor(trackId, quality, this.fileIds.get(trackId), this.bytes);
  });
  url = (descriptor: PlaybackDescriptor) => `https://music.test${descriptor.url}`;
  track = vi.fn(async (trackId: string) => track(numberOf(trackId)));
  artworkUrl = (artwork: { id: string }) => `https://music.test/api/v1/art/${artwork.id}/600`;
}

/** The native engine: what it downloads under a key, and its reports, which the test sends. */
class FakeStreams implements EngineStreams {
  readonly prefetches: { key: string; url: string }[] = [];
  readonly cancelled: string[] = [];
  readonly cleared: (string | undefined)[] = [];
  private listener: ((report: StreamReport) => void) | null = null;
  constructor(private readonly files: FakeFiles) {}
  prefetch = (key: string, url: string) => {
    this.prefetches.push({ key, url });
  };
  cancelPrefetch = (key: string) => {
    this.cancelled.push(key);
  };
  clearCache = (prefix?: string) => {
    this.cleared.push(prefix);
  };
  subscribe = (listener: (report: StreamReport) => void) => {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  };
  /** The stream is whole in the engine's own folder. */
  complete(key: string, bytes = 1000) {
    const uri = `file:///engine/${key}`;
    this.files.outside.set(uri, bytes);
    this.listener?.({ key, uri, bytes });
    return uri;
  }
  drop(key: string, message = 'The network connection was lost.') {
    this.listener?.({ key, uri: null, message });
  }
  /** Keys being prefetched now. */
  active() {
    return this.prefetches.map(item => item.key).filter(key => !this.cancelled.includes(key));
  }
}

/** Eight milliseconds of lossless audio is guessed at 1000 bytes, the size the fake server announces. */
const entry = (n: number, state: Near['state'] = 'ready'): Near => ({ trackId: id(n), albumId: id(900), durationMs: 8, state });
const outlook = (role: Outlook['role'], current: number | null, ...upcoming: (number | Near)[]): Outlook => ({
  role, current: current === null ? null : entry(current), upcoming: upcoming.map(item => typeof item === 'number' ? entry(item) : item),
});

async function setup({ seed = [], settings = {}, account = 'a', online = true, files = new FakeFiles(), downloaded = () => false, native = false, codecs, libraryBlocked }: {
  seed?: CacheRow[]; settings?: Partial<CacheSettings>; account?: string; online?: boolean; files?: FakeFiles; downloaded?: (trackId: string) => boolean;
  libraryBlocked?: (id: string) => boolean | undefined;
  /** The native engine plays, and keeps what it streams. */
  native?: boolean;
  codecs?: () => ReadonlySet<string>;
} = {}) {
  const index = new MemoryIndex(account);
  index.put(seed);
  for (const item of seed) files.disk.set(item.file, item.bytes);
  const network = new FakeNetwork();
  const source = new FakeSource();
  const streams = new FakeStreams(files);
  const cache = new StreamingCache({
    index, files, network, source, downloaded, settleMs: 0, streams: native ? streams : undefined, codecs, libraryBlocked,
    settings: { limitBytes: 1_000_000, wifiQuality: 'original', cellularQuality: 'high', ...settings },
  });
  const changed: number[] = [];
  cache.onFilesChanged(trackId => changed.push(numberOf(trackId)));
  await cache.start();
  cache.setOnline(online);
  const settle = async () => {
    for (let round = 0; round < 5; round += 1) await vi.advanceTimersByTimeAsync(0);
  };
  /** Completes every running fetch, and the ones that completing them starts. */
  const finish = async (bytes = 1000) => {
    await settle();
    for (let round = 0; round < 10 && files.active().length; round += 1) {
      for (const fetch of files.active()) fetch.complete(bytes);
      await settle();
    }
  };
  /** The player streams track `n` from the server, as `resolvePlayback` asks for it: the key it hands the engine. */
  const play = (n: number, quality: StreamQuality = 'original') => cache.streamKey(entry(n), quality, descriptorFor(id(n), quality));
  return { cache, index, files, network, source, streams, changed, settle, finish, play };
}

const keyOf = (n: number, quality: StreamQuality = 'original') => streamKeyOf(descriptorFor(id(n), quality));

/** Runs `then` after `turns` microtasks. */
function later(turns: number, then: () => void): void {
  if (turns === 0) then();
  else queueMicrotask(() => later(turns - 1, then));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100 * day);
  MemoryIndex.accounts.clear();
});
afterEach(() => vi.useRealTimers());

describe('StreamingCache', () => {
  it('invalidates playback once per block change across qualities without replacing the audio or touching another account', async () => {
    const seed = [row(1), row(1, { quality: 'high' }), row(2)];
    const { cache, index, files, changed } = await setup({ seed, online: false });
    const before = cache.getFilesVersion();
    cache.setBlocked(id(1), true);
    cache.setBlocked(id(1), true);
    expect(cache.getFilesVersion()).toBe(before + 1);
    expect(changed).toEqual([1]);
    expect(cache.savedTrack(id(1))?.blocked).toBe(true);
    expect((await index.load()).map(item => item.track?.blocked)).toEqual([true, true, false]);
    const second = await setup({ account: 'b', files, seed: [row(1, { file: 'other-account.flac' })], online: false });
    expect(second.cache.savedTrack(id(1))?.blocked).toBe(false);
    cache.setBlocked(id(1), false);
    expect(changed).toEqual([1, 1]);
    expect(files.fetches).toEqual([]);
    expect(await index.load()).toEqual(seed);
    cache.dispose();
    second.cache.dispose();
  });

  it('keeps a block without a summary through a restart and unblocks the same file', async () => {
    const seed = [row(3, { track: null })];
    const { cache, index, files, changed } = await setup({ seed, online: false });
    const before = cache.getFilesVersion();
    const original = cache.playback(id(3), 'original');
    expect(original?.url).toBe(files.uri(seed[0]!.file));
    cache.setBlocked(id(3), true);
    cache.setBlocked(id(3), true);
    expect(cache.playback(id(3), 'original')).toBeNull();
    expect(cache.getFilesVersion()).toBe(before + 1);
    expect(changed).toEqual([3]);
    cache.dispose();

    const other = await setup({ account: 'b', files, seed: [row(3, { track: null, file: 'other.flac' })], online: false });
    expect(other.cache.playback(id(3), 'original')?.url).toBe(files.uri('other.flac'));
    other.cache.dispose();
    const reopened = await setup({ files, online: false });
    expect(reopened.cache.isBlocked(id(3))).toBe(true);
    expect(reopened.cache.savedTrack(id(3))).toBeUndefined();
    expect(reopened.cache.playback(id(3), 'original', true)).toBeNull();
    expect(reopened.cache.confirm(id(3), 'original', descriptorFor(id(3), 'original'))).toBeNull();
    reopened.cache.setBlocked(id(3), false);
    expect(reopened.cache.isBlocked(id(3))).toBe(false);
    expect(reopened.cache.playback(id(3), 'original')).toEqual(original);
    expect(await index.load()).toEqual(seed);
    expect(files.fetches).toEqual([]);
  });

  it('prefers the library’s current song block when it knows the recording', async () => {
    let blocked: boolean | undefined;
    const { cache } = await setup({ seed: [row(1, { track: null })], libraryBlocked: () => blocked });
    blocked = true;
    expect(cache.playback(id(1), 'original')).toBeNull();
    cache.setBlocked(id(1), true);
    blocked = false;
    expect(cache.isBlocked(id(1))).toBe(false);
    expect(cache.playback(id(1), 'original', true)?.url).toBe('file:///cache/seed-1-original.flac');
    blocked = undefined;
    expect(cache.isBlocked(id(1))).toBe(true);
  });

  it('remembers a block during a fetch even when the summary fails', async () => {
    const { cache, source, settle, finish } = await setup();
    source.track.mockRejectedValueOnce(new Error('offline'));
    cache.setOutlook(outlook('idle', 1));
    await settle();
    cache.setBlocked(id(1), true);
    await finish();
    expect(cache.has(id(1))).toBe(true);
    expect(cache.playback(id(1), 'original', true)).toBeNull();
    cache.setBlocked(id(1), false);
    expect(cache.playback(id(1), 'original')?.url).toBe('file:///cache/file-1.flac');
  });

  it('fetches the next two entries, then the stream being played, and records each file', async () => {
    const { cache, index, files, source, changed, settle } = await setup();
    cache.setOutlook(outlook('active', 1, 2, 3, 4));
    await settle();
    expect(source.describes).toEqual(['2:original', '3:original']);
    expect(files.fetches.map(fetch => fetch.url)).toEqual([`https://music.test/api/v1/stream/${id(702)}?sig=x`, `https://music.test/api/v1/stream/${id(703)}?sig=x`]);
    expect(cache.has(id(2))).toBe(false);

    files.fetches[0]!.complete();
    await settle();
    expect(changed).toEqual([2]);
    expect(cache.has(id(2))).toBe(true);
    expect(index.row(2)).toMatchObject({
      file: 'file-1.flac', fileId: id(702), bytes: 1000, quality: 'original', albumId: id(900), playedAt: null, addedAt: Date.now(),
      art: `art-${id(800)}.webp`, track: { title: 'Track 2' }, descriptor: { normalization: { trackGainDb: -4 }, codec: 'flac' },
    });
    expect(index.row(2)!.descriptor).not.toHaveProperty('url');
    // The slot it freed goes to the stream being played.
    expect(source.describes).toEqual(['2:original', '3:original', '1:original']);

    files.fetches[1]!.complete();
    files.fetches[2]!.complete();
    await settle();
    expect(index.tracks()).toEqual([1, 2, 3]);
    // The track that plays has been played.
    expect(index.row(1)!.playedAt).toBe(Date.now());
    expect(cache.summary()).toEqual({ usedBytes: 3000, count: 3 });
    expect(files.active()).toEqual([]);
  });

  it('plays a cached track from its file, with the server’s normalization', async () => {
    const { cache } = await setup({ seed: [row(2), row(3, { quality: 'high' })] });
    expect(cache.playback(id(2), 'original')).toMatchObject({
      url: 'file:///cache/seed-2-original.flac', fileId: id(702), expiresAt: '2100-01-01T00:00:00.000Z', normalization: { trackGainDb: -4, albumGainDb: -5 },
    });
    // A better copy than asked for plays; a lesser one only when nothing else can.
    expect(cache.playback(id(2), 'data_saver')?.url).toBe('file:///cache/seed-2-original.flac');
    expect(cache.playback(id(3), 'original')).toBeNull();
    expect(cache.playback(id(3), 'original', true)?.url).toBe('file:///cache/seed-3-high.flac');
    expect(cache.playback(id(9), 'original', true)).toBeNull();
    expect(cache.artworkUri(id(800))).toBeNull();
  });

  it('keeps the cover of a cached track and removes it with the last track that uses it', async () => {
    const { cache, files, finish } = await setup();
    cache.setOutlook(outlook('active', 1, 2));
    await finish();
    expect(cache.artworkUri(id(800))).toBe(`file:///cache/art-${id(800)}.webp`);
    cache.setOutlook(outlook('remote', null));
    cache.clear();
    expect(cache.artworkUri(id(800))).toBeNull();
    expect([...files.disk.keys()]).toEqual([]);
  });

  it('forgets the copies of tracks the server now serves another file for, and fetches the near ones again', async () => {
    const { cache, index, files, source, changed, settle, finish } = await setup({ seed: [row(2), row(3), row(9)] });
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    // The stream being played is on its way when the user picks another version of it and of 2.
    const playing = files.active()[0]!;
    expect(playing.url).toContain(id(701));
    source.fileIds.set(id(1), id(801));
    source.fileIds.set(id(2), id(802));
    cache.forget([id(1), id(2), id(9)]);
    expect(playing.cancelled).toBe(true);
    expect(changed).toEqual([2, 9]);
    expect(index.tracks()).toEqual([3]);
    expect(cache.playback(id(2), 'original')).toBeNull();
    await finish();
    expect(index.row(1)!.fileId).toBe(id(801));
    expect(index.row(2)!.fileId).toBe(id(802));
    expect(index.tracks()).toEqual([1, 2, 3]);
  });

  it('removes the least recently played files once a new one takes it over the limit', async () => {
    const seed = [row(10, { playedAt: 100 }), row(11, { playedAt: 300 }), row(12, { addedAt: 200 })];
    const { cache, index, files, changed, settle, finish } = await setup({ seed, settings: { limitBytes: 3500 } });
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    files.fetches[0]!.complete();
    await settle();
    // 4000 bytes: the one played longest ago goes.
    expect(index.tracks()).toEqual([2, 11, 12]);
    expect(changed).toEqual([2, 10]);
    await finish();
    // Then the one that was fetched ahead and never played, which is older than the last play of 11.
    expect(index.tracks()).toEqual([1, 2, 11]);
    expect(files.audio()).toEqual(['file-1.flac', 'file-2.flac', 'seed-11-original.flac']);
    expect(cache.summary().usedBytes).toBe(3000);
  });

  it('counts other accounts’ files toward the device’s limit, and evicts theirs and its own alike, least recently played first', async () => {
    const files = new FakeFiles();
    const other = new MemoryIndex('b');
    other.put([row(50, { playedAt: 100, art: 'art-shared.webp' }), row(51, { playedAt: 400 })]);
    for (const name of ['seed-50-original.flac', 'seed-51-original.flac']) files.disk.set(name, 1000);
    files.disk.set('art-shared.webp', 10);
    const seed = [row(10, { playedAt: 200, art: 'art-shared.webp' }), row(11, { playedAt: 300 })];
    const { cache, index, settle } = await setup({ seed, files, settings: { limitBytes: 4500 } });
    // Within the limit together: nothing goes, and the cover both accounts use stays.
    expect(other.tracks()).toEqual([50, 51]);
    expect(files.disk.has('art-shared.webp')).toBe(true);
    expect(cache.summary()).toEqual({ usedBytes: 2000, count: 2 });

    cache.setSettings({ limitBytes: 2500 });
    await settle();
    // 4000 bytes over 2500: the other account's song played longest ago, then this account's.
    expect(other.tracks()).toEqual([51]);
    expect(index.tracks()).toEqual([11]);
    expect(files.audio()).toEqual(['seed-11-original.flac', 'seed-51-original.flac']);
    expect(files.disk.has('art-shared.webp')).toBe(false);
  });

  it('removes another account’s files when that account is removed, and leaves its own', async () => {
    const files = new FakeFiles();
    const other = new MemoryIndex('b');
    other.put([row(50, { art: 'art-other.webp' })]);
    files.disk.set('seed-50-original.flac', 1000);
    files.disk.set('art-other.webp', 10);
    const { cache, index } = await setup({ seed: [row(10)], files });
    cache.forgetAccount('b');
    expect(other.tracks()).toEqual([]);
    expect(index.tracks()).toEqual([10]);
    expect([...files.disk.keys()]).toEqual(['seed-10-original.flac']);
  });

  it('evicts at once when the limit is lowered, but never what plays or follows', async () => {
    const seed = [row(1, { playedAt: 1 }), row(2, { playedAt: 2 }), row(3, { playedAt: 900 }), row(4, { playedAt: 800 })];
    const { cache, index, files, changed, settle } = await setup({ seed });
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    cache.setSettings({ limitBytes: 3000 });
    expect(index.tracks()).toEqual([1, 2, 3]);
    cache.setSettings({ limitBytes: 1000 });
    // Still over the limit, but the player holds both files.
    expect(index.tracks()).toEqual([1, 2]);
    expect(changed).toEqual([4, 3]);
    cache.setOutlook(outlook('active', 2));
    await settle();
    expect(index.tracks()).toEqual([2]);
    expect(files.audio()).toEqual(['seed-2-original.flac']);
  });

  it('turned off, fetches nothing and lets go of everything as the player does', async () => {
    const { cache, index, files, settle } = await setup({ seed: [row(1), row(2), row(5)] });
    cache.setOutlook(outlook('active', 1, 2, 3, 4));
    await settle();
    expect(files.active().map(fetch => fetch.url)).toEqual([`https://music.test/api/v1/stream/${id(703)}?sig=x`]);
    cache.setSettings({ limitBytes: 0 });
    expect(files.fetches.every(fetch => fetch.cancelled)).toBe(true);
    expect(index.tracks()).toEqual([1, 2]);
    cache.setOutlook(outlook('active', 3, 4));
    await settle();
    expect(index.tracks()).toEqual([]);
    expect(files.audio()).toEqual([]);
    expect(files.active()).toEqual([]);
  });

  it('stops fetches the queue moved away from and discards what they had', async () => {
    const { cache, index, files, source, settle, finish } = await setup();
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    const [second, third] = files.fetches;
    cache.setOutlook(outlook('active', 3, 6, 7));
    await settle();
    expect(second!.cancelled).toBe(true);
    // Track 3 is still near, now as the stream being played: its fetch carries on.
    expect(third!.cancelled).toBe(false);
    expect(source.describes).toEqual(['2:original', '3:original', '6:original']);
    await finish();
    expect(index.tracks()).toEqual([3, 6, 7]);
    expect(files.audio()).toHaveLength(3);
  });

  it('reads the index off the launch path: nothing plays, fetches or changes from the cache until it has', async () => {
    const files = new FakeFiles();
    const index = new MemoryIndex();
    index.put([row(1), row(2)]);
    for (const item of [row(1), row(2)]) files.disk.set(item.file, item.bytes);
    let read: () => void = () => undefined;
    const load = index.load.bind(index);
    index.load = () => new Promise(resolve => { read = () => void load().then(resolve); });
    const source = new FakeSource();
    const streams = new FakeStreams(files);
    const cache = new StreamingCache({
      index, files, network: new FakeNetwork(), source, downloaded: () => false, settleMs: 0, streams,
      settings: { limitBytes: 1_000_000, wifiQuality: 'original', cellularQuality: 'high' },
    });
    const started = cache.start();
    let ready = false;
    void cache.ready.then(() => { ready = true; });
    cache.setOnline(true);
    cache.setOutlook(outlook('active', 1, 2, 3));
    // Asked for before the rows are there, done once they are.
    cache.forget([id(2)]);
    await vi.advanceTimersByTimeAsync(10);
    expect(ready).toBe(false);
    expect(cache.playback(id(1), 'original')).toBeNull();
    expect(cache.streamKey(entry(4), 'original', descriptorFor(id(4), 'original'))).toBeNull();
    expect(source.describes).toEqual([]);
    expect(index.row(2)).toBeDefined();

    read();
    await started;
    expect(ready).toBe(true);
    expect(cache.playback(id(1), 'original')?.url).toBe(`file:///cache/${row(1).file}`);
    expect(index.row(1)?.playedAt).toBe(Date.now());
    await vi.advanceTimersByTimeAsync(0);
    // 3 is fetched once the rows are read, and 2 once it is forgotten.
    expect(index.row(2)).toBeUndefined();
    expect(source.describes).toEqual(['3:original', '2:original']);
    cache.dispose();
  });

  it('is ready, with nothing in it, when disposed before the index is read', async () => {
    const index = new MemoryIndex();
    index.load = () => new Promise(() => undefined);
    const cache = new StreamingCache({
      index, files: new FakeFiles(), network: new FakeNetwork(), source: new FakeSource(), downloaded: () => false,
      settings: { limitBytes: 1_000_000, wifiQuality: 'original', cellularQuality: 'high' },
    });
    void cache.start();
    cache.dispose();
    await cache.ready;
    expect(cache.summary()).toEqual({ usedBytes: 0, count: 0 });
  });

  it.each(['loading', 'playing'])('cannot restore rows after account deletion while %s', async phase => {
    const index = new MemoryIndex();
    const files = new FakeFiles();
    const seed = row(1);
    index.put([seed]);
    files.disk.set(seed.file, seed.bytes);
    const cache = new StreamingCache({
      index, files, network: new FakeNetwork(), source: new FakeSource(), downloaded: () => false,
      settings: { limitBytes: 1_000_000, wifiQuality: 'original', cellularQuality: 'high' },
    });
    const started = cache.start();
    if (phase === 'playing') {
      await started;
      cache.setOutlook(outlook('active', 1));
      expect(cache.summary().count).toBe(1);
    }
    cache.dispose();
    index.remove([seed]);
    await started;
    // The player can still have a descriptor request in flight when the account closes.
    expect(cache.confirm(id(1), 'original', descriptorFor(id(1), 'original'))).toBeNull();
    cache.dispose();
    expect(cache.summary().count).toBe(0);
    expect(await index.load()).toEqual([]);
  });

  it('waits for the queue to settle before fetching', async () => {
    const files = new FakeFiles();
    const index = new MemoryIndex();
    const source = new FakeSource();
    const cache = new StreamingCache({
      index, files, network: new FakeNetwork(), source, downloaded: () => false,
      settings: { limitBytes: 1_000_000, wifiQuality: 'original', cellularQuality: 'high' },
    });
    await cache.start();
    cache.setOnline(true);
    for (const current of [1, 2, 3, 4]) {
      cache.setOutlook(outlook('active', current, current + 1, current + 2));
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(source.describes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(source.describes).toEqual(['5:original', '6:original']);
    cache.dispose();
  });

  it('follows the network: the cellular quality on cellular, nothing with Data Saver there', async () => {
    const { cache, index, files, network, source, settle, finish } = await setup();
    network.set('cellular');
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    expect(source.describes).toEqual(['2:high']);
    expect(files.fetches[0]!.url).toContain('/aac_256');
    await finish();
    expect(index.tracks()).toEqual([2, 3]);
    expect(index.row(2, 'high')).toMatchObject({ file: 'file-1.aac', quality: 'high' });

    cache.setSettings({ cellularQuality: 'data_saver' });
    cache.setOutlook(outlook('active', 3, 4, 5));
    await settle();
    expect(files.active()).toEqual([]);

    // Back on Wi-Fi the lesser copies are replaced by the quality that streams there.
    network.set('wifi');
    await finish();
    expect(index.row(3)).toMatchObject({ quality: 'original' });
    expect(index.row(3, 'high')).toBeUndefined();
    expect(index.tracks()).toEqual([2, 3, 4, 5]);
  });

  it('keeps a replaced copy’s file until the player lets go of it', async () => {
    const { cache, index, files, changed, settle, finish } = await setup({ seed: [row(2, { quality: 'high', playedAt: 50 })] });
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    await finish();
    expect(index.row(2)).toMatchObject({ quality: 'original', playedAt: 50 });
    expect(index.row(2, 'high')).toBeUndefined();
    expect(changed).toContain(2);
    // Track 2 follows the one playing: the player may have the old file preloaded.
    expect(files.disk.has('seed-2-high.flac')).toBe(true);
    cache.setOutlook(outlook('active', 5));
    await settle();
    expect(files.disk.has('seed-2-high.flac')).toBe(false);
  });

  it('does not fetch downloads, or anything while another device plays', async () => {
    const { cache, files, source, settle } = await setup({ downloaded: trackId => trackId === id(2) });
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    expect(source.describes).toEqual(['3:original', '1:original']);
    cache.setOutlook(outlook('remote', 1, 2, 3));
    await settle();
    expect(files.active()).toEqual([]);
  });

  it('fetches only while the server is reachable', async () => {
    const { cache, source, settle } = await setup({ online: false });
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    expect(source.describes).toEqual([]);
    cache.setOnline(true);
    await settle();
    expect(source.describes).toEqual(['2:original', '1:original']);
  });

  it('reconciles with the folder at launch: purged files and strays, keeping other accounts’ files', async () => {
    const files = new FakeFiles();
    const other = new MemoryIndex('b');
    other.put([row(50), row(51)]);
    files.disk.set('seed-50-original.flac', 1000);
    files.disk.set('stray.flac', 77);
    files.disk.set('art-kept.webp', 10);
    files.disk.set('art-stray.webp', 10);
    const seed = [row(1, { art: 'art-kept.webp' }), row(2), row(3), row(4, { art: 'art-gone.webp' })];
    const { cache, index } = await setup({ seed, files: Object.assign(files, {}) });
    // What `setup` put on disk for the seed is undone for two of them, as the system would.
    files.disk.delete('seed-2-original.flac');
    files.disk.set('seed-3-original.flac', 400);
    cache.dispose();
    const second = new StreamingCache({
      index, files, network: new FakeNetwork(), source: new FakeSource(), downloaded: () => false,
      settings: { limitBytes: 1_000_000, wifiQuality: 'original', cellularQuality: 'high' },
    });
    await second.start();
    expect(index.tracks()).toEqual([1, 4]);
    expect(second.has(id(2))).toBe(false);
    expect(index.row(4)!.art).toBeNull();
    expect([...files.disk.keys()].sort()).toEqual(['art-kept.webp', 'seed-1-original.flac', 'seed-4-original.flac', 'seed-50-original.flac']);
    // The other account keeps its file for when it is opened again; one the system purged is forgotten.
    expect(other.tracks()).toEqual([50]);
    expect(second.summary()).toEqual({ usedBytes: 2000, count: 2 });
    expect(second.tracks().map(item => item.title)).toEqual(['Track 1', 'Track 4']);
  });

  it('forgets a file that vanished while the app ran, the moment it is asked for', async () => {
    const { cache, index, files, changed } = await setup({ seed: [row(2)] });
    files.disk.delete('seed-2-original.flac');
    expect(cache.playback(id(2), 'original')).toBeNull();
    expect(cache.has(id(2))).toBe(false);
    expect(index.tracks()).toEqual([]);
    expect(changed).toEqual([2]);
  });

  it('asks about a cached file once a day, and fetches again one the server replaced', async () => {
    const { cache, index, files, source, changed, settle, finish } = await setup({ seed: [row(2, { checkedAt: Date.now() - day - 1 }), row(3, { checkedAt: Date.now() - day - 1 })] });
    source.fileIds.set(id(3), id(999));
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    // The same file: nothing is fetched for it, and it is good for another day.
    expect(index.row(2)).toMatchObject({ file: 'seed-2-original.flac', checkedAt: Date.now() });
    // A different file: the copy is forgotten and fetched like any other.
    expect(changed).toEqual([3]);
    await finish();
    expect(index.row(3)).toMatchObject({ fileId: id(999), file: expect.stringMatching(/^file-/) });
    expect(files.disk.has('seed-3-original.flac')).toBe(false);
    expect(source.describes.filter(item => item.startsWith('2:'))).toHaveLength(1);
  });

  it('tries a failed fetch again later, and leaves alone a track the server does not have', async () => {
    const { cache, index, files, source, settle, finish } = await setup();
    source.missing.add(id(3));
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    files.fetches[0]!.fail();
    await settle();
    expect(index.row(2)).toBeUndefined();
    const tries = () => source.describes.filter(item => item.startsWith('2:')).length;
    expect(tries()).toBe(1);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(tries()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(tries()).toBe(2);
    await finish();
    expect(index.tracks()).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(source.describes.filter(item => item.startsWith('3:'))).toHaveLength(1);
  });

  it('gives up on a track after three failures, until it comes round again', async () => {
    const { cache, files, source, settle } = await setup();
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    const tries = () => source.describes.filter(item => item.startsWith('2:')).length;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      files.active().find(fetch => fetch.url.includes(id(702)))!.fail();
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(tries()).toBe(3);
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(tries()).toBe(3);
    cache.setOutlook(outlook('active', 5, 6));
    await settle();
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    expect(tries()).toBe(4);
  });

  it('discards a successful transfer containing a server error instead of audio', async () => {
    const { cache, index, files, settle } = await setup();
    files.verifyAudio = vi.fn().mockRejectedValue(new Error('No audio'));
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    files.fetches[0]!.complete();
    await settle();
    expect(files.verifyAudio).toHaveBeenCalledWith('file-1.flac');
    expect(index.row(2)).toBeUndefined();
    expect(files.disk.has('file-1.flac')).toBe(false);
  });

  it('discards a file that arrived short', async () => {
    const { cache, index, files, settle } = await setup();
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    files.fetches[0]!.complete(600, 1000);
    await settle();
    expect(index.row(2)).toBeUndefined();
    expect(files.disk.has('file-1.flac')).toBe(false);
  });

  it('does not fetch a file bigger than the room the limit leaves', async () => {
    const { cache, index, files, source, settle, finish } = await setup({ settings: { limitBytes: 5000 } });
    source.bytes = 9000;
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    // Each was asked about once, found too big, and not started.
    expect(source.describes).toEqual(['2:original', '3:original', '1:original']);
    expect(files.fetches).toEqual([]);
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(source.describes).toHaveLength(3);
    await finish();
    expect(index.tracks()).toEqual([]);
  });

  it('lets go of a transcode that arrived bigger than its estimate and the room, and does not fetch it again', async () => {
    // A second at 256 kbps is guessed at 32,000 bytes. Once 2 holds 1000, the room left is 33,100.
    const { cache, index, files, source, settle } = await setup({ settings: { limitBytes: 34_100, wifiQuality: 'high' } });
    const fetchOf = (n: number) => files.active().find(fetch => fetch.url.includes(id(700 + n)));
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    fetchOf(2)!.complete(1000);
    await settle();
    const third = fetchOf(3)!;
    third.complete(34_000);
    await settle();
    expect(index.row(3, 'high')).toBeUndefined();
    expect(files.disk.has(third.name)).toBe(false);
    const asked = () => source.describes.filter(item => item.startsWith('3:')).length;
    const before = asked();
    const fetchesOfThird = () => files.fetches.filter(fetch => fetch.url.includes(id(703))).length;
    const fetched = fetchesOfThird();
    fetchOf(1)!.complete(1000);
    await settle();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(index.tracks()).toEqual([1, 2]);
    expect(asked()).toBe(before);
    expect(fetchesOfThird()).toBe(fetched);
  });

  it('keeps a cover that another track lets go of while its fetch is finishing', async () => {
    const cover = `art-${id(800)}.webp`;
    const { cache, index, files, source, settle } = await setup({ seed: [row(5, { art: cover, bytes: 5000 })] });
    files.disk.set(cover, 10);
    await cache.start();
    // Between finding the cover and writing the row (a few microtasks), the only other row using the cover goes.
    let dropped = false;
    source.track.mockImplementation(trackId => {
      const found = Promise.resolve(track(numberOf(trackId)));
      if (!dropped && trackId === id(2)) {
        dropped = true;
                void found.then(() => later(4, () => cache.setSettings({ limitBytes: 2000 })));
      }
      return found;
    });
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    files.active().find(fetch => fetch.url.includes(id(702)))!.complete();
    await settle();
    expect(index.row(5)).toBeUndefined();
    expect(index.row(2)).toMatchObject({ art: cover });
    expect(files.disk.has(cover)).toBe(true);
    expect(cache.artworkUri(id(800))).toBe(`file:///cache/${cover}`);
  });

  it('after Clear, stops its fetches and fetches nothing until the queue moves on', async () => {
    const { cache, index, files, source, settle, finish } = await setup({ seed: [row(1)] });
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    const running = files.active();
    expect(running).toHaveLength(2);
    cache.clear();
    expect(running.every(fetch => fetch.cancelled)).toBe(true);
    await finish();
    expect(index.tracks()).toEqual([]);
    const asked = source.describes.length;
    cache.setOutlook(outlook('active', 2, 3));
    await finish();
    expect(source.describes.length).toBeGreaterThan(asked);
    expect(index.tracks()).toEqual([2, 3]);
  });

  it('clears everything, sparing only the bytes the player holds until it lets go', async () => {
    const { cache, index, files, changed, settle } = await setup({ seed: [row(1), row(2), row(7), row(8)], online: false });
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    changed.length = 0;
    cache.clear();
    expect(index.tracks()).toEqual([]);
    expect(cache.summary()).toEqual({ usedBytes: 0, count: 0 });
    expect(cache.has(id(1))).toBe(false);
    expect(changed.sort()).toEqual([1, 2, 7, 8]);
    expect(files.audio()).toEqual(['seed-1-original.flac', 'seed-2-original.flac']);
    cache.setOutlook(outlook('active', 9));
    await settle();
    expect(files.audio()).toEqual([]);
  });

  it('tells its readers when it changes, and what is in it', async () => {
    const { cache, finish } = await setup();
    const listener = vi.fn();
    cache.subscribe(listener);
    const version = cache.getFilesVersion();
    const before = cache.summary();
    expect(cache.summary()).toBe(before);
    cache.setOutlook(outlook('idle', 1, 2));
    await finish();
    expect(listener).toHaveBeenCalled();
    expect(cache.getFilesVersion()).toBeGreaterThan(version);
    expect(cache.summary()).toEqual({ usedBytes: 2000, count: 2 });
  });
});

describe('StreamingCache with the native engine', () => {
  it('retains blocks before and after the engine hands over a file without a summary', async () => {
    const { cache, source, streams, play, settle } = await setup({ native: true });
    source.track.mockRejectedValue(new Error('offline'));
    const first = play(1)!;
    cache.setBlocked(id(1), true);
    streams.complete(first);
    streams.complete(play(2)!);
    cache.setBlocked(id(2), true);
    await settle();
    for (const n of [1, 2]) {
      expect(cache.has(id(n))).toBe(true);
      expect(cache.playback(id(n), 'original', true)).toBeNull();
      cache.setBlocked(id(n), false);
      expect(cache.playback(id(n), 'original')).not.toBeNull();
    }
  });

  it('keeps the block when a prefetch joins a stream the engine already started', async () => {
    const { cache, source, streams, play, settle } = await setup({ native: true });
    source.track.mockRejectedValueOnce(new Error('offline'));
    const key = play(1)!;
    cache.setBlocked(id(1), true);
    cache.setOutlook(outlook('idle', 1));
    await settle();
    expect(streams.active()).toEqual([key]);
    streams.complete(key);
    await settle();
    expect(cache.has(id(1))).toBe(true);
    expect(cache.isBlocked(id(1))).toBe(true);
  });

  it('rejects server error documents in both engine playback and prefetch files', async () => {
    const { cache, index, files, streams, settle, play } = await setup({ native: true });
    files.verifyAudio = vi.fn().mockRejectedValue(new Error('No audio'));
    cache.setOutlook(outlook('active', 1, 2));
    play(1);
    await settle();
    streams.complete(keyOf(1));
    streams.complete(keyOf(2));
    await settle();
    expect(files.verifyAudio).toHaveBeenCalledTimes(2);
    expect(files.disk.size).toBe(0);
    expect(index.tracks()).toEqual([]);
  });

  it('keeps the stream the engine plays instead of fetching it again, and fetches ahead through the engine', async () => {
    const { cache, index, files, source, streams, settle, play } = await setup({ native: true });
    cache.setOutlook(outlook('active', 1, 2, 3, 4));
    expect(play(1)).toBe(keyOf(1));
    await settle();
    // Only what comes next is asked for; the stream being played is the engine's.
    expect(source.describes).toEqual(['2:original', '3:original']);
    expect(files.fetches).toEqual([]);
    expect(streams.prefetches).toEqual([
      { key: keyOf(2), url: `https://music.test/api/v1/stream/${id(702)}?sig=x` },
      { key: keyOf(3), url: `https://music.test/api/v1/stream/${id(703)}?sig=x` },
    ]);

    const played = streams.complete(keyOf(1), 1000);
    await settle();
    // The two fetches named their files first.
    expect(index.row(1)).toMatchObject({ file: 'file-3.flac', bytes: 1000, quality: 'original', playedAt: Date.now(), art: `art-${id(800)}.webp` });
    expect(files.disk.get('file-3.flac')).toBe(1000);
    expect(files.outside.has(played)).toBe(false);
    expect(cache.playback(id(1), 'original')?.url).toBe('file:///cache/file-3.flac');

    streams.complete(keyOf(2));
    streams.complete(keyOf(3));
    await settle();
    expect(index.tracks()).toEqual([1, 2, 3]);
    expect(index.row(2)!.playedAt).toBeNull();
    expect(cache.summary()).toEqual({ usedBytes: 3000, count: 3 });
    // Nothing was fetched twice: each stream came once, from the engine.
    expect(source.describes).toEqual(['2:original', '3:original']);
    expect(files.fetches).toEqual([]);
  });

  it('keeps what plays on cellular too, even at Data Saver, where it fetches nothing ahead', async () => {
    const { cache, index, network, source, streams, settle, play } = await setup({ native: true, settings: { cellularQuality: 'data_saver' } });
    network.set('cellular');
    cache.setOutlook(outlook('active', 1, 2, 3));
    const key = play(1, 'data_saver')!;
    await settle();
    expect(source.describes).toEqual([]);
    expect(streams.prefetches).toEqual([]);
    streams.complete(key, 400);
    await settle();
    expect(index.row(1, 'data_saver')).toMatchObject({ bytes: 400, quality: 'data_saver', playedAt: Date.now() });
  });

  it('leaves a fetch of the track that starts playing to finish, since the engine plays that very download', async () => {
    const { cache, index, streams, settle, play } = await setup({ native: true });
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    expect(streams.active()).toEqual([keyOf(2), keyOf(3)]);
    // Track 1 ends; 2 plays while its fetch runs, and the player names the same stream.
    cache.setOutlook(outlook('active', 2, 3, 4));
    expect(play(2)).toBe(keyOf(2));
    await settle();
    expect(streams.cancelled).toEqual([]);
    streams.complete(keyOf(2));
    await settle();
    expect(index.row(2)).toMatchObject({ playedAt: Date.now() });
    expect(streams.active()).toContain(keyOf(4));
  });

  it('cancels a fetch the queue moved away from, and tries again later one the engine gave up', async () => {
    const { cache, source, streams, settle } = await setup({ native: true });
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    streams.drop(keyOf(2));
    await settle();
    expect(cache.has(id(2))).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(source.describes.filter(item => item === '2:original')).toHaveLength(2);
    cache.setOutlook(outlook('active', 1, 5));
    await settle();
    expect(streams.cancelled).toContain(keyOf(2));
  });

  it('deletes a file the engine hands over that it was not asked to keep, or that is bigger than the whole cache', async () => {
    const { cache, index, files, streams, settle, play } = await setup({ native: true, settings: { limitBytes: 5000 } });
    cache.setOutlook(outlook('active', 1));
    const stranger = streams.complete('somebody-else:original');
    play(1);
    const huge = streams.complete(keyOf(1), 6000);
    await settle();
    expect(files.discardedOutside).toEqual([stranger, huge]);
    expect(index.tracks()).toEqual([]);
  });

  it('names no stream when it would keep nothing: the cache off or just cleared, or a downloaded track', async () => {
    const off = await setup({ native: true, settings: { limitBytes: 0 } });
    off.cache.setOutlook(outlook('active', 1));
    expect(off.play(1)).toBeNull();

    const cleared = await setup({ native: true });
    cleared.cache.setOutlook(outlook('active', 1));
    cleared.cache.clear();
    expect(cleared.play(1)).toBeNull();

    const downloaded = await setup({ native: true, downloaded: trackId => trackId === id(1) });
    expect(downloaded.play(1)).toBeNull();
    expect(downloaded.play(2)).toBe(keyOf(2));

    // The classic player streams by itself: nothing to name.
    expect((await setup()).play(1)).toBeNull();
  });

  it('gives its file up to a download of exactly that stream, forgetting it without deleting it', async () => {
    const { cache, index, files, changed } = await setup({ native: true, seed: [row(2), row(3, { quality: 'high' })] });
    cache.setOutlook(outlook('active', 2, 3));
    expect(cache.take(id(2), { fileId: id(999), profile: 'original' })).toBeNull();
    expect(cache.take(id(3), { fileId: id(703), profile: 'original' })).toBeNull();
    // The native engine plays on through the open file, so even the playing track's can go.
    expect(cache.take(id(2), { fileId: id(702), profile: 'original' })).toEqual({ uri: 'file:///cache/seed-2-original.flac', bytes: 1000 });
    expect(index.row(2)).toBeUndefined();
    expect(files.disk.has('seed-2-original.flac')).toBe(true);
    expect(cache.has(id(2))).toBe(false);
    expect(changed).toEqual([2]);
  });

  it('plays fragmented MP4 copies directly from the cache', async () => {
    const native = (n: number) => row(n, { quality: 'high', file: `native-${n}.mp4`, descriptor: { ...row(n, { quality: 'high' }).descriptor, profile: 'opus_mp4_192', mime: 'audio/mp4', codec: 'opus' } });
    expect((await setup({ native: true, seed: [native(2)] })).cache.playback(id(2), 'high')?.url).toBe('file:///cache/native-2.mp4');
  });

  it('skips and replaces a codec-transcoded Atmos copy once the device decodes E-AC-3 natively', async () => {
    const base = row(2);
    const staleAtmos: CacheRow = {
      ...base,
      file: 'seed-2-opus.mp4',
      descriptor: {
        ...base.descriptor,
        profile: 'opus_mp4_192', transcoded: true, mime: 'audio/mp4', codec: 'opus', lossless: false, bitrate: 192_000,
        transcodeReason: 'codec',
        source: { ...base.descriptor.source, codec: 'eac3', lossless: false, bitrate: 781_000, channels: 6 },
      },
    };
    const { cache, index, files, source, settle, finish } = await setup({
      seed: [staleAtmos],
      codecs: () => new Set(['flac', 'aac', 'opus', 'eac3']),
    });
    // Online playback skips the stale transcode; offline fallback still plays it.
    expect(cache.playback(id(2), 'original')).toBeNull();
    expect(cache.playback(id(2), 'original', true)?.url).toBe('file:///cache/seed-2-opus.mp4');

    // Coming near in the queue checks against the server immediately (without waiting a day)
    // and replaces the stale transcode with the native original.
    source.describe.mockImplementation(async (trackId, albumId) => ({
      ...descriptorFor(trackId, 'original'),
      albumId,
      mime: 'audio/mp4', codec: 'eac3', lossless: false, bitrate: 781_000,
      source: { codec: 'eac3', lossless: false, bitrate: 781_000, sampleRate: 48_000, bitDepth: 16, channels: 6, bytes: 1000, versionId: null },
    }));
    cache.setOutlook(outlook('active', 1, 2));
    await settle();
    await finish();
    expect(index.row(2)?.descriptor).toMatchObject({ profile: 'original', transcoded: false, codec: 'eac3' });
    expect(cache.playback(id(2), 'original')?.codec).toBe('eac3');
    // The stale file is retired while track 2 follows the playing track, then removed once the queue moves on.
    cache.setOutlook(outlook('active', 5));
    await settle();
    expect(files.disk.has('seed-2-opus.mp4')).toBe(false);
  });

  it('marks cached copies for confirmation on recheckAll and reuses unchanged files via confirm', async () => {
    const { cache, index, files } = await setup({ seed: [row(2), row(3)] });
    cache.recheckAll();
    // Offline fallback still plays both files; online playback skips until confirmed.
    expect(cache.playback(id(2), 'original')).toBeNull();
    expect(cache.playback(id(2), 'original', true)?.url).toBe('file:///cache/seed-2-original.flac');
    expect(files.disk.has('seed-2-original.flac')).toBe(true);

    // Same fileId and profile: confirmed locally without re-downloading.
    const confirmed = cache.confirm(id(2), 'original', descriptorFor(id(2), 'original'));
    expect(confirmed?.url).toBe('file:///cache/seed-2-original.flac');
    expect(index.row(2)?.checkedAt).toBe(Date.now());
    expect(cache.playback(id(2), 'original')?.url).toBe('file:///cache/seed-2-original.flac');

    // Different fileId (e.g. Dolby Atmos): confirm returns null so playback streams the new file.
    expect(cache.confirm(id(3), 'original', descriptorFor(id(3), 'original', id(999)))).toBeNull();
  });

  it('drops in-flight streams and file adoptions when a track is forgotten or all copies are rechecked', async () => {
    const { cache, index, files, streams, source, play, settle } = await setup({ native: true });
    // 1) A stream already handed to the native engine completes after forget(track): it must be discarded.
    const key1 = play(1)!;
    cache.forget([id(1)]);
    const uri1 = streams.complete(key1, 1000);
    await settle();
    expect(index.row(1)).toBeUndefined();
    expect(files.discardedOutside).toContain(uri1);

    // 2) An adoption paused on track metadata lookup is cancelled by forget(track).
    const deferred2 = Promise.withResolvers<TrackSummary>();
    source.track.mockImplementationOnce(() => deferred2.promise);
    const key2 = play(2)!;
    streams.complete(key2, 1000);
    await Promise.resolve();
    cache.forget([id(2)]);
    deferred2.resolve(track(2));
    await settle();
    expect(index.row(2)).toBeUndefined();
    // A cancelled summary must not start a cover download either.
    expect(files.disk.size).toBe(0);

    // 3) An adoption paused on track metadata lookup is also cancelled by recheckAll().
    const deferred3 = Promise.withResolvers<TrackSummary>();
    source.track.mockImplementationOnce(() => deferred3.promise);
    const key3 = play(3)!;
    streams.complete(key3, 1000);
    await Promise.resolve();
    cache.recheckAll();
    deferred3.resolve(track(3));
    await settle();
    expect(index.row(3)).toBeUndefined();
    expect(files.disk.size).toBe(0);
  });

  it('scopes native stream keys by account and clears the native cache on clear() and forgetAccount()', async () => {
    const desc = descriptorFor(id(1), 'original');
    expect(streamKeyOf(desc, 'https://a|u1')).not.toBe(streamKeyOf(desc, 'https://b|u2'));
    expect(streamKeyOf(desc, 'https://a|u1')).toBe(`https://a|u1:${desc.fileId}:${desc.profile}`);

    const files = new FakeFiles();
    const index = new MemoryIndex('https://a|u1');
    const streams = new FakeStreams(files);
    const cache = new StreamingCache({
      account: 'https://a|u1',
      index, files, network: new FakeNetwork(), source: new FakeSource(), downloaded: () => false, settleMs: 0, streams,
      settings: { limitBytes: 1_000_000, wifiQuality: 'original', cellularQuality: 'high' },
    });
    await cache.start();
    expect(cache.streamKey(entry(1), 'original', desc)).toBe(`https://a|u1:${desc.fileId}:${desc.profile}`);

    cache.clear();
    expect(streams.cleared).toEqual(['https://a|u1:']);

    cache.forgetAccount('https://b|u2');
    expect(streams.cleared).toEqual(['https://a|u1:', 'https://b|u2:']);
    cache.dispose();
  });

  it('coalesces markPlayed persistence writes across rapid track switches and flushes on dispose', async () => {
    const files = new FakeFiles();
    const index = new MemoryIndex();
    const seed = [row(1), row(2), row(3)];
    index.put(seed);
    for (const item of seed) files.disk.set(item.file, item.bytes);
    const putSpy = vi.spyOn(index, 'put');
    const cache = new StreamingCache({
      index, files, network: new FakeNetwork(), source: new FakeSource(), downloaded: () => false,
      markPlayedDelayMs: 500,
      settings: { limitBytes: 1_000_000, wifiQuality: 'original', cellularQuality: 'high' },
    });
    await cache.start();
    putSpy.mockClear();

    cache.setOutlook(outlook('active', 1, 2));
    vi.advanceTimersByTime(200);
    cache.setOutlook(outlook('active', 2, 3));
    expect(putSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(500);
    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(putSpy.mock.calls[0]![0].map(item => item.trackId).sort()).toEqual([id(1), id(2)].sort());

    putSpy.mockClear();
    cache.setOutlook(outlook('active', 3));
    expect(putSpy).not.toHaveBeenCalled();
    cache.dispose();
    expect(putSpy).toHaveBeenCalledTimes(1);
    expect(putSpy.mock.calls[0]![0].map(item => item.trackId)).toEqual([id(3)]);
  });

  it('yields between file deletions during large evictions', async () => {
    const seed = Array.from({ length: 40 }, (_, i) => row(i + 1, { playedAt: i + 1 }));
    const { cache, files } = await setup({ seed, online: false });
    cache.clear();
    // First chunk of 16 deleted synchronously; remaining 24 yielded across subsequent turns.
    expect(files.disk.size).toBe(24);
    await vi.advanceTimersToNextTimerAsync();
    expect(files.disk.size).toBe(8);
    await vi.advanceTimersToNextTimerAsync();
    expect(files.disk.size).toBe(0);
    cache.dispose();
  });
});

describe('StreamingCache cancellation and cleanup', () => {
  it('frees the slot, advances the queue and schedules retry when fetch temp deletion throws', async () => {
    const { cache, index, files, source, settle, finish } = await setup();
    let failRemove = true;
    const baseRemove = files.remove.bind(files);
    files.remove = (name: string) => {
      if (failRemove && name === 'file-1.flac') throw new Error('EACCES');
      baseRemove(name);
    };

    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    files.fetches[0]!.complete(500, 1000);
    await settle();

    // Freed slot starts track 1 immediately rather than stalling the queue.
    expect(source.describes).toEqual(['2:original', '3:original', '1:original']);
    expect(index.row(2)).toBeUndefined();

    failRemove = false;
    await finish();
    await vi.advanceTimersByTimeAsync(15_000);
    await finish();
    expect(source.describes.filter(item => item === '2:original')).toHaveLength(2);
    expect(index.tracks()).toEqual([1, 2, 3]);
    cache.dispose();
  });

  it('absorbs failed best-effort cleanup in keepStream, streamEnded and native adopt failure', async () => {
    const { cache, index, files, source, streams, settle, play } = await setup({ native: true, settings: { limitBytes: 2000 } });
    files.verifyAudio = vi.fn().mockRejectedValueOnce(new Error('invalid audio'));
    const baseRemove = files.remove.bind(files);
    files.remove = (name: string) => {
      if (name === 'file-1.flac') throw new Error('unlink busy');
      baseRemove(name);
    };
    const baseDiscard = files.discardOutside.bind(files);
    files.discardOutside = (uri: string) => {
      if (uri.includes('stranger') || uri.includes(id(702)) || uri.includes(id(704))) throw new Error('discard busy');
      baseDiscard(uri);
    };

    streams.complete('stranger:original', 500);
    streams.complete(play(2)!, 5000);
    streams.complete(play(1)!, 1000);
    await settle();
    expect(index.tracks()).toEqual([]);

    // Native adopt failure still rejects download, frees slot and retries even when discardOutside throws.
    const baseAdopt = files.adopt.bind(files);
    let failAdopt = true;
    files.adopt = (uri: string, name: string) => {
      if (failAdopt && uri.includes(id(704))) throw new Error('adopt failed');
      return baseAdopt(uri, name);
    };
    cache.setOutlook(outlook('active', 3, 4));
    await settle();
    streams.complete(keyOf(4), 1000);
    await settle();
    expect(index.row(4)).toBeUndefined();

    failAdopt = false;
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(source.describes.filter(item => item === '4:original')).toHaveLength(2);
    streams.complete(keyOf(4), 1000);
    await settle();
    expect(index.tracks()).toEqual([4]);
    cache.dispose();
  });

  it('removes classic partials on unsettled cancel and late writes, continuing if removal throws', async () => {
    const files = new FakeFiles();
    let resolveLate: ((value: { written: number; total: number }) => void) | null = null;
    let firstPartial = '';
    const baseFetch = files.fetch.bind(files);
    files.fetch = (url: string, name: string) => {
      if (url.includes(id(702)) || url.includes(id(703))) {
        files.disk.set(name, 300);
        if (url.includes(id(702))) firstPartial = name;
        return {
          done: url.includes(id(702)) ? new Promise(resolve => { resolveLate = resolve; }) : new Promise(() => undefined),
          cancel: () => undefined,
        };
      }
      return baseFetch(url, name);
    };
    const baseRemove = files.remove.bind(files);
    let throwOnFirst = true;
    files.remove = (name: string) => {
      if (throwOnFirst && name === firstPartial) throw new Error('EBUSY');
      baseRemove(name);
    };

    const { cache, index, source, settle, finish } = await setup({ files });
    cache.setOutlook(outlook('active', 1, 2, 3));
    await settle();
    expect(files.disk.has('file-1.flac')).toBe(true);
    expect(files.disk.has('file-2.flac')).toBe(true);

    // Track 2's partial removal throws, but track 3's unsettled partial is still removed immediately and queue advances.
    cache.setOutlook(outlook('active', 1, 4, 5));
    await settle();
    expect(files.disk.has('file-2.flac')).toBe(false);
    expect(source.describes).toContain('4:original');
    expect(source.describes).toContain('5:original');

    // Track 2's late writer recreates the file and resolves: late cleanup deletes it without committing.
    throwOnFirst = false;
    files.disk.set(firstPartial, 1000);
    resolveLate!({ written: 1000, total: 1000 });
    await settle();
    expect(files.disk.has(firstPartial)).toBe(false);
    expect(index.row(2)).toBeUndefined();

    await finish();
    expect(index.tracks()).toEqual([1, 4, 5]);
    cache.dispose();
  });

  it('protects replacement, active, taken and post-commit files from cancelled writers and reentrant notifications', async () => {
    // 1) Cancelled high-quality fetch settling late deletes only its stale file, preserving the original replacement.
    const files = new FakeFiles();
    let resolveStale: ((value: { written: number; total: number }) => void) | null = null;
    let staleName = '';
    const baseFetch = files.fetch.bind(files);
    files.fetch = (url: string, name: string) => {
      if (url.includes('/aac_256')) {
        staleName = name;
        files.disk.set(name, 300);
        return { done: new Promise(resolve => { resolveStale = resolve; }), cancel: () => undefined };
      }
      return baseFetch(url, name);
    };
    const replaced = await setup({ files });
    replaced.network.set('cellular');
    replaced.cache.setOutlook(outlook('active', 1, 2));
    await replaced.settle();
    replaced.network.set('wifi');
    await replaced.settle();
    expect(files.disk.has(staleName)).toBe(false);
    await replaced.finish();
    const kept = replaced.index.row(2, 'original')!;
    files.disk.set(staleName, 1000);
    resolveStale!({ written: 1000, total: 1000 });
    await replaced.settle();
    expect(files.disk.has(staleName)).toBe(false);
    expect(files.disk.has(kept.file)).toBe(true);
    expect(replaced.index.row(2, 'original')).toEqual(kept);
    replaced.cache.dispose();

    // 2) Reentrant clear() on active track retires its committed file; reentrant take() preserves it on disk.
    const active = await setup();
    let cleared = false;
    active.cache.onFilesChanged(trackId => {
      if (!cleared && trackId === id(1)) {
        cleared = true;
        active.cache.clear();
      }
    });
    active.cache.setOutlook(outlook('active', 1));
    await active.settle();
    const activeFile = active.files.fetches[0]!.name;
    active.files.fetches[0]!.complete();
    await active.settle();
    expect(active.files.disk.has(activeFile)).toBe(true);
    active.cache.setOutlook(outlook('active', 9));
    await active.settle();
    expect(active.files.disk.has(activeFile)).toBe(false);
    active.cache.dispose();

    const taken = await setup();
    let handed: { uri: string; bytes: number } | null = null;
    taken.cache.onFilesChanged(trackId => {
      if (!handed && trackId === id(2)) handed = taken.cache.take(id(2), { fileId: id(702), profile: 'original' });
    });
    taken.cache.setOutlook(outlook('active', 1, 2));
    await taken.settle();
    const takenFile = taken.files.fetches[0]!.name;
    taken.files.fetches[0]!.complete();
    await taken.settle();
    expect(handed).toEqual({ uri: `file:///cache/${takenFile}`, bytes: 1000 });
    expect(taken.files.disk.has(takenFile)).toBe(true);
    taken.cache.dispose();

    // 3) Post-commit listener throw in void fetch preserves the committed file, advances the queue and does not reject unobserved.
    const postCommit = await setup();
    postCommit.cache.onFilesChanged(trackId => {
      if (trackId === id(2)) throw new Error('listener boom');
    });
    postCommit.cache.setOutlook(outlook('active', 1, 2, 3));
    await postCommit.settle();
    const committedFile = postCommit.files.fetches[0]!.name;
    postCommit.files.fetches[0]!.complete();
    await postCommit.settle();
    expect(postCommit.index.row(2)?.file).toBe(committedFile);
    expect(postCommit.files.disk.has(committedFile)).toBe(true);
    expect(postCommit.source.describes).toEqual(['2:original', '3:original', '1:original']);
    postCommit.cache.dispose();
  });

  it('spares native shared streams on cancel and still propagates transfer.cancel and explicit delete errors', async () => {
    // 1) Native shared stream continues after prefetch cancel and is still kept on completion.
    const shared = await setup({ native: true });
    shared.cache.setOutlook(outlook('active', 1, 2));
    await shared.settle();
    shared.cache.setOutlook(outlook('active', 1, 5));
    await shared.settle();
    expect(shared.streams.cancelled).toContain(keyOf(2));
    expect(shared.files.discardedOutside).toEqual([]);
    shared.streams.complete(keyOf(2), 1000);
    await shared.settle();
    expect(shared.index.row(2)).toBeDefined();
    shared.cache.dispose();

    // 2) transfer.cancel error still propagates (unmasked by partial cleanup); explicit clear() delete error propagates.
    const files = new FakeFiles();
    let track2Partial = '';
    files.fetch = (url: string, name: string) => {
      const isTrack2 = url.includes(id(702));
      if (isTrack2) track2Partial = name;
      files.disk.set(name, 200);
      return {
        done: new Promise(() => undefined),
        cancel: () => { if (isTrack2) throw new Error('cancel failed'); },
      };
    };
    const cancelCase = await setup({ files });
    cancelCase.cache.setOutlook(outlook('active', 1, 2));
    await cancelCase.settle();
    expect(() => cancelCase.cache.forget([id(2)])).toThrow('cancel failed');
    expect(files.disk.has(track2Partial)).toBe(false);
    cancelCase.cache.dispose();

    const clearCase = await setup({ seed: [row(5)], online: false });
    clearCase.files.remove = () => { throw new Error('explicit delete failed'); };
    expect(() => clearCase.cache.clear()).toThrow('explicit delete failed');
    clearCase.cache.dispose();
  });

  it('catches replaced-file delete failure in keepStream, warns redacted, preserves the committed copy, advances pump and avoids retries', async () => {
    const oldCopy = row(1, { fileId: id(999), bytes: 1000, playedAt: 50 });
    const evictable = row(10, { bytes: 1000, playedAt: 10 });
    const { cache, index, files, source, streams, settle } = await setup({
      native: true,
      seed: [oldCopy, evictable],
      settings: { limitBytes: 2000 },
    });
    const baseRemove = files.remove.bind(files);
    files.remove = (name: string) => {
      if (name === oldCopy.file) throw new Error(`EBUSY removing ${name} https://music.test/api/v1/stream/${id(701)}?sig=secret`);
      baseRemove(name);
    };
    const trackGate = Promise.withResolvers<TrackSummary>();
    source.track.mockImplementationOnce(() => trackGate.promise);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const key1 = cache.streamKey(entry(1), 'original', descriptorFor(id(1), 'original', id(701), 1500))!;
      streams.complete(key1, 1500);
      await Promise.resolve();
      // Playback moves off track 1 before record() discards oldCopy.file.
      cache.setOutlook(outlook('active', 2, 3));
      await settle();
      trackGate.resolve(track(1));
      await settle();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain('[cache]');
      expect(String(warn.mock.calls[0]?.[1])).toContain('EBUSY');
      expect(String(warn.mock.calls[0]?.[1])).not.toContain('sig=secret');
      const committed = index.row(1);
      expect(committed?.fileId).toBe(id(701));
      expect(files.disk.has(committed!.file)).toBe(true);
      // pump() still ran after commit: 1500 + 1000 > 2000 evicted track 10 and started track 3.
      expect(index.row(10)).toBeUndefined();
      expect(files.disk.has(evictable.file)).toBe(false);
      expect(streams.active()).toContain(keyOf(3));
      // No retry loop for track 1.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(source.describes.filter(item => item.startsWith('1:'))).toEqual([]);
      expect(streams.prefetches.filter(item => item.key === key1)).toEqual([]);
    } finally {
      warn.mockRestore();
      cache.dispose();
    }
  });
});
