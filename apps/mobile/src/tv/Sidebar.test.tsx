// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type BackListener = () => boolean;

const mocks = vi.hoisted(() => ({
  segments: ['(tabs)', '(home)'] as string[],
  isFocused: true,
  navigate: vi.fn(),
  enableTVMenuKey: vi.fn(),
  disableTVMenuKey: vi.fn(),
  backListeners: [] as BackListener[],
}));

vi.mock('react-native', () => {
  const host = (tag: string) => ({ children }: { children?: ReactNode }) => createElement(tag, null, children);
  return {
    BackHandler: {
      addEventListener: (_event: string, listener: BackListener) => {
        mocks.backListeners.push(listener);
        return {
          remove: () => {
            const index = mocks.backListeners.indexOf(listener);
            if (index >= 0) mocks.backListeners.splice(index, 1);
          },
        };
      },
    },
    Pressable: host('button'),
    StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} },
    Text: host('span'),
    TVEventControl: {
      enableTVMenuKey: mocks.enableTVMenuKey,
      disableTVMenuKey: mocks.disableTVMenuKey,
    },
    TVFocusGuideView: host('div'),
    View: host('div'),
  };
});

vi.mock('expo-blur', () => ({ BlurView: ({ children }: { children?: ReactNode }) => createElement('div', null, children) }));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false, GlassView: ({ children }: { children?: ReactNode }) => createElement('div', null, children) }));
vi.mock('expo-router', () => ({
  useSegments: () => mocks.segments,
  useIsFocused: () => mocks.isFocused,
  useRouter: () => ({ navigate: mocks.navigate }),
}));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn', user: { displayName: 'Alex', username: 'alex' } } }),
}));
vi.mock('../BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('./Focusable', () => ({
  focusClock: { last: 0, previous: 0 },
  focusMemory: { last: null },
  Focusable: ({ children, onFocus, onBlur, onPress, accessibilityLabel }: {
    children?: ReactNode | ((state: { focused: boolean; pressed: boolean }) => ReactNode);
    onFocus?: () => void;
    onBlur?: () => void;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => createElement('button', {
    'aria-label': accessibilityLabel,
    onFocus,
    onBlur,
    onClick: onPress,
  }, typeof children === 'function' ? children({ focused: false, pressed: false }) : children),
}));

import { SidebarPanel, SidebarProvider, useSidebarChrome } from './Sidebar';
import { resetTVMenuKeyForTest } from './tvMenuKey';
import { useMenuKey } from './player/useMenuKey';

describe('Sidebar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetTVMenuKeyForTest();
    mocks.segments = ['(tabs)', '(home)'];
    mocks.isFocused = true;
    mocks.backListeners = [];
    mocks.enableTVMenuKey.mockClear();
    mocks.disableTVMenuKey.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('does not start settling on initial mount and resets focus count when closed via Menu', () => {
    const state: { chrome: ReturnType<typeof useSidebarChrome> } = { chrome: null };
    function Probe() {
      state.chrome = useSidebarChrome();
      return createElement(SidebarPanel);
    }

    const screen = render(createElement(SidebarProvider, null, createElement(Probe)));
    expect(state.chrome?.settling).toBe(false);

    // Open the sidebar and focus an item.
    act(() => { state.chrome?.setOpen(true); });
    const homeItem = screen.getByRole('button', { name: 'Home' });
    act(() => { homeItem.focus(); });

    // Close via Menu before the item blurs; settling should engage only after a real close.
    act(() => { mocks.backListeners.at(-1)?.(); });
    expect(state.chrome?.isOpen).toBe(false);
    expect(state.chrome?.settling).toBe(true);

    // Reopen, focus an item, then move focus out (blur): inside counter must not have leaked.
    act(() => { state.chrome?.setOpen(true); });
    expect(state.chrome?.settling).toBe(false);
    const homeAgain = screen.getByRole('button', { name: 'Home' });
    act(() => { homeAgain.focus(); });
    act(() => { homeAgain.blur(); });
    act(() => { vi.advanceTimersByTime(100); });
    expect(state.chrome?.isOpen).toBe(false);
  });

  it('keeps the Menu key enabled when an external modal unmounts after tabs become active', () => {
    function Modal({ active }: { active: boolean }) {
      useMenuKey(active, () => undefined);
      return null;
    }

    // Tabs mounted at root, then modal mounts over them.
    const view = render(createElement('div', null,
      createElement(SidebarProvider, null, createElement('div')),
      createElement(Modal, { active: true }),
    ));
    mocks.enableTVMenuKey.mockClear();
    mocks.disableTVMenuKey.mockClear();

    // Route moves to modal (atRoot becomes false) while modal is mounted: key stays enabled.
    mocks.segments = ['devices'];
    view.rerender(createElement('div', null,
      createElement(SidebarProvider, null, createElement('div')),
      createElement(Modal, { active: true }),
    ));
    expect(mocks.disableTVMenuKey).not.toHaveBeenCalled();

    // Route returns to tabs before modal finishes unmounting, then modal unmounts: key stays enabled.
    mocks.segments = ['(tabs)', 'now-playing'];
    view.rerender(createElement('div', null,
      createElement(SidebarProvider, null, createElement('div')),
      createElement(Modal, { active: true }),
    ));
    view.rerender(createElement('div', null,
      createElement(SidebarProvider, null, createElement('div')),
      createElement(Modal, { active: false }),
    ));
    expect(mocks.disableTVMenuKey).not.toHaveBeenCalled();
  });
});
