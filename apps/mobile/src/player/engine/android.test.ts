import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeStatus } from '../../../modules/audio-engine';
import type { RemoteCommand } from '../../../modules/now-playing';

const fake = vi.hoisted(() => {
  const platform = { OS: 'android' };
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const defaultStatus: NativeStatus = { entryId: null, state: 'idle', playing: false, positionMs: 0 };
  const native = {
    start: vi.fn(async () => {}),
    load: vi.fn(),
    getStatus: vi.fn(() => defaultStatus),
    probeCodecs: vi.fn(() => ['flac', 'aac', 'mp3', 'opus']),
    addListener: (event: string, callback: (value: unknown) => void) => {
      const subscriptions = listeners.get(event) ?? new Set();
      listeners.set(event, subscriptions);
      subscriptions.add(callback);
      return { remove: () => subscriptions.delete(callback) };
    },
    setNowPlayingItem: vi.fn(async () => {}),
    setNowPlayingFavorite: vi.fn(async () => {}),
    clearNowPlaying: vi.fn(async () => {}),
  };
  return { platform, native, listeners, defaultStatus, current: { native: native as typeof native | null } };
});

vi.mock('react-native', () => ({ Platform: fake.platform }));
vi.mock('../../../modules/now-playing', () => ({ default: null }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fake.listeners.clear();
  fake.platform.OS = 'android';
  fake.current.native = fake.native;
  fake.native.getStatus.mockReturnValue(fake.defaultStatus);
  vi.doMock('../../../modules/audio-engine', () => ({ default: fake.current.native }));
});

describe('Android playback', () => {
  it('publishes the held song and heart to its new Media3 item once it loads', async () => {
    const { connectNowPlaying, createPlayerEngine } = await import('./index');
    const engine = createPlayerEngine();
    const item = { title: 'First', artist: 'Artist', durationMs: 22_000 };
    const connection = connectNowPlaying(engine, () => item, {
      onPlay: vi.fn(), onPause: vi.fn(), onNext: vi.fn(), onPrevious: vi.fn(), onSeek: vi.fn(),
      favoriteFor: () => ({ available: true, active: true, label: 'Remove from library' }),
    });
    const report = (status: NativeStatus) => {
      fake.native.getStatus.mockReturnValue(status);
      fake.listeners.get('status')?.forEach(callback => callback(status));
    };

    connection.hold('first');
    report(fake.defaultStatus);
    expect(fake.native.setNowPlayingItem).toHaveBeenCalledOnce();
    expect(fake.native.setNowPlayingFavorite).toHaveBeenCalledOnce();

    // load() replaces the silence source, and the new player item starts without either.
    report({ entryId: 'first', state: 'loading', playing: true, positionMs: 0 });
    report({ entryId: 'first', state: 'playing', playing: true, positionMs: 100 });
    expect(fake.native.setNowPlayingItem).toHaveBeenCalledTimes(2);
    expect(fake.native.setNowPlayingItem).toHaveBeenLastCalledWith('first', item);
    expect(fake.native.setNowPlayingFavorite).toHaveBeenCalledTimes(2);
    expect(fake.native.setNowPlayingFavorite).toHaveBeenLastCalledWith('first', true, true, 'Remove from library');
    connection.disconnect();
    engine.dispose?.();
  });

  it('publishes a held song when the previous item gives way to silence, then again on load', async () => {
    const { createInitialSession, splitSession } = await import('@squirmy/client-core');
    const { connectNowPlaying, createPlayerEngine } = await import('./index');
    const { state, queue } = splitSession(createInitialSession());
    const current = { id: 'next', trackId: 'song', albumId: null, durationMs: 22_000, state: 'ready' as const };
    const snapshot = { session: { ...state, current, playing: true }, isActiveDevice: true, queue };
    const item = { title: 'Next', artist: 'Artist', durationMs: 22_000 };
    const report = (status: NativeStatus) => {
      fake.native.getStatus.mockReturnValue(status);
      fake.listeners.get('status')?.forEach(callback => callback(status));
    };
    report({ entryId: 'old', state: 'playing', playing: true, positionMs: 800 });
    const engine = createPlayerEngine();
    const connection = connectNowPlaying(engine, () => item, {
      onPlay: vi.fn(), onPause: vi.fn(), onNext: vi.fn(), onPrevious: vi.fn(), onSeek: vi.fn(),
      snapshot: () => snapshot,
      favoriteFor: () => ({ available: true, active: true, label: 'Remove from library' }),
    });
    connection.hold('next');
    expect(fake.native.setNowPlayingItem).not.toHaveBeenCalled();
    report(fake.defaultStatus);
    report(fake.defaultStatus);
    expect(fake.native.setNowPlayingItem).toHaveBeenCalledOnce();
    expect(fake.native.setNowPlayingItem).toHaveBeenLastCalledWith('next', item);
    expect(fake.native.setNowPlayingFavorite).toHaveBeenCalledOnce();
    report({ entryId: 'next', state: 'loading', playing: true, positionMs: 0 });
    expect(fake.native.setNowPlayingItem).toHaveBeenCalledTimes(2);
    expect(fake.native.setNowPlayingFavorite).toHaveBeenCalledTimes(2);
    snapshot.isActiveDevice = false;
    connection.hold(null);
    report({ entryId: 'next', state: 'playing', playing: true, positionMs: 100 });
    expect(fake.native.clearNowPlaying).toHaveBeenCalledOnce();
    expect(fake.native.setNowPlayingItem).toHaveBeenCalledTimes(2);
    connection.disconnect();
    engine.dispose?.();
  });

  it('publishes metadata and the heart again when a new source replaces the same queue entry', async () => {
    const { connectNowPlaying, createPlayerEngine } = await import('./index');
    const engine = createPlayerEngine();
    const item = { title: 'First', artist: 'Artist', durationMs: 22_000 };
    const connection = connectNowPlaying(engine, () => item, {
      onPlay: vi.fn(), onPause: vi.fn(), onNext: vi.fn(), onPrevious: vi.fn(), onSeek: vi.fn(),
      favoriteFor: () => ({ available: true, active: true, label: 'Remove from library' }),
    });
    const request = { entryId: 'first', url: 'https://music.test/one', startMs: 800, autoplay: true, gain: 1 };
    engine.load(request);
    expect(fake.native.setNowPlayingItem).toHaveBeenCalledOnce();
    expect(fake.native.setNowPlayingFavorite).toHaveBeenCalledOnce();

    // Picking another format can replace a source before the previous load has even finished.
    engine.load({ ...request, url: 'https://music.test/two' });
    expect(fake.native.setNowPlayingItem).toHaveBeenCalledTimes(2);
    expect(fake.native.setNowPlayingItem).toHaveBeenLastCalledWith('first', item);
    expect(fake.native.setNowPlayingFavorite).toHaveBeenCalledTimes(2);
    expect(fake.native.setNowPlayingFavorite).toHaveBeenLastCalledWith('first', true, true, 'Remove from library');
    for (const state of ['loading', 'buffering', 'playing'] as const) {
      const status: NativeStatus = { entryId: 'first', state, playing: true, positionMs: 800 };
      fake.native.getStatus.mockReturnValue(status);
      fake.listeners.get('status')?.forEach(callback => callback(status));
    }
    expect(fake.native.setNowPlayingItem).toHaveBeenCalledTimes(2);
    expect(fake.native.setNowPlayingFavorite).toHaveBeenCalledTimes(2);
    connection.disconnect();
    engine.dispose?.();
  });

  it('selects Media3 and negotiates native delivery', async () => {
    const { connectAudioSession, createPlayerEngine, NativeEngine, playbackRequest, startEngine } = await import('./index');
    await expect(startEngine()).resolves.toBe(true);
    expect(playbackRequest()).toEqual({ codecs: 'flac,aac,mp3,opus', containers: 'fmp4', engine: 'native' });
    const onInterrupted = vi.fn();
    const onResumed = vi.fn();
    const engine = createPlayerEngine({ onInterrupted, onResumed });
    expect(engine).toBeInstanceOf(NativeEngine);
    const disconnect = connectAudioSession();
    for (const event of ['interrupted', 'resumed']) {
      fake.listeners.get(event)?.forEach(callback => callback({ entryId: 'entry' }));
    }
    expect(onInterrupted).toHaveBeenCalledWith('entry');
    expect(onResumed).toHaveBeenCalledWith('entry');
    disconnect();
    engine.dispose?.();
  });

  it('mirrors entry metadata and sends MediaSession controls through the shared callbacks', async () => {
    const { connectNowPlaying, createPlayerEngine } = await import('./index');
    const engine = createPlayerEngine();
    const artworkUrl = 'https://music.example/cover';
    const item = { title: 'First', artist: 'Artist', album: 'Album', artworkUrl, durationMs: 22000 };
    const controls = {
      onPlay: vi.fn(), onPause: vi.fn(), onNext: vi.fn(), onPrevious: vi.fn(), onSeek: vi.fn(),
      onFavorite: vi.fn(),
      favoriteFor: () => ({ available: true, active: false, label: 'Save to library' }),
    };
    const status: NativeStatus = { entryId: 'first', state: 'playing', playing: true, positionMs: 421 };
    fake.native.getStatus.mockReturnValue(status);
    const connection = connectNowPlaying(engine, () => item, controls);
    expect(fake.native.setNowPlayingItem).toHaveBeenCalledWith('first', item);
    expect(fake.native.setNowPlayingFavorite).toHaveBeenCalledWith('first', true, false, 'Save to library');
    const remote = (command: RemoteCommand) => {
      fake.listeners.get('onRemoteCommand')?.forEach(callback => callback(command));
    };
    remote({ command: 'play' });
    remote({ command: 'pause' });
    remote({ command: 'next' });
    remote({ command: 'previous' });
    remote({ command: 'seek', positionMs: 3000 });
    remote({ command: 'favorite' });
    expect(controls.onPlay).toHaveBeenCalledOnce();
    expect(controls.onPause).toHaveBeenCalledOnce();
    expect(controls.onNext).toHaveBeenCalledOnce();
    expect(controls.onPrevious).toHaveBeenCalledOnce();
    expect(controls.onSeek).toHaveBeenCalledWith(3000);
    expect(controls.onFavorite).toHaveBeenCalledWith('first', true);

    const next = { ...status, entryId: 'next' };
    fake.native.getStatus.mockReturnValue(next);
    fake.listeners.get('status')?.forEach(callback => callback(next));
    expect(fake.native.setNowPlayingFavorite).toHaveBeenLastCalledWith('next', true, false, 'Save to library');
    connection.disconnect();
    expect(fake.native.clearNowPlaying).toHaveBeenCalledOnce();
    remote({ command: 'play' });
    expect(controls.onPlay).toHaveBeenCalledOnce();
    engine.dispose?.();
  });
});
