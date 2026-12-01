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
