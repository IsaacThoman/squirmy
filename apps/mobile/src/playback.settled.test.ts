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

  it('settles playback immediately when the current entry itself errors', async () => {
    vi.useFakeTimers();
    const harness = makeRuntime({ playing: true, entryId: 'e2', engineEntryId: 'e2', engineState: 'loading' });
    const promise = settled(harness.runtime, 'playback', 12_000);

    harness.emitEngine({ type: 'error', entryId: 'e2', message: 'decode failed' });
    await expect(promise).resolves.toBe(true);
  });
});
