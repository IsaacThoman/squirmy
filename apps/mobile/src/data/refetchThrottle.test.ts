import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueryVisibility } from '../screenVisibility';
import { ChangeRefetch, warmGenreCoverDelayMs, warmRefetchDelayMs, warmRefetchMs } from './refetchThrottle';

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers();
  const visibility = new Map<string, QueryVisibility>();
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const fetched: string[] = [];
  const watch = (key: string[], { delayMs = 0, data = 0 as unknown } = {}) => {
    queryClient.setQueryData(key, data);
    return new QueryObserver(queryClient, {
      queryKey: key,
      queryFn: async () => {
        fetched.push(key.join('/'));
        if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
        return fetched.length;
      },
    }).subscribe(() => undefined);
  };
  const changes = new ChangeRefetch(queryClient, hash => visibility.get(hash) ?? 'front', 3000);
  return { queryClient, fetched, watch, changes, visibility };
}

describe('ChangeRefetch', () => {
  it('refetches a query on screen at once, then at most once per interval however many changes come', async () => {
    const { fetched, watch, changes } = setup();
    const stop = watch(['library', 'albums']);
    changes.changed([['library']]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetched).toEqual(['library/albums']);
    for (let index = 0; index < 5; index++) {
      changes.changed([['library']]);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(fetched).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetched).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetched).toHaveLength(2);
    stop();
  });

  it('only marks stale what no screen in front shows', async () => {
    const { queryClient, fetched, changes } = setup();
    queryClient.setQueryData(['library', 'albums'], 0);
    changes.changed([['library']]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetched).toEqual([]);
    expect(queryClient.getQueryState(['library', 'albums'])?.isInvalidated).toBe(true);
  });

  it('drops a pending refetch of a query hidden meanwhile', async () => {
    const { queryClient, fetched, watch, changes } = setup();
    const stop = watch(['home']);
    changes.changed([['home']]);
    changes.changed([['home']]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetched).toEqual(['home']);
    changes.changed([['home']]);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetched).toEqual(['home']);
    expect(queryClient.getQueryState(['home'])?.isInvalidated).toBe(true);
  });

  it('lets a refetch that is running finish, then fetches once more', async () => {
    const { fetched, watch, changes } = setup();
    const stop = watch(['library', 'tracks'], { delayMs: 4000 });
    changes.changed([['library']]);
    await vi.advanceTimersByTimeAsync(3500);
    changes.changed([['library']]);
    await vi.advanceTimersByTimeAsync(0);
    // Still running: not restarted.
    expect(fetched).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(6000);
    expect(fetched).toHaveLength(2);
    stop();
  });

  it('forgets what was due when cleared', async () => {
    const { fetched, watch, changes } = setup();
    const stop = watch(['home']);
    changes.changed([['home']]);
    await vi.advanceTimersByTimeAsync(0);
    changes.changed([['home']]);
    changes.clear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetched).toEqual(['home']);
    stop();
  });

  it('only marks stale what a frozen screen behind another shows', async () => {
    const { queryClient, fetched, watch, changes, visibility } = setup();
    const stop = watch(['library', 'items']);
    visibility.set(queryClient.getQueryCache().find({ queryKey: ['library', 'items'] })!.queryHash, 'hidden');
    changes.changed([['library']]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetched).toEqual([]);
    expect(queryClient.getQueryState(['library', 'items'])?.isInvalidated).toBe(true);
    stop();
  });

  it('refreshes warm hidden root tabs calmly in the background, throttled across scan bursts', async () => {
    const { queryClient, fetched, watch, changes, visibility } = setup();
    const stop = watch(['home']);
    const hash = queryClient.getQueryCache().find({ queryKey: ['home'] })!.queryHash;
    visibility.set(hash, 'warm');

    changes.changed([['home']]);
    await vi.advanceTimersByTimeAsync(warmRefetchDelayMs - 100);
    expect(fetched).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(fetched).toEqual(['home']);

    // Burst of scan invalidations: at most once per warmRefetchMs.
    for (let index = 0; index < 6; index++) {
      changes.changed([['home']]);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(fetched).toEqual(['home']);
    await vi.advanceTimersByTimeAsync(warmRefetchMs);
    expect(fetched).toEqual(['home', 'home']);
    stop();
  });

  it('skips warm background refetch for searches and deeply paged infinite lists, and slows genre covers', async () => {
    const { queryClient, fetched, watch, changes, visibility } = setup();
    const stopSearch = watch(['search', 'combined', 'jazz']);
    const stopDeep = watch(['library', 'tracks', 'list', 'recent'], {
      data: { pages: [{ items: [1] }, { items: [2] }, { items: [3] }], pageParams: [0, 1, 2] },
    });
    const stopCover = watch(['library', 'albums', 'genre', 'Rock', 'cover']);
    for (const key of [['search', 'combined', 'jazz'], ['library', 'tracks', 'list', 'recent'], ['library', 'albums', 'genre', 'Rock', 'cover']]) {
      visibility.set(queryClient.getQueryCache().find({ queryKey: key })!.queryHash, 'warm');
    }

    changes.changed([['search'], ['library']]);
    await vi.advanceTimersByTimeAsync(warmRefetchDelayMs);
    // Genre cover waits longer than normal warm queries.
    expect(fetched).toEqual([]);
    await vi.advanceTimersByTimeAsync(warmGenreCoverDelayMs - warmRefetchDelayMs);
    expect(fetched).toEqual(['library/albums/genre/Rock/cover']);
    stopSearch();
    stopDeep();
    stopCover();
  });

  it('cancels pending warm timers on promote so returning to front does not double-fetch', async () => {
    const { queryClient, fetched, watch, changes, visibility } = setup();
    const stop = watch(['home']);
    const hash = queryClient.getQueryCache().find({ queryKey: ['home'] })!.queryHash;
    visibility.set(hash, 'warm');

    changes.changed([['home']]);
    await vi.advanceTimersByTimeAsync(warmRefetchDelayMs / 2);
    changes.promote(new Set([hash]));
    await vi.advanceTimersByTimeAsync(warmRefetchDelayMs * 2);
    expect(fetched).toEqual([]);
    stop();
  });

  it('changedWarm refreshes warm root queries without refetching front queries on own echoes', async () => {
    const { queryClient, fetched, watch, changes, visibility } = setup();
    const stopHome = watch(['home']);
    const stopAlbum = watch(['album', 'a']);
    visibility.set(queryClient.getQueryCache().find({ queryKey: ['home'] })!.queryHash, 'warm');
    visibility.set(queryClient.getQueryCache().find({ queryKey: ['album', 'a'] })!.queryHash, 'front');

    changes.changedWarm([['home'], ['album', 'a']]);
    await vi.advanceTimersByTimeAsync(warmRefetchDelayMs);
    expect(fetched).toEqual(['home']);
    expect(queryClient.getQueryState(['album', 'a'])?.isInvalidated).toBe(true);
    stopHome();
    stopAlbum();
  });
});
