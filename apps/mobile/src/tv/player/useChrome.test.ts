// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { idleAfterMs } from './model';
import { useChrome } from './useChrome';

const remote = vi.hoisted(() => ({
  press: vi.fn<(event: { eventType: string }) => void>(),
  menu: vi.fn<(event: { open: boolean }) => void>(),
}));

vi.mock('react-native', () => ({
  Animated: { Value: class {}, timing: vi.fn(), parallel: () => ({ start: vi.fn() }) },
  useTVEventHandler: (handler: typeof remote.press) => { remote.press = handler; },
}));
vi.mock('../../../modules/tv-menu', () => ({
  tvMenuModule: () => ({
    isMenuOpen: () => false,
    addListener: (_event: string, listener: typeof remote.menu) => {
      remote.menu = listener;
      return { remove: vi.fn() };
    },
  }),
}));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

it('ignores programmatic focus changes and consumes the first remote press after idle', () => {
  const { result } = renderHook(() => useChrome(true, true));
  wait(idleAfterMs);
  act(() => {
    remote.press({ eventType: 'blur' });
    remote.press({ eventType: 'focus' });
  });
  expect(result.current.chrome).toBe('idle');
  act(() => remote.press({ eventType: 'select' }));
  expect(result.current.chrome).toBe('shown');
  expect(result.current.awake()).toBe(false);
  wait(400);
  expect(result.current.awake()).toBe(true);
});

it('holds the screen open through native menus and while playback is paused', () => {
  const { result, rerender } = renderHook(playing => useChrome(true, playing), { initialProps: true });
  wait(idleAfterMs - 1);
  act(() => remote.menu({ open: true }));
  wait(idleAfterMs);
  expect(result.current.chrome).toBe('shown');
  act(() => remote.menu({ open: false }));
  wait(idleAfterMs);
  expect(result.current.chrome).toBe('idle');
  rerender(false);
  wait(idleAfterMs);
  expect(result.current.chrome).toBe('shown');
});

it('leaves the scrubber visible after Back until playback idles', () => {
  const { result } = renderHook(() => useChrome(true, true));
  act(() => result.current.hide());
  act(() => remote.press({ eventType: 'menu' }));
  expect(result.current.chrome).toBe('menu');
  expect(result.current.scrubberAwake()).toBe(true);
  expect(result.current.awake()).toBe(false);
  wait(idleAfterMs);
  expect(result.current.chrome).toBe('idle');
});
