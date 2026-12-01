import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { holdQuery, isHeld, onlyInvalidated } from './screenVisibility';

describe('a screen that comes back', () => {
  function setup() {
    // Stale at once, as a page left for longer than the app's 30 seconds would be.
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 0, retry: false } } });
    let fetches = 0;
    queryClient.setQueryData(['album', 'a'], { id: 'a' });
    const observe = () => new QueryObserver(queryClient, {
      queryKey: ['album', 'a'], queryFn: () => { fetches += 1; return { id: 'a' }; }, refetchOnMount: onlyInvalidated,
    }).subscribe(() => undefined);
    return { queryClient, observe, fetches: () => fetches };
  }

  it('does not refetch what is only old', () => {
    const { observe, fetches } = setup();
    observe()();
    expect(fetches()).toBe(0);
  });

  it('refetches what was invalidated while it was behind', async () => {
    const { queryClient, observe, fetches } = setup();
    await queryClient.invalidateQueries({ queryKey: ['album'], refetchType: 'none' });
    observe()();
    expect(fetches()).toBe(1);
  });
});

describe('holdQuery', () => {
  it('holds a list until every screen showing it lets go', () => {
    const first = holdQuery('a');
    const second = holdQuery('a');
    first();
    expect(isHeld('a')).toBe(true);
    second();
    expect(isHeld('a')).toBe(false);
  });
});
