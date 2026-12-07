import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createScreenShown, forgetScreen, isHeld, isShownQuery, onScreenFront, ownQuery, queryVisibility, setScreenShown, showScreen, whileShown,
} from './screenVisibility';

afterEach(() => {
  vi.useRealTimers();
});

describe('screen visibility', () => {
  it('counts a query on screen when a screen in front or something outside the screens shows it', () => {
    const behind = ownQuery('q1', 'behind');
    showScreen(new QueryClient(), 'behind', false);
    expect(isShownQuery('q1')).toBe(false);
    expect(queryVisibility('q1')).toBe('hidden');
    expect(isHeld('q1')).toBe(true);
    const sheet = ownQuery('q1', null);
    expect(isShownQuery('q1')).toBe(true);
    expect(queryVisibility('q1')).toBe('front');
    sheet();
    showScreen(new QueryClient(), 'behind', 'warm');
    expect(isShownQuery('q1')).toBe(false);
    expect(queryVisibility('q1')).toBe('warm');
    showScreen(new QueryClient(), 'behind', true);
    expect(isShownQuery('q1')).toBe(true);
    expect(queryVisibility('q1')).toBe('front');
    behind();
    forgetScreen('behind');
    expect(isHeld('q1')).toBe(false);
    // Asked by no screen at all: a provider's own query.
    expect(isShownQuery('q2')).toBe(true);
    expect(queryVisibility('q2')).toBe('front');
  });

  it('refetches, as a screen comes back, only what was invalidated while it was behind, and notifies front listeners', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const fetched: string[] = [];
    const promoted: string[][] = [];
    const stopFront = onScreenFront(hashes => promoted.push([...hashes]));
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
    expect(promoted).toHaveLength(1);
    expect(promoted[0]).toHaveLength(2);
    stopFront();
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

  it('coalesces store notifications while a root tab is warm, and flushes immediately on focus without duplicating', () => {
    vi.useFakeTimers();
    const listeners = new Set<() => void>();
    const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
    const notify = () => { for (const listener of [...listeners]) listener(); };
    const screen = createScreenShown(true, 'front');
    const calls: string[] = [];
    const release = whileShown(subscribe, screen, { delayMs: 300 })(() => calls.push('check'));

    // Hidden warm tab stays subscribed and coalesces bursts into one background update.
    setScreenShown(screen, false, 'warm');
    expect(listeners.size).toBe(1);
    notify();
    notify();
    notify();
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(calls).toEqual(['check']);

    // Returning to front when already clean does not trigger a redundant render.
    setScreenShown(screen, true, 'front');
    expect(calls).toEqual(['check']);

    // Returning to front while a warm coalesce is still pending flushes immediately and cancels the timer.
    setScreenShown(screen, false, 'warm');
    notify();
    vi.advanceTimersByTime(100);
    expect(calls).toEqual(['check']);
    setScreenShown(screen, true, 'front');
    expect(calls).toEqual(['check', 'check']);
    vi.advanceTimersByTime(500);
    expect(calls).toEqual(['check', 'check']);

    // Freezing drops the subscription and cancels any pending warm timer.
    setScreenShown(screen, false, 'warm');
    notify();
    setScreenShown(screen, false, 'frozen');
    expect(listeners.size).toBe(0);
    vi.advanceTimersByTime(500);
    expect(calls).toEqual(['check', 'check']);

    release();
    expect(screen.followers.size).toBe(0);
  });
});
