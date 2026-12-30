// @vitest-environment jsdom
import { createInitialSession, FakeEngine, splitSession, type SessionClientOptions } from '@squirmy/client-core';
import type { ClientDevice, QueueEntry, SessionState, TrackSummary, UserSettings } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLayoutEffect, useState, useSyncExternalStore, type PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '../test/render';
import { getCarPlayState, publishCarPlayState } from './carplay/state';
import { KeyedValues } from './data/keyedValues';
import * as savedSession from './player/savedSession';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const song: TrackSummary = {
  id: 'track-1', title: 'Harbor Lights', artistCredit: 'Pale Fruit', artists: [{ id: 'artist', name: 'Pale Fruit' }],
  album: { id: 'album', title: 'Nightfall', artwork: null }, durationMs: 120_000, mbid: null, disc: 1, position: 1,
  availability: 'server', liked: false, explicit: false, hasLyrics: false, inLibrary: true, rating: null, blocked: false,
};
const currentEntry: QueueEntry = {
  id: 'entry-1', trackId: song.id, albumId: song.album?.id ?? null, durationMs: song.durationMs, state: 'ready',
};

const harness = vi.hoisted(() => {
  const carPlayListeners = new Set<() => void>();
  const authListeners = new Set<() => void>();
  const realtimeListeners = new Set<() => void>();
  const sessionListeners = new Set<() => void>();
  const release = vi.fn();
  const nowPlaying = {
    setCarPlayConnected: vi.fn(async () => undefined),
    setQueue: vi.fn(async () => undefined),
    holdBackgroundTime: vi.fn(async () => undefined),
    addListener: vi.fn((_event: string, _listener: (event: { entryId: string }) => void) => ({ remove: vi.fn() })),
    currentOutputs: vi.fn(() => []),
    currentOutputsAsync: vi.fn(async () => []),
  };
  return {
    sessionListeners,
    connection: 'online' as 'online' | 'offline' | 'connecting',
    playing: false,
    offline: false,
    active: true,
    holdOpen: vi.fn(() => release),
    release,
    dispatch: vi.fn(),
    carPlayConnected: false,
    carPlayListeners,
    authStatus: 'signedIn' as 'restoring' | 'connect' | 'signedIn',
    account: 'account-1' as string | null,
    api: {} as object | null,
    authListeners,
    socket: {} as object | null,
    realtimeListeners,
    likes: null as KeyedValues<boolean> | null,
    nowPlaying,
    clientDevice: vi.fn<() => Promise<ClientDevice>>(),
    startEngine: vi.fn<() => Promise<boolean>>(),
    createPlayerEngine: vi.fn(),
    connectNowPlaying: vi.fn(),
    refreshFavorite: vi.fn(),
    lastFavoriteFor: null as ((entryId: string) => { available: boolean; active: boolean; label: string }) | null,
    sessionClientCount: 0,
    player: undefined as SessionClientOptions['player'],
    forgetPlayback: vi.fn(),
    networkChanged: null as ((state: { type: string }) => void) | null,
    settings: undefined as Pick<UserSettings, 'qualityWifi' | 'qualityCellular'> | undefined,
  };
});

function notify(listeners: Set<() => void>) {
  for (const listener of [...listeners]) listener();
}

function nothing() {}
function unsubscribe() { return nothing; }

vi.mock('@squirmy/client-core', async original => ({
  ...await original<typeof import('@squirmy/client-core')>(),
  SessionClient: class {
    constructor({ player }: SessionClientOptions) {
      harness.sessionClientCount += 1;
      harness.player = player;
    }
    forgetPlayback = harness.forgetPlayback;
    getSnapshot = () => {
      const { state, queue } = splitSession(createInitialSession());
      const session: SessionState = { ...state, current: currentEntry, playing: harness.playing, activeDeviceId: harness.active ? 'phone' : 'web' };
      return {
        session, queue, canSetSleepTimer: true, canSetRate: true, canJam: true, detached: false,
        isActiveDevice: harness.active, connection: harness.connection, devices: [], outage: null, away: null, signal: null,
      };
    };
    subscribe = (listener: () => void) => {
      harness.sessionListeners.add(listener);
      return () => harness.sessionListeners.delete(listener);
    };
    dispatch = harness.dispatch;
    serverNow = () => Date.now();
    getPositionMs = () => 0;
    failureOf = () => undefined;
    start = nothing;
    dispose = nothing;
  },
}));
vi.mock('expo-network', () => ({
  getNetworkStateAsync: async () => ({ type: 'wifi' }),
  addNetworkStateListener: (listener: typeof harness.networkChanged) => {
    harness.networkChanged = listener;
    return { remove: () => { harness.networkChanged = null; } };
  },
  NetworkStateType: { WIFI: 'wifi', CELLULAR: 'cellular' },
}));
vi.mock('./account/AccountProvider', () => ({
  useAccount: () => {
    const status = useSyncExternalStore(listener => {
      harness.authListeners.add(listener);
      return () => harness.authListeners.delete(listener);
    }, () => harness.authStatus);
    return { state: { status } };
  },
  useAccountKey: () => useSyncExternalStore(listener => {
    harness.authListeners.add(listener);
    return () => harness.authListeners.delete(listener);
  }, () => harness.account),
  useServerUrl: () => 'https://music.example',
  useSignedInApi: () => useSyncExternalStore(listener => {
    harness.authListeners.add(listener);
    return () => harness.authListeners.delete(listener);
  }, () => harness.api),
}));
vi.mock('./data/realtime', () => ({
  useRealtime: () => {
    const socket = useSyncExternalStore(listener => {
      harness.realtimeListeners.add(listener);
      return () => harness.realtimeListeners.delete(listener);
    }, () => harness.socket);
    const offline = useSyncExternalStore(listener => {
      harness.realtimeListeners.add(listener);
      return () => harness.realtimeListeners.delete(listener);
    }, () => harness.offline);
    return { socket, offline, setPlayingHere: nothing, holdOpen: harness.holdOpen };
  },
}));
vi.mock('./account/storage', () => ({
  clientDevice: () => harness.clientDevice(),
}));
vi.mock('./data/library', () => ({
  useLibraryActions: () => ({ setLiked: vi.fn() }),
  useLikeChanges: () => {
    const store = harness.likes!;
    return useSyncExternalStore(store.subscribe, store.all);
  },
  useTrackStore: () => ({
    get: (id: string) => (id === song.id ? song : undefined),
    peek: (id: string) => (id === song.id ? song : undefined),
    prime: nothing,
    refresh: nothing,
    subscribe: unsubscribe,
  }),
  useTrack: (id?: string | null) => (id === song.id ? song : undefined),
}));
vi.mock('./data/queries', () => ({ useUserSettings: () => ({ data: harness.settings }) }));
vi.mock('./downloads/DownloadsProvider', () => ({
  useDownloadManager: () => ({ isDownloaded: () => false, onFilesChanged: unsubscribe, confirm: () => null }),
  useAvailabilityNow: () => null,
}));
vi.mock('./streamingCache/context', () => ({ useStreamingCache: () => null }));
vi.mock('./player/engine', () => ({
  startEngine: () => harness.startEngine(),
  connectAudioSession: unsubscribe,
  createPlayerEngine: (...args: unknown[]) => harness.createPlayerEngine(...args),
  connectNowPlaying: (...args: unknown[]) => harness.connectNowPlaying(...args),
  playbackRequest: () => ({ codecs: 'flac,aac' }),
  supportedCodecs: () => new Set(['flac', 'aac']),
}));
vi.mock('./player/engine/launchCheck', () => ({ runLaunchCheck: nothing }));
vi.mock('./player/engine/equalizerStore', () => ({
  connectEqualizer: nothing,
  setEqualizerProfiles: nothing,
  setOutputPort: nothing,
}));
vi.mock('./player/engine/output', () => ({ followOutputSettings: unsubscribe }));
vi.mock('./player/savedSession', () => ({ loadSession: () => null, sessionSaver: unsubscribe, pendingPlaysItem: () => null }));
vi.mock('./carplay/bridge', () => ({
  getCarPlayState: () => ({ connected: harness.carPlayConnected }),
  subscribeCarPlay: (listener: () => void) => {
    harness.carPlayListeners.add(listener);
    return () => harness.carPlayListeners.delete(listener);
  },
}));
vi.mock('../modules/audio-engine', () => ({ default: null }));
vi.mock('../modules/now-playing', () => ({ default: harness.nowPlaying, SystemVolume: null }));

import { PlaybackProvider, usePlaybackActions, useSessionRuntime } from './playback';

function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}><PlaybackProvider>{children}</PlaybackProvider></QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  harness.connection = 'online';
  harness.active = true;
  harness.playing = false;
  harness.offline = false;
  harness.sessionListeners.clear();
  harness.carPlayConnected = false;
  harness.carPlayListeners.clear();
  harness.authStatus = 'signedIn';
  harness.account = 'account-1';
  harness.api = {};
  harness.authListeners.clear();
  harness.socket = {};
  harness.realtimeListeners.clear();
  harness.likes = new KeyedValues<boolean>();
  harness.lastFavoriteFor = null;
  harness.sessionClientCount = 0;
  harness.settings = undefined;
  harness.player = undefined;
  harness.clientDevice.mockResolvedValue({ id: 'phone', kind: 'ios', name: 'Phone' });
  harness.startEngine.mockResolvedValue(true);
  harness.createPlayerEngine.mockReturnValue({
    canBoost: true, limiter: true, equalizer: true, crossfade: true,
    getStatus: () => ({ entryId: null, state: 'idle', positionMs: 0 }),
    subscribe: unsubscribe,
    holdAudioSession: nothing,
    isTryingToPlay: () => false,
    dispose: nothing,
  });
  harness.connectNowPlaying.mockImplementation((_engine, _itemFor, controls: { favoriteFor?: (entryId: string) => { available: boolean; active: boolean; label: string } }) => {
    harness.lastFavoriteFor = controls.favoriteFor ?? null;
    return {
      refresh: nothing,
      refreshFavorite: harness.refreshFavorite,
      hold: nothing,
      disconnect: nothing,
    };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('PlaybackProvider like-change isolation and cold-start startup', () => {
  it('saves the session on CarPlay deactivation and a later disconnect without a phone AppState change', async () => {
    const initial = getCarPlayState();
    const save = vi.fn();
    vi.spyOn(savedSession, 'sessionSaver').mockReturnValue(save);
    publishCarPlayState({ ...initial, active: true, connected: true });
    const { unmount } = await act(async () => render(<Wrapper />));
    try {
      expect(save).not.toHaveBeenCalled();
      publishCarPlayState({ ...initial, connected: true });
      expect(save).toHaveBeenCalledOnce();
      publishCarPlayState(initial);
      expect(save).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      publishCarPlayState(initial);
    }
    publishCarPlayState({ ...initial, active: true, connected: true });
    publishCarPlayState(initial);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('refreshes lock-screen favorites on like changes without re-rendering children beneath PlaybackProvider', async () => {
    let childRenders = 0;
    function Child() {
      childRenders += 1;
      return null;
    }
    await act(async () => {
      render(<Wrapper><Child /></Wrapper>);
    });
    const rendersBeforeLikes = childRenders;
    expect(harness.lastFavoriteFor?.(currentEntry.id).active).toBe(false);

    await act(async () => {
      harness.likes!.set(`track:${song.id}`, true);
    });
    expect(childRenders).toBe(rendersBeforeLikes);
    expect(harness.refreshFavorite).toHaveBeenCalledTimes(1);
    expect(harness.lastFavoriteFor?.(currentEntry.id).active).toBe(true);

    await act(async () => {
      harness.likes!.set(`track:${song.id}`, false);
    });
    expect(childRenders).toBe(rendersBeforeLikes);
    expect(harness.refreshFavorite).toHaveBeenCalledTimes(2);
    expect(harness.lastFavoriteFor?.(currentEntry.id).active).toBe(false);
  });

  it('wires NowPlaying.setCarPlayConnected immediately on sign-in without waiting for startEngine, clientDevice, or socket', async () => {
    const devicePending = deferred<ClientDevice>();
    const enginePending = deferred<boolean>();
    harness.clientDevice.mockReturnValue(devicePending.promise);
    harness.startEngine.mockReturnValue(enginePending.promise);
    harness.carPlayConnected = true;
    harness.socket = null;

    const { unmount } = await act(async () => render(<Wrapper />));

    // CarPlay state reaches NowPlaying immediately even while socket, clientDevice, and startEngine are pending.
    expect(harness.nowPlaying.setCarPlayConnected).toHaveBeenCalledExactlyOnceWith(true);
    expect(harness.createPlayerEngine).not.toHaveBeenCalled();

    await act(async () => {
      harness.carPlayConnected = false;
      notify(harness.carPlayListeners);
    });
    expect(harness.nowPlaying.setCarPlayConnected).toHaveBeenLastCalledWith(false);

    await act(async () => {
      harness.carPlayConnected = true;
      notify(harness.carPlayListeners);
    });
    expect(harness.nowPlaying.setCarPlayConnected).toHaveBeenLastCalledWith(true);

    await act(async () => {
      unmount();
    });
    expect(harness.nowPlaying.setCarPlayConnected).toHaveBeenLastCalledWith(false);
  });

  function idlePlay() {
    const listener = harness.nowPlaying.addListener.mock.calls.find(([event]) => event === 'onIdlePlay')![1];
    listener({ entryId: '' });
  }

  it('listens before enabling idle Play, then resumes exactly once after startup and hello', async () => {
    harness.socket = null;
    harness.carPlayConnected = true;
    harness.connection = 'connecting';
    await act(async () => render(<Wrapper />));
    expect(harness.nowPlaying.addListener.mock.invocationCallOrder[0]).toBeLessThan(harness.nowPlaying.setCarPlayConnected.mock.invocationCallOrder[0]!);
    idlePlay();
    idlePlay();
    expect(harness.holdOpen).toHaveBeenCalledOnce();
    await act(async () => {
      harness.socket = {};
      notify(harness.realtimeListeners);
    });
    expect(harness.dispatch).not.toHaveBeenCalled();
    harness.connection = 'online';
    notify(harness.sessionListeners);
    notify(harness.sessionListeners);
    expect(harness.dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'play', playHere: true });
    expect(harness.release).toHaveBeenCalledOnce();
  });

  it('waits for confirmed offline mode before using the restored session', async () => {
    harness.connection = 'offline';
    harness.carPlayConnected = true;
    await act(async () => render(<Wrapper />));
    idlePlay();
    expect(harness.dispatch).not.toHaveBeenCalled();
    await act(async () => {
      harness.offline = true;
      notify(harness.realtimeListeners);
    });
    expect(harness.dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'play', playHere: true });
    expect(harness.release).toHaveBeenCalledOnce();
  });

  it.each(['account', 'socket'])('hides the previous player on the first commit after changing the %s', async change => {
    const commits: ReturnType<typeof useSessionRuntime>[] = [];
    function ReadPlayer() {
      const runtime = useSessionRuntime();
      const actions = usePlaybackActions();
      useLayoutEffect(() => {
        commits.push(runtime);
        if (commits.length === 1) actions.pause();
      });
      return null;
    }
    const { rerender } = await act(async () => render(<Wrapper />));
    expect(harness.sessionClientCount).toBe(1);
    if (change === 'account') harness.account = 'account-2';
    else harness.socket = {};
    await act(async () => rerender(<Wrapper><ReadPlayer /></Wrapper>));
    expect(commits[0]).toBeNull();
    expect(harness.dispatch).not.toHaveBeenCalled();
    expect(commits.at(-1)).not.toBeNull();
    expect(harness.sessionClientCount).toBe(2);
  });

  it('keeps idle Play listening across replacement of the runtime', async () => {
    harness.carPlayConnected = true;
    await act(async () => render(<Wrapper />));
    await act(async () => {
      harness.socket = null;
      notify(harness.realtimeListeners);
    });
    idlePlay();
    expect(harness.dispatch).not.toHaveBeenCalled();
    await act(async () => {
      harness.socket = {};
      notify(harness.realtimeListeners);
    });
    expect(harness.sessionClientCount).toBe(2);
    expect(harness.dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'play', playHere: true });
    expect(harness.nowPlaying.addListener.mock.calls.filter(([event]) => event === 'onIdlePlay')).toHaveLength(1);
  });

  it('sets the requested modes without cycling or toggling the session', async () => {
    await act(async () => render(<Wrapper />));
    const controls = harness.connectNowPlaying.mock.calls[0]![2];
    controls.onShuffle(false);
    controls.onRepeat('one');
    expect(harness.dispatch).toHaveBeenCalledWith({ type: 'setShuffle', value: false, seed: expect.any(Number) });
    expect(harness.dispatch).toHaveBeenCalledWith({ type: 'setRepeat', value: 'one' });
  });

  it('consumes an automatic Play without taking over from a running device or cancelling pending music', async () => {
    harness.connection = 'connecting';
    harness.carPlayConnected = true;
    await act(async () => render(<Wrapper />));
    const { beginPendingPlay } = await import('./library/pending');
    const pending = beginPendingPlay(harness.api as Parameters<typeof beginPendingPlay>[0]);
    idlePlay();
    harness.playing = true;
    harness.active = false;
    harness.connection = 'online';
    notify(harness.sessionListeners);
    idlePlay();
    harness.playing = false;
    notify(harness.sessionListeners);
    expect(harness.dispatch).not.toHaveBeenCalled();
    expect(pending.aborted).toBe(false);
    expect(harness.release).toHaveBeenCalledTimes(2);
  });

  it.each(['disconnect', 'timeout', 'account switch'])('forgets an idle request after %s', async cause => {
    harness.carPlayConnected = true;
    harness.connection = 'connecting';
    await act(async () => render(<Wrapper />));
    vi.useFakeTimers();
    idlePlay();
    await act(async () => {
      if (cause === 'disconnect') {
        harness.carPlayConnected = false;
        notify(harness.carPlayListeners);
      } else if (cause === 'account switch') {
        harness.account = 'account-2';
        notify(harness.authListeners);
      } else vi.advanceTimersByTime(10_000);
    });
    harness.connection = 'online';
    notify(harness.sessionListeners);
    expect(harness.dispatch).not.toHaveBeenCalled();
    expect(harness.release).toHaveBeenCalledOnce();
  });

  it('can reacquire expired background time on the next loading update and releases it on transfer', async () => {
    harness.playing = true;
    await act(async () => render(<Wrapper />));
    expect(harness.nowPlaying.holdBackgroundTime).toHaveBeenCalledExactlyOnceWith(currentEntry.id);
    const expire = harness.nowPlaying.addListener.mock.calls.find(([event]) => event === 'onBackgroundTimeExpired')![1];
    expire({ entryId: 'old' });
    notify(harness.sessionListeners);
    expect(harness.nowPlaying.holdBackgroundTime).toHaveBeenCalledOnce();
    expire({ entryId: currentEntry.id });
    notify(harness.sessionListeners);
    expect(harness.nowPlaying.holdBackgroundTime).toHaveBeenCalledTimes(2);
    harness.active = false;
    notify(harness.sessionListeners);
    expect(harness.nowPlaying.holdBackgroundTime).toHaveBeenLastCalledWith(null);
  });

  it('pre-warms clientDevice and startEngine in parallel during restore and reuses them once the socket opens', async () => {
    const devicePending = deferred<ClientDevice>();
    const enginePending = deferred<boolean>();
    harness.clientDevice.mockReturnValue(devicePending.promise);
    harness.startEngine.mockReturnValue(enginePending.promise);
    harness.authStatus = 'restoring';
    harness.account = null;
    harness.api = null;
    harness.socket = null;

    await act(async () => {
      render(<Wrapper />);
    });

    // Both start in parallel during session restore, before account or socket are ready.
    expect(harness.clientDevice).toHaveBeenCalledTimes(1);
    expect(harness.startEngine).toHaveBeenCalledTimes(1);
    expect(harness.nowPlaying.setCarPlayConnected).not.toHaveBeenCalled();
    expect(harness.createPlayerEngine).not.toHaveBeenCalled();

    // Sign-in finishes while socket is still opening: CarPlay wires up, warmup promises are reused.
    await act(async () => {
      harness.authStatus = 'signedIn';
      harness.account = 'account-1';
      harness.api = {};
      notify(harness.authListeners);
    });
    expect(harness.clientDevice).toHaveBeenCalledTimes(1);
    expect(harness.startEngine).toHaveBeenCalledTimes(1);
    expect(harness.nowPlaying.setCarPlayConnected).toHaveBeenCalledWith(false);

    // Socket opens, but engine creation still waits until both clientDevice and startEngine settle.
    await act(async () => {
      harness.socket = {};
      notify(harness.realtimeListeners);
    });
    expect(harness.clientDevice).toHaveBeenCalledTimes(1);
    expect(harness.startEngine).toHaveBeenCalledTimes(1);
    expect(harness.createPlayerEngine).not.toHaveBeenCalled();
    expect(harness.sessionClientCount).toBe(0);

    await act(async () => {
      devicePending.resolve({ id: 'phone', kind: 'ios', name: 'Phone' });
      await Promise.resolve();
    });
    expect(harness.createPlayerEngine).not.toHaveBeenCalled();

    await act(async () => {
      enginePending.resolve(true);
      await Promise.resolve();
    });
    expect(harness.createPlayerEngine).toHaveBeenCalledTimes(1);
    expect(harness.sessionClientCount).toBe(1);
  });

  it('resets a cellular downgrade on Wi-Fi even when both networks use Original', async () => {
    harness.settings = { qualityWifi: 'original', qualityCellular: 'original' };
    const playback = vi.fn(async () => ({ url: '/stream' }));
    harness.api = { streaming: { playback } };
    const engine = Object.assign(new FakeEngine(), { holdAudioSession: nothing, isTryingToPlay: () => false });
    harness.createPlayerEngine.mockReturnValue(engine);
    await act(async () => render(<Wrapper />));
    const player = harness.player!;
    const stop = player.engine.subscribe(nothing);
    harness.networkChanged!({ type: 'cellular' });
    player.engine.load({ entryId: currentEntry.id, url: '/stream', gain: 1, autoplay: true, startMs: 0 });
    engine.buffer();
    engine.resume();
    engine.buffer();
    await player.resolvePlayback(currentEntry);
    expect(playback).toHaveBeenLastCalledWith(song.id, expect.objectContaining({ quality: 'high' }));

    harness.forgetPlayback.mockClear();
    harness.networkChanged!({ type: 'wifi' });
    harness.networkChanged!({ type: 'wifi' });
    await player.resolvePlayback(currentEntry);
    expect(playback).toHaveBeenLastCalledWith(song.id, expect.objectContaining({ quality: 'original' }));
    expect(harness.forgetPlayback).toHaveBeenCalledOnce();
    expect(harness.sessionClientCount).toBe(1);
    stop();
  });

  it('does not pre-warm device identity or engine when signed out', async () => {
    harness.authStatus = 'connect';
    harness.account = null;
    harness.api = null;
    harness.socket = null;

    await act(async () => {
      render(<Wrapper />);
    });

    expect(harness.clientDevice).not.toHaveBeenCalled();
    expect(harness.startEngine).not.toHaveBeenCalled();
    expect(harness.nowPlaying.setCarPlayConnected).not.toHaveBeenCalled();
  });
});
