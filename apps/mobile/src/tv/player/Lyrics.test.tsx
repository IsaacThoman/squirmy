// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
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
  activeLine: 0,
  wordsStartedCalls: [] as boolean[],
  seek: vi.fn(),
}));

vi.mock('react-native', () => {
  const host = (tag: string) => ({ children }: { children?: ReactNode }) => createElement(tag, null, children);
  class AnimatedValue {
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
      ScrollView: host('div'),
      View: host('div'),
      event: () => () => undefined,
      createAnimatedComponent: (component: unknown) => component,
    },
    Pressable: host('button'),
    ScrollView: host('div'),
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: host('span'),
    TVTextScrollView: host('div'),
    View: host('div'),
  };
});

vi.mock('@expo/ui/swift-ui', () => ({
  Host: ({ children }: { children?: ReactNode }) => createElement('div', { 'data-swift': 'host' }, children),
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
  useLyrics: () => mocks.lyrics,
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
  Button: ({ label, onPress }: { label: string; onPress?: () => void }) =>
    createElement('button', { onClick: onPress }, label),
}));

import { Lyrics } from './Lyrics';

const track = { id: 'track-1', title: 'Song', artistCredit: 'Artist', durationMs: 60_000, hasLyrics: true } as never;

describe('TV Lyrics', () => {
  afterEach(() => {
    cleanup();
    mocks.activeLine = 0;
    mocks.wordsStartedCalls = [];
  });

  it('keeps word-timed lines as runs and plain lines as plain text across sung and alternate toggles', () => {
    mocks.activeLine = 1;
    const screen = render(createElement(Lyrics, { track, live: true, height: 800, middle: 400 }));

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
    screen.rerender(createElement(Lyrics, { track, live: true, height: 800, middle: 400 }));
    expect(getMainLineKinds()).toEqual(['runs', 'plain']);
  });

  it('hides only the translation control when the lyrics expand, keeping the chosen lines', () => {
    const props = { track, live: true, height: 714, middle: 300 };
    const screen = render(createElement(Lyrics, props));
    const translation = () => screen.queryByRole('button', { name: 'Translation' });
    expect(translation()).toBeTruthy();
    screen.rerender(createElement(Lyrics, { ...props, idle: true, height: 1080, middle: 404 }));
    expect(translation()).toBeNull();
    expect(screen.container.querySelectorAll('[data-swift="vstack"]')).toHaveLength(2);
    screen.rerender(createElement(Lyrics, props));
    expect(translation()).toBeTruthy();
  });

  it('passes live to useWordsStarted so off-screen lyrics do not tick timers', () => {
    mocks.activeLine = 0;
    render(createElement(Lyrics, { track, live: false, height: 800, middle: 400 }));
    expect(mocks.wordsStartedCalls).toEqual([false]);
  });
});
