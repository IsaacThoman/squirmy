import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPrefetchQueue, enqueuePrefetch } from './prefetchQueue';

describe('prefetchQueue', () => {
  beforeEach(() => {
    clearPrefetchQueue();
  });

  it('drops queued prefetches when cleared on account switch or sign-out', async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const third = vi.fn(async () => undefined);
    const fourth = vi.fn(async () => undefined);

    enqueuePrefetch('album:1', () => first.promise);
    enqueuePrefetch('album:2', () => second.promise);
    enqueuePrefetch('album:3', third);
    enqueuePrefetch('album:4', fourth);

    clearPrefetchQueue();
    first.resolve();
    second.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(third).not.toHaveBeenCalled();
    expect(fourth).not.toHaveBeenCalled();

    // New prefetches after clearing still run normally.
    const next = vi.fn(async () => undefined);
    enqueuePrefetch('album:3', next);
    expect(next).toHaveBeenCalledOnce();
  });
});
