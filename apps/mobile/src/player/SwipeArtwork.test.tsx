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
let finish: (finished?: boolean) => void;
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
  withTiming: (value: number, _config: unknown, done: typeof finish) => { finish = done; return value; },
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
const { useSkipSwipe, useSwipePage } = await import('./SwipeStrip');
const { cancelAnimation } = await import('react-native-reanimated');

function MiniTitles() {
  const motion = { active: { value: false } } as Motion;
  const swipe = useSkipSwipe(motion, { kind: 'mini', onActivate: vi.fn() });
  useSwipePage(swipe, current.id, 200, current === b, current === a);
  useLayoutEffect(() => { scroll = swipe.scroll; }, [swipe.scroll]);
  return null;
}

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

describe('Now Playing covers and mini-player titles', () => {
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

  it('catches a settling skip where it is and cancels only the new gesture', () => {
    const view = render(<Player />);
    drag(-120);
    // Reanimated cancels the committed slide at its current position and calls its callback.
    scroll.value = -180;
    vi.mocked(cancelAnimation).mockImplementationOnce(() => finish(false));
    pan.onActivate();
    pan.onUpdate({ translationX: -20 });
    expect(scroll.value).toBe(-200);
    expect(actions.next).toHaveBeenCalledOnce();
    current = b;
    view.rerender(<Player />);
    pan.onUpdate({ translationX: 90 });
    expect(scroll.value).toBe(-90);
    pan.onDeactivate({ translationX: 90, velocityX: 0, canceled: true });
    expect(scroll.value).toBe(-400);
    expect(actions.previousTrack).not.toHaveBeenCalled();
    expect(feedback).toHaveBeenCalledOnce();
  });

  it('resumes an interrupted return without counting its remaining travel toward a skip', () => {
    render(<Player />);
    drag(-120, true);
    scroll.value = -75;
    pan.onActivate();
    pan.onUpdate({ translationX: -20 });
    expect(scroll.value).toBe(-95);
    pan.onDeactivate({ translationX: -20, velocityX: 0, canceled: false });
    expect(scroll.value).toBeCloseTo(0);
    expect(feedback).not.toHaveBeenCalled();
  });

  it.each([{ Strip: Player }, { Strip: MiniTitles }])('does not skip twice if playback advances while $Strip.name settles', ({ Strip }) => {
    const view = render(<Strip />);
    drag(-120);
    current = b;
    view.rerender(<Strip />);
    finish();
    expect(actions.next).not.toHaveBeenCalled();
    expect(scroll.value).toBeCloseTo(0);
  });

  it('commits a mini-player swipe once when the same song is still playing', () => {
    const view = render(<MiniTitles />);
    drag(-120);
    view.rerender(<MiniTitles />);
    finish();
    expect(actions.next).toHaveBeenCalledOnce();
    current = b;
    view.rerender(<MiniTitles />);
    vi.runAllTimers();
    expect(scroll.value).toBe(-200);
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
