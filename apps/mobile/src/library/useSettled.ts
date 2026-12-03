import { useNavigation } from 'expo-router';
import { useEffect, useState } from 'react';

/** If the stack says nothing (no animation, or a page shown without a push), the page settles after this long. */
const fallbackMs = 900;

/**
 * Whether the push that opened this page has finished. A page mounts what its first screen
 * shows with the push, and the rest (rows below the fold, rails, side requests) once the
 * transition ends, so the transition starts at once and runs without the rest's work in it.
 * Once true it stays true.
 */
export function useTransitionSettled(): boolean {
  const navigation = useNavigation();
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (settled) return;
    const done = () => setSettled(true);
    // A native stack's screen hears when its own transition ends; `closing` is the way back.
    const unsubscribe = navigation.addListener('transitionEnd' as never, ((event: { data?: { closing?: boolean } }) => {
      if (!event.data?.closing) done();
    }) as never);
    const timer = setTimeout(done, fallbackMs);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [navigation, settled]);
  return settled;
}

/** If the stack says nothing about a transition starting, the page draws its rows after this long. */
const startFallbackMs = 120;

/**
 * Whether the push that opened this page has started moving: false for the page's first render,
 * true on the frame after the stack says its transition started. The push commits only what the
 * zoom needs (the cover, the titles, the buttons); the first screen of rows mounts once the zoom
 * is already moving, so a page with its data at hand never holds the zoom back. Once true it
 * stays true. `afterMs` later, for what should follow the rows rather than share their frame
 * (React Native's animation frame is a timer, so it cannot count frames).
 */
export function useTransitionStarted(afterMs = 0): boolean {
  const navigation = useNavigation();
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (started) return;
    let frame = 0;
    let later: ReturnType<typeof setTimeout> | undefined;
    const done = () => setStarted(true);
    const start = () => {
      if (!frame) frame = requestAnimationFrame(() => afterMs > 0 ? later = setTimeout(done, afterMs) : done());
    };
    const unsubscribe = navigation.addListener('transitionStart' as never, ((event: { data?: { closing?: boolean } }) => {
      if (!event.data?.closing) start();
    }) as never);
    const timer = setTimeout(start, startFallbackMs);
    return () => {
      unsubscribe();
      clearTimeout(timer);
      clearTimeout(later);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [afterMs, navigation, started]);
  return started;
}
