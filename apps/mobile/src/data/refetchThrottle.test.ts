import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeRefetch } from './refetchThrottle';

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers();
  const hidden = new Set<string>();
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const fetched: string[] = [];
  const watch = (key: string[], { delayMs = 0 } = {}) => {
    queryClient.setQueryData(key, 0);
    return new QueryObserver(queryClient, {
      queryKey: key,
      queryFn: async () => {
        fetched.push(key.join('/'));
        if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
        return fetched.length;
      },
    }).subscribe(() => undefined);
  };
  const changes = new ChangeRefetch(queryClient, hash => !hidden.has(hash), 3000);
  return { queryClient, fetched, watch, changes, hidden };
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

  it('only marks stale what a screen behind another shows', async () => {
    const { queryClient, fetched, watch, changes, hidden } = setup();
    const stop = watch(['library', 'items']);
    hidden.add(queryClient.getQueryCache().find({ queryKey: ['library', 'items'] })!.queryHash);
    changes.changed([['library']]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetched).toEqual([]);
    expect(queryClient.getQueryState(['library', 'items'])?.isInvalidated).toBe(true);
    stop();
  });
});
