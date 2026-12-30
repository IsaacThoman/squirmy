// @vitest-environment jsdom
import {
  createInitialSession, reduceParsedSession, SessionClient, splitSession,
  type CommandTracker, type EngineEvent, type EngineStatus, type PlayerEngine, type SessionTransport,
} from '@squirmy/client-core';
import { queryKeys, type CommandAck, type CommandEnvelope, type HomeResponse, type SessionCommand, type TrackSummary } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { track as song } from '../library-store/testRows';
import { useHome } from '../data/queries';
import { ChangeRefetch } from '../data/refetchThrottle';
import { getCarPlayState, publishCarPlayState } from '../carplay/state';
import { isShownQuery, ownQuery } from '../screenVisibility';
import type { CollectionDownload } from '../downloads/model';
import type { SettleOptions, SettleRuntime } from '../playback';
import { intentText } from './intents';
import { inspectRootNav, SystemSurfaces } from './SystemSurfaces';

type FakeDownloads = {
  ready?: Promise<void>;
  tracks?: () => TrackSummary[];
  isDownloaded?: (id: string) => boolean;
  collectionTracks?: (id: string) => TrackSummary[];
  summary: () => { collections: { id: string; title: string }[]; pending?: number };
  collection: (id: string) => CollectionDownload | undefined;
  subscribe: (listener: () => void) => () => void;
  subscribeState?: (listener: () => void) => () => void;
};

const fake = vi.hoisted(() => ({
  accountStatus: 'signedIn' as 'restoring' | 'signedIn' | 'signedOut',
  accountKey: 'account-1',
  token: 'first',
  downloads: null as FakeDownloads | null,
  catalog: { home: vi.fn(), track: vi.fn() },
  release: vi.fn(),
  mediaSuggestions: false,
  mediaSuggestionListeners: new Set<() => void>(),
  initialUrl: null as string | null,
  urlListener: null as ((event: { url: string }) => void) | null,
  appStateListener: null as ((status: string) => void) | null,
  navState: null as { key?: string; index?: number; routes?: unknown[] } | null,
  routerPush: vi.fn(),
  routerDismissAll: vi.fn(),
  routerNavigate: vi.fn(),
  offline: false,
  tracks: new Map<string, TrackSummary>(),
  trackListeners: new Set<() => void>(),
  requestListener: null as ((req: { id: string; action: string; payload: Record<string, unknown>; expiresAt: number }) => void) | null,
  cancelListener: null as ((event: { id: string }) => void) | null,
  present: vi.fn(),
  settle: vi.fn(),
  close: vi.fn(),
  motion: { active: { value: 0 } },
  actions: {
    playPause: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    next: vi.fn(),
    previous: vi.fn(),
    playTracks: vi.fn(),
    playHere: vi.fn(),
    resumeHere: vi.fn(),
  },
  runtime: null as null | {
    thisDeviceId: string;
    snapshot: () => typeof fakePlayback.snapshot;
    subscribe: (listener: () => void) => () => void;
    positionMs: () => number;
    trackCommands?: () => CommandTracker;
    settled: (wait: 'command' | 'playback', timeoutMs: number, options?: SettleOptions) => Promise<boolean>;
  },
  native: {
    hasWidgets: true,
    hasMediaSuggestions: false,
    setSnapshot: vi.fn(async () => undefined),
    setDownloadActivity: vi.fn(async () => undefined),
    donate: vi.fn(async () => undefined),
    setMediaSuggestions: vi.fn(async () => undefined),
    donateMediaSuggestion: vi.fn(async () => undefined),
    clearMediaSuggestions: vi.fn(async () => undefined),
    takePendingURLs: vi.fn(async () => [] as string[]),
    respond: vi.fn(),
    setListening: vi.fn(),
    addListener: (event: string, listener: () => void) => {
      const key = event === 'onCancel' ? 'cancelListener' : 'requestListener';
      fake[key] = listener;
      return { remove: () => { if (fake[key] === listener) fake[key] = null; } };
    },
  },
}));
vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_event: string, listener: (status: string) => void) => {
      fake.appStateListener = listener;
      return { remove: () => { if (fake.appStateListener === listener) fake.appStateListener = null; } };
    },
  },
}));
vi.mock('../../modules/app-intents', () => ({ default: fake.native }));
vi.mock('./mediaSuggestions', () => ({
  useMediaSuggestions: () => {
    const React = require('react') as typeof import('react');
    return React.useSyncExternalStore(
      (listener: () => void) => {
        fake.mediaSuggestionListeners.add(listener);
        return () => fake.mediaSuggestionListeners.delete(listener);
      },
      () => fake.mediaSuggestions,
    );
  },
}));
vi.mock('expo-linking', () => ({
  getInitialURL: async () => fake.initialUrl,
  addEventListener: (_event: string, listener: (event: { url: string }) => void) => {
    fake.urlListener = listener;
    return { remove: () => { if (fake.urlListener === listener) fake.urlListener = null; } };
  },
}));
vi.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => fake.routerPush(...args),
    dismissAll: (...args: unknown[]) => fake.routerDismissAll(...args),
    navigate: (...args: unknown[]) => fake.routerNavigate(...args),
  },
  useRootNavigationState: () => fake.navState,
}));
vi.mock('react-native-worklets', () => ({
  scheduleOnUI: (fn: () => void) => fn(),
}));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: fake.accountStatus, token: fake.token } }),
  useAccountKey: () => fake.accountStatus === 'signedIn' ? fake.accountKey : null,
  useServerUrl: () => 'https://music.example.com',
  useSignedInApi: () => ({ catalog: fake.catalog }),
}));
vi.mock('../data/library', () => {
  const tracks = {
    prime: () => undefined,
    get: (id: string) => fake.tracks.get(id),
    subscribe: (listener: () => void) => {
      fake.trackListeners.add(listener);
      return () => { fake.trackListeners.delete(listener); };
    },
  };
  return { useTrackStore: () => tracks };
});
vi.mock('../data/realtime', () => ({
  useRealtime: () => ({ offline: fake.offline, holdOpen: () => fake.release }),
}));
vi.mock('../downloads/DownloadsProvider', () => ({
  useAvailabilityNow: () => ({ canPlay: () => true }),
  useDownloadManager: () => fake.downloads,
  useViewer: () => null,
}));
const fakePlayback = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  snapshot: {
    session: { current: null as { id: string; trackId: string; albumId: string | null; durationMs?: number; state?: 'ready' | 'failed' } | null, playing: false, stalled: false, positionMs: 0, anchorAt: 0, context: null, activeDeviceId: null as string | null, volumes: {} as Record<string, number> },
    queue: { manual: [] as unknown[], queue: [] as unknown[], autoplayQueue: [] as unknown[], history: [] as unknown[], playedInCycle: [] as unknown[] },
    devices: [] as { id: string; name: string }[],
    isActiveDevice: true,
    connection: 'online' as 'online' | 'offline' | 'connecting',
  },
  renders: 0,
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
vi.mock('../carplay/bridge', () => ({ getCarPlayState: () => ({ connected: false }), subscribeCarPlay: () => () => undefined }));
vi.mock('../player/engine', () => ({
  startEngine: async () => true, connectAudioSession: () => () => undefined,
  createPlayerEngine: () => ({ getStatus: () => ({ state: 'idle' }), subscribe: () => () => undefined, holdAudioSession: () => undefined, isTryingToPlay: () => false }),
  connectNowPlaying: () => ({ hold: () => undefined, disconnect: () => undefined }),
  supportedCodecs: () => new Set(['flac', 'aac', 'mp3']),
}));
vi.mock('../player/engine/androidArtwork', () => ({ AndroidArtwork: class { clear() {} } }));
vi.mock('../player/engine/launchCheck', () => ({ runLaunchCheck: () => undefined }));
vi.mock('../player/engine/output', () => ({ followOutputSettings: () => () => undefined }));
vi.mock('../player/savedSession', () => ({ loadSession: () => null, sessionSaver: () => () => undefined }));
vi.mock('../playback', async original => {
  const actual = await original<typeof import('../playback')>();
  return {
    ...actual,
    useCurrentTrack: () => {
      const cur = fakePlayback.snapshot.session.current;
      return cur ? fake.tracks.get(cur.trackId) : undefined;
    },
    usePlaybackActions: () => fake.actions,
    useSessionRuntime: () => fake.runtime,
    useSessionSelection: <T,>(select: (snapshot: typeof fakePlayback.snapshot) => T, equal: (a: T, b: T) => boolean) => {
      const React = require('react') as typeof import('react');
      const last = React.useRef<{ value: T } | null>(null);
      return React.useSyncExternalStore(
        (listener: () => void) => {
          fakePlayback.listeners.add(listener);
          return () => fakePlayback.listeners.delete(listener);
        },
        () => {
          const next = select(fakePlayback.snapshot);
          if (last.current && equal(last.current.value, next)) return last.current.value;
          last.current = { value: next };
          return next;
        },
      );
    },
  };
});
vi.mock('../player/transition', () => ({
  present: (...args: unknown[]) => fake.present(...args),
  settle: (...args: unknown[]) => fake.settle(...args),
  usePlayerTransition: () => ({ motion: fake.motion, close: fake.close }),
}));
vi.mock('../streamingCache/context', () => ({ useStreamingCache: () => null }));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  fake.accountStatus = 'signedIn';
  fake.accountKey = 'account-1';
  fake.token = 'first';
  fake.downloads = null;
  fake.initialUrl = null;
  fake.urlListener = null;
  fake.appStateListener = null;
  fake.navState = null;
  fake.routerPush.mockReset();
  fake.routerDismissAll.mockReset();
  fake.routerNavigate.mockReset();
  fake.offline = false;
  fake.tracks.clear();
  fake.trackListeners.clear();
  fake.requestListener = null;
  fake.runtime = null;
  fake.actions.playPause.mockReset();
  fake.actions.play.mockReset();
  fake.actions.pause.mockReset();
  fake.actions.next.mockReset();
  fake.actions.previous.mockReset();
  fake.actions.playTracks.mockReset();
  fake.actions.playHere.mockReset().mockReturnValue(true);
  fake.actions.resumeHere.mockReset().mockReturnValue(true);
  fake.catalog.track.mockReset();
  fake.release.mockReset();
  fake.motion = { active: { value: 0 } };
  fake.present.mockReset();
  fake.settle.mockReset();
  fake.close.mockReset();
  fake.catalog.home.mockReset();
  fake.mediaSuggestions = false;
  fake.native.hasMediaSuggestions = false;
  fake.native.setSnapshot.mockClear();
  fake.native.setDownloadActivity.mockClear();
  fake.native.donate.mockClear();
  fake.native.setMediaSuggestions.mockClear();
  fake.native.donateMediaSuggestion.mockClear();
  fake.native.clearMediaSuggestions.mockClear();
  fake.native.takePendingURLs.mockReset().mockResolvedValue([]);
  fake.native.respond.mockReset();
  fake.native.setListening.mockReset();
  fakePlayback.snapshot = {
    session: { current: null, playing: false, stalled: false, positionMs: 0, anchorAt: 0, context: null, activeDeviceId: null, volumes: {} },
    queue: { manual: [], queue: [], autoplayQueue: [], history: [], playedInCycle: [] },
    devices: [],
    isActiveDevice: true,
    connection: 'online',
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([true, false])('only refreshes hidden Home for the widget when widgets are available (%s)', async hasWidgets => {
  fake.native.hasWidgets = hasWidgets;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  const queryKey = queryKeys.home();
  const remoteHome: HomeResponse = {
    sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [{ kind: 'liked' }] }],
  };
  fake.catalog.home.mockResolvedValue(remoteHome);
  client.setQueryData(queryKey, { sections: [] });
  const stop = new QueryObserver(client, { queryKey, queryFn: fake.catalog.home }).subscribe(() => undefined);
  const release = ownQuery(client.getQueryCache().find({ queryKey })!.queryHash, 'hidden-home');
  const changes = new ChangeRefetch(client, isShownQuery);
  const root = createRoot(document.createElement('div'));
  function DisabledLibraryHome() {
    useHome(false);
    return null;
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <SystemSurfaces phoneMounted /><DisabledLibraryHome />
    </QueryClientProvider>));
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(fake.catalog.home).not.toHaveBeenCalled();
    if (hasWidgets) expect(fake.native.setSnapshot).toHaveBeenLastCalledWith(expect.objectContaining({ recent: [] }), {});

    await act(async () => {
      changes.changed([queryKey]);
      await vi.advanceTimersByTimeAsync(100);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    if (hasWidgets) {
      expect(fake.catalog.home).toHaveBeenCalledOnce();
      expect(fake.native.setSnapshot).toHaveBeenLastCalledWith(expect.objectContaining({
        recent: [expect.objectContaining({ kind: 'liked', title: 'Liked Songs' })],
      }), {});
    } else {
      expect(fake.catalog.home).not.toHaveBeenCalled();
      expect(fake.native.setSnapshot).not.toHaveBeenCalled();
      expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
    }
  } finally {
    act(() => root.unmount());
    changes.dispose();
    stop();
    release();
  }
});

it('ignores unrelated session updates such as queue edits and volume changes', async () => {
  fake.native.hasWidgets = true;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(fake.native.setSnapshot).toHaveBeenCalledTimes(1);
    fake.native.setSnapshot.mockClear();

    // Queue edits, volume updates and device heartbeats must not rewrite widgets or trigger updates.
    await act(async () => {
      fakePlayback.snapshot = {
        ...fakePlayback.snapshot,
        session: { ...fakePlayback.snapshot.session, volumes: { d1: 0.4 } },
        queue: { ...fakePlayback.snapshot.queue, manual: [{ id: 'e1' }] },
        devices: [{ id: 'd2', name: 'Other Mac' }],
      };
      for (const listener of fakePlayback.listeners) listener();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fake.native.setSnapshot).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it('dismisses leftover download Live Activities on cold launch when no downloads are active', async () => {
  fake.native.hasWidgets = true;
  const listeners = new Set<() => void>();
  const collections = [{ id: 'album:a1', title: 'Harbor' }];
  const stateById = new Map<string, CollectionDownload>([
    ['album:a1', {
      state: 'done', done: 10, total: 10, failed: 0, unavailable: 0, wait: null, retryable: false, gone: false, bytes: 1024,
    } as CollectionDownload],
  ]);
  fake.downloads = {
    summary: () => ({ collections }),
    collection: id => stateById.get(id),
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    // First update must still send null so native adopts and ends any stale/active activity from a prior launch.
    expect(fake.native.setDownloadActivity).toHaveBeenCalledTimes(1);
    expect(fake.native.setDownloadActivity).toHaveBeenCalledWith(null);

    // Subsequent updates with no active downloads stay deduplicated.
    await act(async () => {
      for (const listener of listeners) listener();
    });
    expect(fake.native.setDownloadActivity).toHaveBeenCalledTimes(1);

    // Starting a download sends the active Live Activity state.
    await act(async () => {
      stateById.set('album:a2', {
        state: 'downloading', done: 1, total: 8, failed: 0, unavailable: 0, wait: null, retryable: false, gone: false, bytes: 512,
      } as CollectionDownload);
      collections.push({ id: 'album:a2', title: 'Tidewater' });
      for (const listener of listeners) listener();
    });
    expect(fake.native.setDownloadActivity).toHaveBeenCalledTimes(2);
    expect(fake.native.setDownloadActivity).toHaveBeenLastCalledWith({
      title: 'Tidewater', detail: 'Downloading 2 of 8', done: 1, total: 8, finished: false,
    });
  } finally {
    act(() => root.unmount());
  }
});

it('waits until account restoration settles before dismissing a leftover Live Activity, and skips when widgets are unavailable', async () => {
  fake.native.hasWidgets = true;
  fake.accountStatus = 'restoring';
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    expect(fake.native.setDownloadActivity).not.toHaveBeenCalled();

    fake.accountStatus = 'signedOut';
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    expect(fake.native.setDownloadActivity).toHaveBeenCalledTimes(1);
    expect(fake.native.setDownloadActivity).toHaveBeenCalledWith(null);
  } finally {
    act(() => root.unmount());
  }

  fake.native.setDownloadActivity.mockClear();
  fake.native.hasWidgets = false;
  fake.accountStatus = 'signedIn';
  const noWidgetsRoot = createRoot(document.createElement('div'));
  try {
    await act(async () => noWidgetsRoot.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    expect(fake.native.setDownloadActivity).not.toHaveBeenCalled();
  } finally {
    act(() => noWidgetsRoot.unmount());
  }
});

it('only feeds SiriKit media suggestions and donations while opted in, and clears them when turned off', async () => {
  fake.native.hasWidgets = false;
  fake.native.hasMediaSuggestions = true;
  fake.mediaSuggestions = false;
  fake.runtime = {
    thisDeviceId: 'd1',
    snapshot: () => fakePlayback.snapshot,
    subscribe: listener => {
      fakePlayback.listeners.add(listener);
      return () => { fakePlayback.listeners.delete(listener); };
    },
    positionMs: () => 0,
    settled: async () => true,
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  const home: HomeResponse = {
    sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [{ kind: 'liked' }] }],
  };
  client.setQueryData(queryKeys.home(), home);
  const root = createRoot(document.createElement('div'));
  const toggleSuggestions = (next: boolean) => {
    fake.mediaSuggestions = next;
    for (const listener of fake.mediaSuggestionListeners) listener();
  };
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(fake.native.clearMediaSuggestions).toHaveBeenCalledTimes(1);
    expect(fake.native.setMediaSuggestions).not.toHaveBeenCalled();

    // Playing while opted out donates only to App Intents, not SiriKit media suggestions.
    await act(async () => {
      fakePlayback.snapshot = {
        ...fakePlayback.snapshot,
        session: { ...fakePlayback.snapshot.session, context: { type: 'album', id: 'a1', title: 'Entropy' } as never },
      };
      for (const listener of fakePlayback.listeners) listener();
    });
    expect(fake.native.donate).toHaveBeenCalledWith(expect.objectContaining({ id: 'album:a1', title: 'Entropy' }));
    expect(fake.native.donateMediaSuggestion).not.toHaveBeenCalled();

    // Opting in pushes Jump back in to SiriKit and enables playback donations.
    await act(async () => {
      toggleSuggestions(true);
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(fake.native.setMediaSuggestions).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'liked', kind: 'liked', title: 'Liked Songs' }),
    ]);

    await act(async () => {
      fakePlayback.snapshot = {
        ...fakePlayback.snapshot,
        session: { ...fakePlayback.snapshot.session, context: { type: 'mix', id: 'm1', title: 'Focus' } as never },
      };
      for (const listener of fakePlayback.listeners) listener();
    });
    expect(fake.native.donateMediaSuggestion).toHaveBeenCalledWith(expect.objectContaining({ id: 'mix:m1', title: 'Focus' }));

    // Turning it back off clears SiriKit media suggestions and donations.
    fake.native.clearMediaSuggestions.mockClear();
    await act(async () => {
      toggleSuggestions(false);
    });
    expect(fake.native.clearMediaSuggestions).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }
});

it('keeps a cold-start squirmy://now-playing deep link until playback.current arrives, then opens Now Playing', async () => {
  fake.initialUrl = 'squirmy://now-playing';
  fake.navState = { key: 'root' };
  fake.accountStatus = 'signedIn';
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    // Session hasn't hydrated `current` yet: Now Playing doesn't open yet, and link is NOT dropped.
    expect(fake.present).not.toHaveBeenCalled();

    // Session restores `current` 1s later: pending link fires and opens Now Playing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      fakePlayback.snapshot = {
        ...fakePlayback.snapshot,
        session: { ...fakePlayback.snapshot.session, current: { id: 'e1', trackId: 't1', albumId: null } },
      };
      for (const listener of fakePlayback.listeners) listener();
    });
    expect(fake.present).toHaveBeenCalledOnce();
    expect(fake.settle).toHaveBeenCalledWith(fake.motion, true);
  } finally {
    act(() => root.unmount());
  }
});

it('expires a pending squirmy://now-playing deep link if the session stays empty', async () => {
  fake.initialUrl = 'squirmy://now-playing';
  fake.navState = { key: 'root' };
  fake.accountStatus = 'signedIn';
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    // Wait past the expiry window with an empty session.
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });

    // Much later the user starts a song manually: must NOT unexpectedly pop open Now Playing.
    await act(async () => {
      fakePlayback.snapshot = {
        ...fakePlayback.snapshot,
        session: { ...fakePlayback.snapshot.session, current: { id: 'e2', trackId: 't2', albumId: null } },
      };
      for (const listener of fakePlayback.listeners) listener();
    });
    expect(fake.present).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it('captures deep links arriving while account restoration is still in flight', async () => {
  fake.accountStatus = 'restoring';
  fake.navState = { key: 'root', index: 0, routes: [{ name: '(tabs)' }] };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    // URL arrives while still restoring: must be buffered instead of dropped.
    await act(async () => {
      fake.urlListener?.({ url: 'squirmy://album/a42' });
    });
    expect(fake.routerPush).not.toHaveBeenCalled();

    fake.accountStatus = 'signedIn';
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    expect(fake.routerPush).toHaveBeenCalledWith({ pathname: '/(tabs)/(home)/album/[id]', params: { id: 'a42' } });
  } finally {
    act(() => root.unmount());
  }
});

it('dismisses open root modal sheets before following widget deep links and avoids duplicate screens', async () => {
  fake.accountStatus = 'signedIn';
  fake.navState = {
    key: 'root',
    index: 1,
    routes: [
      {
        name: '(tabs)',
        state: {
          index: 0,
          routes: [{ name: '(home)', state: { index: 1, routes: [{ name: 'index' }, { name: 'album/[id]', params: { id: 'a1' } }] } }],
        },
      },
      { name: 'account' },
    ],
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));

    // Opening a different album while /account is open dismisses /account first.
    await act(async () => { fake.urlListener?.({ url: 'squirmy://album/a2' }); });
    expect(fake.routerDismissAll).toHaveBeenCalledOnce();
    expect(fake.routerPush).toHaveBeenCalledWith({ pathname: '/(tabs)/(home)/album/[id]', params: { id: 'a2' } });

    // Opening the album already on top of Home dismisses the modal without pushing a duplicate.
    fake.routerDismissAll.mockClear();
    fake.routerPush.mockClear();
    await act(async () => { fake.urlListener?.({ url: 'squirmy://album/a1' }); });
    expect(fake.routerDismissAll).toHaveBeenCalledOnce();
    expect(fake.routerPush).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it('switches back to the matching Home page route without pushing a duplicate when another tab is active', async () => {
  fake.accountStatus = 'signedIn';
  fake.navState = {
    key: 'root',
    index: 0,
    routes: [{
      name: '(tabs)',
      state: {
        index: 1,
        routes: [
          { name: '(home)', state: { index: 1, routes: [{ name: 'index' }, { name: 'album/[id]', params: { id: 'a1' } }] } },
          { name: '(library)' },
        ],
      },
    }],
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    await act(async () => { fake.urlListener?.({ url: 'squirmy://album/a1' }); });
    expect(fake.routerNavigate).toHaveBeenCalledWith({ pathname: '/(tabs)/(home)/album/[id]', params: { id: 'a1' } });
    expect(fake.routerPush).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it.each(['buffered', 'live'])('holds a %s widget link while CarPlay has only the seeded Expo root', async source => {
  fake.accountStatus = 'signedIn';
  // Expo Router seeds both keys before the phone's Stack has registered.
  fake.navState = { key: 'root', routes: [{ name: '__root', state: { key: 'phone', routes: [{ name: '(tabs)' }] } }] };
  fake.native.takePendingURLs.mockResolvedValue(['squirmy://downloads']);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  const render = (phoneMounted: boolean) => root.render(
    <QueryClientProvider client={client}><SystemSurfaces phoneMounted={phoneMounted} /></QueryClientProvider>,
  );
  try {
    await act(async () => render(false));
    expect(fake.requestListener).toBeTypeOf('function');
    if (source === 'live') await act(async () => { fake.urlListener?.({ url: 'squirmy://album/a42' }); });
    expect(fake.routerPush).not.toHaveBeenCalled();
    expect(fake.native.takePendingURLs).not.toHaveBeenCalled();

    await act(async () => render(true));
    await act(async () => render(true));
    expect(fake.native.takePendingURLs).toHaveBeenCalledOnce();
    expect(fake.routerPush).toHaveBeenCalledOnce();
    expect(fake.routerPush).toHaveBeenCalledWith(source === 'live'
      ? { pathname: '/(tabs)/(home)/album/[id]', params: { id: 'a42' } }
      : '/downloads');
  } finally {
    act(() => root.unmount());
  }
});

it('only releases scene events once the phone navigator exists and prefers the live event', async () => {
  fake.accountStatus = 'signedIn';
  fake.navState = null;
  fake.initialUrl = 'squirmy://album/stale';
  fake.native.takePendingURLs.mockImplementation(async () => {
    fake.urlListener?.({ url: 'squirmy://pair?code=abcd' });
    return [];
  });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  const render = () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>);
  try {
    await act(async () => render());
    expect(fake.native.takePendingURLs).not.toHaveBeenCalled();
    fake.navState = { key: 'phone' };
    await act(async () => render());
    await act(async () => render());
    expect(fake.native.takePendingURLs).toHaveBeenCalledOnce();
    expect(fake.routerPush).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it('coordinates takePendingURLs and getInitialURL so a cold-start widget link only runs once', async () => {
  fake.accountStatus = 'signedIn';
  fake.navState = { key: 'root', index: 0, routes: [{ name: '(tabs)' }] };
  fake.initialUrl = 'squirmy://album/stale';
  fake.native.takePendingURLs.mockResolvedValue(['squirmy://album/a99', 'https://ignored.example/x']);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    expect(fake.routerPush).toHaveBeenCalledTimes(1);
    expect(fake.routerPush).toHaveBeenCalledWith({ pathname: '/(tabs)/(home)/album/[id]', params: { id: 'a99' } });
  } finally {
    act(() => root.unmount());
  }
});

it('does not donate a restored session context when runtime finishes hydrating on cold start', async () => {
  fake.accountStatus = 'signedIn';
  fake.runtime = null;
  fakePlayback.snapshot = {
    ...fakePlayback.snapshot,
    connection: 'offline',
    session: { ...fakePlayback.snapshot.session, context: null },
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    expect(fake.native.donate).not.toHaveBeenCalled();

    // Runtime attaches and hydrates online with the previously restored album context.
    fake.runtime = {
      thisDeviceId: 'd1',
      snapshot: () => fakePlayback.snapshot,
      subscribe: listener => {
        fakePlayback.listeners.add(listener);
        return () => { fakePlayback.listeners.delete(listener); };
      },
      positionMs: () => 0,
      settled: async () => true,
    };
    fakePlayback.snapshot = {
      ...fakePlayback.snapshot,
      connection: 'online',
      session: { ...fakePlayback.snapshot.session, context: { type: 'album', id: 'a1', title: 'Restored' } as never },
    };
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    expect(fake.native.donate).not.toHaveBeenCalled();

    // A subsequent user-triggered context change IS donated.
    await act(async () => {
      fakePlayback.snapshot = {
        ...fakePlayback.snapshot,
        session: { ...fakePlayback.snapshot.session, context: { type: 'album', id: 'a2', title: 'New Play' } as never },
      };
      for (const listener of fakePlayback.listeners) listener();
    });
    expect(fake.native.donate).toHaveBeenCalledWith(expect.objectContaining({ id: 'album:a2', title: 'New Play' }));
  } finally {
    act(() => root.unmount());
  }
});

it('writes fresh live runtime state after a widget button intent before answering iOS (no stale closure)', async () => {
  fake.native.hasWidgets = true;
  fake.accountStatus = 'signedIn';
  const trackSummary: TrackSummary = {
    id: 't1', mbid: null, title: 'Blue in the Dark', artistCredit: 'Mira Vale', artists: [], durationMs: 102_000,
    album: { id: 'a1', title: 'Blue Hour', artwork: null } as TrackSummary['album'], disc: null, position: null,
    availability: 'server', liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
  };
  fake.tracks.set('t1', trackSummary);
  fakePlayback.snapshot = {
    ...fakePlayback.snapshot,
    session: { ...fakePlayback.snapshot.session, current: { id: 'e1', trackId: 't1', albumId: 'a1', durationMs: 102_000 }, playing: true, positionMs: 10_000 },
  };
  fake.actions.pause.mockImplementation(() => {
    // Mutate runtime snapshot WITHOUT triggering a React re-render yet (just like SessionClient before commit).
    fakePlayback.snapshot = {
      ...fakePlayback.snapshot,
      session: { ...fakePlayback.snapshot.session, playing: false },
    };
  });
  fake.runtime = {
    thisDeviceId: 'd1',
    snapshot: () => fakePlayback.snapshot,
    subscribe: listener => {
      fakePlayback.listeners.add(listener);
      return () => { fakePlayback.listeners.delete(listener); };
    },
    positionMs: () => fakePlayback.snapshot.session.positionMs,
    settled: async () => true,
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(fake.native.setSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ nowPlaying: expect.objectContaining({ playing: true }) }),
      {},
    );
    fake.native.setSnapshot.mockClear();

    await act(async () => {
      fake.requestListener?.({ id: 'req-1', action: 'pause', payload: {}, expiresAt: Date.now() + 9000 });
      await Promise.resolve();
    });
    expect(fake.native.setSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ nowPlaying: expect.objectContaining({ playing: false }) }),
      {},
    );
    expect(fake.native.respond).toHaveBeenCalledWith('req-1', {}, null);
  } finally {
    act(() => root.unmount());
  }
});

it.each(['app background', 'CarPlay deactivation', 'covered CarPlay disconnect'])('flushes pending widget snapshots on %s', async event => {
  fake.native.hasWidgets = true;
  fake.accountStatus = 'signedIn';
  const initial = getCarPlayState();
  publishCarPlayState({ ...initial, connected: true, active: event !== 'covered CarPlay disconnect' });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    expect(fake.native.setSnapshot).not.toHaveBeenCalled();

    // CarPlay can go away without another AppState event on a locked phone.
    await act(async () => {
      if (event === 'app background') fake.appStateListener?.('background');
      else publishCarPlayState({ ...initial, connected: event === 'CarPlay deactivation' });
    });
    expect(fake.native.setSnapshot).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(fake.native.setSnapshot).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    publishCarPlayState(initial);
  }
});

it('inspects nested __root navigation trees for open modals and active Home pages', () => {
  expect(inspectRootNav({
    routes: [{
      name: '__root',
      state: {
        index: 1,
        routes: [
          { name: '(tabs)', state: { index: 1, routes: [{ name: '(home)', state: { index: 1, routes: [{ name: 'index' }, { name: 'artist/[id]', params: { id: 'r9' } }] } }, { name: '(library)' }] } },
          { name: 'downloads' },
        ],
      },
    }],
  })).toEqual({
    hasOpenModal: true,
    topModalName: 'downloads',
    activeTab: '(library)',
    homeTop: { page: 'artist', id: 'r9' },
  });
});

it('subscribes Live Activity to subscribeState and skips inspecting collections when idle', async () => {
  fake.native.hasWidgets = true;
  fake.accountStatus = 'signedIn';
  const progressSub = vi.fn(() => () => undefined);
  const stateListeners = new Set<() => void>();
  const stateSub = vi.fn((listener: () => void) => {
    stateListeners.add(listener);
    return () => { stateListeners.delete(listener); };
  });
  const collection = vi.fn<FakeDownloads['collection']>(() => undefined);
  fake.downloads = {
    summary: () => ({ collections: [{ id: 'album:1', title: 'One' }, { id: 'album:2', title: 'Two' }], pending: 0 }),
    collection,
    subscribe: progressSub,
    subscribeState: stateSub,
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    // Uses subscribeState (never 4 Hz progress ticks) and never scans collections while pending === 0.
    expect(stateSub).toHaveBeenCalled();
    expect(progressSub).not.toHaveBeenCalled();
    expect(collection).not.toHaveBeenCalled();
    // Subsequent idle state ticks also skip scanning collections.
    await act(async () => { for (const listener of stateListeners) listener(); });
    expect(collection).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

async function withCarRequests(run: (send: (action: string, payload?: Record<string, unknown>) => Promise<void>) => Promise<void>) {
  const before = getCarPlayState();
  publishCarPlayState({ ...before, generation: before.generation + 1, connected: true });
  fake.native.hasWidgets = false;
  fake.runtime = {
    thisDeviceId: 'phone',
    snapshot: () => fakePlayback.snapshot,
    subscribe: listener => {
      fakePlayback.listeners.add(listener);
      return () => { fakePlayback.listeners.delete(listener); };
    },
    positionMs: () => 0,
    settled: vi.fn(async () => true),
  };
  const client = new QueryClient();
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    await run(async (action, payload = {}) => {
      await act(async () => {
        fake.requestListener?.({ id: 'req', action, payload, expiresAt: Date.now() + 9000 });
      });
    });
  } finally {
    act(() => root.unmount());
    publishCarPlayState(before);
  }
}

it('waits for offline downloads and audio before reporting success for a car shortcut', async () => {
  fake.offline = true;
  fakePlayback.snapshot.connection = 'offline';
  const downloaded = song('1', 'album', { liked: true });
  let hydrated = false;
  let ready!: () => void;
  let settle!: (ok: boolean) => void;
  fake.downloads = {
    ready: new Promise<void>(resolve => { ready = () => { hydrated = true; resolve(); }; }),
    tracks: () => hydrated ? [downloaded] : [],
    collectionTracks: () => hydrated ? [downloaded] : [],
    isDownloaded: key => hydrated && key === downloaded.id,
    collection: () => undefined,
    summary: () => ({ collections: [] }),
    subscribe: () => () => undefined,
  };
  await withCarRequests(async send => {
    fake.runtime!.settled = vi.fn(() => new Promise<boolean>(resolve => { settle = resolve; }));
    await send('play', { item: { id: 'liked', kind: 'liked', title: 'Liked Songs' } });
    expect(fake.actions.playHere).not.toHaveBeenCalled();
    await act(async () => ready());
    expect(fake.actions.playHere).toHaveBeenCalledWith([downloaded], expect.objectContaining({ shuffle: false }));
    expect(fake.actions.playTracks).not.toHaveBeenCalled();
    expect(fake.native.respond).not.toHaveBeenCalled();
    expect(fake.runtime!.settled).toHaveBeenCalledWith('playback', expect.any(Number), expect.objectContaining({
      requireLocal: true,
      signal: expect.any(AbortSignal),
    }));
    fakePlayback.snapshot.session.current = { id: 'e1', trackId: downloaded.id, albumId: null, state: 'ready' };
    fakePlayback.snapshot.session.playing = true;
    await act(async () => settle(true));
    expect(fake.native.respond).toHaveBeenCalledWith('req', {}, null);
    expect(fake.release).toHaveBeenCalledOnce();
    await send('shuffleLibrary');
    expect(fake.actions.playHere).toHaveBeenLastCalledWith([downloaded], expect.objectContaining({ shuffle: true }));
    await act(async () => settle(true));
  });
});

it.each(['pause', 'resumeHere'])('reports a failed %s settlement to iOS', async action => {
  fakePlayback.snapshot.session.current = { id: 'e1', trackId: 't1', albumId: null };
  fakePlayback.snapshot.session.playing = true;
  await withCarRequests(async send => {
    fake.runtime!.settled = vi.fn(async () => false);
    await send(action);
    expect(fake.runtime!.settled).toHaveBeenCalledOnce();
    expect(fake.native.respond).toHaveBeenCalledWith('req', null, expect.any(String));
    expect(fake.release).toHaveBeenCalledOnce();
  });
});

it('declines local playback if the settled session is still on another device', async () => {
  fakePlayback.snapshot.session.current = { id: 'e1', trackId: 't1', albumId: null };
  fakePlayback.snapshot.session.playing = true;
  fakePlayback.snapshot.isActiveDevice = false;
  fake.catalog.track.mockResolvedValue(song('1', null));
  await withCarRequests(async send => {
    await send('play', { item: { id: 'track:1', kind: 'track', title: 'Track' } });
    expect(fake.actions.playHere).toHaveBeenCalledOnce();
    expect(fake.actions.playTracks).not.toHaveBeenCalled();
    expect(fake.native.respond).toHaveBeenCalledWith('req', null, expect.any(String));
  });
});

it.each(['cancel', 'expire', 'disconnect'])('does not start a late lookup after car requests %s', async reason => {
  let finish!: (value: TrackSummary) => void;
  fake.catalog.track.mockReturnValue(new Promise<TrackSummary>(resolve => { finish = resolve; }));
  await withCarRequests(async send => {
    await send('play', { item: { id: 'track:1', kind: 'track', title: 'Track' } });
    expect(fake.catalog.track).toHaveBeenCalledOnce();
    if (reason === 'cancel') fake.cancelListener?.({ id: 'req' });
    if (reason === 'expire') await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    if (reason === 'disconnect') publishCarPlayState({ ...getCarPlayState(), connected: false });
    await act(async () => finish(song('1', null)));
    expect(fake.actions.playHere).not.toHaveBeenCalled();
    expect(fake.actions.playTracks).not.toHaveBeenCalled();
    expect(fake.release).toHaveBeenCalledOnce();
    if (reason === 'disconnect') expect(fake.native.respond).toHaveBeenCalledWith('req', null, expect.any(String));
    else expect(fake.native.respond).not.toHaveBeenCalled();
  });
});

async function withRealSession(
  run: (ctx: {
    client: SessionClient;
    pendingRequests: { payload: CommandEnvelope; callback: (error: Error | null, reply?: CommandAck) => void }[];
    applyServer: (command: SessionCommand, deviceId?: string) => void;
    ackNext: (ok: boolean, opts?: { error?: string; preparing?: boolean }) => void;
    setConnected: (next: boolean) => void;
    send: (action: string, payload?: Record<string, unknown>, id?: string) => Promise<void>;
    rerender: () => Promise<void>;
    unmount: () => void;
  }) => Promise<void>,
  options: { connect?: boolean; carPlay?: boolean; holdLocalFile?: boolean } = {},
) {
  const { settled } = await import('../playback');
  const beforeCar = getCarPlayState();
  if (options.carPlay) publishCarPlayState({ ...beforeCar, generation: beforeCar.generation + 1, connected: true });
  fake.native.hasWidgets = false;
  const device = { id: 'phone', kind: 'ios' as const, name: 'Phone' };
  let version = 1;
  let queueVersion = 1;
  let connected = options.connect ?? true;
  let serverSession = createInitialSession();
  const events = new Map<string, Set<(...args: unknown[]) => void>>();
  const connListeners = new Set<(c: boolean) => void>();
  const pendingRequests: { payload: CommandEnvelope; callback: (error: Error | null, reply?: CommandAck) => void }[] = [];
  const emit = (event: string, payload: unknown) => {
    for (const listener of [...(events.get(event) ?? [])]) listener(payload);
  };
  const transport: SessionTransport = {
    isConnected: () => connected,
    onConnectionChange: listener => {
      connListeners.add(listener);
      return () => connListeners.delete(listener);
    },
    on: (event, listener) => {
      let set = events.get(event);
      if (!set) { set = new Set(); events.set(event, set); }
      set.add(listener as (...args: unknown[]) => void);
      return () => set!.delete(listener as (...args: unknown[]) => void);
    },
    request: (event, payload, _timeout, callback) => {
      if (event === 'session:hello') {
        const { state, queue } = splitSession(serverSession);
        callback(null, {
          serverTime: Date.now(),
          snapshot: { version, queueVersion, scope: { type: 'shared' }, state, queue },
          devices: [
            { ...device, canPlay: true, isCurrent: true, isActive: serverSession.activeDeviceId === device.id, lastSeenAt: Date.now() },
            ...(serverSession.activeDeviceId && serverSession.activeDeviceId !== device.id
              ? [{ id: serverSession.activeDeviceId, kind: 'web' as const, name: 'Web', canPlay: true, isCurrent: false, isActive: true, lastSeenAt: Date.now() }]
              : []),
          ],
          supportsIfPlayback: true,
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
  const client = new SessionClient({
    transport,
    device,
    player: {
      engine,
      baseUrl: 'https://music.example.com',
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
  client.start();

  const settleRuntime: SettleRuntime = {
    client,
    engine,
    loading: { subscribe: () => () => undefined },
    isOffline: () => fake.offline,
  };
  fake.runtime = {
    thisDeviceId: device.id,
    snapshot: () => client.getSnapshot() as unknown as typeof fakePlayback.snapshot,
    subscribe: listener => client.subscribe(listener),
    positionMs: () => client.getPositionMs(),
    trackCommands: () => client.trackCommands(),
    settled: (wait, timeoutMs, opts) => settled(settleRuntime, wait, timeoutMs, opts),
  };
  const seeds = (tracks: readonly TrackSummary[]) => tracks.map(t => ({ trackId: t.id, albumId: t.album?.id ?? null, durationMs: t.durationMs }));
  fake.actions.playTracks.mockImplementation((tracks: readonly TrackSummary[], opts?: { shuffle?: boolean }) => {
    client.dispatch({ type: 'playTracks', tracks: seeds(tracks), seed: 1, shuffle: opts?.shuffle });
  });
  fake.actions.playHere.mockImplementation((tracks: readonly TrackSummary[], opts?: { shuffle?: boolean }) => {
    const id = client.dispatch({ type: 'playTracks', tracks: seeds(tracks), seed: 1, shuffle: opts?.shuffle, playHere: true });
    if (!id) return false;
    const snap = client.getSnapshot();
    if (options.holdLocalFile && snap.connection !== 'online' && snap.session.current) {
      client.playLocalFile(snap.session.current.id);
    }
    return true;
  });
  fake.actions.resumeHere.mockImplementation(() => Boolean(client.dispatch({ type: 'play', playHere: true })));
  fake.actions.pause.mockImplementation(() => { client.dispatch({ type: 'pause' }); });
  fake.actions.play.mockImplementation(() => { client.dispatch({ type: 'play' }); });
  fake.actions.next.mockImplementation(() => { client.dispatch({ type: 'next' }); });
  fake.actions.previous.mockImplementation(() => { client.dispatch({ type: 'previous' }); });
  fake.actions.playPause.mockImplementation(() => {
    client.dispatch({ type: client.getSnapshot().session.playing ? 'pause' : 'play' });
  });

  const applyServer = (command: SessionCommand, deviceId = device.id) => {
    const next = reduceParsedSession(serverSession, { command, commandId: `srv-${version}`, now: Date.now(), deviceId, activeDeviceAway: false });
    if (next !== serverSession) {
      serverSession = next;
      version += 1;
      queueVersion += 1;
      const { state, queue } = splitSession(serverSession);
      emit('session:queue', { version, queueVersion, queue });
      emit('session:state', { version, state });
    }
  };
  const ackNext = (ok: boolean, opts: { error?: string; preparing?: boolean } = {}) => {
    const req = pendingRequests.shift()!;
    if (!ok) return req.callback(null, { ok: false, error: opts.error ?? 'rejected' });
    let next = reduceParsedSession(serverSession, {
      command: req.payload.command, commandId: req.payload.commandId, now: Date.now(), deviceId: device.id, activeDeviceAway: false,
    });
    if (opts.preparing && next.current) next = { ...next, current: { ...next.current, state: 'preparing' } };
    if (next !== serverSession) {
      serverSession = next;
      version += 1;
      queueVersion += 1;
    }
    req.callback(null, { ok: true, version });
    const { state, queue } = splitSession(serverSession);
    emit('session:queue', { version, queueVersion, queue });
    emit('session:state', { version, state });
  };

  const queryClient = new QueryClient();
  const root = createRoot(document.createElement('div'));
  let unmounted = false;
  const rerender = async () => {
    await act(async () => root.render(<QueryClientProvider client={queryClient}><SystemSurfaces phoneMounted /></QueryClientProvider>));
  };
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    act(() => root.unmount());
  };
  try {
    await rerender();
    await run({
      client,
      pendingRequests,
      applyServer,
      ackNext,
      setConnected: next => {
        connected = next;
        for (const listener of [...connListeners]) listener(next);
      },
      send: async (action, payload = {}, id = 'req') => {
        await act(async () => {
          fake.requestListener?.({ id, action, payload, expiresAt: Date.now() + 9000 });
          await Promise.resolve();
          await Promise.resolve();
        });
      },
      rerender,
      unmount,
    });
  } finally {
    unmount();
    client.dispose();
    publishCarPlayState(beforeCar);
  }
}

const trackA = song('00000000-0000-4000-8000-000000000001', null);
const trackB = song('00000000-0000-4000-8000-000000000002', null);
const trackC = song('00000000-0000-4000-8000-000000000003', null);

it('rejects App Intent play B when server rejects and rolls back to already-playing A', async () => {
  await withRealSession(async ({ applyServer, ackNext, pendingRequests, send, client }) => {
    applyServer({ type: 'playTracks', tracks: [{ trackId: trackA.id, albumId: null, durationMs: trackA.durationMs }], seed: 1, playHere: true });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(client.getSnapshot().session.current?.trackId).toBe(trackA.id);

    fake.catalog.track.mockResolvedValueOnce(trackB);
    await send('playSuggestion', { item: { id: `track:${trackB.id}`, kind: 'track', title: trackB.title } });
    expect(pendingRequests).toHaveLength(1);
    await act(async () => { ackNext(false, { error: 'invalid_track' }); await Promise.resolve(); });
    expect(client.getSnapshot().session.current?.trackId).toBe(trackA.id);
    expect(fake.native.respond).toHaveBeenCalledWith('req', null, expect.any(String));
  });
});

it('guards against no-dispatch playTracks when A is already playing', async () => {
  await withRealSession(async ({ applyServer, send }) => {
    applyServer({ type: 'playTracks', tracks: [{ trackId: trackA.id, albumId: null, durationMs: trackA.durationMs }], seed: 1, playHere: true });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    fake.actions.playTracks.mockImplementationOnce(() => undefined);
    fake.catalog.track.mockResolvedValueOnce(trackB);
    await send('play', { item: { id: `track:${trackB.id}`, kind: 'track', title: trackB.title } });
    expect(fake.native.respond).toHaveBeenCalledWith('req', null, expect.any(String));
  });
});

it('isolates unrelated concurrent commands rejected during async lookup', async () => {
  let resolveTrack!: (t: TrackSummary) => void;
  fake.catalog.track.mockReturnValueOnce(new Promise<TrackSummary>(resolve => { resolveTrack = resolve; }));
  await withRealSession(async ({ client, ackNext, pendingRequests, send }) => {
    await send('playSuggestion', { item: { id: `track:${trackB.id}`, kind: 'track', title: trackB.title } });
    client.dispatch({ type: 'enqueue', placement: 'next', tracks: [{ trackId: trackC.id, albumId: null, durationMs: trackC.durationMs }] });
    expect(pendingRequests).toHaveLength(1);
    await act(async () => { ackNext(false, { error: 'queue_full' }); });

    await act(async () => { resolveTrack(trackB); await Promise.resolve(); await Promise.resolve(); });
    expect(pendingRequests).toHaveLength(1);
    await act(async () => { ackNext(true); await Promise.resolve(); await Promise.resolve(); });
    expect(fake.native.respond).toHaveBeenCalledWith('req', {}, null);
  });
});

it('retains shared remote controls on ack and fails them on server rejection', async () => {
  await withRealSession(async ({ applyServer, ackNext, pendingRequests, send }) => {
    applyServer({ type: 'playTracks', tracks: [{ trackId: trackA.id, albumId: null, durationMs: trackA.durationMs }], seed: 1, playHere: true }, 'web');
    await send('pause', {}, 'req-ok');
    expect(pendingRequests).toHaveLength(1);
    await act(async () => { ackNext(true); await Promise.resolve(); });
    expect(fake.native.respond).toHaveBeenCalledWith('req-ok', {}, null);

    await send('pause', {}, 'req-fail');
    expect(pendingRequests).toHaveLength(1);
    await act(async () => { ackNext(false, { error: 'stale' }); await Promise.resolve(); });
    expect(fake.native.respond).toHaveBeenCalledWith('req-fail', null, expect.any(String));
  });
});

it('succeeds for held local-file across reconnect preparing and fails if reconnect rejects', async () => {
  fake.offline = true;
  fake.downloads = {
    ready: Promise.resolve(),
    tracks: () => [trackA],
    collectionTracks: () => [trackA],
    isDownloaded: id => id === trackA.id,
    collection: () => undefined,
    summary: () => ({ collections: [] }),
    subscribe: () => () => undefined,
  };
  await withRealSession(async ({ setConnected, ackNext, pendingRequests, send, client }) => {
    await send('play', { item: { id: `track:${trackA.id}`, kind: 'track', title: trackA.title } }, 'req-local');
    expect(fake.native.respond).toHaveBeenCalledWith('req-local', {}, null);
    fake.offline = false;
    setConnected(true);
    expect(pendingRequests[0]?.payload.command.type).toBe('playTracks');
    await act(async () => {
      ackNext(true, { preparing: true });
      while (pendingRequests.length) ackNext(true);
      await Promise.resolve();
    });
    expect(client.getSnapshot().session.current?.state).toBe('ready');
  }, { connect: false, carPlay: true, holdLocalFile: true });

  fake.offline = false;
  fake.downloads = null;
  await withRealSession(async ({ setConnected, ackNext, pendingRequests, send }) => {
    fake.catalog.track.mockResolvedValueOnce(trackB);
    await send('playSuggestion', { item: { id: `track:${trackB.id}`, kind: 'track', title: trackB.title } }, 'req-reconnect-fail');
    expect(pendingRequests).toHaveLength(1);
    pendingRequests.length = 0;
    setConnected(false);
    setConnected(true);
    expect(pendingRequests[0]?.payload.command.type).toBe('playTracks');
    await act(async () => { ackNext(false, { error: 'invalid_track' }); await Promise.resolve(); });
    expect(fake.native.respond).toHaveBeenCalledWith('req-reconnect-fail', null, expect.any(String));
  });
});

it('cancels in-flight requests on account change with no stale response when a new account is active, and disposes trackers across all lifecycle paths', async () => {
  await withRealSession(async ({ client, ackNext, pendingRequests, send, rerender, unmount }) => {
    const disposeSpy = vi.fn();
    const realTrack = client.trackCommands.bind(client);
    fake.runtime!.trackCommands = () => {
      const tracker = realTrack();
      return {
        ...tracker,
        get count() { return tracker.count; },
        dispose: () => { disposeSpy(); tracker.dispose(); },
      };
    };

    // Normal completion disposes tracker.
    fake.catalog.track.mockResolvedValueOnce(trackA);
    await send('playSuggestion', { item: { id: `track:${trackA.id}`, kind: 'track', title: trackA.title } }, 'req-done');
    await act(async () => { ackNext(true); await Promise.resolve(); await Promise.resolve(); });
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(fake.native.respond).toHaveBeenCalledWith('req-done', {}, null);
    fake.native.respond.mockClear();

    // Cancel while settled() is waiting aborts settled and disposes tracker.
    fake.catalog.track.mockResolvedValueOnce(trackA);
    await send('playSuggestion', { item: { id: `track:${trackA.id}`, kind: 'track', title: trackA.title } }, 'req-cancel');
    expect(pendingRequests).toHaveLength(1);
    await act(async () => { fake.cancelListener?.({ id: 'req-cancel' }); await Promise.resolve(); });
    expect(disposeSpy).toHaveBeenCalledTimes(2);
    expect(fake.native.respond).not.toHaveBeenCalled();

    // Expiry while settled() is waiting aborts settled and disposes tracker.
    fake.catalog.track.mockResolvedValueOnce(trackA);
    await send('playSuggestion', { item: { id: `track:${trackA.id}`, kind: 'track', title: trackA.title } }, 'req-expire');
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(disposeSpy).toHaveBeenCalledTimes(3);
    expect(fake.native.respond).not.toHaveBeenCalled();

    // Account switch immediately aborts in-flight lookup + fails old request once, with no stale response when the new account is active.
    let resolveOld!: (t: TrackSummary) => void;
    let oldSignal: AbortSignal | undefined;
    fake.catalog.track.mockImplementationOnce((_id: string, _q?: unknown, opts?: { signal?: AbortSignal }) => {
      oldSignal = opts?.signal;
      return new Promise<TrackSummary>(resolve => { resolveOld = resolve; });
    });
    await send('playSuggestion', { item: { id: `track:${trackB.id}`, kind: 'track', title: trackB.title } }, 'req-old-account');
    expect(oldSignal?.aborted).toBe(false);
    const pendingBeforeSwitch = pendingRequests.length;
    fake.accountKey = 'account-2';
    await rerender();
    // Aborted immediately upon account change, before the old lookup settles.
    expect(oldSignal?.aborted).toBe(true);
    expect(fake.native.respond).toHaveBeenCalledExactlyOnceWith('req-old-account', null, expect.any(String));
    fake.native.respond.mockClear();

    // New account runs its own request while the old lookup resolves late -> no dispatch or stale response from old account.
    fake.catalog.track.mockResolvedValueOnce(trackC);
    await send('playSuggestion', { item: { id: `track:${trackC.id}`, kind: 'track', title: trackC.title } }, 'req-new-account');
    await act(async () => { resolveOld(trackB); await Promise.resolve(); await Promise.resolve(); });
    expect(pendingRequests).toHaveLength(pendingBeforeSwitch + 1);
    expect(fake.native.respond).not.toHaveBeenCalledWith('req-old-account', expect.anything(), expect.anything());
    await act(async () => {
      // Ack the new account's command (the last pending request).
      const req = pendingRequests.pop()!;
      req.callback(null, { ok: true, version: 99 });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fake.native.respond).toHaveBeenCalledExactlyOnceWith('req-new-account', {}, null);
    expect(disposeSpy).toHaveBeenCalledTimes(4);
    fake.native.respond.mockClear();

    // Account switch while waiting in settled() immediately aborts, disposes tracker, and ignores late ack under the new account.
    fake.catalog.track.mockResolvedValueOnce(trackA);
    await send('playSuggestion', { item: { id: `track:${trackA.id}`, kind: 'track', title: trackA.title } }, 'req-settled-switch');
    const inFlightReq = pendingRequests.pop()!;
    fake.accountKey = 'account-3';
    await rerender();
    expect(disposeSpy).toHaveBeenCalledTimes(5);
    expect(fake.native.respond).toHaveBeenCalledExactlyOnceWith('req-settled-switch', null, expect.any(String));
    fake.native.respond.mockClear();
    await act(async () => { inFlightReq.callback(null, { ok: true, version: 100 }); await Promise.resolve(); });
    expect(fake.native.respond).not.toHaveBeenCalled();

    // Runtime switch during async lookup prevents dispatch.
    let resolveTrack2!: (t: TrackSummary) => void;
    fake.catalog.track.mockReturnValueOnce(new Promise<TrackSummary>(resolve => { resolveTrack2 = resolve; }));
    await send('playSuggestion', { item: { id: `track:${trackB.id}`, kind: 'track', title: trackB.title } }, 'req-runtime');
    const savedRuntime = fake.runtime;
    fake.runtime = { ...savedRuntime! };
    await rerender();
    await act(async () => { resolveTrack2(trackB); await Promise.resolve(); await Promise.resolve(); });
    expect(pendingRequests).toHaveLength(pendingBeforeSwitch);
    expect(fake.native.respond).toHaveBeenCalledWith('req-runtime', null, expect.any(String));

    // Unmount while waiting disposes tracker cleanly.
    fake.runtime = savedRuntime;
    await rerender();
    fake.catalog.track.mockResolvedValueOnce(trackC);
    await send('playSuggestion', { item: { id: `track:${trackC.id}`, kind: 'track', title: trackC.title } }, 'req-unmount');
    unmount();
    expect(disposeSpy).toHaveBeenCalledTimes(6);
  });
});

it.each(['startup', 'reconnect'])('clears the %s wait when iOS cancels a shortcut', async phase => {
  await withRealSession(async ({ send, rerender }) => {
    if (phase === 'startup') {
      fake.runtime = null;
      await rerender();
    }
    const before = vi.getTimerCount();
    await send('shuffleLibrary');
    expect(fake.release).not.toHaveBeenCalled();
    await act(async () => { fake.cancelListener?.({ id: 'req' }); });
    expect(fake.release).toHaveBeenCalledOnce();
    expect(fake.native.respond).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(before);
  }, { connect: false, carPlay: true });
});

it.each(['startup', 'reconnect'])('does not open the next account’s offline files after a %s wait', async phase => {
  await withRealSession(async ({ send, rerender }) => {
    const runtime = fake.runtime;
    if (phase === 'startup') {
      fake.runtime = null;
      await rerender();
    }
    await send('shuffleLibrary');
    expect(fake.release).not.toHaveBeenCalled();

    const ready = vi.fn(async () => undefined);
    fake.accountKey = 'account-2';
    fake.offline = true;
    fake.runtime = runtime;
    fake.downloads = {
      get ready() { return ready(); },
      collection: () => undefined,
      summary: () => ({ collections: [] }),
      subscribe: () => () => undefined,
    };
    await rerender();
    expect(ready).not.toHaveBeenCalled();
    expect(fake.actions.playHere).not.toHaveBeenCalled();
    expect(fake.native.respond).toHaveBeenCalledExactlyOnceWith('req', null, expect.any(String));
    expect(fake.release).toHaveBeenCalledOnce();
  }, { connect: false, carPlay: true });
});

it('dispatches once on reconnect and releases the wait before its deadline', async () => {
  fakePlayback.snapshot.connection = 'connecting';
  fakePlayback.snapshot.session.current = { id: 'e1', trackId: 't1', albumId: null };
  fakePlayback.snapshot.session.playing = true;
  await withCarRequests(async send => {
    const before = vi.getTimerCount();
    let notify!: () => void;
    const stop = vi.fn();
    fake.runtime!.subscribe = listener => { notify = listener; return stop; };
    await send('pause');
    expect(fake.actions.pause).not.toHaveBeenCalled();
    await act(async () => {
      fakePlayback.snapshot.connection = 'online';
      notify();
    });
    expect(fake.actions.pause).toHaveBeenCalledOnce();
    expect(fake.native.respond).toHaveBeenCalledExactlyOnceWith('req', {}, null);
    expect(stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(before);
  });
});

it('starts Siri donations with the first new play after each profile or runtime change', async () => {
  fake.native.hasWidgets = false;
  fake.native.hasMediaSuggestions = true;
  fake.mediaSuggestions = true;
  const runtime = {
    thisDeviceId: 'd1',
    snapshot: () => fakePlayback.snapshot,
    subscribe: () => () => undefined,
    positionMs: () => 0,
    settled: async () => true,
  };
  fake.runtime = runtime;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  const render = async (album: string | null) => {
    const context = album && { type: 'album', id: album, title: album };
    fakePlayback.snapshot.session = { ...fakePlayback.snapshot.session, context: context as never };
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
  };
  try {
    await render('restored-a');
    await render('played-a');
    fake.accountKey = 'account-2';
    await render('restored-b');
    await render('played-b');

    // The old runtime can still be visible for the first render of the next account.
    fake.accountKey = 'account-3';
    await render('played-b');
    fake.runtime = null;
    await render(null);
    fake.runtime = { ...runtime };
    await render('restored-c');
    await render('played-c');

    fake.accountKey = 'account-4';
    await render(null);
    await render('played-d');
    const expected = ['a', 'b', 'c', 'd'].map(id => [expect.objectContaining({ id: 'album:played-' + id })]);
    expect(fake.native.donate.mock.calls).toEqual(expected);
    expect(fake.native.donateMediaSuggestion.mock.calls).toEqual(expected);
  } finally {
    act(() => root.unmount());
  }
});

it('refreshes identical media suggestions and widget snapshots on a fast account switch without restoring render', async () => {
  fake.native.hasWidgets = true;
  fake.native.hasMediaSuggestions = true;
  fake.mediaSuggestions = true;
  const home: HomeResponse = {
    sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [{ kind: 'liked' }] }],
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), home);
  const root = createRoot(document.createElement('div'));
  const render = () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>);
  try {
    await act(async () => render());
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(fake.native.setMediaSuggestions).toHaveBeenCalledTimes(1);
    expect(fake.native.setSnapshot).toHaveBeenCalledTimes(1);
    fake.native.setMediaSuggestions.mockClear();
    fake.native.setSnapshot.mockClear();

    // Fast switch directly to account-2 with identical Home/suggestion payload after native clear.
    fake.accountKey = 'account-2';
    await act(async () => render());
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(fake.native.setMediaSuggestions).toHaveBeenCalledTimes(1);
    expect(fake.native.setMediaSuggestions).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'liked', kind: 'liked', title: 'Liked Songs' }),
    ]);
    expect(fake.native.setSnapshot).toHaveBeenCalledTimes(1);

    // Staying on account-2 with unchanged payload stays deduplicated.
    fake.native.setMediaSuggestions.mockClear();
    fake.native.setSnapshot.mockClear();
    await act(async () => render());
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(fake.native.setMediaSuggestions).not.toHaveBeenCalled();
    expect(fake.native.setSnapshot).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it.each(['restore', 'switch'])('discards queued suggestions if their timer fires during a profile %s', async mode => {
  fake.native.hasMediaSuggestions = true;
  fake.mediaSuggestions = true;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), {
    sections: [{ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items: [{ kind: 'liked' }] }],
  } satisfies HomeResponse);
  const root = createRoot(document.createElement('div'));
  function BeforeCleanup() {
    useLayoutEffect(() => { vi.advanceTimersByTime(450); }, []);
    return null;
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    if (mode === 'restore') fake.accountStatus = 'restoring';
    else fake.accountKey = 'account-2';
    await act(async () => root.render(
      <QueryClientProvider client={client}><SystemSurfaces phoneMounted /><BeforeCleanup /></QueryClientProvider>,
    ));
    expect(fake.native.setMediaSuggestions).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(fake.native.setMediaSuggestions).toHaveBeenCalledTimes(mode === 'switch' ? 1 : 0);
  } finally {
    act(() => root.unmount());
  }
});

it('refuses requests received while the old listener is still attached during restoration', async () => {
  const client = new QueryClient();
  const root = createRoot(document.createElement('div'));
  function DuringSwitch() {
    useLayoutEffect(() => {
      fake.requestListener?.({ id: 'late', action: 'pause', payload: {}, expiresAt: Date.now() + 9000 });
    }, []);
    return null;
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces phoneMounted /></QueryClientProvider>));
    fake.accountStatus = 'restoring';
    await act(async () => root.render(
      <QueryClientProvider client={client}><SystemSurfaces phoneMounted /><DuringSwitch /></QueryClientProvider>,
    ));
    expect(fake.native.respond).toHaveBeenCalledExactlyOnceWith('late', null, intentText.failed);
    expect(fake.native.respond.mock.invocationCallOrder[0]).toBeLessThan(fake.native.setListening.mock.invocationCallOrder.at(-1)!);
    expect(fake.release).not.toHaveBeenCalled();
    expect(fake.actions.pause).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it('aborts a pending lookup immediately when the same profile signs back in without a restoring render', async () => {
  await withRealSession(async ({ send, rerender, pendingRequests }) => {
    let finish!: (track: TrackSummary) => void;
    fake.catalog.track.mockReturnValueOnce(new Promise<TrackSummary>(resolve => { finish = resolve; }));
    await send('playSuggestion', { item: { id: `track:${trackB.id}`, kind: 'track', title: trackB.title } });
    const signal = fake.catalog.track.mock.calls[0]![2].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    fake.token = 'second';
    fake.runtime = null;
    await rerender();
    expect(signal.aborted).toBe(true);
    expect(fake.release).toHaveBeenCalledOnce();
    expect(fake.native.respond).toHaveBeenCalledExactlyOnceWith('req', null, intentText.failed);
    await act(async () => finish(trackB));
    expect(pendingRequests).toHaveLength(0);
    expect(fake.native.respond).toHaveBeenCalledOnce();
  });
});

it.each(['switch', 'shutdown'])('releases pending intents once on %s and only answers on a profile switch', async mode => {
  await withRealSession(async ({ client, pendingRequests, send, rerender, unmount }) => {
    const disposeSpy = vi.fn();
    const realTrack = client.trackCommands.bind(client);
    fake.runtime!.trackCommands = () => {
      const tracker = realTrack();
      return {
        ...tracker,
        get count() { return tracker.count; },
        dispose: () => { disposeSpy(); tracker.dispose(); },
      };
    };

    // Pending intent 1: waiting in async catalog lookup.
    let resolveLookup!: (t: TrackSummary) => void;
    let lookupSignal: AbortSignal | undefined;
    fake.catalog.track.mockImplementationOnce((_id: string, _q?: unknown, opts?: { signal?: AbortSignal }) => {
      lookupSignal = opts?.signal;
      return new Promise<TrackSummary>(resolve => { resolveLookup = resolve; });
    });
    await send('playSuggestion', { item: { id: `track:${trackB.id}`, kind: 'track', title: trackB.title } }, 'req-lookup');
    expect(lookupSignal?.aborted).toBe(false);

    // Pending intent 2: waiting in session.settled with an active command tracker.
    fake.catalog.track.mockResolvedValueOnce(trackA);
    await send('playSuggestion', { item: { id: `track:${trackA.id}`, kind: 'track', title: trackA.title } }, 'req-settled');
    expect(pendingRequests).toHaveLength(1);
    const inFlightReq = pendingRequests.pop()!;

    fake.native.respond.mockClear();
    fake.native.setListening.mockClear();
    fake.release.mockClear();

    if (mode === 'switch') {
      fake.accountStatus = 'restoring';
      await rerender();
    } else unmount();

    expect(lookupSignal?.aborted).toBe(true);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(fake.release).toHaveBeenCalledTimes(2);
    if (mode === 'switch') {
      expect(fake.native.respond).toHaveBeenCalledTimes(2);
      expect(fake.native.respond).toHaveBeenCalledWith('req-lookup', null, intentText.failed);
      expect(fake.native.respond).toHaveBeenCalledWith('req-settled', null, intentText.failed);
    } else expect(fake.native.respond).not.toHaveBeenCalled();
    expect(fake.native.setListening).toHaveBeenCalledExactlyOnceWith(false);
    const stopOrder = fake.native.setListening.mock.invocationCallOrder[0]!;
    for (const respondOrder of fake.native.respond.mock.invocationCallOrder) {
      expect(respondOrder).toBeLessThan(stopOrder);
    }

    // Late resolution of old lookup and late ack produce no duplicate response or delayed actions.
    fake.native.respond.mockClear();
    fake.native.setListening.mockClear();
    await act(async () => {
      resolveLookup(trackB);
      inFlightReq.callback(null, { ok: true, version: 50 });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(pendingRequests).toHaveLength(0);
    expect(fake.native.respond).not.toHaveBeenCalled();

    if (mode === 'shutdown') return;
    // Only a new request can play on the next account.
    fake.accountKey = 'account-2';
    fake.accountStatus = 'signedIn';
    await rerender();
    expect(fake.native.setListening).toHaveBeenCalledExactlyOnceWith(true);
    expect(fake.native.respond).not.toHaveBeenCalled();

    fake.catalog.track.mockResolvedValueOnce(trackC);
    await send('playSuggestion', { item: { id: `track:${trackC.id}`, kind: 'track', title: trackC.title } }, 'req-account-b');
    expect(pendingRequests).toHaveLength(1);
    await act(async () => {
      pendingRequests.pop()!.callback(null, { ok: true, version: 51 });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fake.native.respond).toHaveBeenCalledExactlyOnceWith('req-account-b', {}, null);
    expect(disposeSpy).toHaveBeenCalledTimes(2);
  });
});
