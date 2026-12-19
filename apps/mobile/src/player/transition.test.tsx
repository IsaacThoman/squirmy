// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../../test/render';

type Reaction<T> = { prepare: () => T; react: (now: T, before: T | null) => void; previous: T | null };
const reactions: Reaction<unknown>[] = [];
const dismissKeyboard = vi.fn();

vi.mock('react-native-reanimated', () => ({
  cancelAnimation: vi.fn(),
  Easing: { out: (fn: unknown) => fn, quad: (t: number) => t },
  interpolate: (v: number) => v,
  ReduceMotion: { Never: 'never' },
  useSharedValue: <T,>(initial: T) => ({ value: initial }),
  useAnimatedReaction: <T,>(prepare: () => T, react: (now: T, before: T | null) => void) => {
    reactions.push({ prepare, react: react as (now: unknown, before: unknown) => void, previous: null });
  },
  withSpring: <T,>(to: T) => to,
  withTiming: <T,>(to: T) => to,
}));

vi.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
  scheduleOnUI: (fn: () => void) => fn(),
}));

vi.mock('../keyboard', () => ({ dismissKeyboard }));

const {
  grab, playerPresenting, playerReady, PlayerTransitionProvider, present, settle, usePlayerTransition,
} = await import('./transition');

function flushReactions() {
  for (const reaction of reactions) {
    const next = reaction.prepare();
    reaction.react(next, reaction.previous);
    reaction.previous = next;
  }
}

function renderTransition() {
  let transition!: ReturnType<typeof usePlayerTransition>;
  function Capture() {
    transition = usePlayerTransition();
    return null;
  }
  render(<PlayerTransitionProvider><Capture /></PlayerTransitionProvider>);
  flushReactions();
  return transition.motion;
}

describe('Now Playing transition', () => {
  beforeEach(() => {
    reactions.length = 0;
    dismissKeyboard.mockClear();
  });

  it('waits for the first iOS layout, then opens immediately on later taps', () => {
    const motion = renderTransition();
    const bubble = { x: 20, y: 800, width: 360, height: 52, coverInset: 12, coverSize: 36, compact: false };
    present(motion, bubble);
    settle(motion, true);
    flushReactions();
    expect(motion.active.value).toBe(true);
    expect([motion.lead.value, motion.follow.value]).toEqual([0, 0]);
    playerReady(motion);
    expect([motion.lead.value, motion.follow.value]).toEqual([1, 1]);
    settle(motion, false);
    flushReactions();
    expect(motion.active.value).toBe(false);
    present(motion, bubble);
    settle(motion, true);
    expect([motion.lead.value, motion.follow.value]).toEqual([1, 1]);
  });

  it('does not reopen after a first pull is canceled or take a drag away from the finger', () => {
    const motion = renderTransition();
    present(motion, null);
    grab(motion);
    settle(motion, false);
    flushReactions();
    playerReady(motion);
    expect(motion.active.value).toBe(false);
    expect(motion.lead.value).toBe(0);

    const dragging = renderTransition();
    present(dragging, null);
    settle(dragging, true);
    grab(dragging);
    playerReady(dragging);
    expect(dragging.dragging.value).toBe(true);
    expect(dragging.lead.value).toBe(0);
  });

  it('reports presenting only while active and expanding or dragging', () => {
    const motion = { active: { value: false }, expanding: { value: false }, dragging: { value: false } };
    expect(playerPresenting(motion)).toBe(false);

    motion.active.value = true;
    motion.expanding.value = true;
    expect(playerPresenting(motion)).toBe(true);

    motion.expanding.value = false;
    motion.dragging.value = true;
    expect(playerPresenting(motion)).toBe(true);

    motion.dragging.value = false;
    expect(playerPresenting(motion)).toBe(false);
  });

  it('dismisses the keyboard when Now Playing opens by tap, drag, or reopening mid-collapse', () => {
    const motion = renderTransition();
    expect(dismissKeyboard).not.toHaveBeenCalled();

    // Tap mini-player (or deep link) to expand Now Playing.
    present(motion, null);
    settle(motion, true);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);

    // Dragging down while already open does not fire again.
    grab(motion);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);

    // Settling closed does not fire.
    settle(motion, false);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);

    // Pulling up from collapsed fires immediately on grab.
    present(motion, null);
    grab(motion);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(2);

    // Reopening mid-collapse (active is still true, expanding switches false -> true) fires again.
    settle(motion, false);
    motion.lead.value = 0.5;
    motion.follow.value = 0.5;
    flushReactions();
    expect(motion.active.value).toBe(true);
    expect(dismissKeyboard).toHaveBeenCalledTimes(2);

    settle(motion, true);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(3);
  });
});
