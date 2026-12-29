// @vitest-environment jsdom
import { queryKeys, type HomeResponse, type TrackSummary } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useHome } from '../data/queries';
import { ChangeRefetch } from '../data/refetchThrottle';
import { getCarPlayState, publishCarPlayState } from '../carplay/state';
import { isShownQuery, ownQuery } from '../screenVisibility';
import type { CollectionDownload } from '../downloads/model';
import { inspectRootNav, SystemSurfaces } from './SystemSurfaces';

type FakeDownloads = {
  summary: () => { collections: { id: string; title: string }[]; pending?: number };
  collection: (id: string) => CollectionDownload | undefined;
  subscribe: (listener: () => void) => () => void;
  subscribeState?: (listener: () => void) => () => void;
};

const fake = vi.hoisted(() => ({
  accountStatus: 'signedIn' as 'restoring' | 'signedIn' | 'signedOut',
  downloads: null as FakeDownloads | null,
  catalog: { home: vi.fn() },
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
  requestListener: null as ((req: { id: string; action: string; payload: Record<string, unknown> }) => void) | null,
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
  },
  runtime: null as null | {
    thisDeviceId: string;
    snapshot: () => typeof fakePlayback.snapshot;
    subscribe: (listener: () => void) => () => void;
    positionMs: () => number;
    settled: (wait: 'command' | 'playback', timeoutMs: number) => Promise<boolean>;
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
    addListener: (_event: string, listener: (req: { id: string; action: string; payload: Record<string, unknown> }) => void) => {
      fake.requestListener = listener;
      return { remove: () => { if (fake.requestListener === listener) fake.requestListener = null; } };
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
  useAccount: () => ({ state: { status: fake.accountStatus } }),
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
  useRealtime: () => ({ offline: fake.offline, holdOpen: () => () => undefined }),
}));
vi.mock('../downloads/DownloadsProvider', () => ({
  useAvailabilityNow: () => ({ canPlay: () => true }),
  useDownloadManager: () => fake.downloads,
  useViewer: () => null,
}));
const fakePlayback = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  snapshot: {
    session: { current: null as { id: string; trackId: string; albumId: string | null; durationMs?: number } | null, playing: false, stalled: false, positionMs: 0, anchorAt: 0, context: null, activeDeviceId: null as string | null, volumes: {} as Record<string, number> },
    queue: { manual: [] as unknown[], queue: [] as unknown[], autoplayQueue: [] as unknown[], history: [] as unknown[], playedInCycle: [] as unknown[] },
    devices: [] as { id: string; name: string }[],
    isActiveDevice: true,
    connection: 'online' as 'online' | 'offline' | 'connecting',
  },
  renders: 0,
}));
vi.mock('../playback', () => ({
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
}));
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
      fake.requestListener?.({ id: 'req-1', action: 'pause', payload: {} });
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
