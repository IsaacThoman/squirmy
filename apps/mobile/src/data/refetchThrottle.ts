import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';

/** The shortest time between two refetches of one query that another device's changes cause. */
export const changeRefetchMs = 3000;

type Clock = {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (timer: unknown) => void;
};

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * Refetches the queries on screen that the server says changed, each at most once per
 * `intervalMs`. A library scan invalidates the library and Home every half second, and a
 * refetch of a long list asks again for every page it has loaded: refetching on each one kept
 * restarting those requests. The first change refetches at once; the ones after it within the
 * interval are gathered into one refetch at its end. A refetch already running is left to
 * finish, and one more follows it, since it may have started before the change. A query no
 * screen in front shows is only marked stale: it is read when it is shown again.
 */
export class ChangeRefetch {
  /** When each query was last refetched from here, by its hash. */
  private readonly last = new Map<string, number>();
  private readonly due = new Map<Query, unknown>();
  /** Whether a fetch has started since the last change this query still needs to read. */
  private readonly pending = new Map<Query, boolean>();
  private readonly unsubscribe: () => void;

  /** `shown`: whether a query is on screen (`isShownQuery`); the others are only marked stale. */
  constructor(
    private readonly client: QueryClient,
    private readonly shown: (queryHash: string) => boolean = () => true,
    private readonly intervalMs = changeRefetchMs,
    private readonly clock: Clock = systemClock,
  ) {
    this.unsubscribe = client.getQueryCache().subscribe(event => {
      const { query } = event;
      const started = this.pending.get(query);
      if (event.type === 'removed') {
        this.done(query);
        this.last.delete(query.queryHash);
      } else if (event.type === 'updated' && started !== undefined) {
        const { action } = event;
        if (action.type === 'fetch') this.pending.set(query, true);
        if (action.type === 'success' && !action.manual) {
          if (started) this.done(query);
          else {
            query.invalidate();
            if (query.isActive() && this.shown(query.queryHash)) this.schedule(query);
          }
        } else if (action.type === 'success' || action.type === 'setState') {
          // Local cache writes and cancelled fetches can also clear the invalidation.
          query.invalidate();
        }
      }
    });
  }

  changed(keys: readonly QueryKey[]): void {
    const matched = new Set<Query>();
    for (const queryKey of keys) {
      for (const query of this.client.getQueryCache().findAll({ queryKey })) matched.add(query);
    }
    for (const query of matched) {
      this.pending.set(query, false);
      query.invalidate();
      if (query.isActive() && this.shown(query.queryHash)) this.schedule(query);
    }
  }

  dispose(): void {
    this.unsubscribe();
    for (const timer of this.due.values()) this.clock.clearTimeout(timer);
    this.due.clear();
    this.pending.clear();
    this.last.clear();
  }

  private done(query: Query): void {
    this.pending.delete(query);
    if (this.due.has(query)) this.clock.clearTimeout(this.due.get(query));
    this.due.delete(query);
  }

  private schedule(query: Query): void {
    if (this.due.has(query)) return;
    const wait = (this.last.get(query.queryHash) ?? -Infinity) + this.intervalMs - this.clock.now();
    if (wait <= 0 && query.state.fetchStatus !== 'fetching') {
      this.refetch(query);
      return;
    }
    const timer = this.clock.setTimeout(() => {
      this.due.delete(query);
      // Hidden meanwhile: it stays stale and is read when shown.
      if (!query.isActive() || !this.shown(query.queryHash)) return;
      this.schedule(query);
    }, Math.max(wait, this.intervalMs / 2));
    this.due.set(query, timer);
  }

  private refetch(query: Query): void {
    this.last.set(query.queryHash, this.clock.now());
    void this.client.refetchQueries({ queryKey: query.queryKey, exact: true, type: 'active' }, { cancelRefetch: false });
  }
}
