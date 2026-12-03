import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => undefined }) }));

const { fallbackMs, settleAfterStartMs, watchTransitionSettled } = await import('./useSettled');

type Listener = (event: { data?: { closing?: boolean } }) => void;

function fakeNavigation() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    addListener(event: string, listener: Listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => { set.delete(listener); };
    },
    emit(event: string, closing = false) {
      for (const listener of listeners.get(event) ?? []) listener({ data: { closing } });
    },
  };
}

describe('watchTransitionSettled', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('settles at once when a non-closing transitionEnd arrives', () => {
    const nav = fakeNavigation();
    const onDone = vi.fn();
    watchTransitionSettled(nav, onDone);

    nav.emit('transitionEnd', true);
    expect(onDone).not.toHaveBeenCalled();

    nav.emit('transitionEnd', false);
    expect(onDone).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(fallbackMs * 2);
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('settles settleAfterStartMs after transitionStart without waiting for a late zoom transitionEnd', () => {
    const nav = fakeNavigation();
    const onDone = vi.fn();
    watchTransitionSettled(nav, onDone);

    vi.advanceTimersByTime(50);
    nav.emit('transitionStart', true);
    vi.advanceTimersByTime(settleAfterStartMs);
    expect(onDone).not.toHaveBeenCalled();

    nav.emit('transitionStart', false);
    vi.advanceTimersByTime(settleAfterStartMs - 1);
    expect(onDone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDone).toHaveBeenCalledOnce();

    // A late transitionEnd after the spring tail finishes does not fire again.
    nav.emit('transitionEnd', false);
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('falls back after fallbackMs if the stack emits neither event', () => {
    const nav = fakeNavigation();
    const onDone = vi.fn();
    watchTransitionSettled(nav, onDone);

    vi.advanceTimersByTime(fallbackMs - 1);
    expect(onDone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('stops watching when cleaned up', () => {
    const nav = fakeNavigation();
    const onDone = vi.fn();
    const stop = watchTransitionSettled(nav, onDone);
    stop();

    nav.emit('transitionEnd', false);
    vi.advanceTimersByTime(fallbackMs * 2);
    expect(onDone).not.toHaveBeenCalled();
  });
});
