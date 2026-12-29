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

  it('ends the engine wait when Siri cancels the intent', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const promise = settled(makeRuntime().runtime, 'playback', 6000, { signal: controller.signal });
    controller.abort();
    await expect(promise).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
