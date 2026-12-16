import { useMemo, useReducer } from 'react';
import type { Api } from '../account/AccountProvider';

// Playback belongs to the signed-in session, even when two screens load albums at once.
// Queue edits are independent. Leave shared query fetches running so they can warm the cache.
const waiting = new WeakMap<Api, AbortController>();

export function cancelPendingPlay(api: Api) {
  const previous = waiting.get(api);
  waiting.delete(api);
  previous?.abort();
}

export function beginPendingPlay(api: Api) {
  cancelPendingPlay(api);
  const request = new AbortController();
  waiting.set(api, request);
  return request.signal;
}

/**
 * Starts that wait on the server (a radio, an album's tracks), one at a time per key. A second
 * tap while the first is still waiting is ignored, so it cannot start the same thing twice.
 */
export function createStartGuard(onChange: () => void = () => undefined) {
  const running = new Set<string>();
  return {
    /** Runs `task` unless `key` is already running. Returns whether it ran. */
    run(key: string, task: () => Promise<unknown>, signal?: AbortSignal) {
      if (running.has(key)) return false;
      running.add(key);
      onChange();
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener('abort', done);
        running.delete(key);
        onChange();
      };
      signal?.addEventListener('abort', done);
      task().then(done, done);
      return true;
    },
    pending: (key: string) => running.has(key),
  };
}

/** A start guard owned by a component, which re-renders it as starts begin and end. */
export function useStartGuard() {
  const [, changed] = useReducer((count: number) => count + 1, 0);
  return useMemo(() => createStartGuard(changed), []);
}
