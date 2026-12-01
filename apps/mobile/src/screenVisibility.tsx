import { createContext, use, useRef } from 'react';

/**
 * Whether the screen a component is on is the one in front: the top of its stack, in the
 * selected tab. Browse screens behind it are frozen (`BrowseStack`) and their queries stay
 * unsubscribed, so an invalidation or a reconnect refetches only what is on screen; the rest
 * is marked stale and read again when it is shown. True outside the browse stacks: sheets,
 * the player and the providers always count as shown.
 */
export const ScreenVisibleContext = createContext(true);

export function useScreenVisible(): boolean {
  return use(ScreenVisibleContext);
}

/** Typed by structure, so a query's data type is still inferred from its `queryFn`. */
type Invalidatable = { state: { isInvalidated: boolean } };
export const onlyInvalidated = (query: Invalidatable) => query.state.isInvalidated;

/**
 * Options for a query a screen shows: subscribed while the screen is in front. The first time
 * it is, the query loads as usual (fetched when stale); when the screen comes back, only what
 * was invalidated meanwhile is fetched, as it would have been had the screen stayed subscribed.
 */
export function useScreenQueryOptions(): { subscribed: boolean; refetchOnMount: ((query: Invalidatable) => boolean) | undefined } {
  const visible = useScreenVisible();
  const shown = useRef(false);
  const options = { subscribed: visible, refetchOnMount: shown.current ? onlyInvalidated : undefined };
  if (visible) shown.current = true;
  return options;
}

const held = new Map<string, number>();

/**
 * Marks a query as shown by a mounted screen, visible or not, until the returned function is
 * called; a reconnect keeps such a list whole (`refreshAfterReconnect`).
 */
export function holdQuery(queryHash: string): () => void {
  held.set(queryHash, (held.get(queryHash) ?? 0) + 1);
  return () => {
    const count = (held.get(queryHash) ?? 1) - 1;
    if (count > 0) held.set(queryHash, count);
    else held.delete(queryHash);
  };
}

export function isHeld(queryHash: string): boolean {
  return held.has(queryHash);
}
