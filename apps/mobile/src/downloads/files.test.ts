import type { PlaybackDescriptor, StreamQuality, TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cacheFiles } from '../streamingCache/files';
import { StreamingCache, type CacheIndex, type CacheSource } from '../streamingCache/manager';
import type { CacheRow, Outlook } from '../streamingCache/model';
import { downloadFiles } from './files';
import { DownloadManager, type DownloadIndex, type DownloadSource } from './manager';
import type { CollectionRow, DownloadRow, NetworkKind } from './model';

type ProgressEvent = { bytesWritten: number | bigint; totalBytes: number | bigint };
type TaskOptions = {
  sessionType?: string;
  deferBackgroundSessionCompletion?: boolean;
  onProgress?: (event: ProgressEvent) => void;
};

interface MockDownloadTask {
  url: string;
  destination: { name: string; uri: string };
  options?: TaskOptions;
  runs: number;
  acknowledged: boolean;
  emit(bytesWritten: number | bigint, totalBytes: number | bigint): void;
  completeWithTerminalProgress(written: number): void;
}

const { disk, tasks, nextUuid, resetMockFs } = vi.hoisted(() => {
  const disk = new Map<string, number>();
  const tasks: MockDownloadTask[] = [];
  let seq = 0;
  const nextUuid = () => `id-${++seq}`;
  const resetMockFs = () => {
    disk.clear();
    tasks.length = 0;
    seq = 0;
  };
  return { disk, tasks, nextUuid, resetMockFs };
});

vi.mock('expo', () => ({ uuid: { v4: nextUuid } }));
vi.mock('expo-network', () => ({
  NetworkStateType: { NONE: 'NONE', WIFI: 'WIFI', CELLULAR: 'CELLULAR' },
  getNetworkStateAsync: vi.fn(),
  addNetworkStateListener: vi.fn(() => ({ remove: vi.fn() })),
}));
vi.mock('../../modules/folders', () => ({ fileSizes: async () => new Map(disk) }));
vi.mock('expo-file-system', () => {
  class Directory {
    readonly uri: string;
    constructor(base: string, name: string) { this.uri = `${base}/${name}`; }
    get exists() { return true; }
    create() {}
    list() { return [...disk.keys()].map(name => new File(this, name)); }
  }
  class File {
    readonly uri: string;
    readonly name: string;
    constructor(parentOrUri: Directory | string, name?: string) {
      this.name = typeof parentOrUri === 'string' ? (parentOrUri.split('/').pop() ?? '') : (name ?? '');
      this.uri = typeof parentOrUri === 'string' ? parentOrUri : `${parentOrUri.uri}/${this.name}`;
    }
    get exists() { return disk.has(this.name); }
    get size() { return disk.get(this.name) ?? 0; }
    delete() { disk.delete(this.name); }
    moveSync(target: File) {
      const size = disk.get(this.name) ?? 0;
      disk.delete(this.name);
      disk.set(target.name, size);
    }
    static async downloadFileAsync(_url: string, target: File) { disk.set(target.name, 10); }
  }
  class DownloadTask implements MockDownloadTask {
    state: 'idle' | 'active' | 'paused' | 'completed' | 'cancelled' = 'idle';
    runs = 0;
    acknowledged = false;
    private resolveRun: ((file: File | null) => void) | null = null;
    private rejectRun: ((error: Error) => void) | null = null;
    constructor(readonly url: string, readonly destination: File, readonly options?: TaskOptions) { tasks.push(this); }
    private finish(value: File | null, error?: Error) {
      const resolve = this.resolveRun;
      const reject = this.rejectRun;
      this.resolveRun = null;
      this.rejectRun = null;
      if (error) reject?.(error);
      else resolve?.(value);
    }
    downloadAsync(): Promise<File | null> {
      this.runs += 1;
      this.state = 'active';
      return new Promise((resolve, reject) => { this.resolveRun = resolve; this.rejectRun = reject; });
    }
    resumeAsync() { return this.downloadAsync(); }
    async pauseAsync() { this.state = 'paused'; this.finish(null); }
    cancel() { this.state = 'cancelled'; this.finish(null, new Error('cancelled')); }
    async acknowledgeBackgroundCompletionAsync() { this.acknowledged = true; }
    emit(bytesWritten: number | bigint, totalBytes: number | bigint) {
      this.options?.onProgress?.({ bytesWritten, totalBytes });
    }
    /** Mirrors Android FileSystemDownloadTask.kt + expo-file-system JS DownloadTask terminal progress. */
    completeWithTerminalProgress(written: number) {
      disk.set(this.destination.name, written);
      this.emit(BigInt(written), BigInt(written));
      this.emit(written, written);
      this.state = 'completed';
      this.finish(this.destination);
    }
  }
  return {
    Directory, File, DownloadTask,
    FileMode: { ReadOnly: 'r' },
    Paths: { document: 'file:///documents', cache: 'file:///cache', availableDiskSpace: 1e10, totalDiskSpace: 1e10 },
  };
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const albumId = id(900);
const settle = () => vi.advanceTimersByTimeAsync(0);

function track(n: number): TrackSummary {
  return {
    id: id(n), mbid: null, title: `Track ${n}`, artistCredit: 'Artist', artists: [], durationMs: 180_000,
    album: { id: albumId, title: 'Album', artwork: null },
    disc: 1, position: n, availability: 'server', liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
  };
}

function descriptor(trackId: string, opts: { fileId?: string; bytes?: number | null } = {}): PlaybackDescriptor {
  const { fileId = id(700), bytes = null } = opts;
  const transcoded = bytes === null;
  return {
    trackId, albumId, fileId, url: `/api/v1/stream/${fileId}${transcoded ? '/aac_256' : ''}?sig=x`,
    expiresAt: '2030-01-01T00:00:00.000Z', profile: transcoded ? 'aac_256' : 'original', transcoded,
    mime: transcoded ? 'audio/aac' : 'audio/flac', codec: transcoded ? 'aac' : 'flac',
    lossless: !transcoded, bitrate: transcoded ? 256 : null, sampleRate: 44100, bitDepth: transcoded ? null : 16,
    durationMs: 180_000, bytes,
    normalization: { trackGainDb: -4, albumGainDb: -5, trackPeak: 0.9, albumPeak: 0.95 },
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: bytes ?? 30_000_000, versionId: null },
    transcodeReason: transcoded ? 'quality' : null, timing: null,
  };
}

async function startDownload(describe: DownloadSource['describe'] = async trackId => descriptor(trackId)) {
  resetMockFs();
  const downloads = new Map<string, DownloadRow>();
  const collections = new Map<string, CollectionRow>();
  const index: DownloadIndex = {
    load: async () => ({ downloads: [...downloads.values()], collections: [...collections.values()], referenced: new Set() }),
    putDownloads: rows => { for (const row of rows) downloads.set(row.trackId, row); },
    removeDownloads: trackIds => { for (const trackId of trackIds) downloads.delete(trackId); },
    putCollection: row => { collections.set(row.id, row); },
    removeCollection: collectionId => { collections.delete(collectionId); },
    referencedFiles: () => new Set([...downloads.values()].flatMap(row => [row.file, row.art].filter((v): v is string => Boolean(v)))),
  };
  let networkKind: NetworkKind = 'wifi';
  const listeners = new Set<() => void>();
  const network = {
    kind: () => networkKind,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (kind: NetworkKind) => {
      networkKind = kind;
      for (const listener of listeners) listener();
    },
  };
  const source: DownloadSource = {
    describe,
    url: item => `https://music.test${item.url}`,
    artworkUrl: () => null,
    collection: async () => ({ tracks: [] }),
    summaries: async () => [],
    acquireTrack: async () => ({ items: [] }),
    acquireAlbum: async () => ({ items: [] }),
    lyrics: async () => null,
  };
  const manager = new DownloadManager({
    index,
    files: downloadFiles(),
    network,
    source,
    options: { quality: 'high', wifiOnly: true, capBytes: null, canFetch: false },
  });
  await manager.start();
  manager.setOnline(true);
  manager.addTrack(track(1));
  await settle();
  return { manager, downloads, network, task: tasks[0]! };
}

async function startCache(describe: CacheSource['describe'] = async trackId => descriptor(trackId), wifiQuality: StreamQuality = 'high') {
  resetMockFs();
  const rows = new Map<string, CacheRow>();
  const index: CacheIndex = {
    load: async () => [...rows.values()],
    put: next => { for (const row of next) rows.set(`${row.trackId}:${row.quality}`, row); },
    remove: gone => { for (const row of gone) rows.delete(`${row.trackId}:${row.quality}`); },
    others: async () => [],
    removeOthers: () => undefined,
    referencedFiles: async () => new Set([...rows.values()].flatMap(row => [row.file, row.art].filter((v): v is string => Boolean(v)))),
  };
  const cache = new StreamingCache({
    index,
    files: cacheFiles(),
    network: { kind: () => 'wifi', subscribe: () => () => undefined },
    source: { describe, url: item => `https://music.test${item.url}`, track: async () => track(1), artworkUrl: () => null },
    settings: { limitBytes: 50_000_000, wifiQuality, cellularQuality: 'high' },
    downloaded: () => false,
    settleMs: 0,
  });
  await cache.start();
  cache.setOnline(true);
  const outlook: Outlook = {
    role: 'active',
    current: { trackId: id(1), albumId, durationMs: 180_000, state: 'ready' },
    upcoming: [],
  };
  cache.setOutlook(outlook);
  await settle();
  return { cache, rows, task: tasks[0]! };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetMockFs();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('downloadFiles transfer total tracking', () => {
  it('rejects a 120000-byte truncated transcode on a 4000000-byte stream despite Android terminal progress', async () => {
    const { manager, downloads, task } = await startDownload();
    task.emit(8_192n, 4_000_000n);
    task.emit(120_000n, 4_000_000n);
    task.completeWithTerminalProgress(120_000);
    await settle();

    expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(downloads.get(id(1))).toMatchObject({ state: 'queued', file: null, bytes: null, error: 'The download was incomplete.' });
    expect(disk.has(task.destination.name)).toBe(false);
    expect(task.acknowledged).toBe(true);
  });

  it('accepts a complete transcode with known Content-Length', async () => {
    const { manager, downloads, task } = await startDownload();
    task.emit(120_000n, 4_000_000n);
    task.completeWithTerminalProgress(4_000_000);
    await settle();

    expect(manager.track(id(1))).toEqual({ state: 'done', bytes: 4_000_000, gone: false });
    expect(downloads.get(id(1))).toMatchObject({ state: 'done', file: task.destination.name, bytes: 4_000_000 });
    expect(disk.get(task.destination.name)).toBe(4_000_000);
  });

  it('preserves unknown Content-Length (-1) for live transcodes while still enforcing descriptor bytes on originals', async () => {
    const observed: [number, number][] = [];
    const running = downloadFiles().transfer('https://music.test/stream', 'live.aac', (written, total) => observed.push([written, total])).run();
    tasks[0]!.emit(8_192n, -1n);
    tasks[0]!.emit(120_000n, -1n);
    tasks[0]!.completeWithTerminalProgress(250_000);
    expect(await running).toBe(250_000);
    expect(observed).toEqual([[8_192, -1], [120_000, -1], [250_000, -1], [250_000, -1]]);

    const transcode = await startDownload();
    transcode.task.emit(120_000n, -1n);
    transcode.task.completeWithTerminalProgress(250_000);
    await settle();
    expect(transcode.manager.track(id(1))).toEqual({ state: 'done', bytes: 250_000, gone: false });

    const original = await startDownload(async trackId => descriptor(trackId, { bytes: 4_000_000 }));
    original.task.emit(120_000n, -1n);
    original.task.completeWithTerminalProgress(120_000);
    await settle();
    expect(original.manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(original.task.destination.name)).toBe(false);
  });

  it('rejects over-delivered streams whose disk size exceeds the announced Content-Length', async () => {
    const { manager, task } = await startDownload();
    task.emit(800n, 1_000n);
    task.emit(1_200n, 1_000n);
    task.completeWithTerminalProgress(1_200);
    await settle();

    expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(task.destination.name)).toBe(false);
  });

  it('accepts a single-chunk file when the only progress event has bytesWritten === totalBytes', async () => {
    const { manager, task } = await startDownload();
    task.completeWithTerminalProgress(500);
    await settle();

    expect(manager.track(id(1))).toEqual({ state: 'done', bytes: 500, gone: false });
  });

  it('preserves announced length across Wi-Fi pause and resume: accepts complete resumes and rejects truncated or 0-byte resumes', async () => {
    const pauseAndResume = async (initialTotal: bigint) => {
      const env = await startDownload();
      env.task.emit(100_000n, initialTotal);
      env.network.set('cellular');
      await settle();
      env.network.set('wifi');
      await settle();
      expect(env.task.runs).toBe(2);
      return env;
    };

    // 1. Complete resume
    const complete = await pauseAndResume(4_000_000n);
    complete.task.emit(2_000_000n, 4_000_000n);
    complete.task.completeWithTerminalProgress(4_000_000);
    await settle();
    expect(complete.manager.track(id(1))).toEqual({ state: 'done', bytes: 4_000_000, gone: false });

    // 2. Truncated after resume with 0 new bytes written (only terminal progress fires on resume)
    const zeroResume = await pauseAndResume(4_000_000n);
    zeroResume.task.completeWithTerminalProgress(100_000);
    await settle();
    expect(zeroResume.manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(zeroResume.task.destination.name)).toBe(false);

    // 3. Truncated after resume with additional bytes written before early EOF
    const partialResume = await pauseAndResume(4_000_000n);
    partialResume.task.emit(120_000n, 4_000_000n);
    partialResume.task.completeWithTerminalProgress(120_000);
    await settle();
    expect(partialResume.manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(partialResume.task.destination.name)).toBe(false);

    // 4. Unknown length before and after pause completes cleanly
    const unknownResume = await pauseAndResume(-1n);
    unknownResume.task.emit(200_000n, -1n);
    unknownResume.task.completeWithTerminalProgress(250_000);
    await settle();
    expect(unknownResume.manager.track(id(1))).toEqual({ state: 'done', bytes: 250_000, gone: false });

    // 5. Unknown length before pause, known Content-Length after resume, then truncated
    const unknownThenKnown = await pauseAndResume(-1n);
    unknownThenKnown.task.emit(120_000n, 4_000_000n);
    unknownThenKnown.task.completeWithTerminalProgress(120_000);
    await settle();
    expect(unknownThenKnown.manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(unknownThenKnown.task.destination.name)).toBe(false);
  });

  it('keeps the existing playable file when a replacement transcode is truncated, and accepts a smaller complete replacement', async () => {
    let currentFileId = id(700);
    const { manager, downloads, task: initial } = await startDownload(async trackId => descriptor(trackId, { fileId: currentFileId }));
    initial.emit(120_000n, 4_000_000n);
    initial.completeWithTerminalProgress(4_000_000);
    await settle();
    expect(manager.track(id(1))).toEqual({ state: 'done', bytes: 4_000_000, gone: false });

    // Server replaces the file; first replacement attempt truncates at 120000 / 3000000.
    currentFileId = id(701);
    manager.confirm(id(1), descriptor(id(1), { fileId: currentFileId }));
    await settle();
    const truncatedReplacement = tasks[1]!;
    truncatedReplacement.emit(120_000n, 3_000_000n);
    truncatedReplacement.completeWithTerminalProgress(120_000);
    await settle();
    expect(disk.has(truncatedReplacement.destination.name)).toBe(false);
    expect(disk.get(initial.destination.name)).toBe(4_000_000);
    expect(downloads.get(id(1))).toMatchObject({ file: initial.destination.name, bytes: 4_000_000 });
    expect(manager.playback(id(1))?.url).toBe(initial.destination.uri);

    // Retry delivers a smaller complete replacement (500000 bytes).
    await vi.advanceTimersByTimeAsync(15_000);
    const goodReplacement = tasks[2]!;
    goodReplacement.emit(100_000n, 500_000n);
    goodReplacement.completeWithTerminalProgress(500_000);
    await settle();
    expect(disk.has(initial.destination.name)).toBe(false);
    expect(disk.get(goodReplacement.destination.name)).toBe(500_000);
    expect(downloads.get(id(1))).toMatchObject({ state: 'done', file: goodReplacement.destination.name, bytes: 500_000 });
  });
});

describe('cacheFiles transfer total tracking', () => {
  it('rejects a 120000-byte truncated transcode on a 4000000-byte stream despite Android terminal progress', async () => {
    const { cache, rows, task } = await startCache();
    task.emit(8_192n, 4_000_000n);
    task.emit(120_000n, 4_000_000n);
    task.completeWithTerminalProgress(120_000);
    await settle();

    expect(rows.size).toBe(0);
    expect(cache.playback(id(1), 'high')).toBeNull();
    expect(disk.has(task.destination.name)).toBe(false);
  });

  it('accepts a complete transcode with known Content-Length', async () => {
    const { cache, rows, task } = await startCache();
    task.emit(120_000n, 4_000_000n);
    task.completeWithTerminalProgress(4_000_000);
    await settle();

    expect(rows.get(`${id(1)}:high`)).toMatchObject({ file: task.destination.name, bytes: 4_000_000 });
    expect(cache.playback(id(1), 'high')?.url).toBe(task.destination.uri);
    expect(disk.get(task.destination.name)).toBe(4_000_000);
  });

  it('preserves unknown Content-Length (-1) for live transcodes while still enforcing descriptor bytes on originals', async () => {
    const { done } = cacheFiles().fetch('https://music.test/stream', 'live.aac');
    tasks[0]!.emit(8_192n, -1n);
    tasks[0]!.emit(120_000n, -1n);
    tasks[0]!.completeWithTerminalProgress(250_000);
    expect(await done).toEqual({ written: 250_000, total: -1 });

    const transcode = await startCache();
    transcode.task.emit(120_000n, -1n);
    transcode.task.completeWithTerminalProgress(250_000);
    await settle();
    expect(transcode.rows.get(`${id(1)}:high`)).toMatchObject({ bytes: 250_000 });

    const original = await startCache(async trackId => descriptor(trackId, { bytes: 4_000_000 }), 'original');
    original.task.emit(120_000n, -1n);
    original.task.completeWithTerminalProgress(120_000);
    await settle();
    expect(original.rows.size).toBe(0);
    expect(disk.has(original.task.destination.name)).toBe(false);
  });

  it('rejects over-delivered streams whose disk size exceeds the announced Content-Length', async () => {
    const { rows, task } = await startCache();
    task.emit(800n, 1_000n);
    task.emit(1_200n, 1_000n);
    task.completeWithTerminalProgress(1_200);
    await settle();

    expect(rows.size).toBe(0);
    expect(disk.has(task.destination.name)).toBe(false);
  });

  it('accepts a single-chunk file when the only progress event has bytesWritten === totalBytes', async () => {
    const { rows, task } = await startCache();
    task.completeWithTerminalProgress(500);
    await settle();

    expect(rows.get(`${id(1)}:high`)).toMatchObject({ bytes: 500 });
  });

  it('preserves an existing cached copy when a replacement fetch is truncated and replaces it when complete', async () => {
    const { cache, rows, task: initial } = await startCache();
    initial.emit(120_000n, 4_000_000n);
    initial.completeWithTerminalProgress(4_000_000);
    await settle();
    expect(rows.get(`${id(1)}:high`)).toMatchObject({ file: initial.destination.name, bytes: 4_000_000 });

    // Upgrade quality to original (served as a transcode here) — truncated fetch must keep the existing high copy.
    cache.setSettings({ wifiQuality: 'original' });
    await settle();
    const truncated = tasks[1]!;
    truncated.emit(120_000n, 8_000_000n);
    truncated.completeWithTerminalProgress(120_000);
    await settle();
    expect(disk.has(truncated.destination.name)).toBe(false);
    expect(rows.get(`${id(1)}:high`)).toMatchObject({ file: initial.destination.name, bytes: 4_000_000 });
    expect(rows.has(`${id(1)}:original`)).toBe(false);
    expect(cache.playback(id(1), 'high')?.url).toBe(initial.destination.uri);

    // Retry delivers a complete smaller replacement (500000 bytes).
    await vi.advanceTimersByTimeAsync(15_000);
    const complete = tasks[2]!;
    complete.emit(100_000n, 500_000n);
    complete.completeWithTerminalProgress(500_000);
    await settle();
    expect(rows.get(`${id(1)}:original`)).toMatchObject({ file: complete.destination.name, bytes: 500_000 });
    expect(rows.has(`${id(1)}:high`)).toBe(false);
    expect(disk.get(complete.destination.name)).toBe(500_000);
  });
});
