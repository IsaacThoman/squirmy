// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement, useEffect, useImperativeHandle, type ComponentType, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type BackListener = () => boolean;

const mocks = vi.hoisted(() => ({
  segments: ['(tabs)', '(home)'] as string[],
  isFocused: true,
  loading: true,
  focusFirst: vi.fn(),
  navigate: vi.fn(),
  back: vi.fn(),
  remotes: [] as ((event: { eventType: string }) => void)[],
  fireRemote(eventType: string) {
    for (const handler of mocks.remotes) handler({ eventType });
  },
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
    ActivityIndicator: host('span'),
    FlatList: ({ data, ListHeaderComponent, renderItem, onFocusCapture }: {
      data: unknown[]; ListHeaderComponent: ReactNode; onFocusCapture?: () => void;
      renderItem: (info: { item: unknown; index: number }) => ReactNode;
    }) => createElement('section', { onFocusCapture }, ListHeaderComponent,
      data.map((item, index) => createElement('div', { key: index }, renderItem({ item, index })))),
    Pressable: host('button'),
    StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} },
    Text: host('span'),
    TVEventControl: {
      enableTVMenuKey: mocks.enableTVMenuKey,
      disableTVMenuKey: mocks.disableTVMenuKey,
    },
    useWindowDimensions: () => ({ width: 1920, height: 1080 }),
    useTVEventHandler: (handler: (event: { eventType: string }) => void) => {
      useEffect(() => {
        mocks.remotes.push(handler);
        return () => {
          const i = mocks.remotes.indexOf(handler);
          if (i >= 0) mocks.remotes.splice(i, 1);
        };
      }, [handler]);
    },
    TVFocusGuideView: ({ children, trapFocusLeft }: { children?: ReactNode; trapFocusLeft?: boolean }) =>
      createElement('div', { 'data-guide': true, 'data-trap-left': trapFocusLeft }, children),
    View: ({ ref, children, onFocusCapture, onBlurCapture }: {
      ref?: Ref<{ requestTVFocus: () => void }>; children?: ReactNode; onFocusCapture?: () => void; onBlurCapture?: () => void;
    }) => {
      useImperativeHandle(ref, () => ({ requestTVFocus: mocks.focusFirst }), []);
      return createElement('div', { onFocusCapture, onBlurCapture }, children);
    },
  };
});

vi.mock('expo-blur', () => ({ BlurView: ({ children }: { children?: ReactNode }) => createElement('div', null, children) }));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false, GlassView: ({ children }: { children?: ReactNode }) => createElement('div', null, children) }));
vi.mock('expo', () => ({
  requireNativeView: () => ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({ tabViewStyle: vi.fn() }));
vi.mock('@expo/ui/swift-ui', () => {
  const host = ({ children }: { children: ReactNode }) => children;
  const Tab = ({ label, children }: { label: string; children: ReactNode }) => createElement('section', { 'aria-label': label }, children);
  return { Host: host, RNHostView: host, TabView: Object.assign(host, { Tab }) };
});
vi.mock('expo-router', () => ({
  TabRouter: vi.fn(),
  createStandardRouterNavigator: (Content: ComponentType<Record<string, unknown>>) => () => createElement(Content, {
    state: { routes: [{ key: 'home-key', name: '(home)' }], index: 0 },
    descriptors: { 'home-key': { render: () => 'Home content' } },
    actions: { navigate: mocks.navigate },
  }),
  useSegments: () => mocks.segments,
  useIsFocused: () => mocks.isFocused,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const active = mocks.isFocused;
    useEffect(() => active ? effect() : undefined, [active, effect]);
  },
  useRouter: () => ({ navigate: mocks.navigate, back: mocks.back }),
}));
vi.mock('../account/AccountProvider', () => ({
  useWantlistEnabled: () => false,
  useAccount: () => ({ state: { status: 'signedIn', user: { displayName: 'Alex', username: 'alex' } } }),
}));
vi.mock('../data/queries', () => ({
  useHome: () => ({
    isLoading: mocks.loading,
    data: mocks.loading ? undefined : { sections: ['Hero', 'Lower'].map(title => ({ kind: 'albums', id: title, title, albums: [{ title }, { title: `${title} 2` }] })) },
  }),
}));
vi.mock('../data/errors', () => ({}));
vi.mock('../data/realtime', () => ({}));
vi.mock('../downloads/DownloadsProvider', () => ({}));
vi.mock('../library/links', () => ({}));
vi.mock('../library/shared', () => ({ useCollectionDim: () => (item: unknown) => item, albumCollection: (album: unknown) => album }));
vi.mock('../playback', () => ({}));
vi.mock('./ArtworkBackdrop', () => ({}));
vi.mock('./Button', () => ({}));
vi.mock('./OfflineMark', () => ({ OfflineMark: () => null }));
vi.mock('./menus', () => ({ useCollectionMenu: () => null }));
vi.mock('./routes', () => ({ useNavigate: () => ({}) }));
vi.mock('./pages/SeeAllTile', () => ({}));
vi.mock('./SongTile', () => ({}));
vi.mock('./CollectionLockup', () => ({
  CollectionLockup: ({ item, hasTVPreferredFocus }: { item: { title: string }; hasTVPreferredFocus: boolean }) =>
    createElement('button', { 'data-preferred': hasTVPreferredFocus }, item.title),
}));
vi.mock('../BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('./Focusable', () => ({
  focusClock: { last: 0, previous: 0 },
  focusMemory: { last: null, restoring: null },
  Focusable: ({ ref, children, onFocus, onBlur, onPress, accessibilityLabel, onFocusChange }: {
    ref?: Ref<HTMLButtonElement>;
    onFocusChange?: (focused: boolean) => void;
    children?: ReactNode | ((state: { focused: boolean; pressed: boolean }) => ReactNode);
    onFocus?: () => void;
    onBlur?: () => void;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => createElement('button', {
    ref,
    'aria-label': accessibilityLabel,
    onFocus: () => {
      focusClock.previous = focusClock.last;
      focusClock.last = Date.now();
      onFocusChange?.(true);
      onFocus?.();
    },
    onBlur: () => {
      onFocusChange?.(false);
      onBlur?.();
    },
    onClick: onPress,
  }, typeof children === 'function' ? children({ focused: false, pressed: false }) : children),
}));

import { NativeTabs } from './NativeSidebar';
import { focusClock, focusMemory } from './Focusable';
import { focusAfterScroll, useTabScroll } from './screens/useTabScroll';
import { HomeScreen } from './screens/Home';
import { SidebarPanel, SidebarPill, SidebarProvider, TabRoot, useSidebarChrome } from './Sidebar';
import { resetTVMenuKeyForTest } from './tvMenuKey';
import { useMenuKey } from './player/useMenuKey';

describe('Sidebar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetTVMenuKeyForTest();
    focusClock.last = focusClock.previous = 0;
    focusMemory.last = null;
    focusMemory.restoring = null;
    mocks.segments = ['(tabs)', '(home)'];
    mocks.isFocused = true;
    mocks.loading = true;
    mocks.focusFirst.mockClear();
    mocks.remotes = [];
    mocks.backListeners = [];
    mocks.enableTVMenuKey.mockClear();
    mocks.disableTVMenuKey.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each(['right', 'swipeRight'])('ignores initial and stale focus, then opens from content and restores it on %s', event => {
    const requestTVFocus = vi.fn();
    focusMemory.last = { requestTVFocus };
    const tab = () => <SidebarProvider><TabRoot>{null}</TabRoot></SidebarProvider>;
    const view = render(tab());
    const pill = view.getByRole('button', { name: 'Home, open the sidebar' });
    expect(view.container.querySelectorAll('[data-guide]')).toHaveLength(2);
    act(() => { pill.focus(); });
    expect(view.container.querySelectorAll('[data-guide]')).toHaveLength(0);
    act(() => { pill.blur(); });
    expect(view.container.querySelectorAll('[data-guide]')).toHaveLength(2);

    mocks.isFocused = false;
    view.rerender(tab());
    vi.advanceTimersByTime(100);
    focusClock.last = Date.now();
    vi.advanceTimersByTime(100);
    mocks.isFocused = true;
    view.rerender(tab());
    act(() => { pill.focus(); });
    expect(view.queryByRole('button', { name: 'Home' })).toBeNull();

    act(() => { pill.blur(); });
    vi.advanceTimersByTime(100);
    focusClock.last = Date.now();
    act(() => { mocks.fireRemote('up'); pill.focus(); });
    expect(view.getByRole('button', { name: 'Home' })).toBeTruthy();
    act(() => { mocks.fireRemote(event); });
    act(() => { vi.advanceTimersByTime(40); });
    expect(requestTVFocus).toHaveBeenCalledOnce();
    expect(view.queryByRole('button', { name: 'Home' })).toBeNull();
  });

  it('restores the original row even when focus passes through another cover as the panel closes', () => {
    const requestTVFocus = vi.fn();
    focusMemory.last = { requestTVFocus };
    const view = render(<SidebarProvider><TabRoot>{null}</TabRoot></SidebarProvider>);
    act(() => { view.getByRole('button', { name: 'Home, open the sidebar' }).click(); });
    act(() => { mocks.fireRemote('swipeRight'); });
    const fallback = vi.fn();
    focusMemory.last = { requestTVFocus: fallback };
    act(() => { vi.advanceTimersByTime(40); });
    expect(requestTVFocus).toHaveBeenCalledOnce();
    expect(fallback).not.toHaveBeenCalled();
  });

  it('leaves focus to the system if the remembered row disappears while the panel closes', () => {
    const requestTVFocus = vi.fn();
    focusMemory.last = { requestTVFocus };
    const view = render(<SidebarProvider><TabRoot>{null}</TabRoot></SidebarProvider>);
    act(() => { view.getByRole('button', { name: 'Home, open the sidebar' }).click(); });
    expect(view.getByRole('button', { name: 'Home' })).toBeTruthy();
    act(() => { mocks.backListeners.at(-1)?.(); });
    focusMemory.last = null;
    act(() => { vi.advanceTimersByTime(40); });
    expect(requestTVFocus).not.toHaveBeenCalled();
  });

  it('keeps the hero preferred through a cold launch and recovers focus from the pill once', () => {
    const home = () => createElement(SidebarProvider, null, createElement(HomeScreen));
    const view = render(home());
    expect(view.queryByRole('button')).toBeNull();
    mocks.loading = false;
    view.rerender(home());
    act(() => { view.getByRole('button', { name: 'Home, open the sidebar' }).focus(); });
    const hero = view.getByRole('button', { name: 'Hero' });
    expect(hero.dataset.preferred).toBe('true');
    act(() => { vi.advanceTimersByTime(40); });
    expect(mocks.focusFirst).toHaveBeenCalledOnce();
    act(() => { hero.focus(); });
    expect(hero.dataset.preferred).toBe('false');
    view.rerender(home());
    act(() => { vi.advanceTimersByTime(40); });
    expect(mocks.focusFirst).toHaveBeenCalledOnce();
  });

  it('does not spontaneously open from the edge trigger without a Left remote press', () => {
    mocks.loading = false;
    const view = render(createElement(SidebarProvider, null, createElement(HomeScreen)));
    const edge = view.getByRole('button', { name: '' });
    const requestTVFocus = vi.fn();
    vi.advanceTimersByTime(100);
    focusClock.last = Date.now();
    focusMemory.last = { requestTVFocus };
    act(() => { edge.focus(); });
    expect(view.queryByRole('button', { name: 'Home' })).toBeNull();
    act(() => { vi.advanceTimersByTime(40); });
    expect(requestTVFocus).toHaveBeenCalledOnce();
  });

  it.each(['Hero', 'Lower'])('opens from the fixed edge outside the list and restores the %s shelf', title => {
    mocks.loading = false;
    const view = render(createElement(SidebarProvider, null, createElement(HomeScreen)));
    const edge = view.getByRole('button', { name: '' });
    expect(edge.closest('section')).toBeNull();
    const requestTVFocus = vi.fn();
    vi.advanceTimersByTime(1);
    const first = view.getByRole('button', { name: title });
    const shelf = first.closest('[data-trap-left]');
    act(() => { view.getByRole('button', { name: `${title} 2` }).focus(); });
    expect(shelf?.getAttribute('data-trap-left')).toBe('true');
    act(() => { first.focus(); });
    expect(shelf?.getAttribute('data-trap-left')).toBe('false');
    focusClock.last = Date.now();
    focusMemory.last = { requestTVFocus };
    act(() => { mocks.fireRemote('left'); edge.focus(); });
    expect(view.getByRole('button', { name: 'Home' })).toBeTruthy();
    act(() => { mocks.fireRemote('right'); });
    act(() => { vi.advanceTimersByTime(40); });
    expect(requestTVFocus).toHaveBeenCalledOnce();
    expect(mocks.focusFirst).not.toHaveBeenCalled();
  });

  it.each([['settings', 'Settings'], ['now-playing', 'Now Playing']])('opens %s on swipe focus before any key event', (route, label) => {
    mocks.segments = ['(tabs)', route];
    const view = render(<SidebarProvider><TabRoot>{null}</TabRoot></SidebarProvider>);
    vi.advanceTimersByTime(1);
    focusClock.last = Date.now();
    focusMemory.last = { requestTVFocus: vi.fn() };
    act(() => { view.getByRole('button', { name: label + ', open the sidebar' }).focus(); });
    expect(view.getByRole('button', { name: label })).toBeTruthy();
  });

  it('keeps the keyboard focus timestamp when Search unfolds', () => {
    mocks.segments = ['(tabs)', '(search)'];
    const tab = (hidden: boolean) => createElement(SidebarProvider, null, createElement(SidebarPill, { hidden }), createElement(SidebarPanel));
    const view = render(tab(true));
    vi.advanceTimersByTime(100);
    focusClock.last = Date.now();
    focusMemory.last = { requestTVFocus: vi.fn() };
    view.rerender(tab(false));
    act(() => { view.getByRole('button', { name: 'Search, open the sidebar' }).focus(); });
    expect(view.getByRole('button', { name: 'Search' })).toBeTruthy();
  });

  it('resets scroll and focus together on Menu, without registering a pushed list', () => {
    const scrollToOffset = vi.fn();
    const list = { current: { scrollToOffset } };
    const first = { current: { requestTVFocus: vi.fn() } };
    const focus = () => focusAfterScroll(first);
    const pushed = vi.fn();
    function Probe() {
      const report = useTabScroll(list, true, focus);
      useTabScroll(list, false, pushed);
      return createElement('button', { onClick: () => report({ nativeEvent: { contentOffset: { y: 500 } } } as never) });
    }
    const view = render(createElement(SidebarProvider, null, createElement(Probe)));
    act(() => { view.getByRole('button').click(); });
    act(() => { mocks.backListeners.at(-1)?.(); });
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
    expect(first.current.requestTVFocus).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(40); });
    expect(first.current.requestTVFocus).toHaveBeenCalledOnce();
    expect(focusMemory.last).toBe(first.current);
    expect(pushed).not.toHaveBeenCalled();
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

  it('shows all five native tabs when the router has only mounted Home', () => {
    const screen = render(<SidebarProvider native><NativeTabs /></SidebarProvider>);
    expect(screen.getAllByRole('region').map(tab => tab.getAttribute('aria-label')))
      .toEqual(['Search', 'Home', 'Library', 'Now Playing', 'Settings']);
    expect(screen.getByRole('region', { name: 'Home' }).textContent).toBe('Home content');
    expect(screen.getByRole('region', { name: 'Library' }).textContent).toBe('');
  });

  it('pops a pushed page before the system takes Back and leaves modals to their own handlers', () => {
    const state: { chrome: ReturnType<typeof useSidebarChrome> } = { chrome: null };
    function Page() {
      state.chrome = useSidebarChrome();
      return null;
    }
    mocks.segments = ['(tabs)', '(home)', 'album', '[id]'];
    const tree = () => <SidebarProvider native><Page /></SidebarProvider>;
    const screen = render(tree());
    act(() => { state.chrome?.onExit?.(); });
    expect(mocks.back).toHaveBeenCalledOnce();

    mocks.segments = ['devices'];
    screen.rerender(tree());
    expect(state.chrome?.onExit).toBeUndefined();
  });

  it('leaves Menu and the tab UI to SwiftUI except for a screen action or a scroll to top', () => {
    const menu = vi.fn();
    const scroll = vi.fn();
    const state: { chrome: ReturnType<typeof useSidebarChrome> } = { chrome: null };
    function Page({ controls }: { controls: boolean }) {
      state.chrome = useSidebarChrome();
      useMenuKey(controls, menu);
      return <TabRoot>{null}</TabRoot>;
    }
    const tree = (controls: boolean) => <SidebarProvider native><Page controls={controls} /></SidebarProvider>;
    const screen = render(tree(false));
    expect(screen.queryByRole('button')).toBeNull();
    expect(state.chrome?.onExit).toBeUndefined();
    act(() => {
      state.chrome?.setScrollToTop(scroll);
      state.chrome?.setScrolled(true);
    });
    screen.rerender(tree(true));
    act(() => { state.chrome?.onExit?.(); });
    expect(menu).toHaveBeenCalledOnce();
    expect(scroll).not.toHaveBeenCalled();
    screen.rerender(tree(false));
    act(() => { state.chrome?.onExit?.(); });
    expect(scroll).toHaveBeenCalledOnce();
    act(() => { state.chrome?.setOpen(true); });
    expect(state.chrome?.onExit).toBeUndefined();
    expect(screen.queryByRole('button')).toBeNull();
    expect(mocks.enableTVMenuKey).not.toHaveBeenCalled();
    expect(mocks.backListeners).toHaveLength(0);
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
