import type { PlaybackDescriptor, TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadFiles } from './files';
import { DownloadManager, type DownloadIndex, type DownloadSource } from './manager';
import type { CollectionRow, DownloadRow, NetworkKind } from './model';

type ProgressEvent = { bytesWritten: number | bigint; totalBytes: number | bigint };
type TaskOptions = {
  sessionType?: string;
  deferBackgroundSessionCompletion?: boolean;
  onProgress?: (event: ProgressEvent) => void;
};

const { disk, tasks, resetMockFs } = vi.hoisted(() => {
  const disk = new Map<string, number>();
  const tasks: MockDownloadTask[] = [];
  interface MockDownloadTask {
    url: string;
    destination: { name: string; uri: string };
    options?: TaskOptions;
    runs: number;
    acknowledged: boolean;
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
vi.mock('expo-network', () => ({
  NetworkStateType: { NONE: 'NONE', WIFI: 'WIFI', CELLULAR: 'CELLULAR' },
  getNetworkStateAsync: vi.fn(),
  addNetworkStateListener: vi.fn(() => ({ remove: vi.fn() })),
}));
vi.mock('../../modules/folders', () => ({ fileSizes: async () => new Map(disk) }));
vi.mock('expo-file-system', async () => {
  // Reuse the hoisted classes so instanceof File checks in files.ts work.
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
    state: 'idle' | 'active' | 'paused' | 'completed' | 'cancelled' = 'idle';
    runs = 0;
    acknowledged = false;
    private resolveRun: ((file: File | null) => void) | null = null;
    private rejectRun: ((error: Error) => void) | null = null;
    constructor(readonly url: string, readonly destination: File, readonly options?: TaskOptions) {
      tasks.push(this as unknown as (typeof tasks)[number]);
    }
    downloadAsync(): Promise<File | null> {
      this.runs += 1;
      this.state = 'active';
      return new Promise((resolve, reject) => {
        this.resolveRun = resolve;
        this.rejectRun = reject;
      });
    }
    resumeAsync(): Promise<File | null> {
      return this.downloadAsync();
    }
    async pauseAsync(): Promise<void> {
      this.state = 'paused';
      this.resolveRun?.(null);
      this.resolveRun = null;
      this.rejectRun = null;
    }
    cancel(): void {
      this.state = 'cancelled';
      this.rejectRun?.(new Error('cancelled'));
      this.resolveRun = null;
      this.rejectRun = null;
    }
    async acknowledgeBackgroundCompletionAsync(): Promise<void> {
      this.acknowledged = true;
    }
    emit(bytesWritten: number | bigint, totalBytes: number | bigint): void {
      this.options?.onProgress?.({ bytesWritten, totalBytes });
    }
    completeWithTerminalProgress(written: number): void {
      disk.set(this.destination.name, written);
      this.emit(BigInt(written), BigInt(written));
      this.emit(written, written);
      this.state = 'completed';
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
    Paths: { document: 'file:///documents', availableDiskSpace: 1e9, totalDiskSpace: 1e10 },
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
    trackId, albumId, fileId, url: `/api/v1/stream/${fileId}/aac_256?sig=x&download=1`, expiresAt: '2030-01-01T00:00:00.000Z',
    profile: 'aac_256', transcoded: true, mime: 'audio/aac', codec: 'aac', lossless: false, bitrate: 256, sampleRate: 44100,
    bitDepth: null, durationMs: 180_000, bytes: null,
    normalization: { trackGainDb: -4, albumGainDb: -5, trackPeak: 0.9, albumPeak: 0.95 },
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 30_000_000, versionId: null },
    transcodeReason: 'quality', timing: null,
  };
}

function originalDescriptor(trackId: string, fileId = id(700), bytes = 4_000_000): PlaybackDescriptor {
  return {
    trackId, albumId, fileId, url: `/api/v1/stream/${fileId}?sig=x&download=1`, expiresAt: '2030-01-01T00:00:00.000Z',
    profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100,
    bitDepth: 16, durationMs: 180_000, bytes,
    normalization: { trackGainDb: -4, albumGainDb: -5, trackPeak: 0.9, albumPeak: 0.95 },
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes, versionId: null },
    transcodeReason: null, timing: null,
  };
}

async function setupManager(describe: DownloadSource['describe']) {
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
  const networkListeners = new Set<() => void>();
  const network = {
    kind: () => networkKind,
    subscribe: (listener: () => void) => {
      networkListeners.add(listener);
      return () => networkListeners.delete(listener);
    },
    set: (kind: NetworkKind) => {
      networkKind = kind;
      for (const listener of networkListeners) listener();
    },
  };
  const source: DownloadSource = {
    describe,
    url: descriptor => `https://music.test${descriptor.url}`,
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
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return { manager, downloads, network, settle };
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
    const { manager, downloads, settle } = await setupManager(async trackId => transcodeDescriptor(trackId));
    manager.addTrack(track(1));
    await settle();

    const task = tasks[0]!;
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
    const { manager, downloads, settle } = await setupManager(async trackId => transcodeDescriptor(trackId));
    manager.addTrack(track(1));
    await settle();

    const task = tasks[0]!;
    task.emit(120_000n, 4_000_000n);
    task.completeWithTerminalProgress(4_000_000);
    await settle();

    expect(manager.track(id(1))).toEqual({ state: 'done', bytes: 4_000_000, gone: false });
    expect(downloads.get(id(1))).toMatchObject({ state: 'done', file: task.destination.name, bytes: 4_000_000 });
    expect(disk.get(task.destination.name)).toBe(4_000_000);
  });

  it('preserves unknown Content-Length (-1) for live transcodes while still enforcing descriptor bytes on originals', async () => {
    const observed: [number, number][] = [];
    const files = downloadFiles();
    const transfer = files.transfer('https://music.test/stream', 'live.aac', (written, total) => observed.push([written, total]));
    const running = transfer.run();
    const task = tasks[0]!;
    task.emit(8_192n, -1n);
    task.emit(120_000n, -1n);
    task.completeWithTerminalProgress(250_000);
    expect(await running).toBe(250_000);
    expect(observed).toEqual([
      [8_192, -1],
      [120_000, -1],
      [250_000, -1],
      [250_000, -1],
    ]);

    resetMockFs();
    const transcode = await setupManager(async trackId => transcodeDescriptor(trackId));
    transcode.manager.addTrack(track(1));
    await transcode.settle();
    tasks[0]!.emit(120_000n, -1n);
    tasks[0]!.completeWithTerminalProgress(250_000);
    await transcode.settle();
    expect(transcode.manager.track(id(1))).toEqual({ state: 'done', bytes: 250_000, gone: false });

    resetMockFs();
    const original = await setupManager(async trackId => originalDescriptor(trackId, id(700), 4_000_000));
    original.manager.addTrack(track(1));
    await original.settle();
    tasks[0]!.emit(120_000n, -1n);
    tasks[0]!.completeWithTerminalProgress(120_000);
    await original.settle();
    expect(original.manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(tasks[0]!.destination.name)).toBe(false);
  });

  it('rejects over-delivered streams whose disk size exceeds the announced Content-Length', async () => {
    const { manager, settle } = await setupManager(async trackId => transcodeDescriptor(trackId));
    manager.addTrack(track(1));
    await settle();

    const task = tasks[0]!;
    task.emit(800n, 1_000n);
    task.emit(1_200n, 1_000n);
    task.completeWithTerminalProgress(1_200);
    await settle();

    expect(manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(task.destination.name)).toBe(false);
  });

  it('accepts a single-chunk file when the only progress event has bytesWritten === totalBytes', async () => {
    const { manager, settle } = await setupManager(async trackId => transcodeDescriptor(trackId));
    manager.addTrack(track(1));
    await settle();

    tasks[0]!.completeWithTerminalProgress(500);
    await settle();

    expect(manager.track(id(1))).toEqual({ state: 'done', bytes: 500, gone: false });
  });

  it('preserves announced length across Wi-Fi pause and resume: accepts complete resumes and rejects truncated or 0-byte resumes', async () => {
    // 1. Complete resume
    const complete = await setupManager(async trackId => transcodeDescriptor(trackId));
    complete.manager.addTrack(track(1));
    await complete.settle();
    tasks[0]!.emit(100_000n, 4_000_000n);
    complete.network.set('cellular');
    await complete.settle();
    complete.network.set('wifi');
    await complete.settle();
    expect(tasks[0]!.runs).toBe(2);
    tasks[0]!.emit(2_000_000n, 4_000_000n);
    tasks[0]!.completeWithTerminalProgress(4_000_000);
    await complete.settle();
    expect(complete.manager.track(id(1))).toEqual({ state: 'done', bytes: 4_000_000, gone: false });

    // 2. Truncated after resume with 0 new bytes written (only terminal progress fires on resume)
    resetMockFs();
    const zeroResume = await setupManager(async trackId => transcodeDescriptor(trackId));
    zeroResume.manager.addTrack(track(1));
    await zeroResume.settle();
    tasks[0]!.emit(100_000n, 4_000_000n);
    zeroResume.network.set('cellular');
    await zeroResume.settle();
    zeroResume.network.set('wifi');
    await zeroResume.settle();
    expect(tasks[0]!.runs).toBe(2);
    tasks[0]!.completeWithTerminalProgress(100_000);
    await zeroResume.settle();
    expect(zeroResume.manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(tasks[0]!.destination.name)).toBe(false);

    // 3. Truncated after resume with additional bytes written before early EOF
    resetMockFs();
    const partialResume = await setupManager(async trackId => transcodeDescriptor(trackId));
    partialResume.manager.addTrack(track(1));
    await partialResume.settle();
    tasks[0]!.emit(100_000n, 4_000_000n);
    partialResume.network.set('cellular');
    await partialResume.settle();
    partialResume.network.set('wifi');
    await partialResume.settle();
    expect(tasks[0]!.runs).toBe(2);
    tasks[0]!.emit(120_000n, 4_000_000n);
    tasks[0]!.completeWithTerminalProgress(120_000);
    await partialResume.settle();
    expect(partialResume.manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(tasks[0]!.destination.name)).toBe(false);

    // 4. Unknown length before and after pause completes cleanly
    resetMockFs();
    const unknownResume = await setupManager(async trackId => transcodeDescriptor(trackId));
    unknownResume.manager.addTrack(track(1));
    await unknownResume.settle();
    tasks[0]!.emit(100_000n, -1n);
    unknownResume.network.set('cellular');
    await unknownResume.settle();
    unknownResume.network.set('wifi');
    await unknownResume.settle();
    tasks[0]!.emit(200_000n, -1n);
    tasks[0]!.completeWithTerminalProgress(250_000);
    await unknownResume.settle();
    expect(unknownResume.manager.track(id(1))).toEqual({ state: 'done', bytes: 250_000, gone: false });

    // 5. Unknown length before pause, known Content-Length after resume, then truncated
    resetMockFs();
    const unknownThenKnown = await setupManager(async trackId => transcodeDescriptor(trackId));
    unknownThenKnown.manager.addTrack(track(1));
    await unknownThenKnown.settle();
    tasks[0]!.emit(100_000n, -1n);
    unknownThenKnown.network.set('cellular');
    await unknownThenKnown.settle();
    unknownThenKnown.network.set('wifi');
    await unknownThenKnown.settle();
    tasks[0]!.emit(120_000n, 4_000_000n);
    tasks[0]!.completeWithTerminalProgress(120_000);
    await unknownThenKnown.settle();
    expect(unknownThenKnown.manager.track(id(1))).toEqual({ state: 'queued', wait: 'retry' });
    expect(disk.has(tasks[0]!.destination.name)).toBe(false);
  });

  it('keeps the existing playable file when a replacement transcode is truncated, and accepts a smaller complete replacement', async () => {
    let currentFileId = id(700);
    const { manager, downloads, settle } = await setupManager(async trackId => transcodeDescriptor(trackId, currentFileId));
    manager.addTrack(track(1));
    await settle();
    const initial = tasks[0]!;
    initial.emit(120_000n, 4_000_000n);
    initial.completeWithTerminalProgress(4_000_000);
    await settle();
    expect(manager.track(id(1))).toEqual({ state: 'done', bytes: 4_000_000, gone: false });

    // Server replaces the file; first replacement attempt truncates at 120000 / 3000000.
    currentFileId = id(701);
    manager.confirm(id(1), transcodeDescriptor(id(1), currentFileId));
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
