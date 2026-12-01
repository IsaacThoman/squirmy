import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { forgetScreen, isHeld, isShownQuery, ownQuery, showScreen } from './screenVisibility';

describe('screen visibility', () => {
  it('counts a query on screen when a screen in front or something outside the screens shows it', () => {
    const behind = ownQuery('q1', 'behind');
    showScreen(new QueryClient(), 'behind', false);
    expect(isShownQuery('q1')).toBe(false);
    expect(isHeld('q1')).toBe(true);
    const sheet = ownQuery('q1', null);
    expect(isShownQuery('q1')).toBe(true);
    sheet();
    showScreen(new QueryClient(), 'behind', true);
    expect(isShownQuery('q1')).toBe(true);
    behind();
    forgetScreen('behind');
    expect(isHeld('q1')).toBe(false);
    // Asked by no screen at all: a provider's own query.
    expect(isShownQuery('q2')).toBe(true);
  });

  it('refetches, as a screen comes back, only what was invalidated while it was behind', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const fetched: string[] = [];
    const observe = (id: string) => {
      queryClient.setQueryData(['album', id], { id });
      const observer = new QueryObserver(queryClient, { queryKey: ['album', id], queryFn: () => { fetched.push(id); return { id }; } });
      const stop = observer.subscribe(() => undefined);
      const release = ownQuery(queryClient.getQueryCache().find({ queryKey: ['album', id] })!.queryHash, 'page');
      return () => { release(); stop(); };
    };
    const stops = [observe('a'), observe('b')];
    showScreen(queryClient, 'page', false);
    await queryClient.invalidateQueries({ queryKey: ['album', 'a'], refetchType: 'none' });
    showScreen(queryClient, 'page', true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(fetched).toEqual(['a']);
    stops.forEach(stop => stop());
    forgetScreen('page');
  });
});
