// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { ApiError } from '@squirmy/client-core';
import { queryKeys, type EntityChange, type PlaylistDetail } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '../../test/render';
import { announce } from '../inlineFeedback';
import { useMixCommands } from '../library/useMixCommands';
import { playbackStatus } from '../player/usePlaybackStatus';
import { useAddToPlaylist, useCollectionMenu } from '../tv/menus';
import { PlaylistReorder } from '../library/reorder';
import { LibraryIndex } from '../library-store/model';
import { attachLibraryStore } from '../library-store/registry';
import { artist, track } from '../library-store/testRows';
import { forgetSavedPages, peekSavedPage, restorePages, saveCache, stopRestoring } from './cache';
import { HttpReach } from './reachability';
import { LibraryProvider, useCustomMixActions, useLibraryActions, useLikeFailure, useLiked, usePlaylistActions, useTrack, useTrackStore } from './library';
import { RealtimeProvider } from './realtime';
import { confirmedTrackData } from './changes';

const mocks = vi.hoisted(() => ({
  account: vi.fn(),
  accountKey: 'http://localhost|u1',
  library: null as { index: LibraryIndex } | null,
  signedInApi: vi.fn(),
  io: vi.fn(),
  disk: new Map<string, string>(),
}));

vi.mock('../account/AccountProvider', () => ({
  useAccount: mocks.account,
  useAccountKey: () => mocks.accountKey,
  useSignedInApi: mocks.signedInApi,
  useWantlistEnabled: () => false,
}));
vi.mock('socket.io-client', () => ({ io: mocks.io }));
vi.mock('expo-network', () => ({
  addNetworkStateListener: () => ({ remove: () => undefined }),
  getNetworkStateAsync: () => Promise.resolve({ isConnected: true }),
}));
vi.mock('expo-haptics', () => ({ notificationAsync: vi.fn(), NotificationFeedbackType: { Success: 'success' } }));
vi.mock('../dialog', () => ({
  showAlert: (_title: string, _message: string, buttons: { onPress?: () => void }[]) => buttons[1]?.onPress?.(),
}));
vi.mock('expo-router', () => ({ useRouter: () => ({}), useNavigationContainerRef: () => ({}) }));
vi.mock('../downloads/DownloadsProvider', () => ({ useViewer: () => null }));
vi.mock('../library/collectionActions', () => ({
  useAlbumPlayer: () => ({}), useCollectionPlayer: () => ({}), usePinCollection: () => vi.fn(), useMixSnapshot: () => vi.fn(),
}));
vi.mock('../library/capabilities', () => ({ useCapabilities: () => ({ playlists: true }) }));
vi.mock('../library/trackActions', () => ({}));
vi.mock('../tv/Focusable', () => ({}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios', isTV: false }, AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) } }));
vi.mock('./nativeSocket', () => ({ socketTransports: () => undefined }));
vi.mock('../carplay/bridge', () => ({ getCarPlayState: () => ({ connected: false }), subscribeCarPlay: () => () => undefined }));
vi.mock('../screenVisibility', () => ({ useShownSubscription: <T,>(subscribe: T) => subscribe, isShownQuery: () => true }));
vi.mock('../inlineFeedback', async () => {
  const { useState, useCallback } = await import('react');
  return {
    announce: vi.fn(),
    useBriefFailures: <T,>() => {
      const [failures, setFailures] = useState<ReadonlyMap<string, T>>(() => new Map());
      const fail = useCallback((key: string, value: T) => setFailures(current => new Map(current).set(key, value)), []);
      const drop = useCallback((key: string) => setFailures(current => {
        if (!current.has(key)) return current;
        const next = new Map(current);
        next.delete(key);
        return next;
      }), []);
      return { failures, fail, drop };
    },
  };
});
vi.mock('./accountStorage', () => ({
  accountItem: <T,>() => {
    let value: T | undefined;
    return {
      read: () => value,
      write: (next: T) => { value = next; },
    };
  },
}));
vi.mock('expo-sqlite/kv-store', () => ({
  default: {
    getItemSync: (key: string) => mocks.disk.get(key) ?? null,
    getItemAsync: async (key: string) => mocks.disk.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { mocks.disk.set(key, value); },
  },
}));
vi.mock('./cache', async importOriginal => ({
  ...await importOriginal<typeof import('./cache')>(),
  forgetSavedPages: vi.fn(),
}));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => mocks.library }));

class Socket extends EventEmitter {
  readonly io = new EventEmitter();

  connect() { this.emit('connect'); }
  disconnect() { this.emit('disconnect', 'io client disconnect'); }
  change(changes: EntityChange[], seq?: string) { this.emit('changes', { changes, seq }); }
}

type Deferred = { promise: Promise<unknown>; resolve: (value?: unknown) => void; reject: (error: unknown) => void };
function deferred(): Deferred {
  let resolve!: (value?: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function setup(initialLiked: boolean) {
  const reach = new HttpReach();
  const socket = new Socket();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  const song = track('1', 'album-1', { liked: initialLiked, inLibrary: initialLiked });
  client.setQueryData(queryKeys.track(song.id), song);

  const likeCalls: Deferred[] = [];
  const unlikeCalls: Deferred[] = [];
  const api = {
    catalog: { trackSummaries: vi.fn(async () => ({ tracks: [], requestedIds: [] })), track: vi.fn() },
    userdata: {
      like: vi.fn(() => {
        const d = deferred();
        likeCalls.push(d);
        return d.promise;
      }),
      unlike: vi.fn(() => {
        const d = deferred();
        unlikeCalls.push(d);
        return d.promise;
      }),
      wants: vi.fn(async () => ({ items: [], nextCursor: null })),
    },
  };

  mocks.account.mockReturnValue({ state: { status: 'signedIn', server: { url: 'http://localhost' }, token: 't1' }, reach });
  mocks.signedInApi.mockReturnValue(api);
  mocks.io.mockReturnValue(socket);

  const observedLikes: boolean[] = [];
  let setLiked!: ReturnType<typeof useLibraryActions>['setLiked'];
  let latestFailure: boolean | undefined;
  let storeRef!: ReturnType<typeof useTrackStore>;

  function Probe() {
    const store = useTrackStore();
    storeRef = store;
    useEffect(() => {
      store.prime([song]);
    }, [store]);
    const current = useTrack(song.id, song.album?.id);
    const liked = useLiked('track', current?.id, current?.liked);
    latestFailure = useLikeFailure('track', current?.id);
    setLiked = useLibraryActions().setLiked;
    if (current) observedLikes.push(liked);
    return null;
  }

  const root = createRoot(document.createElement('div'));
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <RealtimeProvider>
          <LibraryProvider>
            <Probe />
          </LibraryProvider>
        </RealtimeProvider>
      </QueryClientProvider>,
    );
  });

  return {
    song,
    client,
    socket,
    store: storeRef,
    likeCalls,
    unlikeCalls,
    observedLikes,
    setLiked: (...args: Parameters<typeof setLiked>) => setLiked(...args),
    failure: () => latestFailure,
    close: () => act(() => root.unmount()),
  };
}

describe('LibraryProvider heart updates', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
  });

  afterEach(() => {
    mocks.library = null;
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('transitions smoothly without snapping back when HTTP settles before the batched socket echo', async () => {
    const ctx = await setup(true);
    try {
      expect(ctx.observedLikes).toEqual([true]);

      // Tap to unlike: updates TrackStore and UI immediately.
      await act(async () => {
        ctx.setLiked('track', ctx.song.id, false, ctx.song.title);
      });
      expect(ctx.store.peek(ctx.song.id, ctx.song.album?.id)?.liked).toBe(false);
      expect(ctx.observedLikes.at(-1)).toBe(false);
      const transitionsAfterTap = [...new Set(ctx.observedLikes)];
      expect(transitionsAfterTap).toEqual([true, false]);

      // Server commits and sends socket patch (held in EntityChangeBatch for 100ms), then HTTP 200 resolves immediately.
      await act(async () => {
        ctx.socket.change([{ kind: 'patch', entity: 'track', id: ctx.song.id, fields: { liked: false, inLibrary: false } }], '10');
        ctx.unlikeCalls[0]!.resolve();
        await Promise.resolve();
      });

      // Local override was dropped, yet TrackStore already holds `liked: false` -> ZERO snap back to `true`!
      expect(ctx.observedLikes.every((value, index) => index === 0 || value === false)).toBe(true);

      // 100ms later the batched socket echo flushes: still false, still no flicker.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(ctx.observedLikes.every((value, index) => index === 0 || value === false)).toBe(true);

      // Tap to like again: transitions once to true and never snaps back to false.
      const beforeLike = ctx.observedLikes.length;
      await act(async () => {
        ctx.setLiked('track', ctx.song.id, true, ctx.song.title);
      });
      await act(async () => {
        ctx.socket.change([{ kind: 'patch', entity: 'track', id: ctx.song.id, fields: { liked: true, inLibrary: true } }], '11');
        ctx.likeCalls[0]!.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(ctx.observedLikes.slice(beforeLike).every(value => value === true)).toBe(true);
      expect(ctx.store.peek(ctx.song.id, ctx.song.album?.id)?.liked).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it('ignores a stale own socket echo from an earlier tap during a rapid unlike-then-like toggle', async () => {
    const ctx = await setup(true);
    try {
      // Tap 1: unlike (request 1 in flight).
      await act(async () => {
        ctx.setLiked('track', ctx.song.id, false, ctx.song.title);
      });
      // Tap 2: immediately like again while request 1 is still in flight.
      const afterSecondTap = ctx.observedLikes.length;
      await act(async () => {
        ctx.setLiked('track', ctx.song.id, true, ctx.song.title);
      });
      expect(ctx.observedLikes.at(-1)).toBe(true);

      // Request 1's echo arrives (buffered 100ms) and request 1 resolves; request 2 starts and resolves before the 100ms timer fires.
      await act(async () => {
        ctx.socket.change([{ kind: 'patch', entity: 'track', id: ctx.song.id, fields: { liked: false, inLibrary: false } }], '20');
        ctx.unlikeCalls[0]!.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        ctx.likeCalls[0]!.resolve();
        await Promise.resolve();
      });

      // The 100ms timer fires for echo #1 while echo #2 has not arrived yet: stale `liked: false` must NOT flip the heart!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(ctx.observedLikes.slice(afterSecondTap).every(value => value === true)).toBe(true);
      expect(ctx.store.peek(ctx.song.id, ctx.song.album?.id)).toMatchObject({ liked: true, inLibrary: true });
      expect(ctx.client.getQueryData(queryKeys.track(ctx.song.id))).toMatchObject({ liked: true, inLibrary: true });

      // Echo #2 arrives and flushes cleanly.
      await act(async () => {
        ctx.socket.change([{ kind: 'patch', entity: 'track', id: ctx.song.id, fields: { liked: true, inLibrary: true } }], '21');
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(ctx.observedLikes.slice(afterSecondTap).every(value => value === true)).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it.each(['before', 'after'])('restores a committed removal when a second save fails %s its predecessor’s echo flushes', async when => {
    const ctx = await setup(true);
    try {
      await act(async () => ctx.setLiked('track', ctx.song.id, false));
      await act(async () => ctx.setLiked('track', ctx.song.id, true));
      await act(async () => {
        ctx.socket.change([{ kind: 'patch', entity: 'track', id: ctx.song.id, fields: { liked: false, inLibrary: false } }]);
        ctx.unlikeCalls[0]!.resolve();
      });
      if (when === 'after') {
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        expect(ctx.store.recording(ctx.song.id)).toMatchObject({ liked: true, inLibrary: true });
      }
      await act(async () => ctx.likeCalls[0]!.reject(new ApiError(500, 'internal', 'Server error')));
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(ctx.store.recording(ctx.song.id)).toMatchObject({ liked: false, inLibrary: false });
      expect(ctx.client.getQueryData(queryKeys.track(ctx.song.id))).toMatchObject({ liked: false, inLibrary: false });
    } finally {
      ctx.close();
    }
  });

  it('restores membership on refusal when the queue alone holds the song under its album', async () => {
    const ctx = await setup(false);
    try {
      ctx.client.removeQueries({ queryKey: queryKeys.track(ctx.song.id) });
      await act(async () => ctx.setLiked('track', ctx.song.id, true));
      expect(ctx.store.recording(ctx.song.id)).toMatchObject({ liked: true, inLibrary: true });
      await act(async () => ctx.likeCalls[0]!.reject(new ApiError(500, 'internal', 'Server error')));
      expect(ctx.store.recording(ctx.song.id)).toEqual(ctx.song);
      expect(ctx.client.getQueryData(queryKeys.track(ctx.song.id))).toBeUndefined();
    } finally {
      ctx.close();
    }
  });

  it('restores a refused removal from the queue when Liked Songs held the only query copy', async () => {
    const ctx = await setup(true);
    try {
      ctx.client.removeQueries({ queryKey: queryKeys.track(ctx.song.id) });
      const key = [...queryKeys.likes(), 'track'];
      const list = { pages: [{ items: [ctx.song], nextCursor: null }], pageParams: [undefined] };
      ctx.client.setQueryData(key, list, { updatedAt: 123 });
      await act(async () => ctx.setLiked('track', ctx.song.id, false));
      expect(ctx.client.getQueryData(key)).toMatchObject({ pages: [{ items: [] }] });
      await act(async () => ctx.unlikeCalls[0]!.reject(new ApiError(500, 'internal', 'Server error')));
      expect(ctx.client.getQueryData(key)).toEqual(list);
      expect(ctx.client.getQueryState(key)?.dataUpdatedAt).toBe(123);
    } finally {
      ctx.close();
    }
  });

  it.each(['track', 'artist'] as const)('restores a refused %s save when only the synced library holds the row', async type => {
    const index = new LibraryIndex();
    const song = track('2', 'album-2', { inLibrary: false });
    const performer = { ...artist('a2'), inLibrary: false };
    index.putTrack(song);
    index.putArtist(performer);
    mocks.library = { index };
    const ctx = await setup(false);
    const detach = attachLibraryStore(ctx.client, { patch: plan => index.patch(plan), covers: () => false });
    const original = type === 'track' ? song : performer;
    const current = () => type === 'track' ? index.recording(song.id) : index.artists.get(performer.id);
    try {
      await act(async () => ctx.setLiked(type, original.id, true));
      expect(current()).toMatchObject({ liked: true, inLibrary: true });
      await act(async () => ctx.likeCalls[0]!.reject(new ApiError(500, 'internal', 'Server error')));
      expect(current()).toEqual(original);
      expect(index.likes.size).toBe(0);
    } finally {
      detach();
      ctx.close();
    }
  });

  it('finds a song in a later history page and restores its membership on refusal', async () => {
    const ctx = await setup(false);
    try {
      ctx.client.removeQueries({ queryKey: queryKeys.track(ctx.song.id) });
      const history = { pages: [{ items: [] }, { items: [{ track: ctx.song }] }], pageParams: [undefined, 'cursor'] };
      ctx.client.setQueryData(queryKeys.history(), history);
      const key = [...queryKeys.likes(), 'track'];
      const list = { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] };
      ctx.client.setQueryData(key, list, { updatedAt: 123 });
      await act(async () => ctx.setLiked('track', ctx.song.id, true));
      expect(ctx.client.getQueryData(key)).toMatchObject({
        pages: [{ items: [{ id: ctx.song.id, liked: true, inLibrary: true }] }],
      });
      expect(ctx.client.getQueryState(key)?.dataUpdatedAt).toBe(123);
      await act(async () => ctx.likeCalls[0]!.reject(new ApiError(500, 'internal', 'Server error')));
      expect(ctx.client.getQueryData(queryKeys.history())).toEqual(history);
      expect(ctx.client.getQueryData(key)).toEqual(list);
    } finally {
      ctx.close();
    }
  });

  it('leaves Liked Songs untouched when the server confirms an optimistic addition or removal', async () => {
    const ctx = await setup(false);
    try {
      const key = [...queryKeys.likes(), 'track'];
      ctx.client.setQueryData(key, { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] });
      for (const liked of [true, false]) {
        await act(async () => ctx.setLiked('track', ctx.song.id, liked));
        await ctx.client.invalidateQueries({ queryKey: key, refetchType: 'none' });
        const before = ctx.client.getQueryState(key);
        await act(async () => (liked ? ctx.likeCalls : ctx.unlikeCalls)[0]!.resolve());
        expect(ctx.client.getQueryState(key)).toBe(before);
      }
    } finally {
      ctx.close();
    }
  });

  it('rolls back TrackStore and QueryClient cleanly when the server refuses a heart change', async () => {
    const ctx = await setup(false);
    try {
      await act(async () => {
        ctx.setLiked('track', ctx.song.id, true, ctx.song.title);
      });
      expect(ctx.store.peek(ctx.song.id, ctx.song.album?.id)?.liked).toBe(true);

      await act(async () => {
        ctx.likeCalls[0]!.reject(new ApiError(500, 'internal', 'Server error'));
        await Promise.resolve();
      });
      expect(ctx.store.peek(ctx.song.id, ctx.song.album?.id)?.liked).toBe(false);
      expect(ctx.client.getQueryData<{ liked: boolean }>(queryKeys.track(ctx.song.id))?.liked).toBe(false);
      expect(ctx.observedLikes.at(-1)).toBe(false);
      expect(ctx.failure()).toBe(true);
    } finally {
      ctx.close();
    }
  });

  it('batches multiple settled hearts from an offline flush into a single ChangePlan patch', async () => {
    const ctx = await setup(false);
    const patchSpy = vi.fn();
    const detach = attachLibraryStore(ctx.client, { patch: patchSpy, covers: () => false });
    try {
      const s2 = track('2', 'album-1', { liked: false, inLibrary: false });
      const s3 = track('3', 'album-1', { liked: false, inLibrary: false });
      ctx.client.setQueryData(queryKeys.track(s2.id), s2);
      ctx.client.setQueryData(queryKeys.track(s3.id), s3);

      // Queue 3 hearts while the first probe request fails offline; settle all queued flush attempts while offline.
      await act(async () => {
        ctx.setLiked('track', ctx.song.id, true);
        ctx.setLiked('track', s2.id, true);
        ctx.setLiked('track', s3.id, true);
      });
      for (let i = 0; i < 3; i++) {
        await act(async () => {
          ctx.likeCalls[i]?.reject(new ApiError(0, 'network_error', 'Offline'));
          await Promise.resolve();
          await Promise.resolve();
        });
      }

      // Retry timer (60s after 3 failed flushes) triggers reconnect flush of all 3 queued hearts together.
      const beforeRetry = ctx.likeCalls.length;
      patchSpy.mockClear();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
        // Probe (song 1) resolves first, then songs 2 and 3 run concurrently.
        ctx.likeCalls[beforeRetry]!.resolve();
        for (let hop = 0; hop < 8; hop++) await Promise.resolve();
        ctx.likeCalls[beforeRetry + 1]!.resolve();
        ctx.likeCalls[beforeRetry + 2]!.resolve();
        for (let hop = 0; hop < 8; hop++) await Promise.resolve();
      });

      // All 3 settled hearts applied in ONE batched ChangePlan to LibraryStore!
      expect(patchSpy).toHaveBeenCalledTimes(1);
      expect(patchSpy.mock.calls[0]![0].patches.size).toBe(3);
    } finally {
      detach();
      ctx.close();
    }
  });
});

describe('LibraryProvider song and artist blocks', () => {
  afterEach(() => {
    mocks.accountKey = 'http://localhost|u1';
    vi.clearAllMocks();
  });

  function pendingBlocks() {
    const client = new QueryClient();
    const song = track('1', 'album-1');
    const performer = { ...artist('a2'), blocked: true };
    const songKey = queryKeys.track(song.id);
    const artistKey = queryKeys.artist(performer.id);
    const me = [...queryKeys.me(), 'http://localhost', 't1'];
    client.setQueryData(songKey, song);
    client.setQueryData(artistKey, performer);
    client.setQueryData(me, { id: 'u1', blockedArtistIds: [performer.id] });
    const request = deferred();
    mocks.signedInApi.mockReturnValue({ userdata: { blockTrack: () => request.promise, unblockArtist: () => request.promise } });
    const view = renderHook(useLibraryActions, {
      wrapper: ({ children }) => <QueryClientProvider client={client}><LibraryProvider>{children}</LibraryProvider></QueryClientProvider>,
    });
    const done = Promise.all([
      view.result.current.setTrackBlocked(song.id, true, song.title),
      view.result.current.setArtistBlocked(performer.id, false, performer.name),
    ]);
    expect(client.getQueryData(songKey)).toMatchObject({ blocked: true });
    expect(client.getQueryData(artistKey)).toMatchObject({ blocked: false });
    expect(client.getQueryData(me)).toMatchObject({ blockedArtistIds: [] });
    return { client, song, songKey, performer, artistKey, me, view, request, done };
  }

  it.each(['refused', 'accepted'])('leaves the next account alone when the changes are %s after switching', async outcome => {
    const { client, song, songKey, performer, artistKey, view, request, done } = pendingBlocks();
    client.clear();
    mocks.accountKey = 'http://localhost|u2';
    mocks.signedInApi.mockReturnValue({ userdata: {} });
    view.rerender();
    const nextMe = [...queryKeys.me(), 'http://localhost', 't2'];
    const nextUser = { id: 'u2', blockedArtistIds: [] };
    client.setQueryData(nextMe, nextUser);
    client.setQueryData(songKey, { ...song, blocked: true });
    client.setQueryData(artistKey, { ...performer, blocked: false });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    if (outcome === 'refused') request.reject(new Error('Refused'));
    else request.resolve();
    await done;

    expect(client.getQueryData(songKey)).toMatchObject({ blocked: true });
    expect(client.getQueryData(artistKey)).toMatchObject({ blocked: false });
    expect(client.getQueriesData({ queryKey: queryKeys.me() })).toEqual([[nextMe, nextUser]]);
    expect(announce).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it.each([true, false])('saves a song block only after the response (accepted = %s)', async accepted => {
    const { client, songKey, request, done } = pendingBlocks();
    const query = client.getQueryCache().find({ queryKey: songKey })!;
    expect(confirmedTrackData(query, query.state.data)).toMatchObject({ blocked: false });
    if (accepted) request.resolve();
    else request.reject(new Error('Refused'));
    await done;
    expect(confirmedTrackData(query, query.state.data)).toMatchObject({ blocked: accepted });
  });

  it('ignores refusals after the provider unmounts', async () => {
    const { client, view, request, done } = pendingBlocks();
    view.unmount();
    client.clear();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    request.reject(new Error('Refused'));
    await done;
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(announce).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it.each([true, false])('only persists a standalone file block after confirmation (accepted = %s)', async accepted => {
    const client = new QueryClient();
    const request = deferred();
    mocks.signedInApi.mockReturnValue({ userdata: { blockTrack: () => request.promise } });
    const view = renderHook(() => ({ actions: useLibraryActions(), tracks: useTrackStore() }), {
      wrapper: ({ children }) => <QueryClientProvider client={client}><LibraryProvider>{children}</LibraryProvider></QueryClientProvider>,
    });
    const listener = vi.fn();
    const stop = view.result.current.tracks.onBlock(listener);
    const done = view.result.current.actions.setTrackBlocked('file-only', true);
    expect(listener).not.toHaveBeenCalled();
    if (accepted) request.resolve();
    else request.reject(new Error('Refused'));
    await done;
    if (accepted) expect(listener).toHaveBeenCalledExactlyOnceWith('file-only', true);
    else expect(listener).not.toHaveBeenCalled();
    stop();
    view.result.current.tracks.confirmBlocks(new Map([['file-only', { blocked: false }]]));
    expect(listener).toHaveBeenCalledTimes(accepted ? 1 : 0);
  });

  it('still rolls back and announces refusals for the current account', async () => {
    const { client, song, songKey, performer, artistKey, me, request, done } = pendingBlocks();
    request.reject(new Error('Refused'));
    await done;
    expect(client.getQueryData(songKey)).toEqual(song);
    expect(client.getQueryData(artistKey)).toEqual(performer);
    expect(client.getQueryData(me)).toMatchObject({ blockedArtistIds: [performer.id] });
    expect(announce).toHaveBeenCalledWith(`Couldn’t block “${song.title}”. Try again.`);
    expect(announce).toHaveBeenCalledWith(`Couldn’t unblock ${performer.name}. Try again.`);
  });
});

describe('usePlaylistActions move serialization', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    mocks.accountKey = 'http://localhost|u1';
    playbackStatus.clear();
    mocks.disk.clear();
    stopRestoring();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function playlistWith(id: string, itemIds: readonly string[]): PlaylistDetail {
    return {
      id,
      name: 'Test Playlist',
      description: null,
      ownerId: 'u1',
      ownerName: 'User',
      isPublic: false,
      collaborative: false,
      role: 'owner',
      trackCount: itemIds.length,
      durationMs: itemIds.length * 1000,
      artworks: [],
      updatedAt: '2026-01-01T00:00:00Z',
      createdAt: '2026-01-01T00:00:00Z',
      items: itemIds.map((itemId, index) => ({
        itemId,
        position: index,
        addedAt: '2026-01-01T00:00:00Z',
        addedBy: null,
        track: track(itemId, 'album-1'),
      })),
    } as unknown as PlaylistDetail;
  }

  function editingAccount() {
    const client = new QueryClient();
    const request = deferred();
    const send = vi.fn(() => request.promise);
    mocks.signedInApi.mockReturnValue({
      catalog: { album: send },
      userdata: { movePlaylistItem: send, deletePlaylist: send, addPlaylistItems: send },
      radio: { refreshMix: send, snapshotMix: send, deleteMix: send },
    });
    const playlist = queryKeys.playlist('pl-1');
    const mix = queryKeys.mix('mix-1');
    client.setQueryData(playlist, playlistWith('pl-1', ['a', 'b']));
    const open = () => renderHook(() => ({
      playlist: usePlaylistActions(), mix: useCustomMixActions(), commands: useMixCommands(), tvAdd: useAddToPlaylist(), menu: useCollectionMenu(),
    }), {
      wrapper: ({ children }) => <QueryClientProvider client={client}><LibraryProvider>{children}</LibraryProvider></QueryClientProvider>,
    });
    const view = open();
    const switchAccount = (render: boolean | 'remount' = true) => {
      stopRestoring();
      client.clear();
      mocks.accountKey = 'http://localhost|u2';
      mocks.signedInApi.mockReturnValue({ userdata: {}, radio: {} });
      playbackStatus.clear();
      if (render === 'remount') {
        view.unmount();
        open();
      } else if (render) view.rerender();
      // The same shared playlist can have different contents and permissions for the new listener.
      const next = { ...playlistWith('pl-1', ['other']), role: 'viewer' };
      client.setQueryData(playlist, next);
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      return () => {
        expect(client.getQueryData(playlist)).toEqual(next);
        expect(client.getQueryData(mix)).toBeUndefined();
        expect(invalidate).not.toHaveBeenCalled();
        expect(forgetSavedPages).not.toHaveBeenCalled();
        expect(announce).not.toHaveBeenCalled();
      };
    };
    return { client, actions: view.result.current, request, send, switchAccount };
  }

  it('saves only the confirmed order when an edit is refused after switching listeners and back', async () => {
    const { client, actions, request, switchAccount } = editingAccount();
    const key = queryKeys.playlist('pl-1');
    const original = client.getQueryData(key);
    await restorePages(client, 'first');
    const saver = saveCache(client, 'first');
    await act(async () => actions.playlist.move('pl-1', 'a', 1));
    saver.flush();
    expect(client.getQueryData<PlaylistDetail>(key)?.items.map(item => item.itemId)).toEqual(['b', 'a']);
    await vi.waitFor(() => expect(mocks.disk.has('squirmy.query-cache.v4.index:first')).toBe(true));
    const check = switchAccount();
    check();
    client.clear();
    await restorePages(client, 'first');
    const restored = peekSavedPage(client, key);
    await act(async () => request.reject(new Error('Refused')));
    expect(restored).toEqual(original);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('keeps album and playlist names private if a switch cancels a TV album lookup', async () => {
    const { actions, request, send, switchAccount } = editingAccount();
    const menu = actions.menu({ key: 'private', kind: 'album', title: 'Private album', href: '/', subtitle: '' }, [playlistWith('pl-1', [])]);
    await act(async () => menu.onAction('playlist:pl-1'));
    expect(send).toHaveBeenCalledOnce();
    const check = switchAccount('remount');
    await act(async () => request.resolve({ discs: [] }));
    expect(playbackStatus.current()).toBeNull();
    check();
  });

  it.each(['accepted', 'refused'])('leaves the next account alone when a pending move is %s', async outcome => {
    const { actions, request, send, switchAccount } = editingAccount();
    await act(async () => actions.playlist.move('pl-1', 'a', 1));
    expect(send).toHaveBeenCalledOnce();
    const check = switchAccount();
    await act(async () => {
      if (outcome === 'accepted') request.resolve(playlistWith('pl-1', ['b', 'a']));
      else request.reject(new Error('Refused'));
    });
    check();
  });

  it('keeps a late playlist deletion out of the next account’s memory and saved pages', async () => {
    const { actions, request, send, switchAccount } = editingAccount();
    let done!: Promise<unknown>;
    await act(async () => { done = actions.playlist.remove('pl-1'); });
    expect(send).toHaveBeenCalledOnce();
    const check = switchAccount();
    await act(async () => {
      request.resolve();
      await done;
    });
    check();
  });

  it.each([true, false])('keeps late mixes out after clearing the client (next account rendered: %s)', async render => {
    const { actions, request, send, switchAccount } = editingAccount();
    const done = actions.mix.refresh('mix-1');
    expect(send).toHaveBeenCalledOnce();
    const check = switchAccount(render);
    request.resolve({ id: 'mix-1', tracks: [] });
    await done;
    check();
  });

  it.each(['refresh', 'refresh failure', 'snapshot', 'delete', 'TV add', 'TV add failure'])(
    'keeps late %s feedback and navigation out of the next account', async operation => {
      const { actions, request, send, switchAccount } = editingAccount();
      const mix = { id: 'mix-1', name: 'Private mix' };
      const navigate = vi.fn();
      await act(async () => {
        if (operation === 'snapshot') actions.commands.snapshot(mix, navigate);
        else if (operation === 'delete') actions.commands.remove(mix, navigate);
        else if (operation.startsWith('TV')) actions.tvAdd(playlistWith('pl-1', []), [track('a', '1')], 'Private song');
        else actions.commands.refresh(mix);
      });
      expect(send).toHaveBeenCalledOnce();
      const check = switchAccount('remount');
      await act(async () => {
        if (operation.endsWith('failure')) request.reject(new Error('Refused'));
        else request.resolve({ ...mix, tracks: [], items: [] });
      });
      expect(playbackStatus.current()).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
      check();
    },
  );

  it('shows a saved playlist to the initiating account and retires its Open action on release', async () => {
    const { actions, request, switchAccount } = editingAccount();
    const navigate = vi.fn();
    await act(async () => {
      actions.commands.snapshot({ id: 'mix-1', name: 'Private mix' }, navigate);
      request.resolve(playlistWith('saved', []));
    });
    const notice = playbackStatus.current();
    expect(notice?.detail).toBe('Test Playlist');
    notice?.action?.run();
    expect(navigate).toHaveBeenCalledExactlyOnceWith('saved');
    switchAccount('remount');
    notice?.action?.run();
    expect(navigate).toHaveBeenCalledOnce();
  });

  async function setupPlaylist(initialOrder: readonly string[]) {
    const reach = new HttpReach();
    const socket = new Socket();
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
    const playlistId = 'pl-1';
    client.setQueryData(queryKeys.playlist(playlistId), playlistWith(playlistId, initialOrder));

    const moveCalls: { id: string; body: unknown; deferred: Deferred }[] = [];
    const api = {
      catalog: { trackSummaries: vi.fn(async () => ({ tracks: [], requestedIds: [] })), track: vi.fn() },
      userdata: {
        like: vi.fn(),
        unlike: vi.fn(),
        wants: vi.fn(async () => ({ items: [], nextCursor: null })),
        movePlaylistItem: vi.fn((id: string, body: unknown) => {
          const d = deferred();
          moveCalls.push({ id, body, deferred: d });
          return d.promise;
        }),
      },
    };
    mocks.account.mockReturnValue({ state: { status: 'signedIn', server: { url: 'http://localhost' }, token: 't1' }, reach });
    mocks.signedInApi.mockReturnValue(api);
    mocks.io.mockReturnValue(socket);

    let actions!: ReturnType<typeof usePlaylistActions>;
    function Probe() {
      actions = usePlaylistActions();
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <RealtimeProvider>
            <LibraryProvider>
              <Probe />
            </LibraryProvider>
          </RealtimeProvider>
        </QueryClientProvider>,
      );
    });
    const cachedOrder = () => client.getQueryData<PlaylistDetail>(queryKeys.playlist(playlistId))?.items.map(i => i.itemId);
    return { playlistId, client, moveCalls, actions: () => actions, cachedOrder, close: () => act(() => root.unmount()) };
  }

  it('guards the source of an undo and refreshes after a conflict without replaying later moves', async () => {
    const current = [...'fbcdea'];
    const ctx = await setupPlaylist(current);
    const draft = new PlaylistReorder([...'abcdef']);
    draft.drop([...'abcdef'], [...'fabcde']);
    draft.drop([...'fabcde'], current);
    try {
      let undo!: Promise<void>;
      await act(async () => { undo = ctx.actions().restoreOrder(ctx.playlistId, draft); });
      expect(ctx.moveCalls).toHaveLength(1);
      expect(ctx.moveCalls[0]!.body).toEqual({
        itemId: 'a', toIndex: 1, anchor: { itemId: 'b', side: 'before' }, expectedSource: { previousId: 'e' },
      });
      await act(async () => {
        ctx.moveCalls[0]!.deferred.reject(new ApiError(409, 'playlist_changed', 'Playlist changed'));
        await undo;
      });
      expect(ctx.moveCalls).toHaveLength(1);
      expect(ctx.cachedOrder()).toEqual(current);
      expect(ctx.client.getQueryState(queryKeys.playlist(ctx.playlistId))?.isInvalidated).toBe(true);
      expect(announce).toHaveBeenCalledWith('The playlist changed before the move could be undone.');
    } finally {
      ctx.close();
    }
  });

  it('serializes rapid consecutive moves for the same playlist and skips stale responses while a newer move is pending', async () => {
    const ctx = await setupPlaylist(['a', 'b', 'c', 'd']);
    try {
      // Rapidly fire two consecutive moves before the first settles.
      await act(async () => {
        ctx.actions().move(ctx.playlistId, 'a', 2, { itemId: 'c', side: 'after' });
        ctx.actions().move(ctx.playlistId, 'd', 1, { itemId: 'c', side: 'before' });
        await Promise.resolve();
      });

      // Optimistic cache reflects both moves immediately, and ONLY the first HTTP request is in flight.
      expect(ctx.cachedOrder()).toEqual(['b', 'd', 'c', 'a']);
      expect(ctx.moveCalls).toHaveLength(1);
      expect(ctx.moveCalls[0]!.body).toEqual({ itemId: 'a', toIndex: 2, anchor: { itemId: 'c', side: 'after' } });

      // First request resolves with intermediate order ['b', 'c', 'a', 'd']: must NOT overwrite ['b', 'd', 'c', 'a']!
      await act(async () => {
        ctx.moveCalls[0]!.deferred.resolve(playlistWith(ctx.playlistId, ['b', 'c', 'a', 'd']));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(ctx.cachedOrder()).toEqual(['b', 'd', 'c', 'a']);
      // Second request now starts in sequence.
      expect(ctx.moveCalls).toHaveLength(2);
      expect(ctx.moveCalls[1]!.body).toEqual({ itemId: 'd', toIndex: 1, anchor: { itemId: 'c', side: 'before' } });

      // Second request resolves with authoritative final order: now written to cache.
      await act(async () => {
        ctx.moveCalls[1]!.deferred.resolve(playlistWith(ctx.playlistId, ['b', 'd', 'c', 'a']));
        await Promise.resolve();
      });
      expect(ctx.cachedOrder()).toEqual(['b', 'd', 'c', 'a']);
    } finally {
      ctx.close();
    }
  });

  it('rolls back to the last server-confirmed order when a second queued move fails', async () => {
    const ctx = await setupPlaylist(['a', 'b', 'c']);
    try {
      await act(async () => {
        ctx.actions().move(ctx.playlistId, 'a', 2, { itemId: 'c', side: 'after' });
        ctx.actions().move(ctx.playlistId, 'b', 2, { itemId: 'a', side: 'after' });
        await Promise.resolve();
      });
      expect(ctx.cachedOrder()).toEqual(['c', 'a', 'b']);

      // Move 1 succeeds on the server -> committed snapshot becomes ['b', 'c', 'a'].
      await act(async () => {
        ctx.moveCalls[0]!.deferred.resolve(playlistWith(ctx.playlistId, ['b', 'c', 'a']));
        await Promise.resolve();
        await Promise.resolve();
      });
      // Move 2 fails -> rolls back to Move 1's committed state ['b', 'c', 'a'], not the pre-Move-1 order.
      await act(async () => {
        ctx.moveCalls[1]!.deferred.reject(new ApiError(500, 'internal', 'boom'));
        await Promise.resolve();
      });
      expect(ctx.cachedOrder()).toEqual(['b', 'c', 'a']);
    } finally {
      ctx.close();
    }
  });
});

describe('useTrack snapshot purity', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
  });

  afterEach(() => {
    mocks.library = null;
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('reads snapshots purely via peek during render and triggers batched fetches only from useEffect', async () => {
    const reach = new HttpReach();
    const socket = new Socket();
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
    const fetched = track('missing-1', 'album-1', { title: 'Fetched Track' });
    const trackSummaries = vi.fn(async () => ({ tracks: [fetched], requestedIds: [fetched.id] }));

    mocks.account.mockReturnValue({ state: { status: 'signedIn', server: { url: 'http://localhost' }, token: 't1' }, reach });
    mocks.signedInApi.mockReturnValue({
      catalog: { trackSummaries, track: vi.fn() },
      userdata: { like: vi.fn(), unlike: vi.fn(), wants: vi.fn(async () => ({ items: [], nextCursor: null })) },
    });
    mocks.io.mockReturnValue(socket);

    const getCalledDuringRender: boolean[] = [];
    let getSpy: ReturnType<typeof vi.spyOn> | undefined;
    let latestTrack: ReturnType<typeof useTrack>;

    function Probe({ trackId, albumId }: { trackId: string | null; albumId: string | null }) {
      const store = useTrackStore();
      if (!getSpy) getSpy = vi.spyOn(store, 'get');
      const before = getSpy.mock.calls.length;
      latestTrack = useTrack(trackId, albumId);
      // `getSnapshot` must read via `peek` only and never invoke `store.get` synchronously during render.
      getCalledDuringRender.push(getSpy.mock.calls.length > before);
      return null;
    }

    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <RealtimeProvider>
              <LibraryProvider>
                <Probe trackId={fetched.id} albumId="album-1" />
              </LibraryProvider>
            </RealtimeProvider>
          </QueryClientProvider>,
        );
      });

      expect(getCalledDuringRender).toEqual([false]);
      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(getSpy).toHaveBeenCalledWith(fetched.id, 'album-1');

      // Advance past TrackStore's batch delay and flush the batched fetch.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
        await Promise.resolve();
      });

      expect(trackSummaries).toHaveBeenCalledTimes(1);
      expect(latestTrack).toEqual(fetched);
      // Re-rendering with a cached track never calls `store.get` during render or in `useEffect`.
      expect(getCalledDuringRender.every(called => called === false)).toBe(true);
      expect(getSpy).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
    }
  });
});
