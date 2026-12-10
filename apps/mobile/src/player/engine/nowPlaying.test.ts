import type { EngineEvent, EngineStatus, PlayerEngine } from '@squirmy/client-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  setItem: vi.fn(async () => undefined),
  setPlayback: vi.fn(async () => undefined),
  setFavorite: vi.fn(async () => undefined),
  clear: vi.fn(async () => undefined),
  addListener: vi.fn(() => ({ remove: vi.fn() })),
}));

vi.mock('../../../modules/now-playing', () => ({ default: native }));

import { connectNowPlaying } from './nowPlaying';

describe('connectNowPlaying', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
