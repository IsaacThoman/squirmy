// @vitest-environment jsdom
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/render';
import type { Motion } from './transition';

type Pan = {
  onActivate: () => void;
  onUpdate: (event: { translationX: number }) => void;
  onDeactivate: (event: { translationX: number; velocityX: number; canceled: boolean }) => void;
};
const a = { id: 'a', trackId: 'a' };
const b = { id: 'b', trackId: 'b' };
let current = a;
let pan: Pan;
let finish: () => void;
const actions = { next: vi.fn(), previousTrack: vi.fn() };
const feedback = vi.fn();
let reduced = false;
let scroll: { value: number };

vi.mock('react-native-gesture-handler', () => ({ usePanGesture: (gesture: Pan) => { pan = gesture; return gesture; } }));
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }: { children: ReactNode }) => <div>{children}</div> },
  useSharedValue: (value: unknown) => useRef({ value }).current,
  useAnimatedStyle: (read: () => unknown) => read(),
  useReducedMotion: () => reduced,
  Easing: { out: vi.fn() },
  cancelAnimation: vi.fn(),
  withSpring: (value: number) => value,
  withTiming: (value: number, _config: unknown, done: () => void) => { finish = done; return value; },
}));
vi.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
  scheduleOnUI: (fn: () => void) => fn(),
}));
vi.mock('./design', () => ({ selectionFeedback: vi.fn() }));
vi.mock('../playback', () => ({
  usePlaybackActions: () => actions,
  useSessionSelection: (select: (snapshot: unknown) => unknown) => select({
    session: { current },
    queue: { manual: [], playedInCycle: current === b ? [a] : [], queue: current === a ? [b] : [] },
  }),
}));
vi.mock('../data/library', () => ({ useTrack: (id?: string) => id && { album: { artwork: { id } } } }));
vi.mock('../data/artwork', () => ({ useArtworkImage: (art: { id: string }) => ({ source: art.id }) }));
vi.mock('expo-image', () => ({ Image: ({ source }: { source: string }) => <span>{source}</span> }));

const { SwipeArtwork } = await import('./SwipeArtwork');
const { useSkipSwipe } = await import('./SwipeStrip');

function Player() {
  const { id } = current;
  const motion = { expanding: { value: true } } as Motion;
  const swipe = useSkipSwipe(motion, { kind: 'artwork', currentId: id, feedback });
  useLayoutEffect(() => { scroll = swipe.scroll; }, [swipe.scroll]);
  return <SwipeArtwork currentId={id} artwork={{ id, color: null, thumbhash: null }} width={400} size={352} swipe={swipe} coverStyle={{}} fallback={null} />;
}

function drag(translationX: number, canceled = false) {
  pan.onActivate();
  pan.onUpdate({ translationX });
  pan.onDeactivate({ translationX, velocityX: 0, canceled });
}

describe('Now Playing covers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    current = a;
    reduced = false;
  });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps the incoming image mounted and tracks the finger across a player render', () => {
    const view = render(<Player />);
    const next = view.getByText('b');
    pan.onActivate();
    pan.onUpdate({ translationX: -155 });
    view.rerender(<Player />);
    expect(scroll.value).toBe(-155);
    pan.onDeactivate({ translationX: -155, velocityX: 0, canceled: false });
    expect(scroll.value).toBe(-400);
    expect(actions.next).not.toHaveBeenCalled();
    finish();
    expect(actions.next).toHaveBeenCalledOnce();
    current = b;
    view.rerender(<Player />);
    expect(view.getByText('b')).toBe(next);
    vi.runAllTimers();
    expect(scroll.value).toBe(-400);
    drag(120);
    finish();
    expect(actions.previousTrack).toHaveBeenCalledOnce();
    expect(scroll.value).toBeCloseTo(0);
  });

  it('springs back on cancellation, short drags or a missing neighbour', () => {
    render(<Player />);
    drag(-120, true);
    drag(-36);
    drag(180);
    expect(scroll.value).toBeCloseTo(0);
    expect(feedback).not.toHaveBeenCalled();
    expect(actions.previousTrack).not.toHaveBeenCalled();
  });

  it('does not skip a second time if playback advances while settling', () => {
    const view = render(<Player />);
    drag(-120);
    current = b;
    view.rerender(<Player />);
    finish();
    expect(actions.next).not.toHaveBeenCalled();
    expect(scroll.value).toBeCloseTo(0);
  });

  it('skips without dragging the image with Reduce Motion and recovers an unconfirmed skip', () => {
    reduced = true;
    render(<Player />);
    drag(-120);
    expect(scroll.value).toBeCloseTo(0);
    finish();
    expect(actions.next).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(scroll.value).toBeCloseTo(0);
  });
});
