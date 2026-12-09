import { hashKey, type QueryClient } from '@tanstack/react-query';
import { createContext, use, useEffect, useMemo } from 'react';

/**
 * Which browse screen a component is on (its route key), or null outside the browse stacks:
 * sheets, the player and the providers. It never changes for a mounted component, so reading
 * it re-renders nothing.
 */
export const ScreenKeyContext = createContext<string | null>(null);

type Subscribe = (listener: () => void) => () => void;

/** Whether a browse screen is shown (in front, in the selected tab), followed by its components' store subscriptions. */
export type ScreenShown = { shown: boolean; readonly followers: Set<() => void> };

/** The browse screen's `ScreenShown` around a component, or null outside the browse stacks. It is one object for the screen's life. */
export const ScreenShownContext = createContext<ScreenShown | null>(null);

export function createScreenShown(shown: boolean): ScreenShown {
  return { shown, followers: new Set() };
}

/** The screen came to the front or went behind another: its subscriptions follow (`useShownSubscription`). */
export function setScreenShown(screen: ScreenShown, shown: boolean): void {
  if (screen.shown === shown) return;
  screen.shown = shown;
  for (const follow of [...screen.followers]) follow();
}

/**
 * `subscribe` for `useSyncExternalStore`, held only while the browse screen around the
 * component is shown. A screen behind another is frozen (`BrowseStack`): its components don't
 * render, so the value `useSyncExternalStore` last rendered stays as it was, and once the store
 * has moved on, each later change of it schedules another render that can't happen. Those
 * updates keep React retrying the frozen screen, which can run for seconds. Shown again, the
 * subscription comes back and the component looks at the store once. Outside the browse
 * stacks it is `subscribe` itself.
 */
export function useShownSubscription(subscribe: Subscribe): Subscribe {
  const screen = use(ScreenShownContext);
  return useMemo(() => (screen ? whileShown(subscribe, screen) : subscribe), [screen, subscribe]);
}

export function whileShown(subscribe: Subscribe, screen: ScreenShown): Subscribe {
  return listener => {
    let release = screen.shown ? subscribe(listener) : null;
    const follow = () => {
      if (screen.shown && !release) {
        release = subscribe(listener);
        // What changed while the screen was behind.
        listener();
      } else if (!screen.shown && release) {
        release();
        release = null;
      }
    };
    screen.followers.add(follow);
    return () => {
      screen.followers.delete(follow);
      release?.();
    };
  };
}

/** The queries each browse screen shows, by query hash, and which screens are in front. */
const owners = new Map<string, Map<string | null, number>>();
const screens = new Map<string, Set<string>>();
const inFront = new Set<string>();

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
 * Notes that the screen around this component shows these queries, while it is mounted. A
 * browse screen behind another is frozen (`BrowseStack`) and its queries stay as they are, but
 * realtime invalidations and reconnects only mark them stale (`isShownQuery`); the screen
 * refetches them when it comes to the front (`showScreen`).
 */
export function useScreenQueries(...queryKeys: readonly (readonly unknown[])[]): void {
  const screen = use(ScreenKeyContext);
  const hashes = queryKeys.map(queryKey => hashKey(queryKey)).join('\n');
  useEffect(() => {
    if (!hashes) return;
    const releases = hashes.split('\n').map(hash => ownQuery(hash, screen));
    return () => releases.forEach(release => release());
  }, [hashes, screen]);
}

/**
 * Whether a query is on screen: shown by a browse screen in front, by something outside the
 * browse screens, or by nothing that says (the providers' own queries).
 */
export function isShownQuery(queryHash: string): boolean {
  const byScreen = owners.get(queryHash);
  if (!byScreen) return true;
  for (const screen of byScreen.keys()) if (screen === null || inFront.has(screen)) return true;
  return false;
}

/** A mounted screen shows the query, in front or not; a reconnect keeps such a list whole. */
export function isHeld(queryHash: string): boolean {
  return owners.has(queryHash);
}

/**
 * The screen `key` came to the front (`front`) or went behind another. Coming back, it
 * refetches what was invalidated meanwhile, as it would have had it stayed in front.
 */
export function showScreen(queryClient: QueryClient, key: string, front: boolean): void {
  if (!front) {
    inFront.delete(key);
    return;
  }
  inFront.add(key);
  const hashes = screens.get(key);
  if (!hashes?.size) return;
  void queryClient.refetchQueries(
    { type: 'active', predicate: query => query.state.isInvalidated && hashes.has(query.queryHash) },
    { cancelRefetch: false },
  );
}

/** The screen `key` is gone. */
export function forgetScreen(key: string): void {
  inFront.delete(key);
  screens.delete(key);
}
