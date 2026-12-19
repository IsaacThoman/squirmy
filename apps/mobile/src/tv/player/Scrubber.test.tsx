// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement, useSyncExternalStore, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  position: 10_000,
  duration: 180_000,
  entryId: 'entry-1' as string | null,
  listeners: new Set<() => void>(),
  seek: vi.fn(),
  playPause: vi.fn(),
  tvHandler: null as ((event: { eventType: string; eventKeyAction?: number }) => void) | null,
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
      spring: () => ({ start: () => undefined }),
    },
    Pressable: ({ children, hasTVPreferredFocus, onFocus, onBlur, onPress }: {
      children?: ReactNode;
      hasTVPreferredFocus?: boolean;
      onFocus?: () => void;
      onBlur?: () => void;
      onPress?: () => void;
    }) => {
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

import { Scrubber } from './Scrubber';

describe('TV Scrubber', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.position = 10_000;
    mocks.duration = 180_000;
    mocks.entryId = 'entry-1';
    mocks.seek.mockClear();
    mocks.playPause.mockClear();
    mocks.tvHandler = null;
    mocks.lastPreferred = undefined;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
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
