// @vitest-environment jsdom
import { queryKeys, type HomeResponse } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useHome } from '../data/queries';
import { ChangeRefetch } from '../data/refetchThrottle';
import { isShownQuery, ownQuery } from '../screenVisibility';
import type { CollectionDownload } from '../downloads/model';
import { SystemSurfaces } from './SystemSurfaces';

type FakeDownloads = {
  summary: () => { collections: { id: string; title: string }[] };
  collection: (id: string) => CollectionDownload | undefined;
  subscribe: (listener: () => void) => () => void;
};

const fake = vi.hoisted(() => ({
  accountStatus: 'signedIn' as 'restoring' | 'signedIn' | 'signedOut',
  downloads: null as FakeDownloads | null,
  catalog: { home: vi.fn() },
  mediaSuggestions: false,
  mediaSuggestionListeners: new Set<() => void>(),
  initialUrl: null as string | null,
  urlListener: null as ((event: { url: string }) => void) | null,
  navKey: null as string | null,
  present: vi.fn(),
  settle: vi.fn(),
  close: vi.fn(),
  motion: { active: { value: 0 } },
  native: {
    hasWidgets: true,
    hasMediaSuggestions: false,
    setSnapshot: vi.fn(async () => undefined),
    setDownloadActivity: vi.fn(async () => undefined),
    donate: vi.fn(async () => undefined),
    setMediaSuggestions: vi.fn(async () => undefined),
    donateMediaSuggestion: vi.fn(async () => undefined),
    clearMediaSuggestions: vi.fn(async () => undefined),
    setListening: () => undefined,
    addListener: () => ({ remove: () => undefined }),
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
  router: { push: vi.fn() },
  useRootNavigationState: () => (fake.navKey ? { key: fake.navKey } : null),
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
  const tracks = { prime: () => undefined };
  return { useTrackStore: () => tracks };
});
vi.mock('../data/realtime', () => {
  const realtime = { offline: false, holdOpen: () => () => undefined };
  return { useRealtime: () => realtime };
});
vi.mock('../downloads/DownloadsProvider', () => ({
  useAvailabilityNow: () => ({ canPlay: () => true }),
  useDownloadManager: () => fake.downloads,
  useViewer: () => null,
}));
const fakePlayback = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  snapshot: {
    session: { current: null, playing: false, positionMs: 0, anchorAt: 0, context: null, activeDeviceId: null, volumes: {} as Record<string, number> },
    queue: { manual: [] as unknown[], queue: [] as unknown[], autoplayQueue: [] as unknown[], history: [] as unknown[], playedInCycle: [] as unknown[] },
    devices: [] as { id: string; name: string }[],
    isActiveDevice: true,
  },
  renders: 0,
}));
vi.mock('../playback', () => ({
  useCurrentTrack: () => undefined,
  usePlaybackActions: () => ({}),
  useSessionRuntime: () => null,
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
  fake.navKey = null;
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
  fakePlayback.snapshot = {
    session: { current: null, playing: false, positionMs: 0, anchorAt: 0, context: null, activeDeviceId: null, volumes: {} },
    queue: { manual: [], queue: [], autoplayQueue: [], history: [], playedInCycle: [] },
    devices: [],
    isActiveDevice: true,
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
      <SystemSurfaces /><DisabledLibraryHome />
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
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces /></QueryClientProvider>));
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
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces /></QueryClientProvider>));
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
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces /></QueryClientProvider>));
    expect(fake.native.setDownloadActivity).not.toHaveBeenCalled();

    fake.accountStatus = 'signedOut';
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces /></QueryClientProvider>));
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
    await act(async () => noWidgetsRoot.render(<QueryClientProvider client={client}><SystemSurfaces /></QueryClientProvider>));
    expect(fake.native.setDownloadActivity).not.toHaveBeenCalled();
  } finally {
    act(() => noWidgetsRoot.unmount());
  }
});

it('only feeds SiriKit media suggestions and donations while opted in, and clears them when turned off', async () => {
  fake.native.hasWidgets = false;
  fake.native.hasMediaSuggestions = true;
  fake.mediaSuggestions = false;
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
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces /></QueryClientProvider>));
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
  fake.navKey = 'root';
  fake.accountStatus = 'signedIn';
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces /></QueryClientProvider>));
    // Session hasn't hydrated `current` yet: Now Playing doesn't open yet, and link is NOT dropped.
    expect(fake.present).not.toHaveBeenCalled();

    // Session restores `current` 1s later: pending link fires and opens Now Playing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      fakePlayback.snapshot = {
        ...fakePlayback.snapshot,
        session: { ...fakePlayback.snapshot.session, current: { id: 'e1', trackId: 't1', albumId: null } as unknown as null },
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
  fake.navKey = 'root';
  fake.accountStatus = 'signedIn';
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(queryKeys.home(), { sections: [] });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><SystemSurfaces /></QueryClientProvider>));
    // Wait past the expiry window with an empty session.
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });

    // Much later the user starts a song manually: must NOT unexpectedly pop open Now Playing.
    await act(async () => {
      fakePlayback.snapshot = {
        ...fakePlayback.snapshot,
        session: { ...fakePlayback.snapshot.session, current: { id: 'e2', trackId: 't2', albumId: null } as unknown as null },
      };
      for (const listener of fakePlayback.listeners) listener();
    });
    expect(fake.present).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});
