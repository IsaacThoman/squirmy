// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CarPlayController } from './CarPlayController';

const fake = vi.hoisted(() => ({
  car: { connected: false, active: false, generation: 1, maxItems: 100, maxSections: 10 },
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  usePlaybackState: vi.fn(() => ({
    actions: {}, connection: 'online', current: null, hostControls: false,
    queue: { manual: [], queue: [], autoplayQueue: [], history: [], playedInCycle: [] },
    session: { activeDeviceId: null, shuffle: false, repeat: 'off', autoplay: false },
    track: undefined, thisDeviceId: 'd1',
  })),
  useAvailability: vi.fn(() => ({ canPlay: () => true })),
  useAvailabilityNow: vi.fn(() => ({ canPlay: () => true })),
  useLikeChanges: vi.fn(() => new Map()),
  useCarPlayBrowse: vi.fn(() => ({ tabs: [], page: null })),
  useCarPlayQueue: vi.fn(() => null),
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
    update: vi.fn(async () => undefined),
    setNowPlaying: vi.fn(async () => undefined),
    showAlert: vi.fn(async () => undefined),
    push: vi.fn(async () => true),
    finishSelection: vi.fn(async () => undefined),
    showNowPlaying: vi.fn(async () => undefined),
  },
}));

vi.mock('./bridge', () => ({
  CarPlay: fake.native,
  getCarPlayState: () => fake.car,
  useCarPlayState: () => fake.car,
}));
vi.mock('./browse', () => ({
  useCarPlayBrowse: () => fake.useCarPlayBrowse(),
  useCarPlayQueue: () => fake.useCarPlayQueue(),
}));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn' } }),
  useAccountKey: () => 'acc1',
  useSignedInApi: () => ({}),
}));
vi.mock('../data/library', () => ({
  useLibraryActions: () => ({ setLiked: () => undefined }),
  useLikeChanges: () => fake.useLikeChanges(),
  useTrackStore: () => ({ prime: () => undefined }),
}));
vi.mock('../data/realtime', () => ({
  useRealtime: () => ({ offline: false, holdOpen: () => () => undefined }),
}));
vi.mock('../downloads/DownloadsProvider', () => ({
  useAvailability: () => fake.useAvailability(),
  useAvailabilityNow: () => fake.useAvailabilityNow(),
  useViewer: () => null,
}));
vi.mock('../playback', () => ({
  usePlaybackActions: () => ({ playHere: () => true, resumeHere: () => true }),
  usePlaybackState: () => fake.usePlaybackState(),
  useSessionRuntime: () => ({ thisDeviceId: 'd1', snapshot: () => ({ session: { playing: false }, isActiveDevice: false }), settled: async () => true }),
  useSessionSelection: <T,>(select: (s: { connection: string }) => T) => select({ connection: 'online' }),
}));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fake.car = { connected: false, active: false, generation: 1, maxItems: 100, maxSections: 10 };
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
      expect(fake.usePlaybackState).not.toHaveBeenCalled();
      expect(fake.useAvailability).not.toHaveBeenCalled();
      expect(fake.useLikeChanges).not.toHaveBeenCalled();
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
      expect(fake.usePlaybackState).not.toHaveBeenCalled();

      fake.car = { connected: true, active: true, generation: 2, maxItems: 100, maxSections: 10 };
      await act(async () => root.render(<CarPlayController />));
      expect(fake.usePlaybackState).toHaveBeenCalled();
      expect(fake.useCarPlayBrowse).toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
    }
  });

  it('keeps hasTrack true and passes liked: null when favorite is unavailable for a playing track', async () => {
    fake.car = { connected: true, active: true, generation: 3, maxItems: 100, maxSections: 10 };
    fake.usePlaybackState.mockReturnValue({
      actions: {}, connection: 'online',
      current: { id: 'e1', trackId: 't1', albumId: 'a1' } as unknown as null,
      hostControls: false,
      queue: { manual: [], queue: [], autoplayQueue: [], history: [], playedInCycle: [] },
      session: { activeDeviceId: 'd1', shuffle: true, repeat: 'all', autoplay: false } as unknown as {
        activeDeviceId: null; shuffle: boolean; repeat: string; autoplay: boolean;
      },
      // Track metadata not hydrated yet -> favoriteState(undefined, likes) has available: false.
      track: undefined,
      thisDeviceId: 'd1',
    });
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
});
