// @vitest-environment jsdom
import type { CommandTracker, EngineEvent, EngineStatus, PlayerEngine, SessionTransport } from '@squirmy/client-core';
import type { CommandAck, CommandEnvelope, RepeatMode, SessionCommand, TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '../../test/render';
import { track } from '../library-store/testRows';
import type { SettleOptions, SettleRuntime } from '../playback';
import type { MediaIntent } from './bridge';
import { CarPlayController } from './CarPlayController';

const fake = vi.hoisted(() => ({
  account: 'one' as string | null, offline: false, connection: 'online', runtime: true, cached: false,
  receive: undefined as ((intent: MediaIntent) => void) | undefined,
  complete: vi.fn(async () => undefined),
  play: vi.fn(() => true),
  enqueue: vi.fn<(...args: unknown[]) => string | null>(() => 'command'),
  setRepeat: vi.fn<(mode: RepeatMode) => string | null>(() => 'repeat-command'),
  settled: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
  find: vi.fn(), release: vi.fn(), hold: vi.fn(() => fake.release),
  realSession: null as {
    thisDeviceId: string;
    snapshot: () => ReturnType<import('@squirmy/client-core').SessionClient['getSnapshot']>;
    trackCommands: () => CommandTracker;
    settled: (wait: 'command' | 'playback', timeoutMs: number, options?: SettleOptions) => Promise<boolean>;
    actions: {
      playHere: (tracks: readonly TrackSummary[]) => boolean;
      resumeHere: () => boolean;
      enqueue: (tracks: readonly TrackSummary[], placement: 'next' | 'last') => string | null;
      setRepeat: (mode: RepeatMode) => string | null;
    };
  } | null,
}));

vi.mock('./bridge', () => ({
  useCarPlayState: () => ({ connected: false, active: false }),
  CarPlay: {
    takeMediaIntents: async () => [],
    addListener: (_: string, receive: typeof fake.receive) => {
      fake.receive = receive;
      return { remove: () => { fake.receive = undefined; } };
    },
    completeMediaIntent: fake.complete,
  },
}));
vi.mock('./browse', () => ({}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ getQueryData: () => undefined }) }));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: fake.account ? 'signedIn' : 'restoring' } }),
  useAccountKey: () => fake.account,
  // A refreshed client for the same account must not cancel an ongoing request.
  useSignedInApi: () => fake.account ? { search: { find: fake.find } } : null,
}));
vi.mock('../data/library', () => ({ useTrackStore: () => ({ prime: vi.fn() }) }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: fake.offline, holdOpen: fake.hold }) }));
vi.mock('../downloads/DownloadsProvider', () => ({
  useViewer: () => null,
  useAvailabilityNow: () => ({ canPlay: () => true }),
  useDownloadManager: () => null,
}));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => null }));
vi.mock('../streamingCache/context', () => ({
  useStreamingCache: () => ({
    has: () => fake.cached, ready: Promise.resolve(), savedTrack: () => fake.cached ? song : undefined,
    tracks: () => fake.cached ? [song] : [],
  }),
}));
vi.mock('expo-network', () => ({
  getNetworkStateAsync: async () => ({ type: 'wifi' }),
  addNetworkStateListener: () => ({ remove: () => undefined }),
  NetworkStateType: { WIFI: 'wifi', CELLULAR: 'cellular' },
}));
vi.mock('../../modules/audio-engine', () => ({ default: null }));
vi.mock('../../modules/now-playing', () => ({ default: null, SystemVolume: null }));
vi.mock('../account/storage', () => ({ clientDevice: async () => ({ id: 'phone', kind: 'ios', name: 'Phone' }) }));
vi.mock('../data/accountStorage', () => ({ accountItem: () => ({ read: () => null, writeAsync: () => undefined }) }));
vi.mock('../player/engine', () => ({
  startEngine: async () => true, connectAudioSession: () => () => undefined,
  createPlayerEngine: () => ({ getStatus: () => ({ state: 'idle' }), subscribe: () => () => undefined, holdAudioSession: () => undefined, isTryingToPlay: () => false }),
  connectNowPlaying: () => ({ hold: () => undefined, disconnect: () => undefined }),
  supportedCodecs: () => new Set(['flac', 'aac', 'mp3']),
}));
vi.mock('../player/engine/launchCheck', () => ({ runLaunchCheck: () => undefined }));
vi.mock('../player/engine/output', () => ({ followOutputSettings: () => () => undefined }));
vi.mock('../player/savedSession', () => ({ loadSession: () => null, sessionSaver: () => () => undefined }));
vi.mock('../playback', async original => {
  const actual = await original<typeof import('../playback')>();
  return {
    ...actual,
    usePlaybackActions: () => fake.realSession?.actions ?? ({ playHere: fake.play, resumeHere: fake.play, enqueue: fake.enqueue, setRepeat: fake.setRepeat }),
    useSessionRuntime: () => fake.realSession ?? (fake.runtime ? {
      thisDeviceId: 'phone', settled: fake.settled,
      snapshot: () => ({ session: { playing: true, current: { trackId: song.id } }, isActiveDevice: true }),
    } : null),
    useSessionSelection: (select: (snapshot: { connection: string }) => unknown) => select({
      connection: fake.realSession ? fake.realSession.snapshot().connection : fake.connection,
    }),
  };
});

const song = track('00000000-0000-4000-8000-000000000001', null);
const otherSong = track('00000000-0000-4000-8000-000000000002', null);
const answer = {
  library: { artists: [], albums: [], tracks: [song], provider: null, top: { type: 'track', id: song.id, score: 3 } },
  catalog: null, catalogStatus: 'ready',
};

async function start(overrides: Partial<MediaIntent> = {}) {
  const view = render(<CarPlayController />);
  await act(async () => {
    fake.receive?.({ id: 'siri', expiresAt: Date.now() + 8000, resolve: false, mediaType: 'track', query: song.title, ...overrides });
  });
  return () => act(async () => view.rerender(<CarPlayController />));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  Object.assign(fake, { account: 'one', connection: 'online', runtime: true, cached: false, offline: false, realSession: null });
  fake.find.mockResolvedValue(answer);
});
afterEach(() => { vi.useRealTimers(); });

describe('Siri media runner', () => {
  it('resolves once through account restore, runtime creation and API refresh', async () => {
    fake.runtime = false;
    fake.account = null;
    fake.connection = 'connecting';
    const result = Promise.withResolvers<typeof answer>();
    fake.find.mockReturnValueOnce(result.promise);
    const refresh = await start({ resolve: true });
    expect(fake.find).not.toHaveBeenCalled();
    fake.account = 'one';
    await refresh();
    expect(fake.find).toHaveBeenCalledOnce();
    const signal = fake.find.mock.calls[0]![1].signal;
    fake.runtime = true;
    fake.connection = 'online';
    await refresh();
    expect(signal.aborted).toBe(false);
    await act(async () => { result.resolve(answer); });
    expect(fake.find).toHaveBeenCalledOnce();
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', true, { id: song.id, type: 'track', title: song.title });
    expect(fake.play).not.toHaveBeenCalled();
    expect(fake.release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fake.release).toHaveBeenCalledOnce();
  });

  it('keeps one handle alive across a socket reconnect while waiting for audio', async () => {
    const playback = Promise.withResolvers<boolean>();
    fake.settled.mockReturnValueOnce(playback.promise);
    const refresh = await start();
    expect(fake.play).toHaveBeenCalledOnce();
    fake.connection = 'connecting';
    await refresh();
    fake.connection = 'online';
    await refresh();
    expect(fake.complete).not.toHaveBeenCalled();
    await act(async () => { playback.resolve(true); });
    expect(fake.play).toHaveBeenCalledOnce();
    expect(fake.find).toHaveBeenCalledOnce();
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', true, undefined);
  });

  it('waits for reconnect before dispatching a remote-only result without searching again', async () => {
    const result = Promise.withResolvers<typeof answer>();
    fake.find.mockReturnValueOnce(result.promise);
    const refresh = await start();
    fake.connection = 'connecting';
    await refresh();
    await act(async () => { result.resolve(answer); });
    expect(fake.play).not.toHaveBeenCalled();
    fake.connection = 'online';
    await refresh();
    expect(fake.find).toHaveBeenCalledOnce();
    expect(fake.play).toHaveBeenCalledOnce();
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', true, undefined);
  });

  it.each([true, false])('starts a cached song as soon as the runtime exists and holds through engine failure (offline=%s)', async offline => {
    fake.runtime = false;
    fake.connection = 'connecting';
    fake.offline = offline;
    fake.cached = true;
    const playback = Promise.withResolvers<boolean>();
    fake.settled.mockReturnValueOnce(playback.promise);
    const refresh = await start({ mediaId: song.id });
    expect(fake.play).not.toHaveBeenCalled();
    fake.runtime = true;
    await refresh();
    expect(fake.find).not.toHaveBeenCalled();
    expect(fake.play).toHaveBeenCalledOnce();
    expect(fake.settled).toHaveBeenCalledWith('playback', 7750, expect.objectContaining({ requireLocal: true }));
    expect(fake.release).not.toHaveBeenCalled();
    expect(fake.complete).not.toHaveBeenCalled();
    await act(async () => { playback.resolve(false); });
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', false, undefined);
    expect(fake.release).toHaveBeenCalledOnce();
  });

  it('waits for the command only when Siri asks to queue a track', async () => {
    await start({ placement: 'next' });
    expect(fake.enqueue).toHaveBeenCalledExactlyOnceWith([song], 'next');
    expect(fake.play).not.toHaveBeenCalled();
    expect(fake.settled).toHaveBeenCalledWith('command', 7750, expect.objectContaining({ requireLocal: false }));
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', true, undefined);
  });

  it.each(['account change', 'timeout'])('aborts the lookup and ignores late results after %s', async reason => {
    const result = Promise.withResolvers<typeof answer>();
    fake.find.mockReturnValueOnce(result.promise);
    const refresh = await start();
    const signal = fake.find.mock.calls[0]![1].signal;
    if (reason === 'account change') {
      fake.account = 'two';
      await refresh();
    } else {
      await act(async () => { await vi.advanceTimersByTimeAsync(7750); });
    }
    expect(signal.aborted).toBe(true);
    await act(async () => { result.resolve(answer); });
    expect(fake.complete).toHaveBeenCalledOnce();
    expect(fake.complete.mock.calls[0]).toEqual(['siri', false, undefined]);
    expect(fake.play).not.toHaveBeenCalled();
  });

  it('reports failure through real SessionClient when Siri enqueue next is rejected (queue_full) or playTracks B rolls back to A', async () => {
    const core = await vi.importActual<typeof import('@squirmy/client-core')>('@squirmy/client-core');
    const { settled } = await import('../playback');
    const device = { id: 'phone', kind: 'ios' as const, name: 'Phone' };
    let version = 1;
    let queueVersion = 1;
    let serverSession = core.createInitialSession();
    const eventListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const pendingRequests: { payload: CommandEnvelope; callback: (error: Error | null, reply?: CommandAck) => void }[] = [];
    const emit = (event: string, payload: unknown) => {
      for (const listener of [...(eventListeners.get(event) ?? [])]) listener(payload);
    };
    const transport: SessionTransport = {
      isConnected: () => true,
      onConnectionChange: () => () => undefined,
      on: (event, listener) => {
        let set = eventListeners.get(event);
        if (!set) {
          set = new Set();
          eventListeners.set(event, set);
        }
        set.add(listener as (...args: unknown[]) => void);
        return () => set!.delete(listener as (...args: unknown[]) => void);
      },
      request: (event, payload, _timeout, callback) => {
        if (event === 'session:hello') {
          const { state, queue } = core.splitSession(serverSession);
          callback(null, {
            serverTime: Date.now(),
            snapshot: { version, queueVersion, scope: { type: 'shared' }, state, queue },
            devices: [{ ...device, canPlay: true, isCurrent: true, isActive: serverSession.activeDeviceId === device.id, lastSeenAt: Date.now() }],
          } as never);
          return;
        }
        if (event === 'time:sync') {
          callback(null, { clientTime: payload, serverTime: Date.now() } as never);
          return;
        }
        pendingRequests.push({
          payload: payload as CommandEnvelope,
          callback: callback as (error: Error | null, reply?: CommandAck) => void,
        });
      },
      report: () => undefined,
      signal: () => undefined,
    };
    const engineListeners = new Set<(event: EngineEvent) => void>();
    let status: EngineStatus = { state: 'idle', entryId: null, positionMs: 0 };
    const setStatus = (next: EngineStatus) => {
      status = next;
      for (const listener of [...engineListeners]) listener({ type: 'status', status: next });
    };
    const engine: PlayerEngine = {
      load: ({ entryId, autoplay }) => setStatus({ state: autoplay ? 'playing' : 'paused', entryId, positionMs: 0 }),
      preload: () => undefined,
      play: () => setStatus({ ...status, state: 'playing' }),
      pause: () => setStatus({ ...status, state: 'paused' }),
      seek: positionMs => setStatus({ ...status, positionMs }),
      stop: () => setStatus({ state: 'idle', entryId: null, positionMs: 0 }),
      setGain: () => undefined,
      getStatus: () => status,
      subscribe: listener => {
        engineListeners.add(listener);
        return () => engineListeners.delete(listener);
      },
    };
    const client = new core.SessionClient({
      transport,
      device,
      player: {
        engine,
        baseUrl: 'https://music.example',
        resolvePlayback: async entry => ({
          trackId: entry.trackId, albumId: entry.albumId, fileId: '00000000-0000-4000-8000-000000000900',
          url: `/stream/${entry.trackId}`, expiresAt: new Date(Date.now() + 60_000).toISOString(),
          profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac', lossless: true,
          bitrate: null, sampleRate: 44_100, bitDepth: 16, durationMs: entry.durationMs, bytes: null,
          normalization: { trackGainDb: -6, albumGainDb: null, trackPeak: null, albumPeak: null },
          source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44_100, bitDepth: 16, channels: 2, bytes: null, versionId: null },
          transcodeReason: null, timing: null,
        }),
      },
    });
    const apply = (command: SessionCommand, commandId: string) => {
      const next = core.reduceParsedSession(serverSession, { command, commandId, now: Date.now(), deviceId: device.id, activeDeviceAway: false });
      if (next !== serverSession) {
        serverSession = next;
        version += 1;
        queueVersion += 1;
      }
      return version;
    };
    const ackNext = (ok: boolean, error = 'rejected') => {
      const req = pendingRequests.shift()!;
      if (!ok) return req.callback(null, { ok: false, error });
      const nextVersion = apply(req.payload.command, req.payload.commandId);
      req.callback(null, { ok: true, version: nextVersion });
      const { state, queue } = core.splitSession(serverSession);
      emit('session:queue', { version, queueVersion, queue });
      emit('session:state', { version, state });
    };
    client.start();

    const settleRuntime: SettleRuntime = {
      client,
      engine,
      loading: { subscribe: () => () => undefined },
      isOffline: () => fake.offline,
    };
    fake.realSession = {
      thisDeviceId: device.id,
      snapshot: () => client.getSnapshot(),
      trackCommands: () => client.trackCommands(),
      settled: (wait, timeoutMs, options) => settled(settleRuntime, wait, timeoutMs, options),
      actions: {
        playHere: tracks => Boolean(client.dispatch({
          type: 'playTracks',
          tracks: tracks.map(item => ({ trackId: item.id, albumId: item.album?.id ?? null, durationMs: item.durationMs })),
          seed: 1,
          playHere: true,
        })),
        resumeHere: () => Boolean(client.dispatch({ type: 'play', playHere: true })),
        enqueue: (tracks, placement) => client.dispatch({
          type: 'enqueue',
          tracks: tracks.map(item => ({ trackId: item.id, albumId: item.album?.id ?? null, durationMs: item.durationMs })),
          placement,
        }),
        setRepeat: value => client.dispatch({ type: 'setRepeat', value }),
      },
    };

    try {
      // 1. Enqueue next rejected with queue_full -> Siri receives false.
      await start({ id: 'enqueue-fail', placement: 'next' });
      expect(pendingRequests).toHaveLength(1);
      await act(async () => { ackNext(false, 'queue_full'); });
      expect(fake.complete).toHaveBeenLastCalledWith('enqueue-fail', false, undefined);

      // 2. Start Track A so it is playing locally.
      apply({ type: 'playTracks', tracks: [{ trackId: song.id, albumId: null, durationMs: song.durationMs }], seed: 1, playHere: true }, 'seed-a');
      const { state, queue } = core.splitSession(serverSession);
      emit('session:queue', { version, queueVersion, queue });
      emit('session:state', { version, state });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(client.getSnapshot().session.current?.trackId).toBe(song.id);
      expect(engine.getStatus().state).toBe('playing');

      // Siri plays Track B -> server rejects -> rolls back to A -> Siri receives false.
      fake.find.mockResolvedValueOnce({
        library: { artists: [], albums: [], tracks: [otherSong], provider: null, top: { type: 'track', id: otherSong.id, score: 3 } },
        catalog: null, catalogStatus: 'ready',
      });
      await start({ id: 'play-b-fail', query: otherSong.title });
      expect(pendingRequests).toHaveLength(1);
      await act(async () => { ackNext(false, 'invalid_track'); });
      expect(fake.complete).toHaveBeenLastCalledWith('play-b-fail', false, undefined);
      expect(client.getSnapshot().session.current?.trackId).toBe(song.id);

      // 3. Siri plays Track B with repeatMode='one' -> playTracks succeeds, setRepeat rejected -> Siri receives false.
      fake.find.mockResolvedValueOnce({
        library: { artists: [], albums: [], tracks: [otherSong], provider: null, top: { type: 'track', id: otherSong.id, score: 3 } },
        catalog: null, catalogStatus: 'ready',
      });
      await start({ id: 'repeat-fail', query: otherSong.title, repeatMode: 'one' });
      expect(pendingRequests).toHaveLength(2);
      await act(async () => {
        ackNext(true);
        await Promise.resolve();
        ackNext(false, 'invalid_repeat');
      });
      expect(fake.complete).toHaveBeenLastCalledWith('repeat-fail', false, undefined);

      // 4. Siri plays Track A with repeatMode='all' while an unrelated command is rejected -> Siri receives true.
      fake.find.mockResolvedValueOnce(answer);
      await start({ id: 'repeat-ok', query: song.title, repeatMode: 'all' });
      expect(pendingRequests).toHaveLength(2);
      client.dispatch({ type: 'enqueue', placement: 'last', tracks: [{ trackId: otherSong.id, albumId: null, durationMs: otherSong.durationMs }] });
      expect(pendingRequests).toHaveLength(3);
      await act(async () => {
        ackNext(true);
        ackNext(true);
        ackNext(false, 'queue_full');
        await Promise.resolve();
      });
      expect(fake.complete).toHaveBeenLastCalledWith('repeat-ok', true, undefined);

      // 5. Multi-command local refusal (playHere dispatches, setRepeat dispatches nothing) fails.
      const origSetRepeat = fake.realSession!.actions.setRepeat;
      fake.realSession!.actions.setRepeat = () => null;
      fake.find.mockResolvedValueOnce(answer);
      await start({ id: 'repeat-local-refusal', query: song.title, repeatMode: 'one' });
      expect(fake.complete).toHaveBeenLastCalledWith('repeat-local-refusal', false, undefined);
      // Drain the playTracks request from step 5 so queue stays clean.
      await act(async () => { ackNext(true); await Promise.resolve(); });
      fake.realSession!.actions.setRepeat = origSetRepeat;

      // 6. Runtime change between playHere and setRepeat refuses without switching trackers.
      const originalSession = fake.realSession!;
      const secondTrackSpy = vi.fn(() => client.trackCommands());
      const secondSetRepeatSpy = vi.fn(() => 'should-not-run');
      let triggerMidDispatchRerender: (() => void) | undefined;
      originalSession.actions.playHere = tracks => {
        const ok = Boolean(client.dispatch({
          type: 'playTracks',
          tracks: tracks.map(item => ({ trackId: item.id, albumId: item.album?.id ?? null, durationMs: item.durationMs })),
          seed: 1,
          playHere: true,
        }));
        fake.realSession = {
          ...originalSession,
          trackCommands: secondTrackSpy,
          actions: { ...originalSession.actions, setRepeat: secondSetRepeatSpy },
        };
        triggerMidDispatchRerender?.();
        return ok;
      };
      const midView = await act(async () => render(<CarPlayController />));
      triggerMidDispatchRerender = () => { act(() => midView.rerender(<CarPlayController />)); };
      fake.find.mockResolvedValueOnce(answer);
      await act(async () => {
        fake.receive?.({ id: 'runtime-mid-dispatch', expiresAt: Date.now() + 8000, resolve: false, mediaType: 'track', query: song.title, repeatMode: 'one' });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(secondTrackSpy).not.toHaveBeenCalled();
      expect(secondSetRepeatSpy).not.toHaveBeenCalled();
      expect(fake.complete).toHaveBeenLastCalledWith('runtime-mid-dispatch', false, undefined);
      await act(async () => { ackNext(true); await Promise.resolve(); });

      // 7. Runtime change after settled() resolves rejects the intent.
      let resolveSettled!: (ok: boolean) => void;
      const settledSession = {
        ...originalSession,
        actions: {
          ...originalSession.actions,
          playHere: (tracks: readonly TrackSummary[]) => Boolean(client.dispatch({
            type: 'playTracks',
            tracks: tracks.map(item => ({ trackId: item.id, albumId: item.album?.id ?? null, durationMs: item.durationMs })),
            seed: 1,
            playHere: true,
          })),
        },
        settled: vi.fn(() => new Promise<boolean>(resolve => { resolveSettled = resolve; })),
      };
      fake.realSession = settledSession;
      await act(async () => midView.rerender(<CarPlayController />));
      fake.find.mockResolvedValueOnce(answer);
      await act(async () => {
        fake.receive?.({ id: 'runtime-post-settled', expiresAt: Date.now() + 8000, resolve: false, mediaType: 'track', query: song.title });
      });
      fake.realSession = { ...settledSession };
      await act(async () => midView.rerender(<CarPlayController />));
      await act(async () => { resolveSettled(true); await Promise.resolve(); });
      expect(fake.complete).toHaveBeenLastCalledWith('runtime-post-settled', false, undefined);
      act(() => midView.unmount());
    } finally {
      client.dispose();
    }
  });
});
