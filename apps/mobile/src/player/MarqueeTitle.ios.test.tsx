// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen } from '../../test/render';

type Layout = (event: { nativeEvent: { layout: { width: number } } }) => void;
type Host = { children: ReactNode; onLayout?: Layout; accessible?: boolean };
let viewport: Layout;
let label: Layout;
let reduced = false;
let shown = true;
const offset = { set: vi.fn() };
const repeat = vi.fn();
const cancel = vi.fn();

vi.doMock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  View: ({ children, onLayout }: Host) => {
    if (onLayout) viewport = onLayout;
    return <div>{children}</div>;
  },
  Text: ({ children, onLayout, accessible }: Host) => {
    if (onLayout) label = onLayout;
    return <span aria-hidden={accessible === false}>{children}</span>;
  },
}));
vi.mock('@react-native-masked-view/masked-view', () => ({ default: ({ children }: Host) => children }));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('../playback', () => ({ useAppActive: () => true }));
vi.mock('./visibility', () => ({ usePlayerShown: () => shown }));
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }: Host) => children },
  useReducedMotion: () => reduced,
  useSharedValue: () => offset,
  useAnimatedStyle: () => ({}),
  Easing: { inOut: vi.fn() },
  withTiming: (to: number) => to,
  withDelay: (pause: number, to: number) => ({ pause, to }),
  withRepeat: repeat,
  cancelAnimation: cancel,
}));
const { MarqueeTitle } = await import('./MarqueeTitle.ios');

beforeEach(() => {
  vi.clearAllMocks();
  reduced = false;
  shown = true;
});

const layout = (width: number) => ({ nativeEvent: { layout: { width } } });
const title = 'Across the Water (Live at the Observatory)';

it('scrolls only on overflow, one full copy and gap per pass, with a single accessible title', () => {
  render(<MarqueeTitle title={title} visible />);
  act(() => { label(layout(300)); viewport(layout(300)); });
  expect(repeat).not.toHaveBeenCalled();
  act(() => viewport(layout(240)));
  expect(repeat).toHaveBeenCalledWith({ pause: 2200, to: -332 }, -1);
  expect(screen.getAllByText(title)).toHaveLength(2);
  expect(screen.getAllByText(title).filter(node => node.ariaHidden !== 'true')).toHaveLength(1);
  act(() => viewport(layout(320)));
  expect(cancel).toHaveBeenCalledWith(offset);
  expect(screen.getAllByText(title)).toHaveLength(1);
});

it('pauses at the start again when the mini-player resizes and the title still overflows', () => {
  shown = false;
  render(<MarqueeTitle title={title} mini visible />);
  act(() => { viewport(layout(170)); label(layout(300)); });
  act(() => viewport(layout(110)));
  expect(cancel).toHaveBeenCalledOnce();
  expect(offset.set).toHaveBeenNthCalledWith(2, 0);
  expect(repeat).toHaveBeenCalledTimes(2);
  act(() => viewport(layout(170)));
  expect(repeat).toHaveBeenCalledTimes(3);
});

it('waits for the player to open and resets when the artwork page leaves', () => {
  shown = false;
  const { rerender } = render(<MarqueeTitle title={title} visible />);
  act(() => { viewport(layout(240)); label(layout(300)); });
  expect(repeat).not.toHaveBeenCalled();
  shown = true;
  rerender(<MarqueeTitle title={title} visible />);
  expect(repeat).toHaveBeenCalledOnce();
  rerender(<MarqueeTitle title={title} visible={false} />);
  expect(offset.set).toHaveBeenLastCalledWith(0);
});

it('runs the mini-player only while Now Playing is closed, never its transition preview', () => {
  shown = false;
  const { rerender } = render(<MarqueeTitle title={title} mini visible={false} />);
  act(() => { viewport(layout(170)); label(layout(260)); });
  expect(repeat).not.toHaveBeenCalled();
  rerender(<MarqueeTitle title={title} mini visible />);
  expect(repeat).toHaveBeenCalledOnce();
  shown = true;
  rerender(<MarqueeTitle title={title} mini visible />);
  expect(cancel).toHaveBeenCalledWith(offset);
});

it('keeps a single static label with Reduce Motion', () => {
  reduced = true;
  render(<MarqueeTitle title={title} visible />);
  expect(screen.getAllByText(title)).toHaveLength(1);
  expect(repeat).not.toHaveBeenCalled();
});
