// @vitest-environment jsdom
import { TrackStore } from '@squirmy/client-core';
import { queryKeys } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { track } from '../library-store/testRows';

const mocks = vi.hoisted(() => ({
  rate: vi.fn(),
  ratingFavorites: false,
  invalidate: vi.fn(),
  report: vi.fn(),
  enqueue: vi.fn(),
  reportQueued: vi.fn(),
  store: null as TrackStore | null,
}));

vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn', server: {} } }),
  useSignedInApi: () => ({ external: { ratingFavorites: mocks.ratingFavorites }, userdata: { rate: mocks.rate } }),
  useServerUrl: () => 'http://localhost',
  useSharingEnabled: () => false,
  useWantlistEnabled: () => false,
}));
vi.mock('../data/library', () => ({
  useTrackStore: () => mocks.store!,
  useLibraryActions: () => ({}),
  useLiked: () => false,
  useLikeFailure: () => undefined,
  usePlaylistActions: () => ({}),
  useWanted: () => false,
  useWantFailure: () => undefined,
}));
vi.mock('../player/usePlaybackStatus', () => ({
  playbackStatus: { report: mocks.report },
}));
vi.mock('expo-router', () => ({
  useNavigationContainerRef: () => ({ getRootState: () => undefined }),
  useRouter: () => ({ navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('../data/queries', () => ({ useRatingsEnabled: () => true }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: false, emitExternalInvalidation: mocks.invalidate }) }));
vi.mock('../downloads/DownloadsProvider', () => ({
  useCanPlay: () => true,
  useDownloadManager: () => null,
  useTrackDownload: () => undefined,
  useViewer: () => null,
}));
vi.mock('../playback', () => ({
  useCurrentTrackState: () => null,
  usePlaybackActions: () => ({ enqueue: mocks.enqueue }),
}));
vi.mock('../player/useQueueEdits', () => ({
  useQueueEdits: () => ({ control: true, enqueue: true, move: true, remove: () => true }),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('../closeSheet', () => ({ closeSheet: vi.fn() }));
vi.mock('./queued', () => ({ reportQueued: mocks.reportQueued }));
vi.mock('./shareLink', () => ({ shareLink: vi.fn() }));
vi.mock('../player/transition', () => ({ usePlayerTransition: () => ({ close: vi.fn() }) }));

import { useSetRating, useTrackActionRunner } from './trackActions';

describe('useSetRating', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    mocks.store = new TrackStore(async () => ({ tracks: [], requestedIds: [] }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('updates Plex hearts at four stars and restores both fields after a failed rating', async () => {
    mocks.ratingFavorites = true;
    const client = new QueryClient();
    const song = track('1', null, { rating: 2, liked: false });
    mocks.store!.prime([song]);
    let rate!: ReturnType<typeof useSetRating>;
    function Probe() {
      rate = useSetRating();
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
      mocks.rate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
      await act(async () => rate(song, 4));
      expect(mocks.store!.peek(song.id)).toMatchObject({ liked: true, rating: 4 });
      expect(mocks.invalidate).toHaveBeenCalledWith([queryKeys.likes()], { trackId: song.id, liked: true });
      await act(async () => rate(mocks.store!.peek(song.id)!, 3));
      expect(mocks.store!.peek(song.id)).toMatchObject({ liked: true, rating: 4 });
      await act(async () => rate(mocks.store!.peek(song.id)!, 3));
      expect(mocks.store!.peek(song.id)).toMatchObject({ liked: false, rating: 3 });
    } finally {
      mocks.ratingFavorites = false;
      act(() => root.unmount());
    }
  });

  it('patches TrackStore immediately and ignores a stale failure after a newer rating', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
    const song = track('1', null, { rating: 2 });
    mocks.store!.prime([song]);
    client.setQueryData(queryKeys.track(song.id), song);

    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    mocks.rate.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    let setRating!: ReturnType<typeof useSetRating>;
    function Probe() {
      setRating = useSetRating();
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));

      // First rating updates both TrackStore and query cache immediately.
      act(() => setRating(song, 5));
      expect(mocks.store!.peek(song.id)?.rating).toBe(5);
      expect(client.getQueryData<typeof song>(queryKeys.track(song.id))?.rating).toBe(5);

      // User changes rating to 4 before the first request fails.
      act(() => setRating({ ...song, rating: 5 }, 4));
      expect(mocks.store!.peek(song.id)?.rating).toBe(4);

      first.reject(new Error('network'));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });

      // The stale failure must not roll back the newer 4-star rating or report an error.
      expect(mocks.store!.peek(song.id)?.rating).toBe(4);
      expect(client.getQueryData<typeof song>(queryKeys.track(song.id))?.rating).toBe(4);
      expect(mocks.report).not.toHaveBeenCalled();

      second.resolve();
      await act(async () => { await Promise.resolve(); });
    } finally {
      act(() => root.unmount());
    }
  });
});

describe('useTrackActionRunner enqueue notices', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    mocks.store = new TrackStore(async () => ({ tracks: [], requestedIds: [] }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports queued only when enqueue actually dispatched a command', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
    const song = track('1', null, { title: 'Song One' });
    let runner!: ReturnType<typeof useTrackActionRunner>;
    function Probe() {
      runner = useTrackActionRunner();
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));

      mocks.enqueue.mockReturnValueOnce(null);
      act(() => { runner.perform(song, { id: 'next', title: 'Play next', icon: 'text.insert' }); });
      expect(mocks.reportQueued).not.toHaveBeenCalled();

      mocks.enqueue.mockReturnValueOnce('cmd-1');
      act(() => { runner.perform(song, { id: 'last', title: 'Add to queue', icon: 'text.append' }); });
      expect(mocks.reportQueued).toHaveBeenCalledWith('Song One', 'last');
    } finally {
      act(() => root.unmount());
    }
  });
});
