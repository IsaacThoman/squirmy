import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { createScreenShown, forgetScreen, isHeld, isShownQuery, ownQuery, setScreenShown, showScreen, whileShown } from './screenVisibility';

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

  it('holds a store subscription only while its screen is shown, and looks at the store once as it comes back', () => {
    const listeners = new Set<() => void>();
    const store = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
    const screen = createScreenShown(true);
    const calls: string[] = [];
    const release = whileShown(store.subscribe, screen)(() => calls.push('check'));
    expect(listeners.size).toBe(1);
    // Behind another screen (frozen): the store's changes reach nothing.
    setScreenShown(screen, false);
    expect(listeners.size).toBe(0);
    for (const listener of [...listeners]) listener();
    expect(calls).toEqual([]);
    // Back in front: subscribed again, and one look at what changed meanwhile.
    setScreenShown(screen, true);
    expect(listeners.size).toBe(1);
    expect(calls).toEqual(['check']);
    setScreenShown(screen, true);
    expect(calls).toEqual(['check']);
    release();
    expect(listeners.size).toBe(0);
    expect(screen.followers.size).toBe(0);
  });

  it('subscribes a component mounted behind another screen only once that screen is shown', () => {
    const listeners = new Set<() => void>();
    const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
    const screen = createScreenShown(false);
    const release = whileShown(subscribe, screen)(() => undefined);
    expect(listeners.size).toBe(0);
    setScreenShown(screen, true);
    expect(listeners.size).toBe(1);
    release();
    expect(listeners.size).toBe(0);
  });
});
