import { followPendingDetail } from '@squirmy/client-core';
import { focusManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useSyncExternalStore } from 'react';

type Follow = { refs: number; round: number; controller: AbortController };

/** One loop per query however many screens show it (an artist page and its See all). */
const following = new Map<string, Follow>();

export type FollowPending<T> = {
  queryKey: readonly unknown[];
  /** Whether the query's answer is still pending; the loop runs while it is. */
  pending: boolean;
  enabled: boolean;
  /** Keep following while the app is in the background (CarPlay). */
  background?: boolean;
  forMs: number;
  /** A new round (the page's Check again) starts a new loop, with a new `forMs`. */
  round?: number;
  /** Asks for the page with `wait`; its answer goes into the query. */
  ask: (waitMs: number, signal: AbortSignal) => Promise<T>;
  isPending: (answer: T) => boolean;
};

const subscribeFocus = (listener: () => void) => focusManager.subscribe(listener);
const focused = () => focusManager.isFocused();

function start<T>(queryClient: QueryClient, follow: Follow, options: FollowPending<T>) {
  const { signal } = follow.controller;
  void followPendingDetail({
    ask: (waitMs, signal) => options.ask(waitMs, signal as AbortSignal),
    pending: options.isPending,
    onAnswer: answer => queryClient.setQueryData(options.queryKey, answer),
    signal,
    forMs: options.forMs,
  });
}

/**
 * While a page's answer is pending (`detailPending`), asks the server again with `wait`
 * (`followPendingDetail`) and puts each answer in the query, instead of polling: the server
 * answers when it has more. Invalidations still refetch the query as usual.
 */
export function useFollowPending<T>(options: FollowPending<T>) {
  const queryClient = useQueryClient();
  const inFront = useSyncExternalStore(subscribeFocus, focused, focused);
  const active = options.enabled && options.pending && (inFront || Boolean(options.background));
  const key = JSON.stringify(options.queryKey);
  const round = options.round ?? 0;
  // The loop asks with the latest render's `ask` (a new api after signing in again).
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    if (!active) return;
    const options = { ...latest.current, ask: (waitMs: number, signal: AbortSignal) => latest.current.ask(waitMs, signal) };
    let follow = following.get(key);
    if (follow && follow.round !== round) {
      // Every screen of the query shares the one loop: it starts over for all of them.
      follow.controller.abort();
      follow.controller = new AbortController();
      follow.round = round;
      start(queryClient, follow, options);
    } else if (!follow) {
      follow = { refs: 0, round, controller: new AbortController() };
      following.set(key, follow);
      start(queryClient, follow, options);
    }
    follow.refs++;
    const mine = follow;
    return () => {
      mine.refs--;
      if (mine.refs > 0) return;
      mine.controller.abort();
      if (following.get(key) === mine) following.delete(key);
    };
  }, [active, key, round, queryClient]);
}
