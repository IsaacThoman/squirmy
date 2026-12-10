/**
 * Pages fetched ahead in the background (`usePagePrefetch`'s `later`): at most `laterAtOnce` on
 * their way, and the `laterQueued` most lately asked for waiting; older ones are dropped.
 */
const laterAtOnce = 2;
const laterQueued = 8;

type PrefetchItem = { key: string; run: () => Promise<unknown>; generation: number };

const queue: PrefetchItem[] = [];
let running = 0;
let generation = 0;

function drain() {
  while (running < laterAtOnce && queue.length) {
    const next = queue.shift()!;
    if (next.generation !== generation) continue;
    running += 1;
    void next.run().finally(() => {
      running -= 1;
      drain();
    });
  }
}

/** Queues a background prefetch, deduplicated by `key` and bounded to the most recent `laterQueued`. */
export function enqueuePrefetch(key: string, run: () => Promise<unknown>): void {
  if (queue.some(item => item.key === key)) return;
  queue.push({ key, run, generation });
  if (queue.length > laterQueued) queue.shift();
  drain();
}

/** Drops queued background prefetches when signing out or switching accounts. */
export function clearPrefetchQueue(): void {
  queue.length = 0;
  generation += 1;
}
