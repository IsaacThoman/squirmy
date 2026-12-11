// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { ApiError } from '@squirmy/client-core';
import { queryKeys, type EntityChange, type PlaylistDetail } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { track } from '../library-store/testRows';
import { HttpReach } from './reachability';
import { LibraryProvider, useLibraryActions, useLikeFailure, useLiked, usePlaylistActions, useTrack, useTrackStore } from './library';
import { RealtimeProvider } from './realtime';

const mocks = vi.hoisted(() => ({
  account: vi.fn(),
  signedInApi: vi.fn(),
  io: vi.fn(),
}));

vi.mock('../account/AccountProvider', () => ({
  useAccount: mocks.account,
  useAccountKey: () => 'http://localhost|u1',
  useSignedInApi: mocks.signedInApi,
  useWantlistEnabled: () => false,
}));
vi.mock('socket.io-client', () => ({ io: mocks.io }));
vi.mock('expo-network', () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) } }));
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
vi.mock('./cache', () => ({ forgetSavedPages: vi.fn() }));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => null }));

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
      expect(ctx.store.peek(ctx.song.id, ctx.song.album?.id)?.liked).toBe(true);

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
});

describe('usePlaylistActions move serialization', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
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
