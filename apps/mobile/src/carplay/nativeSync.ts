import { useEffectEvent, useLayoutEffect, useRef } from 'react';

/**
 * CarPlay can only install one root or present one alert at a time. Finish the native
 * operation in progress, skip superseded renders, and retry only the latest request.
 * An operation that already started must still record its result for the next one.
 */
export function useNativeSync(key: string | null, apply: (current: () => boolean) => Promise<boolean>, sequence?: { current: Promise<void> }) {
  const local = useRef(Promise.resolve());
  const pending = sequence ?? local;
  const update = useEffectEvent(apply);
  useLayoutEffect(() => {
    if (key === null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enqueue = () => {
      pending.current = pending.current.then(async () => {
        if (cancelled) return;
        const applied = await update(() => !cancelled).catch(() => false);
        if (!applied && !cancelled) timer = setTimeout(enqueue, 300);
      });
    };
    enqueue();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, pending]);
}
