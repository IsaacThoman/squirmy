// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, useImperativeHandle, type ReactNode, type Ref } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  lyrics: {
    data: {
      lines: [
        {
          startMs: 1000,
          text: 'Hello world',
          translation: 'Hola mundo',
          words: [
            { startMs: 1000, text: 'Hello ' },
            { startMs: 1500, text: 'world' },
          ],
        },
        {
          startMs: 3000,
          text: 'Plain line',
          translation: 'Linea simple',
        },
      ],
    },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  },
  plain: '',
  layouts: [] as ((event: { nativeEvent: { layout: { y: number; height: number } } }) => void)[],
  scrollTo: vi.fn(),
  setScrollY: vi.fn(),
  tvHandler: null as ((event: { eventType: string }) => void) | null,
  exit: vi.fn(),
  activeLine: 0,
  wordsStartedCalls: [] as boolean[],
  seek: vi.fn(),
}));

vi.mock('react-native', () => {
  const host = (tag: string) => ({ children }: { children?: ReactNode }) => createElement(tag, null, children);
  class AnimatedValue {
    setValue = mocks.setScrollY;
    interpolate() { return 1; }
  }
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(false),
      isReduceTransparencyEnabled: () => Promise.resolve(false),
      addEventListener: () => ({ remove: () => undefined }),
    },
    ActivityIndicator: host('div'),
    Animated: {
      Value: AnimatedValue,
      ScrollView: ({ children, ref }: { children: ReactNode; ref: Ref<{ scrollTo: typeof mocks.scrollTo }> }) => {
        useImperativeHandle(ref, () => ({ scrollTo: mocks.scrollTo }), []);
        return createElement('div', null, children);
      },
      View: ({ children, onLayout }: { children: ReactNode; onLayout?: typeof mocks.layouts[number] }) => {
        if (onLayout) mocks.layouts.push(onLayout);
        return createElement('div', null, children);
      },
      event: () => () => undefined,
      createAnimatedComponent: (component: unknown) => component,
    },
    Pressable: ({ children, focusable, accessibilityLabel, onFocus, onBlur, onPress, style }: {
      children: ReactNode; focusable?: boolean; accessibilityLabel: string; onFocus: () => void; onBlur: () => void; onPress: () => void; style: unknown[];
    }) => createElement('button', {
      'aria-label': accessibilityLabel, disabled: focusable === false, onFocus, onBlur, onClick: onPress, 'data-highlight': Boolean(style[1]),
    }, children),
    useTVEventHandler: (handler: typeof mocks.tvHandler) => { mocks.tvHandler = handler; },
    ScrollView: host('div'),
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: host('span'),
    TVFocusGuideView: ({ children, autoFocus }: { children: ReactNode; autoFocus: boolean }) =>
      createElement('div', { 'data-focus-guide': autoFocus }, children),
    TVTextScrollView: host('div'),
    View: host('div'),
  };
});

vi.mock('@expo/ui/swift-ui', () => ({
  Host: ({ children, ignoreSafeArea }: { children?: ReactNode; ignoreSafeArea?: string }) =>
    createElement('div', { 'data-swift': 'host', 'data-ignore': ignoreSafeArea }, children),
  VStack: ({ children }: { children?: ReactNode }) => createElement('div', { 'data-swift': 'vstack' }, children),
  Text: ({ children }: { children?: ReactNode }) => createElement('span', {
    'data-swift': 'text',
    'data-kind': typeof children === 'string' ? 'plain' : 'runs',
  }, children),
}));

vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  Animation: { easeInOut: () => ({}), easeOut: () => ({}) },
  animation: () => ({}),
  blur: () => ({}),
  fixedSize: () => ({}),
  font: () => ({}),
  foregroundStyle: () => ({}),
  frame: () => ({}),
  opacity: () => ({}),
}));

vi.mock('../../data/queries', () => ({
  useLyrics: () => mocks.plain ? { ...mocks.lyrics, data: { plain: mocks.plain } } : mocks.lyrics,
}));

vi.mock('../../playback', () => ({
  useActiveLyricLine: () => mocks.activeLine,
  usePlaybackActions: () => ({ seek: mocks.seek }),
  useWordsStarted: (_words: unknown, enabled: boolean) => {
    mocks.wordsStartedCalls.push(enabled);
    return 1;
  },
}));

vi.mock('../../ui', () => ({ Icon: () => null }));
vi.mock('../Button', () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => createElement('button', { onClick: onPress }, label),
  SystemButton: ({ label, onPress, selected }: { label: string; onPress?: () => void; selected?: boolean }) =>
    createElement('button', { onClick: onPress, 'aria-pressed': selected }, label),
}));

import { Lyrics } from './Lyrics';

const track = { id: 'track-1', title: 'Song', artistCredit: 'Artist', durationMs: 60_000, hasLyrics: true } as never;

const props = { track, live: true, height: 800, middle: 400, controls: {} as never, awake: () => true, onExitToControls: mocks.exit };
const remote = (eventType: string) => act(() => { mocks.tvHandler?.({ eventType }); });

describe('TV Lyrics', () => {
  afterEach(() => {
    cleanup();
    mocks.plain = '';
    mocks.lyrics.isError = false;
    mocks.lyrics.refetch.mockClear();
    mocks.layouts = [];
    mocks.scrollTo.mockClear();
    mocks.setScrollY.mockClear();
    mocks.exit.mockClear();
    mocks.seek.mockClear();
    mocks.tvHandler = null;
    mocks.activeLine = 0;
    mocks.wordsStartedCalls = [];
  });

  it('keeps lines out of remote navigation until Select and resets after idle', () => {
    const screen = render(createElement(Lyrics, props));
    const line = screen.getByRole('button', { name: 'Hello world' }) as HTMLButtonElement;
    const entry = screen.getByRole('button', { name: 'Browse lyrics' });
    fireEvent.focus(entry);
    remote('up');
    expect(line.disabled).toBe(true);
    fireEvent.click(entry);
    expect(line.disabled).toBe(false);
    expect(mocks.seek).not.toHaveBeenCalled();
    screen.rerender(createElement(Lyrics, { ...props, idle: true }));
    screen.rerender(createElement(Lyrics, props));
    expect(line.disabled).toBe(true);
  });

  it('exits with Left on a lyric or Down on the last line only', () => {
    const screen = render(createElement(Lyrics, props));
    fireEvent.click(screen.getByRole('button', { name: 'Browse lyrics' }));
    remote('left');
    const first = screen.getByRole('button', { name: 'Hello world' });
    fireEvent.focus(first);
    remote('down');
    expect(mocks.exit).not.toHaveBeenCalled();
    remote('left');
    expect(mocks.exit).toHaveBeenCalledTimes(1);
    fireEvent.blur(first);
    remote('down');
    expect(mocks.exit).toHaveBeenCalledTimes(1);
    fireEvent.focus(screen.getByRole('button', { name: 'Plain line' }));
    remote('down');
    expect(mocks.exit).toHaveBeenCalledTimes(2);
  });

  it('resumes follow and drops the browsing highlight immediately after seeking', () => {
    const screen = render(createElement(Lyrics, props));
    fireEvent.click(screen.getByRole('button', { name: 'Browse lyrics' }));
    const line = screen.getByRole('button', { name: 'Plain line' });
    fireEvent.focus(line);
    expect(line.dataset.highlight).toBe('true');
    fireEvent.click(line);
    expect(mocks.seek).toHaveBeenCalledWith(3000);
    expect(line.dataset.highlight).toBe('false');
  });

  it('ignores overscan in each timed host and consumes a wake press on toggles and lines', () => {
    const screen = render(createElement(Lyrics, { ...props, awake: () => false }));
    const entry = screen.getByRole('button', { name: 'Browse lyrics' });
    fireEvent.click(entry);
    expect(screen.queryByRole('button', { name: 'Translation' })).toBeNull();
    screen.rerender(createElement(Lyrics, props));
    fireEvent.click(entry);
    screen.rerender(createElement(Lyrics, { ...props, awake: () => false }));
    expect(screen.container.querySelectorAll('[data-swift="host"][data-ignore="all"]')).toHaveLength(2);
    const toggle = screen.getByRole('button', { name: 'Translation' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    const line = screen.getByRole('button', { name: 'Plain line' });
    fireEvent.focus(line);
    fireEvent.click(line);
    expect(mocks.seek).not.toHaveBeenCalled();
    expect(line.dataset.highlight).toBe('true');
    remote('down');
    expect(mocks.exit).toHaveBeenCalledOnce();
  });

  it('shows the current cue immediately when opened mid-song without an initial scroll event', () => {
    mocks.activeLine = 1;
    render(createElement(Lyrics, props));
    act(() => mocks.layouts.slice(-2).forEach((layout, index) => layout({ nativeEvent: { layout: { y: 540 + index * 100, height: 80 } } })));
    expect(mocks.scrollTo).toHaveBeenLastCalledWith({ y: 280, animated: false });
    expect(mocks.setScrollY).toHaveBeenLastCalledWith(280);
  });

  it('animates the next sung line even when focus is following playback', () => {
    const screen = render(createElement(Lyrics, props));
    fireEvent.click(screen.getByRole('button', { name: 'Browse lyrics' }));
    act(() => mocks.layouts.slice(-2).forEach((layout, index) => layout({ nativeEvent: { layout: { y: 400 + index * 100, height: 80 } } })));
    expect(mocks.scrollTo).toHaveBeenLastCalledWith({ y: 40, animated: false });
    const first = screen.getByRole('button', { name: 'Hello world' });
    fireEvent.focus(first);
    fireEvent.click(first);
    mocks.activeLine = 1;
    screen.rerender(createElement(Lyrics, { ...props, height: 810 }));
    expect(mocks.scrollTo).toHaveBeenLastCalledWith({ y: 140, animated: true });
    expect(mocks.setScrollY).toHaveBeenCalledTimes(1);
  });

  it('reports when Up can reach lyrics or a retry button instead of the cover', () => {
    const onFocusableChange = vi.fn();
    const screen = render(createElement(Lyrics, { ...props, onFocusableChange }));
    expect(onFocusableChange).toHaveBeenLastCalledWith(true);
    mocks.plain = ' ';
    screen.rerender(createElement(Lyrics, { ...props, height: 810, onFocusableChange }));
    expect(onFocusableChange).toHaveBeenLastCalledWith(false);
    expect(screen.container.querySelector('[data-focus-guide="true"]')).toBeNull();
    mocks.lyrics.isError = true;
    screen.rerender(createElement(Lyrics, { ...props, height: 820, onFocusableChange }));
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry.closest('[data-focus-guide="true"]')).toBeTruthy();
    fireEvent.click(retry);
    expect(mocks.lyrics.refetch).toHaveBeenCalledOnce();
    expect(onFocusableChange).toHaveBeenLastCalledWith(true);
  });

  it('renders unsynced lyrics without SwiftUI hosts', () => {
    mocks.plain = 'First verse\nSecond verse';
    const screen = render(createElement(Lyrics, props));
    expect(screen.getByText('Second verse')).toBeTruthy();
    expect(screen.container.querySelector('[data-swift]')).toBeNull();
  });

  it('keeps word-timed lines as runs and plain lines as plain text across sung and alternate toggles', () => {
    mocks.activeLine = 1;
    const screen = render(createElement(Lyrics, props));

    fireEvent.click(screen.getByRole('button', { name: 'Browse lyrics' }));
    // With translation shown, both lines stack inside a VStack.
    expect(screen.container.querySelectorAll('[data-swift="vstack"]')).toHaveLength(2);

    const getMainLineKinds = () => {
      const hosts = Array.from(screen.container.querySelectorAll('[data-swift="host"]'));
      return hosts.map(host => host.querySelector('[data-swift="text"]')?.getAttribute('data-kind'));
    };

    // Line 0 (word-timed, currently NOT sung) must still be runs; line 1 (no word times) must be plain.
    expect(getMainLineKinds()).toEqual(['runs', 'plain']);

    // Turn off Translation: line 0 stays runs, line 1 stays plain (never flips between plain and runs).
    fireEvent.click(screen.getByRole('button', { name: 'Translation' }));
    expect(screen.container.querySelectorAll('[data-swift="vstack"]')).toHaveLength(0);
    expect(getMainLineKinds()).toEqual(['runs', 'plain']);

    // Move sung line to line 0: line 0 remains runs.
    mocks.activeLine = 0;
    screen.rerender(createElement(Lyrics, props));
    expect(getMainLineKinds()).toEqual(['runs', 'plain']);
  });

  it('hides only the translation control when the lyrics expand, keeping the chosen lines', () => {
    const screen = render(createElement(Lyrics, props));
    fireEvent.click(screen.getByRole('button', { name: 'Browse lyrics' }));
    const translation = () => screen.queryByRole('button', { name: 'Translation' });
    expect(translation()).toBeTruthy();
    screen.rerender(createElement(Lyrics, { ...props, idle: true, height: 1080, middle: 404 }));
    expect(translation()).toBeNull();
    expect(screen.container.querySelectorAll('[data-swift="vstack"]')).toHaveLength(2);
    screen.rerender(createElement(Lyrics, props));
    expect(translation()).toBeNull();
  });

  it('passes live to useWordsStarted so off-screen lyrics do not tick timers', () => {
    mocks.activeLine = 0;
    render(createElement(Lyrics, { ...props, live: false }));
    expect(mocks.wordsStartedCalls).toEqual([false]);
  });
});
