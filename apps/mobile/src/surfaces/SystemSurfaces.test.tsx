// @vitest-environment jsdom
import { queryKeys, type HomeResponse } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useHome } from '../data/queries';
import { ChangeRefetch } from '../data/refetchThrottle';
import { isShownQuery, ownQuery } from '../screenVisibility';
import { SystemSurfaces } from './SystemSurfaces';

const fake = vi.hoisted(() => ({
  catalog: { home: vi.fn() },
  native: {
    hasWidgets: true, setSnapshot: vi.fn(async () => undefined), setListening: () => undefined,
    addListener: () => ({ remove: () => undefined }),
  },
}));
vi.mock('../../modules/app-intents', () => ({ default: fake.native }));
vi.mock('expo-linking', () => ({ getInitialURL: async () => null, addEventListener: () => ({ remove: () => undefined }) }));
vi.mock('expo-router', () => ({ useRootNavigationState: () => null }));
vi.mock('react-native-worklets', () => ({}));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn' } }),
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
vi.mock('../downloads/DownloadsProvider', () => ({ useAvailabilityNow: () => ({ canPlay: () => true }), useDownloadManager: () => null, useViewer: () => null }));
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
vi.mock('../player/transition', () => ({ usePlayerTransition: () => ({}) }));
vi.mock('../streamingCache/context', () => ({ useStreamingCache: () => null }));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  fake.catalog.home.mockReset();
  fake.native.setSnapshot.mockClear();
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
