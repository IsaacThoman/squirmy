// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CarPlayController } from './CarPlayController';
import type { BrowsePage, BrowseRoute, CarPlayList } from './templates';

const emptyQueue = { manual: [], queue: [], autoplayQueue: [], history: [], playedInCycle: [] };

const fake = vi.hoisted(() => ({
  car: {
    connected: false, active: false, generation: 1,
    maximumItems: 100, maximumSections: 10, maximumTabCount: 4, maximumImageRowItems: 4,
  },
  accountStatus: 'signedIn' as 'restoring' | 'signedIn' | 'signIn' | 'connect' | 'pending',
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  snapshot: {
    connection: 'online' as 'online' | 'connecting' | 'offline',
    session: { activeDeviceId: null as string | null, shuffle: false, repeat: 'off' as 'off' | 'all' | 'one', autoplay: false, current: null as { id: string; trackId: string; albumId: string | null } | null },
    queue: { manual: [] as unknown[], queue: [] as unknown[], autoplayQueue: [] as unknown[], history: [] as unknown[], playedInCycle: [] as unknown[] },
  },
  track: undefined as { id: string; title: string; liked: boolean; artists: { id: string; name: string }[]; album: { id: string; title: string } | null } | undefined,
  liked: false,
  downloaded: vi.fn(() => false),
  usePlaybackActions: vi.fn(() => ({ playHere: vi.fn(() => true), playQueueEntryHere: vi.fn(() => true), resumeHere: vi.fn(() => true), toggleShuffle: vi.fn(), cycleRepeat: vi.fn() })),
  useAvailabilityNow: vi.fn(() => ({ canPlay: () => true, downloaded: (...args: unknown[]) => fake.downloaded(...args as []) })),
  useCarPlayBrowse: vi.fn((_args?: { route: BrowseRoute | null }) => ({
    tabs: [] as BrowsePage[],
    page: null as BrowsePage | null,
    signedOut: false,
    pendingApproval: false,
    buildInitialPage: (route: BrowseRoute): BrowsePage => ({
      list: { id: 'id' in route ? `${route.type}:${route.id}` : route.type, title: route.title, sections: [], emptyTitle: 'Loading…', loading: true },
      actions: {},
    }),
  })),
  useCarPlayQueue: vi.fn((_args?: unknown) => null as BrowsePage | null),
  native: {
    addListener: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      let set = fake.listeners.get(event);
      if (!set) {
        set = new Set();
        fake.listeners.set(event, set);
      }
      set.add(listener);
      return { remove: () => { set!.delete(listener); } };
    }),
    takeMediaIntents: vi.fn(async () => []),
    completeMediaIntent: vi.fn(async () => undefined),
    setRoot: vi.fn(async () => true),
    setRootJson: vi.fn(async () => true),
    update: vi.fn(async () => undefined),
    updateJson: vi.fn(async () => undefined),
    setNowPlaying: vi.fn(async () => undefined),
    showAlert: vi.fn(async () => true),
    dismissAlert: vi.fn(async () => true),
    push: vi.fn(async () => true),
    pushJson: vi.fn(async () => true),
    finishSelection: vi.fn(async () => undefined),
    showNowPlaying: vi.fn(async () => true),
  },
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({}),
}));
vi.mock('./bridge', () => ({
  CarPlay: fake.native,
  getCarPlayState: () => fake.car,
  useCarPlayState: () => fake.car,
}));
vi.mock('./browse', () => ({
  useCarPlayBrowse: (args: { route: BrowseRoute | null }) => fake.useCarPlayBrowse(args),
  useCarPlayQueue: (args: unknown) => fake.useCarPlayQueue(args),
}));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: fake.accountStatus } }),
  useAccountKey: () => (fake.accountStatus === 'signedIn' ? 'acc1' : null),
  useSignedInApi: () => (fake.accountStatus === 'signedIn' ? {} : null),
}));
const libraryActions = { setLiked: () => undefined };
const trackStore = { prime: () => undefined };
vi.mock('../data/library', () => ({
  useLibraryActions: () => libraryActions,
  useLiked: () => fake.liked,
  useTrackStore: () => trackStore,
}));
vi.mock('../data/realtime', () => ({
  useRealtime: () => ({ offline: false, holdOpen: () => () => undefined }),
}));
vi.mock('../downloads/DownloadsProvider', () => ({
  useAvailabilityNow: () => fake.useAvailabilityNow(),
  useDownloadManager: () => null,
  useViewer: () => null,
}));
vi.mock('../library-store/hooks', () => ({
  useLibraryStore: () => null,
}));
vi.mock('../streamingCache/context', () => ({
  useStreamingCache: () => null,
}));
vi.mock('../playback', () => ({
  usePlaybackActions: () => fake.usePlaybackActions(),
  useCurrentTrack: () => fake.track,
  useSessionRuntime: () => ({ thisDeviceId: 'd1', snapshot: () => ({ session: { playing: false }, isActiveDevice: false }), settled: async () => true }),
  useSessionSelection: <T,>(select: (s: typeof fake.snapshot) => T) => select(fake.snapshot),
}));

function emit(event: string, payload: unknown) {
  for (const listener of [...(fake.listeners.get(event) ?? [])]) listener(payload);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fake.car = {
    connected: false, active: false, generation: 1,
    maximumItems: 100, maximumSections: 10, maximumTabCount: 4, maximumImageRowItems: 4,
  };
  fake.accountStatus = 'signedIn';
  fake.snapshot = {
    connection: 'online',
    session: { activeDeviceId: null, shuffle: false, repeat: 'off', autoplay: false, current: null },
    queue: { ...emptyQueue },
  };
  fake.track = undefined;
  fake.liked = false;
  fake.downloaded.mockReturnValue(false);
  fake.useCarPlayBrowse.mockImplementation(() => ({
    tabs: [{ list: { id: 'home', title: 'Home', tabIcon: 'music.note.house', sections: [] }, actions: {} }],
    page: null,
    signedOut: false,
    pendingApproval: false,
    buildInitialPage: (route: BrowseRoute): BrowsePage => ({
      list: { id: 'id' in route ? `${route.type}:${route.id}` : route.type, title: route.title, sections: [], emptyTitle: 'Loading…', loading: true },
      actions: {},
    }),
  }));
  fake.listeners.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CarPlayController', () => {
  it('subscribes to nothing heavy while CarPlay is disconnected and no Siri intent is active', async () => {
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<CarPlayController />));
      expect(fake.usePlaybackActions).not.toHaveBeenCalled();
      expect(fake.useAvailabilityNow).not.toHaveBeenCalled();
      expect(fake.useCarPlayBrowse).not.toHaveBeenCalled();
      expect(fake.useCarPlayQueue).not.toHaveBeenCalled();
      expect(fake.native.addListener).toHaveBeenCalledWith('onMediaIntent', expect.any(Function));
    } finally {
      act(() => root.unmount());
    }
  });

  it('mounts the CarPlay session only once CarPlay connects', async () => {
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<CarPlayController />));
      expect(fake.usePlaybackActions).not.toHaveBeenCalled();

      fake.car = { ...fake.car, connected: true, active: true, generation: 2 };
      await act(async () => root.render(<CarPlayController />));
      expect(fake.usePlaybackActions).toHaveBeenCalled();
      expect(fake.useCarPlayBrowse).toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
    }
  });

  it('skips setRoot while account restoration is still in progress', async () => {
    fake.accountStatus = 'restoring';
    fake.car = { ...fake.car, connected: true, active: true, generation: 2 };
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<CarPlayController />));
      expect(fake.native.setRootJson).not.toHaveBeenCalled();
      expect(fake.native.setRoot).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
    }
  });

  it('keeps hasTrack true and passes liked: null when track metadata is not hydrated yet', async () => {
    fake.car = { ...fake.car, connected: true, active: true, generation: 3 };
    fake.snapshot = {
      connection: 'online',
      session: { activeDeviceId: 'd1', shuffle: true, repeat: 'all', autoplay: false, current: { id: 'e1', trackId: 't1', albumId: 'a1' } },
      queue: { ...emptyQueue },
    };
    fake.track = undefined;
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<CarPlayController />));
      expect(fake.native.setNowPlaying).toHaveBeenCalledWith({
        shuffle: true,
        repeat: 'all',
        liked: null,
        hasTrack: true,
        upNext: true,
        album: true,
      });
    } finally {
      act(() => root.unmount());
    }
  });

  it('pushes pre-populated page directly with finishRequestId and protects pending push from stale onTemplateAppear', async () => {
    const albumList: CarPlayList = {
      id: 'album:a1',
      title: 'Instant Album',
      sections: [{ items: [{ id: 'song:t1:0', title: 'Track 1' }] }],
    };
    const albumPage: BrowsePage = { list: albumList, actions: {} };
    const homeTab: BrowsePage = {
      list: { id: 'home', title: 'Home', tabIcon: 'music.note.house', sections: [{ items: [{ id: 'open-a1', title: 'Instant Album' }] }] },
      actions: { 'open-a1': { type: 'open', route: { type: 'album', id: 'a1', title: 'Instant Album' } } },
    };
    let resolvePush!: (ok: boolean) => void;
    fake.native.pushJson.mockImplementationOnce(() => new Promise<boolean>(resolve => { resolvePush = resolve; }));

    let lastRoute: BrowseRoute | null = null;
    fake.useCarPlayBrowse.mockImplementation((args?: { route: BrowseRoute | null }) => {
      lastRoute = args?.route ?? null;
      return {
        tabs: [homeTab],
        page: args?.route ? albumPage : null,
        signedOut: false,
        pendingApproval: false,
        buildInitialPage: () => albumPage,
      };
    });

    fake.car = { ...fake.car, connected: true, active: true, generation: 4 };
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<CarPlayController />));
      expect(fake.native.setRootJson).toHaveBeenCalledOnce();

      await act(async () => {
        emit('onSelect', { templateId: 'home', itemId: 'open-a1', requestId: 'req-1', generation: 4 });
        await Promise.resolve();
      });

      // Pushed the already-populated album page (not "Loading…") and passed req-1 to finish immediately.
      expect(fake.native.pushJson).toHaveBeenCalledWith(JSON.stringify(albumList), 'req-1');
      expect(lastRoute).toEqual({ type: 'album', id: 'a1', title: 'Instant Album' });

      // Simulate a delayed onTemplateAppear from a prior tab switch arriving while push is in flight.
      await act(async () => {
        emit('onTemplateAppear', { templateId: 'home', stack: ['home'], generation: 4 });
      });
      // Screen must NOT be pruned while its push is in flight.
      expect(lastRoute).toEqual({ type: 'album', id: 'a1', title: 'Instant Album' });

      await act(async () => {
        resolvePush(true);
        await Promise.resolve();
      });
      // No duplicate update call because the pushed page already matched the rendered page.
      expect(fake.native.updateJson).not.toHaveBeenCalled();
      expect(fake.native.finishSelection).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
    }
  });
});
