// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { createElement, createRef, useImperativeHandle, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  position: 10_000,
  duration: 180_000,
  entryId: 'entry-1' as string | null,
  listeners: new Set<() => void>(),
  seek: vi.fn(),
  playPause: vi.fn(),
  requestTVFocus: vi.fn(),
  tvHandler: null as ((event: { eventType: string; eventKeyAction?: number }) => void) | null,
  menuOpen: false,
  menuListener: null as ((event: { open: boolean }) => void) | null,
  lastPreferred: undefined as boolean | undefined,
}));

function notifyStore() {
  for (const listener of mocks.listeners) listener();
}

vi.mock('react-native', () => {
  const host = (tag: string) => ({ children }: { children?: ReactNode }) => createElement(tag, null, children);
  class AnimatedValue {
    constructor(public value: number) {}
  }
  return {
    Animated: {
      Value: AnimatedValue,
      View: host('div'),
      timing: () => ({}),
      parallel: () => ({ start: () => undefined }),
      spring: () => ({ start: () => undefined }),
    },
    Pressable: ({ ref, children, hasTVPreferredFocus, onFocus, onBlur, onPress }: {
      ref?: Ref<ScrubberRef>;
      children?: ReactNode;
      hasTVPreferredFocus?: boolean;
      onFocus?: () => void;
      onBlur?: () => void;
      onPress?: () => void;
    }) => {
      useImperativeHandle(ref, () => ({ requestTVFocus: mocks.requestTVFocus }), []);
      mocks.lastPreferred = hasTVPreferredFocus;
      return createElement('button', { 'aria-label': 'Playback position', onFocus, onBlur, onClick: onPress }, children);
    },
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: host('span'),
    TVFocusGuideView: host('div'),
    View: host('div'),
    useTVEventHandler: (handler: (event: { eventType: string; eventKeyAction?: number }) => void) => {
      mocks.tvHandler = handler;
    },
  };
});

vi.mock('../../playback', () => ({
  usePositionEvery: () => useSyncExternalStore(
    listener => { mocks.listeners.add(listener); return () => { mocks.listeners.delete(listener); }; },
    () => mocks.position,
  ),
  useCurrentDurationMs: () => mocks.duration,
  useCurrentEntryId: () => useSyncExternalStore(
    listener => { mocks.listeners.add(listener); return () => { mocks.listeners.delete(listener); }; },
    () => mocks.entryId,
  ),
  usePlaybackActions: () => ({ seek: mocks.seek, playPause: mocks.playPause }),
}));

vi.mock('../../../modules/tv-menu/player', () => ({ PlayerTimeline: () => null }));

vi.mock('../../../modules/tv-menu', () => ({
  tvMenuModule: () => ({
    isMenuOpen: () => mocks.menuOpen,
    addListener: (_event: string, listener: typeof mocks.menuListener) => {
      mocks.menuListener = listener;
      return { remove: () => { mocks.menuListener = null; } };
    },
  }),
}));

import { focusClock, focusMemory } from '../Focusable';
import { idleAfterMs } from './model';
import { useChrome } from './useChrome';
import { Scrubber, type ScrubberRef } from './Scrubber';

describe('TV Scrubber', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.position = 10_000;
    mocks.duration = 180_000;
    mocks.entryId = 'entry-1';
    mocks.seek.mockClear();
    mocks.playPause.mockClear();
    mocks.requestTVFocus.mockClear();
    mocks.tvHandler = null;
    mocks.menuOpen = false;
    mocks.lastPreferred = undefined;
  });

  afterEach(() => {
    cleanup();
    focusMemory.last = null;
    focusClock.last = focusClock.previous = 0;
    vi.useRealTimers();
  });

  it('counts the scrubber as page focus for the sidebar and forgets it when playback ends', () => {
    const screen = render(<Scrubber awake={() => true} live />);
    focusClock.last = Date.now() - 100;
    fireEvent.focus(screen.getByRole('button'));
    expect(focusMemory.last?.requestTVFocus).toBe(mocks.requestTVFocus);
    expect(focusClock.previous).toBe(Date.now() - 100);
    expect(focusClock.last).toBe(Date.now());
    screen.unmount();
    expect(focusMemory.last).toBeNull();
  });

  it('keeps controls up while a native menu is open and counts from dismissal', () => {
    mocks.menuOpen = true;
    const { result, unmount } = renderHook(() => useChrome(true, true));
    act(() => { vi.advanceTimersByTime(idleAfterMs * 2); });
    expect(result.current.chrome).toBe('shown');
    act(() => { mocks.menuListener?.({ open: false }); });
    act(() => { vi.advanceTimersByTime(idleAfterMs - 1); });
    expect(result.current.chrome).toBe('shown');
    act(() => { mocks.menuListener?.({ open: true }); });
    act(() => { vi.advanceTimersByTime(idleAfterMs * 2); });
    expect(result.current.chrome).toBe('shown');
    act(() => { mocks.menuListener?.({ open: false }); });
    act(() => { vi.advanceTimersByTime(idleAfterMs); });
    expect(result.current.chrome).toBe('idle');
    unmount();
    expect(mocks.menuListener).toBeNull();
  });

  it('takes the first scrub and Select after Menu, but consumes a wake press from idle', () => {
    const { result } = renderHook(() => useChrome(true, true));
    const chromeEvent = mocks.tvHandler;
    const ref = createRef<ScrubberRef>();
    const screen = render(createElement(Scrubber, { ref, awake: result.current.scrubberAwake, live: true }));
    const bar = screen.getByRole('button');
    act(() => { result.current.hide(); });
    ref.current?.requestTVFocus();
    expect(mocks.requestTVFocus).toHaveBeenCalledOnce();
    fireEvent.focus(bar);
    act(() => { chromeEvent?.({ eventType: 'focus' }); });
    expect(result.current.chrome).toBe('menu');
    expect(result.current.awake()).toBe(false);
    fireEvent.click(bar);
    expect(mocks.playPause).toHaveBeenCalledOnce();

    act(() => {
      chromeEvent?.({ eventType: 'right' });
      mocks.tvHandler?.({ eventType: 'right', eventKeyAction: 1 });
    });
    act(() => { vi.advanceTimersByTime(idleAfterMs); });
    expect(mocks.seek).toHaveBeenCalledWith(20_000);
    expect(result.current.chrome).toBe('idle');
    act(() => { chromeEvent?.({ eventType: 'select' }); });
    fireEvent.click(bar);
    expect(mocks.playPause).toHaveBeenCalledOnce();
    act(() => { vi.advanceTimersByTime(400); });
    fireEvent.click(bar);
    expect(mocks.playPause).toHaveBeenCalledTimes(2);
  });

  it('releases hasTVPreferredFocus after initial focus and clears pending seek when entry changes', () => {
    const awake = () => true;
    const screen = render(createElement(Scrubber, { awake, live: true, hasTVPreferredFocus: true }));
    expect(mocks.lastPreferred).toBe(true);

    const scrubber = screen.getByRole('button', { name: 'Playback position' });
    act(() => { scrubber.focus(); });
    expect(mocks.lastPreferred).toBe(false);

    // Two rapid right clicks before React commits should accumulate (+20s -> 30_000ms).
    act(() => {
      mocks.tvHandler?.({ eventType: 'right', eventKeyAction: 1 });
      mocks.tvHandler?.({ eventType: 'right', eventKeyAction: 1 });
    });

    // Moving to a new queue entry before the settle timer fires cancels the pending seek.
    act(() => {
      mocks.entryId = 'entry-2';
      mocks.position = 0;
      notifyStore();
    });
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(mocks.seek).not.toHaveBeenCalled();

    // Now scrub on entry-2 and let it settle: commits accumulated 20_000ms.
    act(() => {
      mocks.tvHandler?.({ eventType: 'right', eventKeyAction: 1 });
      mocks.tvHandler?.({ eventType: 'right', eventKeyAction: 1 });
    });
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(mocks.seek).toHaveBeenCalledWith(20_000);
  });
});
