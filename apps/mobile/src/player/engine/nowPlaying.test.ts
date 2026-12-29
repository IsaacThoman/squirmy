import { createInitialSession, splitSession, type EngineEvent, type EngineStatus, type PlayerEngine } from '@squirmy/client-core';
import type { RemoteCommand } from '../../../modules/now-playing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  setQueue: vi.fn(async () => undefined),
  setItem: vi.fn(async () => undefined),
  setPlayback: vi.fn(async () => undefined),
  setFavorite: vi.fn(async () => undefined),
  clear: vi.fn(async () => undefined),
  addListener: vi.fn((_event: string, _listener: (command: RemoteCommand) => void) => ({ remove: vi.fn() })),
}));

vi.mock('../../../modules/now-playing', () => ({ default: native }));

import { connectNowPlaying } from './nowPlaying';

function sessionEngine(active = true) {
  const { state, queue } = splitSession(createInitialSession());
  const entry = { id: 'a', trackId: 'song', albumId: null, durationMs: 90_000, state: 'ready' as const };
  const snapshot = { session: { ...state, current: entry, autoplay: true }, isActiveDevice: active, queue };
  snapshot.queue.playedInCycle = [{ ...entry, id: 'past' }];
  snapshot.queue.manual = [{ ...entry, id: 'manual' }];
  snapshot.queue.queue = [{ ...entry, id: 'next' }];
  snapshot.queue.autoplayQueue = [{ ...entry, id: 'auto' }];
  let status: EngineStatus = { entryId: entry.id, state: 'loading', positionMs: 0 };
  const listeners = new Set<(event: EngineEvent) => void>();
  const engine: PlayerEngine = {
    load: vi.fn(), preload: vi.fn(), play: vi.fn(), pause: vi.fn(), seek: vi.fn(), setGain: vi.fn(), stop: vi.fn(),
    getStatus: () => status,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const controls = {
    onPlay: vi.fn(), onPause: vi.fn(), onNext: vi.fn(), onPrevious: vi.fn(), onSeek: vi.fn(),
    onShuffle: vi.fn(), onRepeat: vi.fn(), onHide: vi.fn(),
    snapshot: () => snapshot, carPlayConnected: vi.fn(() => true),
  };
  const item = { title: 'Tone', durationMs: 90_000 };
  const itemFor = vi.fn((): typeof item | null => item);
  const connection = connectNowPlaying(engine, itemFor, controls);
  const report = (next: EngineStatus) => {
    status = next;
    for (const listener of listeners) listener({ type: 'status', status });
  };
  return { connection, snapshot, report, controls, itemFor, remote: native.addListener.mock.calls[0]![1] };
}

describe('connectNowPlaying', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('never claims a handoff preview, and restores the counter on ownership changes without an engine event', () => {
    const { connection, snapshot, report, controls, remote } = sessionEngine(false);
    report({ state: 'playing', entryId: 'a', positionMs: 900 });
    remote({ command: 'pause' });
    remote({ command: 'next' });
    remote({ command: 'shuffle', value: true });
    expect(controls.onPause).not.toHaveBeenCalled();
    expect(controls.onNext).not.toHaveBeenCalled();
    expect(controls.onShuffle).not.toHaveBeenCalled();
    expect(native.setItem).not.toHaveBeenCalled();
    expect(native.setPlayback).not.toHaveBeenCalled();
    expect(native.setQueue).not.toHaveBeenCalled();

    snapshot.isActiveDevice = true;
    connection.hold(null);
    expect(native.setQueue).toHaveBeenCalledExactlyOnceWith(1, 5, false, 'off');
    snapshot.isActiveDevice = false;
    connection.hold(null);
    expect(native.clear).toHaveBeenCalledOnce();
    expect(controls.onHide).toHaveBeenCalledOnce();
    report({ state: 'paused', entryId: 'a', positionMs: 900 });
    expect(native.setItem).toHaveBeenCalledOnce();
    snapshot.isActiveDevice = true;
    connection.hold(null);
    expect(native.setItem).toHaveBeenCalledTimes(2);
    expect(native.setQueue).toHaveBeenCalledTimes(2);
    expect(native.setQueue).toHaveBeenLastCalledWith(1, 5, false, 'off');

    snapshot.session.autoplay = false;
    connection.hold(null);
    expect(native.setQueue).toHaveBeenLastCalledWith(1, 4, false, 'off');
    controls.carPlayConnected.mockReturnValue(false);
    connection.hold(null);
    expect(native.setQueue).toHaveBeenLastCalledWith(null, null, false, 'off');
    connection.disconnect();
  });

  it('sends a distinct entry id and counter when repeat-one plays the same song again', () => {
    const { snapshot, report, connection } = sessionEngine();
    expect(native.setItem).toHaveBeenCalledWith(expect.objectContaining({ entryId: 'a' }));
    snapshot.session.current.id = 'b';
    report({ state: 'playing', entryId: 'b', positionMs: 0 });
    expect(native.setItem).toHaveBeenLastCalledWith(expect.objectContaining({ entryId: 'b' }));
    expect(native.setQueue).toHaveBeenCalledTimes(2);
    connection.disconnect();
  });

  it('clears stale metadata until the new summary arrives and never republishes after a transfer', () => {
    const { snapshot, report, connection, itemFor } = sessionEngine();
    snapshot.session.current.id = 'b';
    itemFor.mockReturnValueOnce(null);
    report({ state: 'loading', entryId: 'b', positionMs: 0 });
    expect(native.clear).toHaveBeenCalledOnce();
    expect(connection.waitingForItem).toBe(true);
    expect(native.setQueue).toHaveBeenCalledOnce();
    connection.refresh();
    expect(connection.waitingForItem).toBe(false);
    expect(native.setItem).toHaveBeenLastCalledWith(expect.objectContaining({ entryId: 'b' }));
    expect(native.setQueue).toHaveBeenCalledTimes(2);
    snapshot.isActiveDevice = false;
    connection.hold(null);
    connection.refresh();
    expect(native.setItem).toHaveBeenCalledTimes(2);
    expect(native.clear).toHaveBeenCalledTimes(2);
    connection.disconnect();
  });

  it('uses the session play intent to toggle a still-loading song', () => {
    const { controls, remote, snapshot, connection } = sessionEngine();
    remote({ command: 'togglePlayPause' });
    expect(controls.onPlay).toHaveBeenCalledOnce();
    expect(controls.onPause).not.toHaveBeenCalled();
    snapshot.session.playing = true;
    remote({ command: 'togglePlayPause' });
    expect(controls.onPause).toHaveBeenCalledOnce();
    connection.disconnect();
  });

  it('forwards exact shuffle and repeat modes and synchronizes changes from other devices', () => {
    const { controls, remote, snapshot, connection } = sessionEngine();
    remote({ command: 'shuffle', value: true });
    remote({ command: 'repeat', value: 'one' });
    expect(controls.onShuffle).toHaveBeenCalledExactlyOnceWith(true);
    expect(controls.onRepeat).toHaveBeenCalledExactlyOnceWith('one');
    snapshot.session.repeat = 'all';
    snapshot.session.shuffle = true;
    connection.hold(null);
    expect(native.setQueue).toHaveBeenLastCalledWith(1, 5, true, 'all');
    expect(native.setItem).toHaveBeenCalledOnce();
    connection.disconnect();
  });

  it('forwards the engine playback rate to the lock screen clock', () => {
    let status: EngineStatus = { entryId: 'e1', state: 'playing', positionMs: 12_000, rate: 1.5 };
    const listeners = new Set<(event: EngineEvent) => void>();
    const engine: PlayerEngine = {
      load: vi.fn(),
      preload: vi.fn(),
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setGain: vi.fn(),
      stop: vi.fn(),
      getStatus: () => status,
      subscribe: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const controls = { onPlay: vi.fn(), onPause: vi.fn(), onNext: vi.fn(), onPrevious: vi.fn(), onSeek: vi.fn() };
    const connection = connectNowPlaying(engine, () => ({ title: 'Track', durationMs: 180_000 }), controls);

    expect(native.setPlayback).toHaveBeenCalledWith(true, 12_000, 1.5);

    status = { entryId: 'e1', state: 'playing', positionMs: 15_000, rate: 0.75 };
    for (const listener of listeners) listener({ type: 'status', status });
    expect(native.setPlayback).toHaveBeenLastCalledWith(true, 15_000, 0.75);

    status = { entryId: 'e1', state: 'paused', positionMs: 15_000, rate: 0.75 };
    for (const listener of listeners) listener({ type: 'status', status });
    expect(native.setPlayback).toHaveBeenLastCalledWith(false, 15_000, 0.75);

    connection.disconnect();
  });
});
