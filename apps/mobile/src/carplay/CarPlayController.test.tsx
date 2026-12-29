// @vitest-environment jsdom
import type { TrackSummary } from '@squirmy/contracts';
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/render';
import { CarPlayController } from './CarPlayController';
import type { BrowsePage, BrowseRoute, CarPlayList } from './templates';

const emptyQueue = { manual: [], queue: [], autoplayQueue: [], history: [], playedInCycle: [] };

const fake = vi.hoisted(() => ({
  car: {
    connected: false, active: false, generation: 1,
    maximumItems: 100, maximumSections: 10, maximumTabCount: 4, maximumImageRowItems: 4,
  },
  account: 'acc1',
  accountStatus: 'signedIn' as 'restoring' | 'signedIn' | 'signIn' | 'connect' | 'pending',
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  snapshot: {
    connection: 'online' as 'online' | 'connecting' | 'offline',
    session: { activeDeviceId: null as string | null, shuffle: false, repeat: 'off' as 'off' | 'all' | 'one', autoplay: false, current: null as { id: string; trackId: string; albumId: string | null; state?: string; blocked?: boolean } | null },
    queue: { manual: [] as unknown[], queue: [] as unknown[], autoplayQueue: [] as unknown[], history: [] as unknown[], playedInCycle: [] as unknown[] },
  },
  track: undefined as { id: string; title: string; liked: boolean; artists: { id: string; name: string }[]; album: { id: string; title: string } | null } | undefined,
  liked: false,
  downloaded: vi.fn((_id: string) => false),
  fileAllowed: vi.fn((_id: string) => true),
  canPlay: vi.fn((_track: TrackSummary) => true),
  setLiked: vi.fn(),
  prime: vi.fn(),
  usePlaybackActions: vi.fn(() => ({ playHere: vi.fn(() => true), playQueueEntryHere: vi.fn(() => true), resumeHere: vi.fn(() => true), toggleShuffle: vi.fn(), cycleRepeat: vi.fn() })),
  useAvailabilityNow: vi.fn(() => ({ canPlay: fake.canPlay, fileAllowed: fake.fileAllowed, downloaded: fake.downloaded })),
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
    setRootJson: vi.fn(async (_json: string, _reset: boolean) => true),
    update: vi.fn(async () => undefined),
    updateJson: vi.fn(async () => undefined),
    setNowPlaying: vi.fn(async () => undefined),
    showAlert: vi.fn(async () => true),
    dismissAlert: vi.fn(async () => true),
    push: vi.fn(async () => true),
    pushJson: vi.fn(async (_json: string, _request?: string) => true),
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
  useAccountKey: () => (fake.accountStatus === 'signedIn' ? fake.account : null),
  useSignedInApi: () => (fake.accountStatus === 'signedIn' ? {} : null),
}));
vi.mock('../data/library', () => ({
  useLibraryActions: () => ({ setLiked: (...args: unknown[]) => fake.setLiked(...args) }),
  useLiked: () => fake.liked,
  useTrackStore: () => ({ prime: (...args: unknown[]) => fake.prime(...args) }),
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
  useSessionSelection: <T,>(select: (s: typeof fake.snapshot) => T, equal: (a: T, b: T) => boolean) => {
    const value = select(fake.snapshot);
    const previous = useRef(value);
    if (!equal(previous.current, value)) previous.current = value;
    return previous.current;
  },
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
  fake.account = 'acc1';
  fake.accountStatus = 'signedIn';
  fake.snapshot = {
    connection: 'online',
    session: { activeDeviceId: null, shuffle: false, repeat: 'off', autoplay: false, current: null },
    queue: { ...emptyQueue },
  };
  fake.track = undefined;
  fake.liked = false;
  fake.downloaded.mockReturnValue(false);
  fake.fileAllowed.mockReturnValue(true);
  fake.canPlay.mockReturnValue(true);
  fake.useCarPlayQueue.mockReturnValue(null);
  fake.usePlaybackActions.mockReturnValue({
    playHere: vi.fn(() => true), playQueueEntryHere: vi.fn(() => true), resumeHere: vi.fn(() => true),
    toggleShuffle: vi.fn(), cycleRepeat: vi.fn(),
  });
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
  vi.useRealTimers();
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

const albumRoute = { type: 'album', id: 'a1', title: 'First' } as const;
const song = { id: 'song', title: 'Song' } as TrackSummary;
const options = { start: 0, context: { type: 'liked', id: null, title: 'Liked Songs' } } as const;
const play = { type: 'play', tracks: [song], options } as const;

function here() {
  fake.snapshot.session.activeDeviceId = 'd1';
  fake.snapshot.session.current = { id: 'e1', trackId: 'song', albumId: 'a1', state: 'ready' };
  fake.track = { id: 'song', title: 'Song', liked: false, artists: [], album: { id: 'a1', title: 'First' } };
}

function select(itemId: string, requestId = 'row', templateId = 'home', generation = fake.car.generation) {
  emit('onSelect', { templateId, itemId, requestId, generation });
}

function appear(...stack: string[]) {
  emit('onTemplateAppear', { templateId: stack.at(-1), stack, generation: fake.car.generation });
}

async function connect(actions: BrowsePage['actions'] = {}) {
  fake.car = { ...fake.car, connected: true, active: true };
  const home: BrowsePage = { list: { id: 'home', title: 'Home', sections: [] }, actions };
  const details: BrowsePage = { list: { id: 'album:a1', title: 'First', sections: [] }, actions: {} };
  const build = vi.fn((_route: BrowseRoute) => details);
  fake.useCarPlayBrowse.mockImplementation(args => ({
    tabs: [home], page: args?.route ? details : null, signedOut: false, pendingApproval: false, buildInitialPage: build,
  }));
  const view = render(<CarPlayController />);
  await act(async () => {});
  return {
    home, details, build,
    route: () => fake.useCarPlayBrowse.mock.lastCall?.[0]?.route,
    refresh: () => act(async () => view.rerender(<CarPlayController />)),
  };
}

describe('CarPlay root and authentication', () => {
  it('serializes installs, coalesces newer tabs and retries the latest as a reset after a failed install', async () => {
    const first = Promise.withResolvers<boolean>();
    fake.native.setRootJson.mockReturnValueOnce(first.promise);
    const view = await connect();
    for (const title of ['Partial', 'Loaded']) {
      view.home.list.title = title;
      await view.refresh();
    }
    expect(fake.native.setRootJson).toHaveBeenCalledOnce();
    await act(async () => first.resolve(false));
    expect(fake.native.setRootJson).toHaveBeenCalledTimes(2);
    expect(fake.native.setRootJson).toHaveBeenLastCalledWith(JSON.stringify([view.home.list]), true);
    view.home.list.title = 'Updated';
    await view.refresh();
    expect(fake.native.setRootJson).toHaveBeenLastCalledWith(JSON.stringify([view.home.list]), false);
  });

  it('keeps the installed root interactive and retries incremental updates without resetting navigation', async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const view = await connect({ row: { type: 'run', run } });
    fake.native.setRootJson.mockRejectedValueOnce(new Error('busy'));
    view.home.list.title = 'Updated';
    await view.refresh();
    await act(async () => select('row'));
    expect(run).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(fake.native.setRootJson.mock.calls.map(([, reset]) => reset)).toEqual([true, false, false]);
  });

  it('waits out a previous account install and ignores its success for the new account', async () => {
    const first = Promise.withResolvers<boolean>();
    const second = Promise.withResolvers<boolean>();
    fake.native.setRootJson.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const run = vi.fn();
    const view = await connect({ row: { type: 'run', run } });
    fake.account = 'acc2';
    await view.refresh();
    expect(fake.native.setRootJson).toHaveBeenCalledOnce();
    await act(async () => first.resolve(true));
    expect(fake.native.setRootJson.mock.calls.map(([, reset]) => reset)).toEqual([true, true]);
    await act(async () => select('row'));
    expect(run).not.toHaveBeenCalled();
    await act(async () => second.resolve(true));
    await act(async () => select('row', 'next'));
    expect(run).toHaveBeenCalledOnce();
  });

  it('retries a refused auth alert, replaces the message when approval changes, then dismisses on sign in', async () => {
    vi.useFakeTimers();
    fake.accountStatus = 'signIn';
    fake.native.showAlert.mockResolvedValueOnce(false);
    const view = await connect();
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(fake.native.showAlert).toHaveBeenCalledTimes(2);
    expect(fake.native.showAlert).toHaveBeenLastCalledWith('Sign in on your iPhone', expect.any(String));
    fake.accountStatus = 'pending';
    await view.refresh();
    expect(fake.native.dismissAlert).toHaveBeenCalledOnce();
    expect(fake.native.showAlert).toHaveBeenLastCalledWith('Waiting for approval', expect.any(String));
    fake.accountStatus = 'connect';
    await view.refresh();
    expect(fake.native.showAlert).toHaveBeenLastCalledWith('Sign in on your iPhone', expect.any(String));
    fake.accountStatus = 'signedIn';
    await view.refresh();
    expect(fake.native.dismissAlert).toHaveBeenCalledTimes(3);
    expect(fake.native.showAlert).toHaveBeenCalledTimes(4);
  });
});

describe('CarPlay navigation', () => {
  const open = { type: 'open', route: albumRoute } as const;

  it('preserves a re-open through a delayed Back, then applies async data after push and accepts taps', async () => {
    const view = await connect({ open });
    await act(async () => select('open'));
    const pending = Promise.withResolvers<boolean>();
    fake.native.pushJson.mockReturnValueOnce(pending.promise);
    await act(async () => select('open', 'again'));
    await act(async () => appear('home'));
    view.details.list = { ...view.details.list, title: 'Loaded' };
    const run = vi.fn();
    view.details.actions.tap = { type: 'run', run };
    await view.refresh();
    expect(view.route()).toEqual(albumRoute);
    expect(fake.native.updateJson).not.toHaveBeenCalled();
    await act(async () => pending.resolve(true));
    expect(fake.native.updateJson).toHaveBeenCalledExactlyOnceWith(JSON.stringify(view.details.list));
    await act(async () => select('tap', 'tap', 'album:a1'));
    expect(run).toHaveBeenCalledOnce();
  });

  it('reconciles the final appearance when Back arrives after the native promise', async () => {
    const view = await connect({ open });
    const run = vi.fn();
    view.details.actions.tap = { type: 'run', run };
    await act(async () => select('open'));
    await act(async () => select('open', 'again'));
    await act(async () => appear('home'));
    await act(async () => appear('home', 'album:a1'));
    await act(async () => select('tap', 'tap', 'album:a1'));
    expect(run).toHaveBeenCalledOnce();
    expect(view.route()).toEqual(albumRoute);
  });

  it('does not resurrect a popped screen when a re-open fails, and explains navigation failure', async () => {
    const view = await connect({ open });
    await act(async () => select('open'));
    const pending = Promise.withResolvers<boolean>();
    fake.native.pushJson.mockReturnValueOnce(pending.promise);
    await act(async () => select('open', 'again'));
    await act(async () => appear('home'));
    await act(async () => pending.resolve(false));
    expect(view.route()).toBeNull();
    expect(fake.native.showAlert).toHaveBeenCalledExactlyOnceWith('Couldn’t open that screen', 'Go back and try again.');
    expect(fake.native.finishSelection).toHaveBeenCalledExactlyOnceWith('again');
  });

  it('finishes each spinner on page construction, serialization and native decode failures', async () => {
    const view = await connect({ open });
    view.build.mockImplementationOnce(() => { throw new Error('missing'); });
    await act(async () => select('open', 'build'));
    view.build.mockReturnValueOnce({ ...view.details, list: { ...view.details.list, toJSON: () => { throw new Error('bad'); } } } as BrowsePage);
    await act(async () => select('open', 'json'));
    fake.native.pushJson.mockRejectedValueOnce(new Error('decode'));
    await act(async () => select('open', 'decode'));
    expect(fake.native.finishSelection.mock.calls).toEqual([['build'], ['json'], ['decode']]);
    expect(fake.native.showAlert).toHaveBeenCalledTimes(3);
    expect(view.route()).toBeNull();
  });

  it('opens Up Next with cached rows on frame one, resets paging on re-open, and clears remote playing markers', async () => {
    here();
    const queue: BrowsePage = { list: { id: 'up-next', title: 'Up Next', sections: [{ items: [{ id: 'song', title: 'Song' }] }] }, actions: {} };
    fake.useCarPlayQueue.mockImplementation(args => {
      const { enabled, onPage } = args as { enabled: boolean; onPage: (value: number) => void };
      return enabled ? { ...queue, actions: { more: { type: 'run', run: () => onPage(22) } } } : null;
    });
    const view = await connect();
    await act(async () => select('up-next', '', 'now-playing'));
    expect(fake.native.pushJson).toHaveBeenCalledExactlyOnceWith(JSON.stringify(queue.list), undefined);
    await act(async () => select('more', 'more', 'up-next'));
    expect(fake.useCarPlayQueue).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 22 }));
    await act(async () => select('up-next', '', 'now-playing'));
    expect(fake.useCarPlayQueue).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }));
    expect(fake.native.pushJson).toHaveBeenCalledTimes(2);
    fake.snapshot.session.activeDeviceId = 'remote';
    await view.refresh();
    expect(fake.useCarPlayQueue).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true, playingHere: false }));
  });
});

describe('CarPlay playback selections', () => {
  it('waits for the selected song, survives store and API changes, and ignores competing or stale taps', async () => {
    here();
    const tracks = [{ id: 'local' } as TrackSummary, song];
    fake.downloaded.mockImplementation(id => id === 'local');
    fake.snapshot.connection = 'connecting';
    const view = await connect({ play: { ...play, tracks, options: { ...options, start: 1 } } });
    const { playHere, cycleRepeat } = fake.usePlaybackActions();
    await act(async () => {
      select('play', 'first');
      select('play', 'second', 'library');
      select('play', 'stale', 'downloads', 0);
      select('repeat', '', 'now-playing');
    });
    expect(playHere).not.toHaveBeenCalled();
    expect(cycleRepeat).toHaveBeenCalledOnce();
    expect(fake.native.finishSelection.mock.calls).toEqual([['second'], ['stale']]);
    fake.snapshot.connection = 'online';
    await view.refresh();
    expect(fake.native.addListener.mock.calls.filter(([event]) => event === 'onSelect')).toHaveLength(1);
    expect(playHere).toHaveBeenCalledExactlyOnceWith(tracks, { ...options, start: 1 });
    expect(fake.native.finishSelection).toHaveBeenLastCalledWith('first');
    expect(fake.native.showNowPlaying).toHaveBeenCalledOnce();
  });

  it('re-evaluates local file eligibility during reconnect and starts as soon as the chosen file is allowed', async () => {
    here();
    fake.snapshot.connection = 'connecting';
    fake.downloaded.mockReturnValue(true);
    fake.fileAllowed.mockReturnValue(false);
    const view = await connect({ play });
    await act(async () => select('play'));
    expect(fake.usePlaybackActions().playHere).not.toHaveBeenCalled();
    fake.fileAllowed.mockReturnValue(true);
    await view.refresh();
    expect(fake.usePlaybackActions().playHere).toHaveBeenCalledOnce();
  });

  it('waits for the native Now Playing update to complete after taking over from another device', async () => {
    here();
    fake.snapshot.session.activeDeviceId = 'remote';
    const view = await connect({ play });
    await act(async () => select('play'));
    expect(fake.native.finishSelection).toHaveBeenCalledExactlyOnceWith('row');
    expect(fake.native.showNowPlaying).not.toHaveBeenCalled();
    const pending = Promise.withResolvers<undefined>();
    fake.native.setNowPlaying.mockReturnValueOnce(pending.promise);
    fake.snapshot.session.activeDeviceId = 'd1';
    await view.refresh();
    expect(fake.native.setNowPlaying).toHaveBeenLastCalledWith(expect.objectContaining({ hasTrack: true }));
    expect(fake.native.showNowPlaying).not.toHaveBeenCalled();
    await act(async () => pending.resolve(undefined));
    expect(fake.native.showNowPlaying).toHaveBeenCalledOnce();
  });

  it('leaves Now Playing controls responsive while installing the root and alternates rapid heart taps', async () => {
    here();
    const pending = Promise.withResolvers<boolean>();
    fake.native.setRootJson.mockReturnValueOnce(pending.promise);
    const view = await connect();
    await act(async () => {
      select('like', '', 'now-playing');
      select('like', '', 'now-playing');
      select('shuffle', '', 'now-playing');
    });
    expect(fake.setLiked.mock.calls).toEqual([['track', 'song', true, 'Song'], ['track', 'song', false, 'Song']]);
    expect(fake.usePlaybackActions().toggleShuffle).toHaveBeenCalledOnce();
    await act(async () => pending.resolve(true));
    for (const fields of [{ blocked: true }, { state: 'failed' }]) {
      fake.snapshot.session.current = { ...fake.snapshot.session.current!, ...fields };
      await view.refresh();
      expect(fake.native.setNowPlaying).toHaveBeenLastCalledWith(expect.objectContaining({ hasTrack: false }));
      await act(async () => select('shuffle', '', 'now-playing'));
    }
    expect(fake.usePlaybackActions().toggleShuffle).toHaveBeenCalledOnce();
  });

  it('uses late track metadata for the immutable album title', async () => {
    here();
    const track = fake.track;
    fake.track = undefined;
    const view = await connect();
    await act(async () => select('album', '', 'now-playing'));
    expect(view.build).not.toHaveBeenCalled();
    fake.track = track;
    await view.refresh();
    expect(view.build).toHaveBeenCalledWith(albumRoute);
  });

  it.each(['back', 'deadline', 'account', 'reconnect', 'disconnect'])('aborts Liked Songs paging on %s and never plays a late response', async reason => {
    vi.useFakeTimers();
    here();
    const pending = Promise.withResolvers<TrackSummary[]>();
    const loadTracks = vi.fn((_signal?: AbortSignal) => pending.promise);
    const view = await connect({ play: { ...play, loadTracks } });
    await act(async () => select('play'));
    const signal = loadTracks.mock.calls[0]![0]!;
    expect(signal.aborted).toBe(false);
    if (reason === 'deadline') await act(async () => vi.advanceTimersByTimeAsync(10_000));
    if (reason === 'back') await act(async () => appear('library'));
    if (reason === 'account') fake.account = 'acc2';
    if (reason === 'reconnect') fake.car = { ...fake.car, generation: 2 };
    if (reason === 'disconnect') fake.car = { ...fake.car, connected: false, active: false };
    await view.refresh();
    expect(signal.aborted).toBe(true);
    expect(fake.native.finishSelection).toHaveBeenCalledExactlyOnceWith('row');
    await act(async () => pending.resolve([song]));
    expect(fake.prime).not.toHaveBeenCalled();
    expect(fake.usePlaybackActions().playHere).not.toHaveBeenCalled();
    expect(fake.native.showAlert).not.toHaveBeenCalled();
  });

  it('remaps a tapped song after filtering and never substitutes a different download', async () => {
    here();
    const other = { id: 'other' } as TrackSummary;
    const loadTracks = vi.fn().mockResolvedValueOnce([song, other]).mockResolvedValueOnce([other]);
    await connect({ play: { ...play, options: { ...options, start: 1 }, tracks: [other, song], loadTracks } });
    await act(async () => select('play'));
    await act(async () => select('play', 'again'));
    expect(fake.usePlaybackActions().playHere).toHaveBeenCalledExactlyOnceWith([song, other], options);
    expect(fake.native.showAlert).toHaveBeenCalledWith('Song unavailable', expect.any(String));
  });

  it('reserves time to start a downloaded song when external paging hangs', async () => {
    vi.useFakeTimers();
    here();
    fake.downloaded.mockReturnValue(true);
    const loadTracks = (signal?: AbortSignal) => new Promise<TrackSummary[]>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('abort')));
    });
    await connect({ play: { ...play, loadTracks } });
    await act(async () => select('play'));
    await act(async () => vi.advanceTimersByTimeAsync(9500));
    expect(fake.usePlaybackActions().playHere).toHaveBeenCalledExactlyOnceWith([song], options);
    expect(fake.native.finishSelection).toHaveBeenCalledExactlyOnceWith('row');
  });

  it('falls back to the loaded selection on a failed Liked Songs page only if that song is local', async () => {
    here();
    const loadTracks = vi.fn(async () => { throw new Error('lost network'); });
    await connect({ play: { ...play, loadTracks } });
    await act(async () => select('play'));
    expect(fake.usePlaybackActions().playHere).not.toHaveBeenCalled();
    fake.downloaded.mockReturnValue(true);
    await act(async () => select('play', 'retry'));
    expect(fake.usePlaybackActions().playHere).toHaveBeenCalledExactlyOnceWith([song], options);
  });
});
