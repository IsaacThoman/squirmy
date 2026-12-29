import {
  createInitialSession,
  diffQueue,
  FakeEngine,
  queueChanged,
  queueLengths,
  reduceSession,
  SessionClient,
  splitSession,
  type AckCallback,
  type AckEvent,
  type AckPayload,
  type AckReply,
  type AnySessionCommand,
  type Session,
  type SessionTransport,
} from '@squirmy/client-core';
import type {
  DeviceInfo,
  PlaybackDescriptor,
  QueueSeed,
  ServerToClientEvents,
  SessionHelloAck,
  SignalPath,
  StreamQuality,
} from '@squirmy/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NetworkKind } from '../downloads/model';
import {
  StreamingCache,
  type CacheFiles,
  type CacheIndex,
  type CacheSource,
} from './manager';
import { nothingNear, type CacheRow } from './model';
import { followSession } from './session';

const PHONE = 'phone-0001';
const WEB = 'web-0002';
const TV = 'tv-0003';
const DAY = 24 * 3600_000;
const BASE_NOW = 1_700_000_000_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fileIdOf = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const seeds = (...ns: number[]): QueueSeed[] => ns.map(n => ({ trackId: id(n), albumId: null, durationMs: 200_000 }));

function descriptorFor(trackId: string, quality: StreamQuality = 'original', fileId = fileIdOf(Number(trackId.slice(-12)))): PlaybackDescriptor {
  return {
    trackId, albumId: null, fileId, url: `/api/v1/stream/${fileId}?sig=x`, expiresAt: '2030-01-01T00:00:00.000Z',
    profile: quality === 'original' ? 'original' : 'aac_256', transcoded: quality !== 'original',
    mime: quality === 'original' ? 'audio/flac' : 'audio/aac', codec: quality === 'original' ? 'flac' : 'aac',
    lossless: quality === 'original', bitrate: null, sampleRate: 44100, bitDepth: 16, durationMs: 200_000, bytes: 1000,
    normalization: null,
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 1000, versionId: null },
    transcodeReason: quality === 'original' ? null : 'quality', timing: null,
  };
}

function cachedRow(n: number, overrides: Partial<CacheRow> = {}): CacheRow {
  const { url: _url, expiresAt: _expiresAt, ...descriptor } = descriptorFor(id(n));
  return {
    trackId: id(n), albumId: null, quality: 'original', file: `seed-${n}.flac`, fileId: descriptor.fileId, bytes: 1000,
    art: null, descriptor, track: null, addedAt: BASE_NOW, playedAt: null, checkedAt: BASE_NOW, ...overrides,
  };
}

function makeSignal(deviceId: string, entryId: string, trackId: string, gainDb = -4): SignalPath {
  return {
    deviceId, entryId, trackId, fileId: fileIdOf(1),
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 1000, versionId: null },
    delivery: { profile: 'original', transcoded: false, codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, reason: null, local: false },
    normalization: { mode: 'track', targetLufs: -18, applied: 'track', gainDb, limitDb: 0 },
  };
}

/** Minimal synchronous transport that mirrors Socket.IO JSON deserialization for server pushes. */
class TestTransport implements SessionTransport {
  private readonly handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  private readonly connListeners = new Set<(connected: boolean) => void>();
  private connected = false;
  session: Session;
  version = 1;
  queueVersion = 1;
  detached = false;
  detachedEnded?: 'expired' | 'missing';
  devices: DeviceInfo[] = [
    { id: PHONE, name: 'Phone', kind: 'ios', canPlay: true, isActive: true, isCurrent: false, lastSeenAt: BASE_NOW },
    { id: WEB, name: 'Web', kind: 'web', canPlay: true, isActive: false, isCurrent: false, lastSeenAt: BASE_NOW },
  ];
  private serial = 0;

  constructor(initial: Session) {
    this.session = initial;
  }

  isConnected(): boolean {
    return this.connected;
  }

  onConnectionChange(listener: (connected: boolean) => void): () => void {
    this.connListeners.add(listener);
    return () => this.connListeners.delete(listener);
  }

  on<E extends keyof ServerToClientEvents>(event: E, listener: ServerToClientEvents[E]): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(listener as (...args: unknown[]) => void);
    return () => set!.delete(listener as (...args: unknown[]) => void);
  }

  emit<E extends keyof ServerToClientEvents>(event: E, ...args: Parameters<ServerToClientEvents[E]>): void {
    for (const listener of [...(this.handlers.get(event) ?? [])]) listener(...args);
  }

  connect(): void {
    this.connected = true;
    for (const listener of [...this.connListeners]) listener(true);
  }

  disconnect(): void {
    this.connected = false;
    for (const listener of [...this.connListeners]) listener(false);
  }

  /** Applies a server-side command and pushes JSON-cloned `session:queueOps`/`session:queue` + `session:state`. */
  apply(command: AnySessionCommand, deviceId?: string, now = BASE_NOW + (this.serial + 1) * 1000): void {
    const previous = this.session;
    const next = reduceSession(previous, { command, now, commandId: `srv-${(this.serial += 1)}`, deviceId });
    if (next === previous) return;
    this.pushSession(next);
  }

  /** Pushes a new session state (and queueOps/queue when the queue changed), JSON-cloned like Socket.IO. */
  pushSession(next: Session): void {
    const previous = this.session;
    this.session = next;
    this.version += 1;
    const changedQueue = queueChanged(previous, next);
    const halves = splitSession(next);
    const scope = this.detached ? { type: 'device' as const, deviceId: PHONE } : { type: 'shared' as const };
    if (changedQueue) {
      this.queueVersion += 1;
      const ops = diffQueue(splitSession(previous).queue, halves.queue);
      if (ops) {
        this.emit('session:queueOps', JSON.parse(JSON.stringify({
          version: this.version, queueVersion: this.queueVersion, baseQueueVersion: this.queueVersion - 1,
          scope, lengths: queueLengths(halves.queue), ops,
        })));
      } else {
        this.emit('session:queue', JSON.parse(JSON.stringify({
          version: this.version, queueVersion: this.queueVersion, queue: halves.queue,
        })));
      }
    }
    this.emit('session:state', JSON.parse(JSON.stringify({ version: this.version, state: halves.state })));
  }

  request<E extends AckEvent>(event: E, payload: AckPayload<E>, _timeoutMs: number, cb: AckCallback<E>): void {
    const reply = (value: unknown) => (cb as (error: Error | null, reply?: unknown) => void)(null, value);
    if (event === 'session:hello') {
      const { state, queue } = splitSession(this.session);
      const scope = this.detached ? { type: 'device' as const, deviceId: PHONE } : { type: 'shared' as const };
      const hello: SessionHelloAck = JSON.parse(JSON.stringify({
        serverTime: BASE_NOW,
        snapshot: { version: this.version, queueVersion: this.queueVersion, state, queue, scope },
        devices: this.devices,
        supportsGuestRemotes: true,
        supportsIfPlayback: true,
        ...(this.detachedEnded ? { detachedEnded: this.detachedEnded } : {}),
      }));
      this.detachedEnded = undefined;
      reply(hello);
      return;
    }
    if (event === 'time:sync') {
      reply({ clientTime: payload as number, serverTime: BASE_NOW });
      return;
    }
    if (event === 'session:command') {
      const { commandId, command } = payload as { commandId: string; command: AnySessionCommand };
      const previous = this.session;
      const next = reduceSession(previous, { command, now: BASE_NOW, commandId, deviceId: PHONE });
      this.version += 1;
      reply({ ok: true, version: this.version });
      if (next !== previous) {
        this.session = next;
        const halves = splitSession(next);
        const changedQueue = queueChanged(previous, next);
        const scope = this.detached ? { type: 'device' as const, deviceId: PHONE } : { type: 'shared' as const };
        if (changedQueue) {
          this.queueVersion += 1;
          const ops = diffQueue(splitSession(previous).queue, halves.queue);
          if (ops) {
            this.emit('session:queueOps', JSON.parse(JSON.stringify({
              version: this.version, queueVersion: this.queueVersion, baseQueueVersion: this.queueVersion - 1,
              scope, lengths: queueLengths(halves.queue), ops,
            })));
          } else {
            this.emit('session:queue', JSON.parse(JSON.stringify({
              version: this.version, queueVersion: this.queueVersion, queue: halves.queue,
            })));
          }
        }
        this.emit('session:state', JSON.parse(JSON.stringify({ version: this.version, state: halves.state })));
      }
      return;
    }
    reply({ ok: true } as AckReply<E>);
  }

  report(): void {}
  signal(): void {}
}

function makeCache(options: {
  rows?: CacheRow[];
  network?: NetworkKind;
  now?: () => number;
  describe?: CacheSource['describe'];
} = {}) {
  const stored = new Map<string, CacheRow>((options.rows ?? []).map(r => [`${r.trackId}:${r.quality}`, r]));
  const disk = new Map<string, number>((options.rows ?? []).map(r => [r.file, r.bytes]));
  const fetches: { url: string; name: string; complete: () => void }[] = [];
  let serial = 0;

  const index: CacheIndex = {
    load: async () => [...stored.values()],
    put: rows => { for (const r of rows) stored.set(`${r.trackId}:${r.quality}`, r); },
    remove: rows => { for (const r of rows) stored.delete(`${r.trackId}:${r.quality}`); },
    others: async () => [],
    removeOthers: () => {},
    referencedFiles: async () => new Set([...stored.values()].map(r => r.file)),
  };
  const files: CacheFiles = {
    fetch: (url, name) => {
      let resolveFetch!: (value: { written: number; total: number }) => void;
      const done = new Promise<{ written: number; total: number }>(resolve => { resolveFetch = resolve; });
      fetches.push({
        url,
        name,
        complete: () => {
          disk.set(name, 1000);
          resolveFetch({ written: 1000, total: 1000 });
        },
      });
      return { done, cancel: () => {} };
    },
    fetchSmall: async () => {},
    remove: name => { disk.delete(name); },
    exists: name => disk.has(name),
    list: async () => new Map(disk),
    uri: name => `file:///cache/${name}`,
    newName: ext => `f-${(serial += 1)}.${ext}`,
    freeBytes: () => 10 * 1024 ** 3,
    adopt: () => 0,
    discardOutside: () => {},
  };
  const described: { trackId: string; albumId: string | null; quality: StreamQuality }[] = [];
  const source: CacheSource = {
    describe: options.describe ?? (async (trackId, albumId, quality) => {
      described.push({ trackId, albumId, quality });
      return descriptorFor(trackId, quality);
    }),
    url: d => d.url,
    track: async () => null,
    artworkUrl: () => null,
  };
  const cache = new StreamingCache({
    index,
    files,
    network: { kind: () => options.network ?? 'wifi', subscribe: () => () => {} },
    source,
    settings: { limitBytes: 2 * 1024 ** 3, wifiQuality: 'original', cellularQuality: 'high' },
    downloaded: () => false,
    now: options.now ?? (() => BASE_NOW),
    settleMs: 0,
  });
  return { cache, fetches, described };
}

function initialPlaying(tracks: QueueSeed[] = seeds(1, 2, 3, 4, 5, 6), extra?: (s: Session) => Session): Session {
  let s = reduceSession(createInitialSession(), {
    command: { type: 'playTracks', tracks, seed: 1 },
    now: BASE_NOW,
    commandId: 'init-play',
    deviceId: PHONE,
  });
  if (extra) s = extra(s);
  return s;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

async function mount(initial: Session, cacheOptions?: Parameters<typeof makeCache>[0]) {
  const transport = new TestTransport(initial);
  const engine = new FakeEngine();
  const client = new SessionClient({
    transport,
    device: { id: PHONE, name: 'Phone', kind: 'ios' },
    player: { engine, resolvePlayback: async entry => descriptorFor(entry.trackId), baseUrl: 'https://music.test' },
    now: () => BASE_NOW,
  });
  client.start();
  transport.connect();

  const { cache, fetches, described } = makeCache(cacheOptions);
  await cache.start();
  cache.setOnline(true);
  const setOutlook = vi.spyOn(cache, 'setOutlook');
  const forgetPlayback = vi.spyOn(client, 'forgetPlayback');
  const stop = followSession(cache, client);
  cleanups.push(() => {
    stop();
    cache.dispose();
    client.dispose();
  });
  return { transport, client, cache, fetches, described, setOutlook, forgetPlayback, stop };
}

describe('followSession', () => {
  it.each([true, false])('rechecks a preloaded file when a song is blocked (removed first: %s)', async removed => {
    const original = initialPlaying(seeds(1, 2, 3));
    const transport = new TestTransport(original);
    const { cache } = makeCache({ rows: [cachedRow(1), cachedRow(2), cachedRow(3)] });
    await cache.start();
    const engine = new FakeEngine();
    const resolvePlayback = vi.fn(async ({ trackId }: { trackId: string }) => {
      const file = cache.playback(trackId, 'original');
      if (!file) throw new Error('Unavailable offline');
      return file;
    });
    const client = new SessionClient({
      transport, device: { id: PHONE, name: 'Phone', kind: 'ios' },
      player: { engine, resolvePlayback, baseUrl: 'https://music.test', canPreload: id => !cache.isBlocked(id) },
      now: () => BASE_NOW,
    });
    const stop = followSession(cache, client);
    cleanups.push(() => { stop(); client.dispose(); cache.dispose(); });
    client.start();
    transport.connect();
    await vi.waitFor(() => expect(engine.preloaded?.url).toBe('file:///cache/seed-2.flac'));
    if (removed) {
      transport.apply({ type: 'removeFromQueue', entryId: original.queue[0]!.id }, PHONE);
      await vi.waitFor(() => expect(engine.preloaded?.url).toBe('file:///cache/seed-3.flac'));
    }
    resolvePlayback.mockClear();
    cache.setBlocked(id(2), true);
    // Undo can bring back a queue snapshot from before the block.
    if (removed) transport.pushSession(original);
    await vi.waitFor(() => expect(engine.preloaded).toBeNull());
    expect(resolvePlayback).not.toHaveBeenCalled();
    expect(engine.loaded?.url).toBe('file:///cache/seed-1.flac');

    cache.setBlocked(id(2), false);
    await vi.waitFor(() => expect(engine.preloaded?.url).toBe('file:///cache/seed-2.flac'));
    expect(resolvePlayback).toHaveBeenCalledExactlyOnceWith(original.queue[0]);
  });

  it('skips outlook recomputation on irrelevant notifications, including JSON-deserialized server states', async () => {
    const initial = initialPlaying(seeds(1, 2, 3, 4, 5, 6), s =>
      reduceSession(s, { command: { type: 'setSleepTimer', timer: { kind: 'time', durationMs: 600_000 } }, now: BASE_NOW, commandId: 'sleep', deviceId: PHONE }),
    );
    const { transport, client, setOutlook } = await mount(initial);
    expect(setOutlook).toHaveBeenCalledTimes(1);
    setOutlook.mockClear();

    // Local volume, seek, playback rate and history clear.
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.4 });
    client.dispatch({ type: 'seek', positionMs: 30_000 });
    client.dispatch({ type: 'setRate', rate: 1.25 });
    client.dispatch({ type: 'clearHistory' });

    // Server JSON-deserialized session:state broadcasts with new current/sleepTimer object instances.
    const current = transport.session.current!;
    transport.apply({ type: 'syncPosition', entryId: current.id, positionMs: 45_000, stalled: true });
    transport.apply({ type: 'setVolume', deviceId: WEB, value: 0.8 });
    transport.pushSession({
      ...transport.session,
      context: { type: 'album', id: id(99), title: 'Album' },
      jam: { id: id(88), hostUserId: id(77), members: [{ userId: id(77), name: 'Host', joinedAt: BASE_NOW }], startedAt: BASE_NOW },
    });

    // Signal path, normalization, devices and disconnect notifications.
    client.setNormalization('album');
    client.setNormalizationTarget(-16);
    transport.emit('devices', [
      { id: PHONE, name: 'Phone', kind: 'ios', canPlay: true, isActive: true, isCurrent: false, lastSeenAt: BASE_NOW + 1000 },
    ]);
    transport.emit('session:signal', makeSignal(WEB, current.id, current.trackId, -6));
    transport.disconnect();

    expect(setOutlook).not.toHaveBeenCalled();
  });

  it('recomputes on role changes, pause/play, eligibility, repeat, sleep timer, and queue/entry updates', async () => {
    const initial = initialPlaying(seeds(1, 2, 3, 4, 5, 6));
    const { transport, client, setOutlook } = await mount(initial);
    expect(setOutlook).toHaveBeenCalledTimes(1);
    expect(setOutlook.mock.lastCall![0]).toMatchObject({ role: 'active', current: { trackId: id(1) } });
    setOutlook.mockClear();

    // Pause and resume preserve recomputation (and server state echo matching optimistic state is skipped).
    client.dispatch({ type: 'pause' });
    expect(setOutlook).toHaveBeenCalledTimes(1);
    client.dispatch({ type: 'play' });
    expect(setOutlook).toHaveBeenCalledTimes(2);

    // Repeat mode changes update upcoming.
    client.dispatch({ type: 'setRepeat', value: 'one' });
    expect(setOutlook).toHaveBeenCalledTimes(3);
    expect(setOutlook.mock.lastCall![0].upcoming.every(e => e.trackId === id(1))).toBe(true);
    client.dispatch({ type: 'setRepeat', value: 'off' });
    expect(setOutlook).toHaveBeenCalledTimes(4);

    // Sleep timer set, kind change, timed duration change, and timed expiry.
    client.dispatch({ type: 'setSleepTimer', timer: { kind: 'track' } });
    expect(setOutlook).toHaveBeenCalledTimes(5);
    client.dispatch({ type: 'setSleepTimer', timer: { kind: 'queue' } });
    expect(setOutlook).toHaveBeenCalledTimes(6);
    transport.apply({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 60_000 } }, PHONE, BASE_NOW);
    expect(setOutlook).toHaveBeenCalledTimes(7);
    transport.apply({ type: 'endSleepTimer' }, undefined, BASE_NOW + 60_000);
    expect(setOutlook).toHaveBeenCalledTimes(8);
    expect(client.getSnapshot().session.sleepTimer).toBeUndefined();

    // Queue edits: enqueue manual, blocking an upcoming entry, shuffle, autoplay toggle, and track metadata update.
    setOutlook.mockClear();
    client.dispatch({ type: 'enqueue', tracks: seeds(90), placement: 'next' });
    expect(setOutlook).toHaveBeenCalled();
    expect(setOutlook.mock.lastCall![0].upcoming[0]?.trackId).toBe(id(90));

    setOutlook.mockClear();
    transport.apply({ type: 'setBlockedTracks', trackIds: [id(90)], blocked: true });
    expect(setOutlook).toHaveBeenCalledTimes(1);
    expect(setOutlook.mock.lastCall![0].upcoming[0]?.trackId).toBe(id(2));

    setOutlook.mockClear();
    client.dispatch({ type: 'setShuffle', value: true, seed: 7 });
    expect(setOutlook).toHaveBeenCalled();

    setOutlook.mockClear();
    client.dispatch({ type: 'setAutoplay', value: false });
    expect(setOutlook).toHaveBeenCalledTimes(1);

    // Entry metadata change on current (durationMs/albumId) triggers recomputation.
    setOutlook.mockClear();
    transport.apply({ type: 'updateTracks', tracks: [{ trackId: id(1), id: id(1), durationMs: 123_000 }] });
    expect(setOutlook).toHaveBeenCalledTimes(1);
    expect(setOutlook.mock.lastCall![0].current?.durationMs).toBe(123_000);

    // Role transitions: active -> remote -> remote (skipped) -> idle -> active.
    setOutlook.mockClear();
    transport.apply({ type: 'transfer', deviceId: WEB });
    expect(setOutlook).toHaveBeenCalledTimes(1);
    expect(setOutlook.mock.lastCall![0].role).toBe('remote');

    setOutlook.mockClear();
    transport.apply({ type: 'transfer', deviceId: TV });
    expect(setOutlook).not.toHaveBeenCalled();

    transport.apply({ type: 'deviceLost', deviceId: TV });
    expect(setOutlook).toHaveBeenCalledTimes(1);
    expect(setOutlook.mock.lastCall![0].role).toBe('idle');

    transport.apply({ type: 'transfer', deviceId: PHONE });
    expect(setOutlook).toHaveBeenCalledTimes(2);
    expect(setOutlook.mock.lastCall![0].role).toBe('active');
  });

  it('recomputes when a detached session expires and returns to the shared session', async () => {
    const detachedInitial = initialPlaying(seeds(1, 2, 3));
    const { transport, setOutlook } = await mount(detachedInitial);
    transport.detached = true;
    transport.disconnect();
    transport.connect();
    setOutlook.mockClear();

    // Server expired the detached session; hello returns the shared session with different tracks.
    transport.detached = false;
    transport.detachedEnded = 'expired';
    transport.session = initialPlaying(seeds(50, 51, 52));
    transport.version += 10;
    transport.queueVersion += 1;
    transport.disconnect();
    transport.connect();

    expect(setOutlook).toHaveBeenCalled();
    expect(setOutlook.mock.lastCall![0].current?.trackId).toBe(id(50));
    expect(setOutlook.mock.lastCall![0].upcoming.map(e => e.trackId)).toEqual([id(51), id(52)]);
  });

  it('demands cache prefetches when preparing entries become ready and forwards file changes to forgetPlayback', async () => {
    const tracks: QueueSeed[] = [
      { trackId: id(1), albumId: null, durationMs: 200_000, state: 'preparing' },
      { trackId: id(2), albumId: null, durationMs: 200_000, state: 'preparing' },
      { trackId: id(3), albumId: null, durationMs: 200_000, state: 'ready' },
    ];
    const { transport, client, fetches, described, setOutlook, forgetPlayback } = await mount(initialPlaying(tracks));
    await vi.waitFor(() => expect(described.map(d => d.trackId)).toEqual([id(3)]));
    expect(fetches).toHaveLength(1);
    setOutlook.mockClear();

    // Unrelated updates while entries are preparing do not recompute or trigger fetches for preparing tracks.
    client.dispatch({ type: 'setVolume', deviceId: PHONE, value: 0.5 });
    expect(setOutlook).not.toHaveBeenCalled();
    expect(described.map(d => d.trackId)).toEqual([id(3)]);

    // Upcoming entry 2 becomes ready via server setEntryState (queueOps patch + state).
    transport.apply({ type: 'setEntryState', trackId: id(2), state: 'ready' });
    expect(setOutlook).toHaveBeenCalledTimes(1);
    expect(setOutlook.mock.lastCall![0].upcoming[0]).toMatchObject({ trackId: id(2), state: 'ready' });
    await vi.waitFor(() => expect(described.map(d => d.trackId)).toContain(id(2)));

    // Completing fetch 2 records the file and calls client.forgetPlayback(trackId).
    const fetch2 = fetches.find(f => f.url.includes(fileIdOf(2)))!;
    fetch2.complete();
    await vi.waitFor(() => expect(forgetPlayback).toHaveBeenCalledWith(id(2)));

    // Current entry 1 becomes ready via server setEntryState (state-only current patch).
    setOutlook.mockClear();
    transport.apply({ type: 'setEntryState', trackId: id(1), state: 'ready' });
    expect(setOutlook).toHaveBeenCalledTimes(1);
    expect(setOutlook.mock.lastCall![0].current).toMatchObject({ trackId: id(1), state: 'ready' });
    // Finish fetch 3 so concurrency opens for current entry 1.
    fetches.find(f => f.url.includes(fileIdOf(3)))!.complete();
    await vi.waitFor(() => expect(described.map(d => d.trackId)).toContain(id(1)));
  });

  it('preserves server re-check demand when an expired cached copy enters lookahead', async () => {
    let clock = BASE_NOW + 2 * DAY;
    const staleRow = cachedRow(2, { checkedAt: BASE_NOW });
    // Start as remote so nothing is checked yet; then transfer playback here.
    const initial = { ...initialPlaying(seeds(1, 2, 3)), activeDeviceId: WEB };
    const { transport, described, setOutlook } = await mount(initial, { rows: [staleRow], now: () => clock });
    expect(described).toEqual([]);
    setOutlook.mockClear();

    transport.apply({ type: 'transfer', deviceId: PHONE });
    expect(setOutlook).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(described.map(d => d.trackId)).toContain(id(2)));
    clock += 1000;
  });

  it('stops observing and resets cache outlook to nothingNear on cleanup', async () => {
    const { client, setOutlook, stop } = await mount(initialPlaying(seeds(1, 2, 3)));
    setOutlook.mockClear();
    stop();
    expect(setOutlook).toHaveBeenCalledExactlyOnceWith(nothingNear);

    setOutlook.mockClear();
    client.dispatch({ type: 'setRepeat', value: 'all' });
    expect(setOutlook).not.toHaveBeenCalled();
  });
});
