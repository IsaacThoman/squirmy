import { hashKey, type QueryClient } from '@tanstack/react-query';
import { createContext, startTransition, use, useEffect, useMemo } from 'react';

/**
 * Which browse screen a component is on (its route key), or null outside the browse stacks:
 * sheets, the player and the providers. It never changes for a mounted component, so reading
 * it re-renders nothing.
 */
export const ScreenKeyContext = createContext<string | null>(null);

type Subscribe = (listener: () => void) => () => void;

/**
 * How a browse screen is held:
 * - `front`: the front screen of the selected tab (renders and refetches immediately).
 * - `warm`: a mounted root tab screen (Home, Library, Search) behind a pushed page or in
 *   another tab; stays unfrozen and coalesces updates calmly off-screen so it is already
 *   current when switched back to.
 * - `frozen`: a pushed detail screen behind another screen; frozen with paused subscriptions
 *   and deferred refetches until it comes back to the front.
 */
export type ScreenMode = 'front' | 'warm' | 'frozen';

/** Visibility of a query across the screens showing it. */
export type QueryVisibility = 'front' | 'warm' | 'hidden';

/** How long a hidden warm root tab coalesces store notifications before rendering off-screen. */
export const warmNotifyMs = 350;

type TimerClock = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (timer: unknown) => void;
};

const defaultClock: TimerClock = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** Whether a browse screen is shown (in front, in the selected tab) and its lifecycle mode, followed by its components' store subscriptions. */
export type ScreenShown = { shown: boolean; mode: ScreenMode; readonly followers: Set<() => void> };

/** The browse screen's `ScreenShown` around a component, or null outside the browse stacks. It is one object for the screen's life. */
export const ScreenShownContext = createContext<ScreenShown | null>(null);

export function createScreenShown(shown: boolean, mode: ScreenMode = shown ? 'front' : 'frozen'): ScreenShown {
  return { shown, mode, followers: new Set() };
}

/** The screen changed visibility or mode: its subscriptions follow (`useShownSubscription`). */
export function setScreenShown(screen: ScreenShown, shown: boolean, mode: ScreenMode = shown ? 'front' : 'frozen'): void {
  if (screen.shown === shown && screen.mode === mode) return;
  screen.shown = shown;
  screen.mode = mode;
  for (const follow of [...screen.followers]) follow();
}

/**
 * `subscribe` for `useSyncExternalStore`, matched to the browse screen's mode:
 * - `front`: forwards notifications at once.
 * - `warm`: stays subscribed on an unfrozen root tab, coalescing bursts for `warmNotifyMs` and
 *   delivering inside `startTransition` so off-screen updates never jank the front screen; returning
 *   to `front` flushes any pending update at once.
 * - `frozen`: unsubscribes completely while frozen (`BrowseStack`), avoiding React 19 retrying
 *   suspended boundaries on store changes; looks at the store once on return.
 * Outside the browse stacks it is `subscribe` itself.
 */
export function useShownSubscription(subscribe: Subscribe): Subscribe {
  const screen = use(ScreenShownContext);
  return useMemo(() => (screen ? whileShown(subscribe, screen) : subscribe), [screen, subscribe]);
}

export function whileShown(
  subscribe: Subscribe,
  screen: ScreenShown,
  { delayMs = warmNotifyMs, clock = defaultClock }: { delayMs?: number; clock?: TimerClock } = {},
): Subscribe {
  return listener => {
    let release: (() => void) | null = null;
    let timer: unknown;
    let dirty = false;

    const cancelPending = () => {
      if (timer !== undefined) {
        clock.clearTimeout(timer);
        timer = undefined;
      }
    };

    const scheduleWarm = () => {
      dirty = true;
      if (timer !== undefined) return;
      timer = clock.setTimeout(() => {
        timer = undefined;
        if (!dirty || screen.mode !== 'warm') return;
        dirty = false;
        startTransition(listener);
      }, delayMs);
    };

    const onStoreChange = () => {
      if (screen.mode === 'front') {
        dirty = false;
        cancelPending();
        listener();
      } else if (screen.mode === 'warm') {
        scheduleWarm();
      }
    };

    const attach = () => {
      if (!release) release = subscribe(onStoreChange);
    };

    const detach = () => {
      cancelPending();
      dirty = false;
      if (release) {
        release();
        release = null;
      }
    };

    if (screen.mode !== 'frozen') attach();

    const follow = () => {
      if (screen.mode === 'front') {
        const wasDetached = !release;
        attach();
        cancelPending();
        if (wasDetached || dirty) {
          dirty = false;
          // What changed while frozen, or while a warm coalesce was still pending.
          listener();
        }
      } else if (screen.mode === 'warm') {
        const wasDetached = !release;
        attach();
        if (wasDetached) scheduleWarm();
      } else {
        detach();
      }
    };

    screen.followers.add(follow);
    return () => {
      screen.followers.delete(follow);
      detach();
    };
  };
}

/** The queries each browse screen shows, by query hash, and each screen's visibility. */
const owners = new Map<string, Map<string | null, number>>();
const screens = new Map<string, Set<string>>();
const inFront = new Set<string>();
const warmScreens = new Set<string>();
const frontListeners = new Set<(hashes: ReadonlySet<string>) => void>();

/** Calls `listener` with a screen's query hashes whenever that screen comes to the front. */
export function onScreenFront(listener: (hashes: ReadonlySet<string>) => void): () => void {
  frontListeners.add(listener);
  return () => { frontListeners.delete(listener); };
}

/** Notes that `screen` (null: something outside the browse screens) shows the query, until the returned function is called. */
export function ownQuery(queryHash: string, screen: string | null): () => void {
  let byScreen = owners.get(queryHash);
  if (!byScreen) owners.set(queryHash, byScreen = new Map());
  byScreen.set(screen, (byScreen.get(screen) ?? 0) + 1);
  if (screen !== null) {
    let hashes = screens.get(screen);
    if (!hashes) screens.set(screen, hashes = new Set());
    hashes.add(queryHash);
  }
  return () => {
    const count = (byScreen.get(screen) ?? 1) - 1;
    if (count > 0) return void byScreen.set(screen, count);
    byScreen.delete(screen);
    if (!byScreen.size) owners.delete(queryHash);
    if (screen !== null) screens.get(screen)?.delete(queryHash);
  };
}

/**
 * Notes that the screen around this component shows these queries, while it is mounted.
 * Queries on a `front` screen refetch immediately on realtime changes; queries on a `warm`
 * root tab refresh calmly in the background; queries on a `frozen` pushed screen stay stale
 * until that screen comes back to the front (`showScreen`).
 */
export function useScreenQueries(...queryKeys: readonly (readonly unknown[])[]): void {
  const screen = use(ScreenKeyContext);
  const hashes = queryKeys.map(queryKey => hashKey(queryKey)).join('\n');
  useEffect(() => {
    const releases = hashes.split('\n').map(hash => ownQuery(hash, screen));
    return () => releases.forEach(release => release());
  }, [hashes, screen]);
}

/**
 * Visibility of `queryHash`: `front` when shown by a front screen, something outside the browse
 * stacks, or nothing that says (providers); `warm` when only mounted hidden root tabs show it;
 * `hidden` when only frozen pushed screens show it.
 */
export function queryVisibility(queryHash: string): QueryVisibility {
  const byScreen = owners.get(queryHash);
  if (!byScreen) return 'front';
  let warm = false;
  for (const screen of byScreen.keys()) {
    if (screen === null || inFront.has(screen)) return 'front';
    if (warmScreens.has(screen)) warm = true;
  }
  return warm ? 'warm' : 'hidden';
}

/**
 * Whether a query is on screen: shown by a browse screen in front, by something outside the
 * browse screens, or by nothing that says (the providers' own queries).
 */
export function isShownQuery(queryHash: string): boolean {
  return queryVisibility(queryHash) === 'front';
}

/** A mounted screen shows the query, in front or not; a reconnect keeps such a list whole. */
export function isHeld(queryHash: string): boolean {
  return owners.has(queryHash);
}

/**
 * Updates `key`'s visibility (`front` / `warm` / `frozen`, or boolean `true` -> `front`, `false` -> `frozen`).
 * Coming to the front promotes any pending warm refetches and refetches what is still invalidated.
 */
export function showScreen(queryClient: QueryClient, key: string, state: boolean | ScreenMode): void {
  const mode: ScreenMode = typeof state === 'boolean' ? (state ? 'front' : 'frozen') : state;
  if (mode === 'warm') {
    inFront.delete(key);
    warmScreens.add(key);
    return;
  }
  if (mode === 'frozen') {
    inFront.delete(key);
    warmScreens.delete(key);
    return;
  }
  inFront.add(key);
  warmScreens.delete(key);
  const hashes = screens.get(key);
  if (!hashes?.size) return;
  for (const listener of [...frontListeners]) listener(hashes);
  void queryClient.refetchQueries(
    { type: 'active', predicate: query => query.state.isInvalidated && hashes.has(query.queryHash) },
    { cancelRefetch: false },
  );
}

/** The screen `key` is gone. */
export function forgetScreen(key: string): void {
  inFront.delete(key);
  warmScreens.delete(key);
  screens.delete(key);
}
