// @vitest-environment jsdom
import '../test/render';
import '../test/playback';
import type { EngineEvent, EngineStatus, SessionClientSnapshot } from '@squirmy/client-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { settled, type SettleRuntime } from './playback';

function makeRuntime(initial: {
  connection?: 'online' | 'offline' | 'connecting';
  isActiveDevice?: boolean;
  playing?: boolean;
  stalled?: boolean;
  entryId?: string | null;
  entryState?: 'ready' | 'preparing' | 'failed';
  unacked?: boolean;
  offline?: boolean;
  engineState?: EngineStatus['state'];
  engineEntryId?: string | null;
} = {}) {
  const snapshotListeners = new Set<() => void>();
  const commandListeners = new Set<() => void>();
  const loadingListeners = new Set<() => void>();
  const engineListeners = new Set<(event: EngineEvent) => void>();

  let state = {
    connection: initial.connection ?? 'online',
    isActiveDevice: initial.isActiveDevice ?? true,
    playing: initial.playing ?? true,
    stalled: initial.stalled ?? false,
    entryId: initial.entryId === undefined ? 'e1' : initial.entryId,
    entryState: initial.entryState ?? 'ready',
    unacked: initial.unacked ?? false,
    disposed: false,
    offline: initial.offline ?? false,
    engineState: initial.engineState ?? 'paused',
    engineEntryId: initial.engineEntryId === undefined ? 'e1' : initial.engineEntryId,
  };

  const runtime: SettleRuntime = {
    client: {
      getSnapshot: () => ({
        connection: state.connection,
        isActiveDevice: state.isActiveDevice,
        session: {
          playing: state.playing,
          activeDeviceId: state.isActiveDevice ? 'phone' : 'remote',
          stalled: state.stalled,
          current: state.entryId
            ? { id: state.entryId, trackId: 't1', albumId: null, durationMs: 100_000, state: state.entryState }
            : null,
        },
      } as unknown as SessionClientSnapshot),
      subscribe: listener => {
        snapshotListeners.add(listener);
        return () => snapshotListeners.delete(listener);
      },
      save: () => ({ pending: state.unacked ? [{ ackVersion: null }] : [] } as never),
      hasUnackedCommands: () => state.unacked,
      isDisposed: () => state.disposed,
      onCommandSettled: listener => {
        commandListeners.add(listener);
        return () => commandListeners.delete(listener);
      },
    },
    engine: {
      getStatus: () => ({
        state: state.engineState,
        entryId: state.engineEntryId,
        positionMs: 0,
      } as EngineStatus),
      subscribe: listener => {
        engineListeners.add(listener);
        return () => engineListeners.delete(listener);
      },
    },
    loading: {
      subscribe: listener => {
        loadingListeners.add(listener);
        return () => loadingListeners.delete(listener);
      },
    },
    isOffline: () => state.offline,
  };

  return {
    runtime,
    update(patch: Partial<typeof state>) {
      state = { ...state, ...patch };
    },
    emitSnapshot: () => snapshotListeners.forEach(fn => fn()),
    emitCommandSettled: () => commandListeners.forEach(fn => fn()),
    emitEngine: (event: EngineEvent) => engineListeners.forEach(fn => fn(event)),
  };
}

describe('settled()', () => {
  afterEach(() => vi.useRealTimers());

  it('resolves when onCommandSettled fires even if the visible snapshot did not emit', async () => {
    vi.useFakeTimers();
    const harness = makeRuntime({ unacked: true, playing: false });
    const promise = settled(harness.runtime, 'command', 6000);

    // Server acks the command without any snapshot change (no `subscribe` notification).
    harness.update({ unacked: false });
    harness.emitCommandSettled();

    await expect(promise).resolves.toBe(true);
  });

  it.each(['command', 'playback'] as const)('aborts a pending %s wait when teardown discards the command', async wait => {
    vi.useFakeTimers();
    const harness = makeRuntime({ unacked: true, playing: false });
    const promise = settled(harness.runtime, wait, 6000);
    harness.update({ unacked: false, disposed: true });
    harness.emitCommandSettled();
    await expect(promise).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves immediately for offline local commands without waiting for server acks', async () => {
    const harness = makeRuntime({ connection: 'offline', offline: true, isActiveDevice: true, unacked: true, playing: false });
    await expect(settled(harness.runtime, 'command', 6000)).resolves.toBe(true);
  });

  it('aborts immediately when offline while another device is active instead of hanging until timeout', async () => {
    vi.useFakeTimers();
    const harness = makeRuntime({ connection: 'offline', offline: true, isActiveDevice: false, unacked: true });
    await expect(settled(harness.runtime, 'command', 6000)).resolves.toBe(false);
  });

  it('scopes engine errors to the current entryId and waits until the new track starts playing', async () => {
    vi.useFakeTimers();
    const harness = makeRuntime({ playing: true, entryId: 'e2', engineEntryId: 'e1', engineState: 'loading' });
    const promise = settled(harness.runtime, 'playback', 12_000);

    // A stale error from the previous entry must not prematurely settle the new entry.
    let resolved = false;
    void promise.then(() => { resolved = true; });
    harness.emitEngine({ type: 'error', entryId: 'e1', message: 'stale' });
    await Promise.resolve();
    expect(resolved).toBe(false);

    // Once the new entry starts playing, settled resolves true.
    harness.update({ engineEntryId: 'e2', engineState: 'playing' });
    harness.emitEngine({ type: 'status', status: { state: 'playing', entryId: 'e2', positionMs: 0 } as EngineStatus });
    await expect(promise).resolves.toBe(true);
  });

  it('reports failure when the current entry itself errors', async () => {
    vi.useFakeTimers();
    const harness = makeRuntime({ playing: true, entryId: 'e2', engineEntryId: 'e2', engineState: 'loading' });
    const promise = settled(harness.runtime, 'playback', 12_000);

    harness.emitEngine({ type: 'error', entryId: 'e2', message: 'decode failed' });
    await expect(promise).resolves.toBe(false);
  });

  it.each([{ entryId: null }, { playing: false }, { entryState: 'failed' as const }])('rejects an unplayable target %o', async initial => {
    await expect(settled(makeRuntime(initial).runtime, 'playback', 6000)).resolves.toBe(false);
  });

  it('accepts an acknowledged remote play only for requests that allow remote playback', async () => {
    const { runtime } = makeRuntime({ isActiveDevice: false });
    await expect(settled(runtime, 'playback', 6000)).resolves.toBe(true);
    await expect(settled(runtime, 'playback', 6000, { requireLocal: true })).resolves.toBe(false);
  });

  it.each(['connecting', 'offline'] as const)('requires matching engine playback without a server ack while %s', async connection => {
    vi.useFakeTimers();
    const harness = makeRuntime({ connection, offline: connection === 'offline', unacked: true, engineEntryId: 'previous', engineState: 'playing' });
    const done = vi.fn();
    const promise = settled(harness.runtime, 'playback', 6000, { requireLocal: true }).then(done);
    await vi.advanceTimersByTimeAsync(100);
    expect(done).not.toHaveBeenCalled();
    harness.update({ engineEntryId: 'e1' });
    harness.emitEngine({ type: 'status', status: harness.runtime.engine.getStatus() });
    await promise;
    expect(done).toHaveBeenCalledWith(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails fast when engine status is already error for the current entry unless a retry load is in flight', async () => {
    const errored = makeRuntime({ playing: true, entryId: 'e2', engineEntryId: 'e2', engineState: 'error' });
    await expect(settled(errored.runtime, 'playback', 12_000)).resolves.toBe(false);

    // While a retry load is in flight for e2, settled must wait rather than aborting on the stale error status.
    vi.useFakeTimers();
    let loading = true;
    const retrying = makeRuntime({ playing: true, entryId: 'e2', engineEntryId: 'e2', engineState: 'error' });
    retrying.runtime.client.isLoadingEntry = entryId => loading && entryId === 'e2';
    const promise = settled(retrying.runtime, 'playback', 12_000);
    let resolved = false;
    void promise.then(() => { resolved = true; });
    await Promise.resolve();
    expect(resolved).toBe(false);

    loading = false;
    retrying.update({ engineEntryId: 'e2', engineState: 'playing' });
    retrying.emitEngine({ type: 'status', status: { state: 'playing', entryId: 'e2', positionMs: 0 } as EngineStatus });
    await expect(promise).resolves.toBe(true);
  });

  it('ends the engine wait when Siri cancels the intent', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const promise = settled(makeRuntime().runtime, 'playback', 6000, { signal: controller.signal });
    controller.abort();
    await expect(promise).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('settled() with real SessionClient', () => {
  afterEach(() => vi.useRealTimers());

  const trackA = '00000000-0000-4000-8000-000000000001';
  const trackB = '00000000-0000-4000-8000-000000000002';
  const trackC = '00000000-0000-4000-8000-000000000003';

  async function createRealHarness(options: {
    connect?: boolean;
    offline?: boolean;
    autoPlayEngine?: boolean;
    otherActive?: boolean;
  } = {}) {
    const core = await vi.importActual<typeof import('@squirmy/client-core')>('@squirmy/client-core');
    const device = { id: 'phone', kind: 'ios' as const, name: 'Phone' };
    let version = 1;
    let queueVersion = 1;
    let serverSession = core.createInitialSession();
    let offline = options.offline ?? false;
    let connected = options.connect ?? true;
    const autoPlayEngine = options.autoPlayEngine ?? true;
    const eventListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const connectionListeners = new Set<(connected: boolean) => void>();
    const pendingRequests: {
      event: string;
      payload: import('@squirmy/contracts').CommandEnvelope;
      callback: (error: Error | null, reply?: import('@squirmy/contracts').CommandAck) => void;
    }[] = [];

    const emit = (event: string, payload: unknown) => {
      for (const listener of [...(eventListeners.get(event) ?? [])]) listener(payload);
    };
    const transport: import('@squirmy/client-core').SessionTransport = {
      isConnected: () => connected,
      onConnectionChange: listener => {
        connectionListeners.add(listener);
        return () => connectionListeners.delete(listener);
      },
      on: (event, listener) => {
        let set = eventListeners.get(event);
        if (!set) {
          set = new Set();
          eventListeners.set(event, set);
        }
        set.add(listener as (...args: unknown[]) => void);
        return () => set!.delete(listener as (...args: unknown[]) => void);
      },
      request: (event, payload, timeoutMs, callback) => {
        if (event === 'session:hello') {
          const { state, queue } = core.splitSession(serverSession);
          const devices = [
            { ...device, canPlay: true, isCurrent: true, isActive: serverSession.activeDeviceId === device.id, lastSeenAt: Date.now() },
            ...(options.otherActive || serverSession.activeDeviceId === 'other'
              ? [{ id: 'other', kind: 'web' as const, name: 'Web', canPlay: true, isCurrent: false, isActive: serverSession.activeDeviceId === 'other', lastSeenAt: Date.now() }]
              : []),
          ];
          callback(null, {
            serverTime: Date.now(),
            snapshot: { version, queueVersion, scope: { type: 'shared' }, state, queue },
            devices,
          } as never);
          return;
        }
        if (event === 'time:sync') {
          callback(null, { clientTime: payload, serverTime: Date.now() } as never);
          return;
        }
        let done = false;
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          callback(new Error('timeout'));
        }, timeoutMs);
        pendingRequests.push({
          event,
          payload: payload as import('@squirmy/contracts').CommandEnvelope,
          callback: (error, reply) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            callback(error, reply as never);
          },
        });
      },
      report: () => undefined,
      signal: () => undefined,
    };

    const engineListeners = new Set<(event: EngineEvent) => void>();
    let engineStatus: EngineStatus = { state: 'idle', entryId: null, positionMs: 0 };
    const setEngineStatus = (next: EngineStatus) => {
      engineStatus = next;
      for (const listener of [...engineListeners]) listener({ type: 'status', status: next });
    };
    const engine: import('@squirmy/client-core').PlayerEngine = {
      load: ({ entryId, autoplay }) => {
        setEngineStatus({ state: autoplay && autoPlayEngine ? 'playing' : autoplay ? 'loading' : 'paused', entryId, positionMs: 0 });
      },
      preload: () => undefined,
      play: () => setEngineStatus({ ...engineStatus, state: autoPlayEngine ? 'playing' : 'loading' }),
      pause: () => setEngineStatus({ ...engineStatus, state: 'paused' }),
      seek: positionMs => setEngineStatus({ ...engineStatus, positionMs }),
      stop: () => setEngineStatus({ state: 'idle', entryId: null, positionMs: 0 }),
      setGain: () => undefined,
      getStatus: () => engineStatus,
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
          trackId: entry.trackId,
          albumId: entry.albumId,
          fileId: '00000000-0000-4000-8000-000000000900',
          url: `/stream/${entry.trackId}`,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          profile: 'original',
          transcoded: false,
          mime: 'audio/flac',
          codec: 'flac',
          lossless: true,
          bitrate: null,
          sampleRate: 44_100,
          bitDepth: 16,
          durationMs: entry.durationMs,
          bytes: null,
          normalization: { trackGainDb: -6, albumGainDb: null, trackPeak: null, albumPeak: null },
          source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44_100, bitDepth: 16, channels: 2, bytes: null, versionId: null },
          transcodeReason: null,
          timing: null,
        }),
      },
    });
    const runtime: SettleRuntime = {
      client,
      engine,
      loading: { subscribe: () => () => undefined },
      isOffline: () => offline,
    };
    client.start();

    const applyServer = (
      command: import('@squirmy/contracts').SessionCommand,
      commandId = `srv-${version}`,
      deviceId = device.id,
      emitUpdate = true,
    ) => {
      const next = core.reduceParsedSession(serverSession, {
        command,
        commandId,
        now: Date.now(),
        deviceId,
        activeDeviceAway: false,
      });
      if (next === serverSession) return version;
      serverSession = next;
      version += 1;
      queueVersion += 1;
      if (emitUpdate) {
        const { state, queue } = core.splitSession(serverSession);
        emit('session:queue', { version, queueVersion, queue });
        emit('session:state', { version, state });
      }
      return version;
    };

    const ackNext = (ok = true, error = 'rejected') => {
      const req = pendingRequests.shift();
      if (!req) throw new Error('No pending request to ack');
      if (!ok) {
        req.callback(null, { ok: false, error });
        return;
      }
      const nextVersion = applyServer(req.payload.command, req.payload.commandId, device.id, false);
      req.callback(null, { ok: true, version: nextVersion });
      const { state, queue } = core.splitSession(serverSession);
      emit('session:queue', { version, queueVersion, queue });
      emit('session:state', { version, state });
    };

    return {
      core,
      client,
      engine,
      runtime,
      pendingRequests,
      applyServer,
      ackNext,
      setEngineStatus,
      setOffline: (next: boolean) => { offline = next; },
      setConnected: (next: boolean) => {
        connected = next;
        for (const listener of [...connectionListeners]) listener(next);
      },
    };
  }

  it('fails settlement when enqueue next is rejected with queue_full', async () => {
    const harness = await createRealHarness();
    const commands = harness.client.trackCommands();
    try {
      commands.capture(() => {
        harness.client.dispatch({
          type: 'enqueue',
          placement: 'next',
          tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
        });
      });
      const wait = settled(harness.runtime, 'command', 6000, { commands });
      expect(harness.pendingRequests).toHaveLength(1);
      harness.ackNext(false, 'queue_full');
      await expect(wait).resolves.toBe(false);
      expect(harness.client.hasUnackedCommands()).toBe(false);
    } finally {
      commands.dispose();
      harness.client.dispose();
    }
  });

  it('fails settlement when rejected playTracks B rolls back to already-playing A', async () => {
    const harness = await createRealHarness();
    const commands = harness.client.trackCommands();
    try {
      harness.applyServer({
        type: 'playTracks',
        tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
        seed: 1,
        playHere: true,
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(harness.client.getSnapshot().session.playing).toBe(true);
      expect(harness.client.getSnapshot().session.current?.trackId).toBe(trackA);
      expect(harness.engine.getStatus().state).toBe('playing');

      commands.capture(() => {
        harness.client.dispatch({
          type: 'playTracks',
          tracks: [{ trackId: trackB, albumId: null, durationMs: 120_000 }],
          seed: 2,
          playHere: true,
        });
      });
      const wait = settled(harness.runtime, 'playback', 6000, { requireLocal: true, commands });
      expect(harness.pendingRequests).toHaveLength(1);
      harness.ackNext(false, 'invalid_track');
      await expect(wait).resolves.toBe(false);
      // Verify rollback restored track A locally, yet settlement still reported failure.
      expect(harness.client.getSnapshot().session.current?.trackId).toBe(trackA);
      expect(harness.client.getSnapshot().session.playing).toBe(true);
    } finally {
      commands.dispose();
      harness.client.dispose();
    }
  });

  it('handles synchronous ack and synchronous rejection before settled() subscribes (LocalSessionTransport)', async () => {
    const core = await vi.importActual<typeof import('@squirmy/client-core')>('@squirmy/client-core');
    const local = new core.LocalSessionTransport();
    const client = new core.SessionClient({
      transport: local,
      device: { id: 'phone', kind: 'ios', name: 'Phone' },
    });
    client.start();
    const runtime: SettleRuntime = {
      client,
      engine: { getStatus: () => ({ state: 'idle', entryId: null, positionMs: 0 }), subscribe: () => () => undefined },
      loading: { subscribe: () => () => undefined },
      isOffline: () => false,
    };
    const accepted = client.trackCommands();
    const rejected = client.trackCommands();
    try {
      accepted.capture(() => { client.dispatch({ type: 'setRepeat', value: 'all' }); });
      await expect(settled(runtime, 'command', 6000, { commands: accepted })).resolves.toBe(true);

      rejected.capture(() => { client.dispatch({ type: 'undo', commandId: 'missing' }); });
      await expect(settled(runtime, 'command', 6000, { commands: rejected })).resolves.toBe(false);
    } finally {
      accepted.dispose();
      rejected.dispose();
      client.dispose();
    }
  });

  it('fails settlement when an in-flight command times out while online', async () => {
    vi.useFakeTimers();
    const harness = await createRealHarness();
    const commands = harness.client.trackCommands();
    try {
      commands.capture(() => {
        harness.client.dispatch({
          type: 'enqueue',
          placement: 'next',
          tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
        });
      });
      const wait = settled(harness.runtime, 'command', 30_000, { commands });
      // COMMAND_TIMEOUT_MS is 20_000 ms; drop fires before settled()'s 30_000 ms deadline.
      await vi.advanceTimersByTimeAsync(20_000);
      await expect(wait).resolves.toBe(false);
    } finally {
      commands.dispose();
      harness.client.dispose();
    }
  });

  it('waits across reconnect resend and reflects the resent command outcome', async () => {
    const harness = await createRealHarness();
    const commands = harness.client.trackCommands();
    try {
      commands.capture(() => {
        harness.client.dispatch({
          type: 'enqueue',
          placement: 'next',
          tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
        });
      });
      const wait = settled(harness.runtime, 'command', 6000, { commands });
      // Connection drops before the first send is acked.
      harness.pendingRequests.length = 0;
      harness.setConnected(false);
      // Reconnect resends the pending command.
      harness.setConnected(true);
      expect(harness.pendingRequests).toHaveLength(1);
      harness.ackNext(true);
      await expect(wait).resolves.toBe(true);
    } finally {
      commands.dispose();
      harness.client.dispose();
    }

    // Reconnect where another device took over discards the pending play command.
    const takeover = await createRealHarness();
    const takeoverCommands = takeover.client.trackCommands();
    try {
      takeoverCommands.capture(() => {
        takeover.client.dispatch({
          type: 'playTracks',
          tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
          seed: 1,
          playHere: true,
        });
      });
      const wait = settled(takeover.runtime, 'playback', 6000, { requireLocal: true, commands: takeoverCommands });
      takeover.pendingRequests.length = 0;
      takeover.setConnected(false);
      takeover.applyServer({
        type: 'playTracks',
        tracks: [{ trackId: trackB, albumId: null, durationMs: 120_000 }],
        seed: 2,
        playHere: true,
      }, 'other-1', 'other', false);
      takeover.setConnected(true);
      await expect(wait).resolves.toBe(false);
    } finally {
      takeoverCommands.dispose();
      takeover.client.dispose();
    }
  });

  it('fails promptly on SessionClient disposal both before and after server ack', async () => {
    const beforeAck = await createRealHarness();
    const c1 = beforeAck.client.trackCommands();
    try {
      c1.capture(() => {
        beforeAck.client.dispatch({ type: 'setRepeat', value: 'all' });
      });
      const wait = settled(beforeAck.runtime, 'command', 6000, { commands: c1 });
      beforeAck.client.dispose();
      await expect(wait).resolves.toBe(false);
    } finally {
      c1.dispose();
    }

    const afterAck = await createRealHarness({ autoPlayEngine: false });
    const c2 = afterAck.client.trackCommands();
    try {
      c2.capture(() => {
        afterAck.client.dispatch({
          type: 'playTracks',
          tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
          seed: 1,
          playHere: true,
        });
      });
      const wait = settled(afterAck.runtime, 'playback', 6000, { requireLocal: true, commands: c2 });
      afterAck.ackNext(true);
      await Promise.resolve();
      // Command is acked, engine is still loading, then client disposes.
      afterAck.client.dispose();
      await expect(wait).resolves.toBe(false);
    } finally {
      c2.dispose();
    }
  });

  it('succeeds for acknowledged no-op commands (repeat already set, resume while already playing)', async () => {
    const harness = await createRealHarness();
    const cRepeat = harness.client.trackCommands();
    const cResume = harness.client.trackCommands();
    try {
      harness.applyServer({
        type: 'playTracks',
        tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
        seed: 1,
        playHere: true,
      });
      harness.applyServer({ type: 'setRepeat', value: 'all' });
      await Promise.resolve();

      cRepeat.capture(() => { harness.client.dispatch({ type: 'setRepeat', value: 'all' }); });
      const repeatWait = settled(harness.runtime, 'command', 6000, { commands: cRepeat });
      harness.ackNext(true);
      await expect(repeatWait).resolves.toBe(true);

      cResume.capture(() => { harness.client.dispatch({ type: 'play', playHere: true }); });
      const resumeWait = settled(harness.runtime, 'playback', 6000, { requireLocal: true, commands: cResume });
      harness.ackNext(true);
      await expect(resumeWait).resolves.toBe(true);
    } finally {
      cRepeat.dispose();
      cResume.dispose();
      harness.client.dispose();
    }
  });

  it('ignores unrelated concurrent command rejections and pending states', async () => {
    const harness = await createRealHarness();
    const commands = harness.client.trackCommands();
    try {
      // Unrelated command dispatched concurrently outside capture.
      harness.client.dispatch({
        type: 'enqueue',
        placement: 'last',
        tracks: [{ trackId: trackC, albumId: null, durationMs: 120_000 }],
      });
      commands.capture(() => {
        harness.client.dispatch({ type: 'setRepeat', value: 'one' });
      });
      const wait = settled(harness.runtime, 'command', 6000, { commands });
      expect(harness.pendingRequests).toHaveLength(2);
      // Reject the unrelated command first, then ack our intent's command.
      harness.ackNext(false, 'queue_full');
      harness.ackNext(true);
      await expect(wait).resolves.toBe(true);
    } finally {
      commands.dispose();
      harness.client.dispose();
    }

    // Tracked command acks while a second unrelated command remains unacked.
    const unblocked = await createRealHarness();
    const tracked = unblocked.client.trackCommands();
    try {
      tracked.capture(() => { unblocked.client.dispatch({ type: 'setRepeat', value: 'all' }); });
      unblocked.client.dispatch({
        type: 'enqueue',
        placement: 'next',
        tracks: [{ trackId: trackC, albumId: null, durationMs: 120_000 }],
      });
      const wait = settled(unblocked.runtime, 'command', 6000, { commands: tracked });
      unblocked.ackNext(true);
      await expect(wait).resolves.toBe(true);
      expect(unblocked.client.hasUnackedCommands()).toBe(true);
    } finally {
      tracked.dispose();
      unblocked.client.dispose();
    }
  });

  it('requires every command in a multi-dispatch intent (playTracks + setRepeat) to succeed', async () => {
    const harness = await createRealHarness();
    const commands = harness.client.trackCommands();
    try {
      commands.capture(() => {
        harness.client.dispatch({
          type: 'playTracks',
          tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
          seed: 1,
          playHere: true,
        });
        harness.client.dispatch({ type: 'setRepeat', value: 'one' });
      });
      const wait = settled(harness.runtime, 'playback', 6000, { requireLocal: true, commands });
      expect(harness.pendingRequests).toHaveLength(2);
      // Play succeeds and audio starts, then setRepeat is rejected.
      harness.ackNext(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(harness.engine.getStatus().state).toBe('playing');
      harness.ackNext(false, 'invalid_repeat');
      await expect(wait).resolves.toBe(false);
    } finally {
      commands.dispose();
      harness.client.dispose();
    }
  });

  it('preserves offline/local playback and enqueue behavior while still failing local transport rejections', async () => {
    const harness = await createRealHarness({ connect: false, offline: true });
    const cPlay = harness.client.trackCommands();
    const cEnqueue = harness.client.trackCommands();
    try {
      cPlay.capture(() => {
        harness.client.dispatch({
          type: 'playTracks',
          tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
          seed: 1,
          playHere: true,
        });
      });
      await expect(settled(harness.runtime, 'playback', 6000, { requireLocal: true, commands: cPlay })).resolves.toBe(true);

      cEnqueue.capture(() => {
        harness.client.dispatch({
          type: 'enqueue',
          placement: 'next',
          tracks: [{ trackId: trackB, albumId: null, durationMs: 120_000 }],
        });
      });
      await expect(settled(harness.runtime, 'command', 6000, { commands: cEnqueue })).resolves.toBe(true);
    } finally {
      cPlay.dispose();
      cEnqueue.dispose();
      harness.client.dispose();
    }

    // Even when offline=true, a LocalSessionTransport rejection must fail settlement.
    const core = await vi.importActual<typeof import('@squirmy/client-core')>('@squirmy/client-core');
    const local = new core.LocalSessionTransport();
    const client = new core.SessionClient({
      transport: local,
      device: { id: 'phone', kind: 'ios', name: 'Phone' },
    });
    client.start();
    const runtime: SettleRuntime = {
      client,
      engine: { getStatus: () => ({ state: 'idle', entryId: null, positionMs: 0 }), subscribe: () => () => undefined },
      loading: { subscribe: () => () => undefined },
      isOffline: () => true,
    };
    const rejected = client.trackCommands();
    try {
      rejected.capture(() => { client.dispatch({ type: 'undo', commandId: 'missing' }); });
      await expect(settled(runtime, 'command', 6000, { commands: rejected })).resolves.toBe(false);
    } finally {
      rejected.dispose();
      client.dispose();
    }
  });

  it('starts a local file before hello while connecting, or fails if hello reconnect rejects it before audio starts', async () => {
    // 1. Local file starts while still connecting (offline=false, connection='offline' before hello).
    const fast = await createRealHarness({ connect: false, offline: false });
    const cFast = fast.client.trackCommands();
    try {
      cFast.capture(() => {
        fast.client.dispatch({
          type: 'playTracks',
          tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
          seed: 1,
          playHere: true,
        });
      });
      await expect(settled(fast.runtime, 'playback', 6000, { requireLocal: true, commands: cFast })).resolves.toBe(true);
    } finally {
      cFast.dispose();
      fast.client.dispose();
    }

    // 2. Engine still loading when socket connects and server rejects playTracks -> fails promptly.
    const slow = await createRealHarness({ connect: false, offline: false, autoPlayEngine: false });
    const cSlow = slow.client.trackCommands();
    try {
      cSlow.capture(() => {
        slow.client.dispatch({
          type: 'playTracks',
          tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
          seed: 1,
          playHere: true,
        });
      });
      const wait = settled(slow.runtime, 'playback', 6000, { requireLocal: true, commands: cSlow });
      slow.setConnected(true);
      expect(slow.pendingRequests).toHaveLength(1);
      slow.ackNext(false, 'invalid_track');
      await expect(wait).resolves.toBe(false);
    } finally {
      cSlow.dispose();
      slow.client.dispose();
    }
  });

  it('refuses idle trackers and local dispatch refusals while preserving retry of an errored entry', async () => {
    const harness = await createRealHarness();
    const idle = harness.client.trackCommands();
    const localRefusal = harness.client.trackCommands();
    try {
      // Idle tracker (0 commands captured) must fail instead of falling through.
      await expect(settled(harness.runtime, 'command', 6000, { commands: idle })).resolves.toBe(false);

      // Multi-command with local dispatch refusal (setRate != 1 on AirPlay) fails even if first command acks.
      harness.setEngineStatus({ ...harness.engine.getStatus(), airPlay: true });
      localRefusal.capture(() => {
        harness.client.dispatch({ type: 'setRepeat', value: 'all' });
        expect(harness.client.dispatch({ type: 'setRate', rate: 1.5 })).toBeNull();
      });
      const refusedWait = settled(harness.runtime, 'command', 6000, { commands: localRefusal });
      harness.ackNext(true);
      await expect(refusedWait).resolves.toBe(false);

      // Pre-existing engine error for the current entry fails fast before settled() subscribes when no load is in flight.
      harness.setEngineStatus({ state: 'idle', entryId: null, positionMs: 0 });
      harness.applyServer({
        type: 'playTracks',
        tracks: [{ trackId: trackA, albumId: null, durationMs: 120_000 }],
        seed: 1,
        playHere: true,
      });
      await Promise.resolve();
      await Promise.resolve();
      const entryId = harness.client.getSnapshot().session.current!.id;
      harness.setEngineStatus({ state: 'error', entryId, positionMs: 0 });
      expect(harness.client.isLoadingEntry(entryId)).toBe(false);
      await expect(settled(harness.runtime, 'playback', 6000, { requireLocal: true })).resolves.toBe(false);

      // Retry of a previously errored paused entry succeeds once fresh resolvePlayback completes.
      harness.applyServer({ type: 'pause' });
      harness.setEngineStatus({ state: 'error', entryId, positionMs: 0 });
      const retryCommands = harness.client.trackCommands();
      try {
        retryCommands.capture(() => {
          harness.client.dispatch({ type: 'play', playHere: true });
        });
        expect(harness.client.isLoadingEntry(entryId)).toBe(true);
        const retryWait = settled(harness.runtime, 'playback', 6000, { requireLocal: true, commands: retryCommands });
        harness.ackNext(true);
        await expect(retryWait).resolves.toBe(true);
      } finally {
        retryCommands.dispose();
      }
    } finally {
      idle.dispose();
      localRefusal.dispose();
      harness.client.dispose();
    }
  });
});
