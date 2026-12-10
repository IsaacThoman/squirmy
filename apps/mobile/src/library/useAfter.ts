import { useEffect, useState } from 'react';

/**
 * Whether `on` has held for `ms`: false while it has not yet, and again as soon as it stops. A
 * state that passes quickly (a search answered at once) then shows nothing of itself.
 */
export function useAfter(on: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLate(true), ms);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [on, ms]);
  return on && late;
}
