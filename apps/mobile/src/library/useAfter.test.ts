import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firstSearch } from './search';
import { useAfter } from './useAfter';

/**
 * Just enough of React's hooks for one component: state that renders it again when set, and
 * effects that run after a render whose dependencies changed, cleaning up the last run first.
 */
const hooks = vi.hoisted(() => {
  type Effect = { deps?: readonly unknown[]; cleanup?: () => void };
  let slots: unknown[] = [];
  let effects: Effect[] = [];
  let pending: (() => void)[] = [];
  let index = 0;
  let rendering = false;
  let dirty = false;
  let component: (() => unknown) | null = null;
  let output: unknown;
  const same = (a?: readonly unknown[], b?: readonly unknown[]) =>
    Boolean(a && b) && a!.length === b!.length && a!.every((value, i) => Object.is(value, b![i]));
  const render = () => {
    rendering = true;
    do {
      dirty = false;
      index = 0;
      pending = [];
      output = component!();
      for (const run of pending) run();
    } while (dirty);
    rendering = false;
  };
  const react = {
    useState<T>(initial: T) {
      const i = index++;
      if (!(i in slots)) slots[i] = initial;
      const set = (value: T) => {
        if (!component || Object.is(slots[i], value)) return;
        slots[i] = value;
        if (rendering) dirty = true;
        else render();
      };
      return [slots[i] as T, set] as const;
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const i = index++;
      const previous = effects[i];
      if (previous && same(previous.deps, deps)) return;
      pending.push(() => {
        previous?.cleanup?.();
        effects[i] = { deps, cleanup: effect() ?? undefined };
      });
    },
  };
  return {
    react,
    /** Renders `run` as a new component; `result` reads what it last returned. */
    mount<T>(run: () => T) {
      slots = [];
      effects = [];
      component = run;
      render();
      return { result: () => output as T, rerender: (next: () => T) => { component = next; render(); } };
    },
    unmount() {
      const ran = effects;
      component = null;
      effects = [];
      for (const effect of ran) effect?.cleanup?.();
    },
  };
});

vi.mock('react', () => hooks.react);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  hooks.unmount();
  vi.useRealTimers();
});

describe('useAfter', () => {
  it('is false until `on` has held for `ms`, then true', () => {
    const view = hooks.mount(() => useAfter(true, 400));
    expect(view.result()).toBe(false);
    vi.advanceTimersByTime(399);
    expect(view.result()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(view.result()).toBe(true);
  });

  it('is false in the same render `on` stops, and waits the whole time again when it starts again', () => {
    const view = hooks.mount(() => useAfter(true, 400));
    vi.advanceTimersByTime(400);
    view.rerender(() => useAfter(false, 400));
    expect(view.result()).toBe(false);
    view.rerender(() => useAfter(true, 400));
    expect(view.result()).toBe(false);
    vi.advanceTimersByTime(399);
    expect(view.result()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(view.result()).toBe(true);
  });

  it('starts over when `on` stops before `ms`', () => {
    const view = hooks.mount(() => useAfter(true, 400));
    vi.advanceTimersByTime(300);
    view.rerender(() => useAfter(false, 400));
    expect(vi.getTimerCount()).toBe(0);
    view.rerender(() => useAfter(true, 400));
    vi.advanceTimersByTime(300);
    expect(view.result()).toBe(false);
    vi.advanceTimersByTime(100);
    expect(view.result()).toBe(true);
  });

  it('starts over when `ms` changes', () => {
    const view = hooks.mount(() => useAfter(true, 400));
    vi.advanceTimersByTime(300);
    view.rerender(() => useAfter(true, 200));
    vi.advanceTimersByTime(199);
    expect(view.result()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(view.result()).toBe(true);
  });

  it('leaves no timer behind once unmounted', () => {
    hooks.mount(() => useAfter(true, 400));
    expect(vi.getTimerCount()).toBe(1);
    hooks.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a first search', () => {
  const spinnerDelay = 400;
  /** `SearchScreen`'s use of `firstSearch` with `useAfter`. */
  const search = (state: { ios?: boolean; answered?: boolean; failed?: boolean }) => () => {
    const waiting = { ios: state.ios ?? true, active: true, answered: state.answered ?? false, failed: state.failed ?? false };
    const waited = useAfter(firstSearch({ ...waiting, waited: false }).firstWait, spinnerDelay);
    return firstSearch({ ...waiting, waited });
  };

  it('keeps the landing page for a moment, then shows its spinner at once, never a blank page between', () => {
    const view = hooks.mount(search({}));
    expect(view.result()).toEqual({ firstWait: true, listActive: false, spinnerAtOnce: false });
    vi.advanceTimersByTime(spinnerDelay - 1);
    expect(view.result().listActive).toBe(false);
    vi.advanceTimersByTime(1);
    expect(view.result()).toEqual({ firstWait: true, listActive: true, spinnerAtOnce: true });
  });

  it('goes straight from the landing page to results answered within the moment', () => {
    const view = hooks.mount(search({}));
    vi.advanceTimersByTime(100);
    view.rerender(search({ answered: true }));
    expect(view.result()).toEqual({ firstWait: false, listActive: true, spinnerAtOnce: false });
  });

  it('shows a failure at once', () => {
    expect(hooks.mount(search({ failed: true })).result()).toEqual({ firstWait: false, listActive: true, spinnerAtOnce: false });
  });

  it('does not wait on Android, which shows its own loading indicator', () => {
    expect(hooks.mount(search({ ios: false })).result()).toEqual({ firstWait: false, listActive: true, spinnerAtOnce: false });
  });

  it('shows the landing page while nothing searchable is typed', () => {
    expect(firstSearch({ ios: true, active: false, answered: false, failed: false, waited: false }))
      .toEqual({ firstWait: false, listActive: false, spinnerAtOnce: false });
  });
});
