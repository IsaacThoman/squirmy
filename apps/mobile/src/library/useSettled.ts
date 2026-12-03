import { useNavigation } from 'expo-router';
import { useEffect, useState } from 'react';

/** If the stack says nothing about a transition starting, the page draws its rows after this long. */
export const startFallbackMs = 120;

/**
 * How long after `transitionStart` a push is visually landed: iOS's spring-driven zoom transition
 * keeps its transition coordinator (and therefore `transitionEnd`) alive for nearly a second,
 * well after the page looks open and the user can already scroll it.
 */
export const settleAfterStartMs = 350;

/** If the stack says nothing (no animation, or a page shown without a push), the page settles after this long. */
export const fallbackMs = startFallbackMs + settleAfterStartMs;

type TransitionEvent = { data?: { closing?: boolean } };
type TransitionNavigation = {
  addListener(event: string, listener: (event: TransitionEvent) => void): () => void;
};

/**
 * Calls `onDone` once the opening push has visually landed: on a non-closing `transitionEnd`,
 * `settleAfterStartMs` after a non-closing `transitionStart` (before iOS's zoom spring tail
 * lingers), or after `fallbackMs` if the stack emits neither. Returns a cleanup function.
 */
export function watchTransitionSettled(navigation: TransitionNavigation, onDone: () => void): () => void {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    onDone();
  };
  const schedule = (ms: number) => {
    if (done) return;
    clearTimeout(timer);
    timer = setTimeout(finish, ms);
  };
  // A native stack's screen hears when its own transition starts and ends; `closing` is the way back.
  const unsubStart = navigation.addListener('transitionStart', event => {
    if (!event.data?.closing) schedule(settleAfterStartMs);
  });
  const unsubEnd = navigation.addListener('transitionEnd', event => {
    if (!event.data?.closing) finish();
  });
  schedule(fallbackMs);
  return () => {
    done = true;
    unsubStart();
    unsubEnd();
    clearTimeout(timer);
  };
}

/**
 * Whether the push that opened this page has landed. A page mounts what its first screen
 * shows with the push, and heavier content below the fold (such as an artist's later rails or
 * the rest of Liked Songs) once it settles. Settles on `transitionEnd`, `settleAfterStartMs`
 * after `transitionStart` (before iOS's zoom spring tail lingers), or at once when `now` becomes
 * true (e.g. the user starts scrolling). Once true it stays true.
 */
export function useTransitionSettled(now = false): boolean {
  const navigation = useNavigation();
  const [settled, setSettled] = useState(now);
  if (now && !settled) setSettled(true);
  useEffect(() => {
    if (settled) return;
    return watchTransitionSettled(navigation as unknown as TransitionNavigation, () => setSettled(true));
  }, [navigation, settled]);
  return settled;
}

/**
 * Whether the push that opened this page has started moving: false for the page's first render,
 * true on the frame after the stack says its transition started. The push commits only what the
 * zoom needs (the cover, the titles, the buttons); the first screen of rows mounts once the zoom
 * is already moving, so a page with its data at hand never holds the zoom back. Once true it
 * stays true.
 */
export function useTransitionStarted(): boolean {
  const navigation = useNavigation();
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (started) return;
    let frame = 0;
    const start = () => {
      if (!frame) frame = requestAnimationFrame(() => setStarted(true));
    };
    const unsubscribe = navigation.addListener('transitionStart' as never, ((event: { data?: { closing?: boolean } }) => {
      if (!event.data?.closing) start();
    }) as never);
    const timer = setTimeout(start, startFallbackMs);
    return () => {
      unsubscribe();
      clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [navigation, started]);
  return started;
}
