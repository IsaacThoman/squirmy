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
  grab, playerPresenting, PlayerTransitionProvider, present, settle, usePlayerTransition,
} = await import('./transition');

function flushReactions() {
  for (const reaction of reactions) {
    const next = reaction.prepare();
    reaction.react(next, reaction.previous);
    reaction.previous = next;
  }
}

describe('Now Playing keyboard dismissal', () => {
  beforeEach(() => {
    reactions.length = 0;
    dismissKeyboard.mockClear();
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
    let transition!: ReturnType<typeof usePlayerTransition>;
    function Capture() {
      transition = usePlayerTransition();
      return null;
    }

    render(<PlayerTransitionProvider><Capture /></PlayerTransitionProvider>);
    flushReactions();
    expect(dismissKeyboard).not.toHaveBeenCalled();

    // Tap mini-player (or deep link) to expand Now Playing.
    present(transition.motion, null);
    settle(transition.motion, true);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);

    // Dragging down while already open does not fire again.
    grab(transition.motion);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);

    // Settling closed does not fire.
    settle(transition.motion, false);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);

    // Pulling up from collapsed fires immediately on grab.
    present(transition.motion, null);
    grab(transition.motion);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(2);

    // Reopening mid-collapse (active is still true, expanding switches false -> true) fires again.
    settle(transition.motion, false);
    transition.motion.lead.value = 0.5;
    transition.motion.follow.value = 0.5;
    flushReactions();
    expect(transition.motion.active.value).toBe(true);
    expect(dismissKeyboard).toHaveBeenCalledTimes(2);

    settle(transition.motion, true);
    flushReactions();
    expect(dismissKeyboard).toHaveBeenCalledTimes(3);
  });
});
