import type { PlaybackDescriptor, StreamQuality, TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cacheFiles } from './files';
import { StreamingCache, type CacheIndex, type CacheSource } from './manager';
import type { CacheRow, Outlook } from './model';

type ProgressEvent = { bytesWritten: number | bigint; totalBytes: number | bigint };
type TaskOptions = {
  sessionType?: string;
  onProgress?: (event: ProgressEvent) => void;
};

const { disk, tasks, resetMockFs } = vi.hoisted(() => {
  const disk = new Map<string, number>();
  const tasks: MockDownloadTask[] = [];
  interface MockDownloadTask {
    url: string;
    destination: { name: string; uri: string };
    options?: TaskOptions;
    emit(bytesWritten: number | bigint, totalBytes: number | bigint): void;
    completeWithTerminalProgress(written: number): void;
  }
  const resetMockFs = () => {
    disk.clear();
    tasks.length = 0;
  };
  return { disk, tasks, resetMockFs };
});

vi.mock('expo', () => ({ uuid: { v4: () => `id-${tasks.length + disk.size + 1}-${Math.random().toString(36).slice(2, 8)}` } }));
vi.mock('../../modules/folders', () => ({ fileSizes: async () => new Map(disk) }));
vi.mock('expo-file-system', () => {
  class Directory {
    readonly uri: string;
    constructor(base: string, name: string) {
      this.uri = `${base}/${name}`;
    }
    get exists() {
      return true;
    }
    create() {}
    list() {
      return [...disk.keys()].map(name => new File(this, name));
    }
  }
  class File {
    readonly uri: string;
    readonly name: string;
    constructor(parentOrUri: Directory | string, name?: string) {
      if (typeof parentOrUri === 'string') {
        this.uri = parentOrUri;
        this.name = parentOrUri.split('/').pop() ?? '';
      } else {
        this.name = name ?? '';
        this.uri = `${parentOrUri.uri}/${this.name}`;
      }
    }
    get exists() {
      return disk.has(this.name);
    }
    get size() {
      return disk.get(this.name) ?? 0;
    }
    delete() {
      disk.delete(this.name);
    }
    moveSync(target: File) {
      const size = disk.get(this.name) ?? 0;
      disk.delete(this.name);
      disk.set(target.name, size);
    }
    static async downloadFileAsync(_url: string, target: File) {
      disk.set(target.name, 10);
    }
  }
  class DownloadTask {
    private resolveRun: ((file: File | null) => void) | null = null;
    private rejectRun: ((error: Error) => void) | null = null;
    constructor(readonly url: string, readonly destination: File, readonly options?: TaskOptions) {
      tasks.push(this);
    }
    downloadAsync(): Promise<File | null> {
      return new Promise((resolve, reject) => {
        this.resolveRun = resolve;
        this.rejectRun = reject;
      });
    }
    cancel(): void {
      this.rejectRun?.(new Error('cancelled'));
      this.resolveRun = null;
      this.rejectRun = null;
    }
    emit(bytesWritten: number | bigint, totalBytes: number | bigint): void {
      this.options?.onProgress?.({ bytesWritten, totalBytes });
    }
    /** Mirrors Android FileSystemDownloadTask.kt + expo-file-system JS DownloadTask terminal progress. */
    completeWithTerminalProgress(written: number): void {
      disk.set(this.destination.name, written);
      this.emit(BigInt(written), BigInt(written));
      this.emit(written, written);
      this.resolveRun?.(this.destination);
      this.resolveRun = null;
      this.rejectRun = null;
    }
  }
  return {
    Directory,
    File,
    DownloadTask,
    FileMode: { ReadOnly: 'r' },
    Paths: { cache: 'file:///cache', availableDiskSpace: 1e10 },
  };
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const albumId = id(900);

function track(n: number): TrackSummary {
  return {
    id: id(n), mbid: null, title: `Track ${n}`, artistCredit: 'Artist', artists: [], durationMs: 180_000,
    album: { id: albumId, title: 'Album', artwork: null },
    disc: 1, position: n, availability: 'server', liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
  };
}

function transcodeDescriptor(trackId: string, fileId = id(700)): PlaybackDescriptor {
  return {
    trackId, albumId, fileId, url: `/api/v1/stream/${fileId}/aac_256?sig=x`, expiresAt: '2030-01-01T00:00:00.000Z',
    profile: 'aac_256', transcoded: true, mime: 'audio/aac', codec: 'aac', lossless: false, bitrate: 256, sampleRate: 44100,
    bitDepth: null, durationMs: 180_000, bytes: null,
    normalization: { trackGainDb: -4, albumGainDb: -5, trackPeak: 0.9, albumPeak: 0.95 },
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 30_000_000, versionId: null },
    transcodeReason: 'quality', timing: null,
  };
}

function originalDescriptor(trackId: string, fileId = id(700), bytes = 4_000_000): PlaybackDescriptor {
  return {
    trackId, albumId, fileId, url: `/api/v1/stream/${fileId}?sig=x`, expiresAt: '2030-01-01T00:00:00.000Z',
    profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100,
    bitDepth: 16, durationMs: 180_000, bytes,
    normalization: { trackGainDb: -4, albumGainDb: -5, trackPeak: 0.9, albumPeak: 0.95 },
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes, versionId: null },
    transcodeReason: null, timing: null,
  };
}

async function setupCache(describe: CacheSource['describe'], wifiQuality: StreamQuality = 'high') {
  const rows = new Map<string, CacheRow>();
  const index: CacheIndex = {
    load: async () => [...rows.values()],
    put: next => { for (const row of next) rows.set(`${row.trackId}:${row.quality}`, row); },
    remove: gone => { for (const row of gone) rows.delete(`${row.trackId}:${row.quality}`); },
    others: async () => [],
    removeOthers: () => undefined,
    referencedFiles: async () => new Set([...rows.values()].flatMap(row => [row.file, row.art].filter((v): v is string => Boolean(v)))),
  };
  const source: CacheSource = {
    describe,
    url: descriptor => `https://music.test${descriptor.url}`,
    track: async () => track(1),
    artworkUrl: () => null,
  };
  const cache = new StreamingCache({
    index,
    files: cacheFiles(),
    network: { kind: () => 'wifi', subscribe: () => () => undefined },
    source,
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
  const settle = () => vi.advanceTimersByTimeAsync(0);
  await settle();
  return { cache, rows, settle };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetMockFs();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('cacheFiles transfer total tracking', () => {
  it('rejects a 120000-byte truncated transcode on a 4000000-byte stream despite Android terminal progress', async () => {
    const { cache, rows, settle } = await setupCache(async trackId => transcodeDescriptor(trackId));

    const task = tasks[0]!;
    task.emit(8_192n, 4_000_000n);
    task.emit(120_000n, 4_000_000n);
    task.completeWithTerminalProgress(120_000);
    await settle();

    expect(rows.size).toBe(0);
    expect(cache.playback(id(1), 'high')).toBeNull();
    expect(disk.has(task.destination.name)).toBe(false);
  });

  it('accepts a complete transcode with known Content-Length', async () => {
    const { cache, rows, settle } = await setupCache(async trackId => transcodeDescriptor(trackId));

    const task = tasks[0]!;
    task.emit(120_000n, 4_000_000n);
    task.completeWithTerminalProgress(4_000_000);
    await settle();

    expect(rows.get(`${id(1)}:high`)).toMatchObject({ file: task.destination.name, bytes: 4_000_000 });
    expect(cache.playback(id(1), 'high')?.url).toBe(task.destination.uri);
    expect(disk.get(task.destination.name)).toBe(4_000_000);
  });

  it('preserves unknown Content-Length (-1) for live transcodes while still enforcing descriptor bytes on originals', async () => {
    const files = cacheFiles();
    const { done } = files.fetch('https://music.test/stream', 'live.aac');
    tasks[0]!.emit(8_192n, -1n);
    tasks[0]!.emit(120_000n, -1n);
    tasks[0]!.completeWithTerminalProgress(250_000);
    expect(await done).toEqual({ written: 250_000, total: -1 });

    resetMockFs();
    const transcode = await setupCache(async trackId => transcodeDescriptor(trackId));
    tasks[0]!.emit(120_000n, -1n);
    tasks[0]!.completeWithTerminalProgress(250_000);
    await transcode.settle();
    expect(transcode.rows.get(`${id(1)}:high`)).toMatchObject({ bytes: 250_000 });

    resetMockFs();
    const original = await setupCache(async trackId => originalDescriptor(trackId, id(700), 4_000_000), 'original');
    tasks[0]!.emit(120_000n, -1n);
    tasks[0]!.completeWithTerminalProgress(120_000);
    await original.settle();
    expect(original.rows.size).toBe(0);
    expect(disk.has(tasks[0]!.destination.name)).toBe(false);
  });

  it('rejects over-delivered streams whose disk size exceeds the announced Content-Length', async () => {
    const { rows, settle } = await setupCache(async trackId => transcodeDescriptor(trackId));

    const task = tasks[0]!;
    task.emit(800n, 1_000n);
    task.emit(1_200n, 1_000n);
    task.completeWithTerminalProgress(1_200);
    await settle();

    expect(rows.size).toBe(0);
    expect(disk.has(task.destination.name)).toBe(false);
  });

  it('accepts a single-chunk file when the only progress event has bytesWritten === totalBytes', async () => {
    const { rows, settle } = await setupCache(async trackId => transcodeDescriptor(trackId));

    tasks[0]!.completeWithTerminalProgress(500);
    await settle();

    expect(rows.get(`${id(1)}:high`)).toMatchObject({ bytes: 500 });
  });

  it('preserves an existing cached copy when a replacement fetch is truncated and replaces it when complete', async () => {
    const { cache, rows, settle } = await setupCache(async trackId => transcodeDescriptor(trackId, id(700)));
    const initial = tasks[0]!;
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
