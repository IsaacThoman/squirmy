// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  tvHandler: null as ((event: { eventType: string }) => void) | null,
  menuListener: null as ((event: { open: boolean }) => void) | null,
  menuOpen: false,
}));

vi.mock('react-native', () => ({
  useTVEventHandler: (handler: (event: { eventType: string }) => void) => {
    mocks.tvHandler = handler;
  },
}));

vi.mock('expo-router', () => ({
  useRouter: () => ({ navigate: mocks.navigate }),
  useSegments: () => ['(tabs)', '(home)'],
}));

vi.mock('../playback', () => ({
  useIsPlaying: () => true,
}));

vi.mock('./Sidebar', () => ({
  useSidebarChrome: () => ({ isOpen: false }),
}));

vi.mock('../data/accountStorage', () => ({
  accountItem: () => ({ read: () => null, write: () => undefined }),
}));

vi.mock('./idleReturn', async () => {
  const actual = await vi.importActual<typeof import('./idleReturn')>('./idleReturn');
  return {
    ...actual,
    useIdleReturnSetting: () => [5_000, vi.fn()] as const,
  };
});

vi.mock('../../modules/tv-menu', () => ({
  tvMenuModule: () => ({
    isMenuOpen: () => mocks.menuOpen,
    addListener: (_event: string, listener: (event: { open: boolean }) => void) => {
      mocks.menuListener = listener;
      return { remove: () => { mocks.menuListener = null; } };
    },
  }),
}));

import { IdleReturn } from './ReturnToNowPlaying';

describe('IdleReturn', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.navigate.mockClear();
    mocks.tvHandler = null;
    mocks.menuListener = null;
    mocks.menuOpen = false;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('waits while a native menu is open even if blur fires, then resumes once the menu closes', () => {
    render(createElement(IdleReturn));

    // Native context/button menu opens, followed by a blur event from the underlying focused item.
    act(() => {
      mocks.menuOpen = true;
      mocks.menuListener?.({ open: true });
      mocks.tvHandler?.({ eventType: 'blur' });
    });

    act(() => { vi.advanceTimersByTime(10_000); });
    expect(mocks.navigate).not.toHaveBeenCalled();

    // Menu closes: idle countdown restarts cleanly from the close time.
    act(() => {
      mocks.menuOpen = false;
      mocks.menuListener?.({ open: false });
    });

    act(() => { vi.advanceTimersByTime(4_900); });
    expect(mocks.navigate).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(200); });
    expect(mocks.navigate).toHaveBeenCalledWith('/(tabs)/now-playing');
  });
});
