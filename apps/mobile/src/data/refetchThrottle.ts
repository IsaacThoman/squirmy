import type { InfiniteData, Query, QueryClient, QueryKey } from '@tanstack/react-query';
import type { QueryVisibility } from '../screenVisibility';

/** The shortest time between two refetches of one front query that server changes cause. */
export const changeRefetchMs = 3000;
/** Trailing quiet delay before a warm hidden root tab refreshes a query in the background. */
export const warmRefetchDelayMs = 600;
/** Shortest interval between background refetches of a warm query during bursts (such as a scan). */
export const warmRefetchMs = 5000;
/** Calmer background delay/interval for Search's per-genre cover tiles, which rarely change on hearts. */
export const warmGenreCoverDelayMs = 1500;
export const warmGenreCoverMs = 15_000;

/** Queries that should not silently re-run while their tab is hidden. */
const noWarmRefetch = new Set(['search', 'lyrics', 'track']);
/** Deeply scrolled infinite lists wait for focus rather than refetching every cursor page off-screen. */
const maxWarmPages = 2;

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

type VisibilityLookup = (queryHash: string) => QueryVisibility | boolean;

const toVisibility = (value: QueryVisibility | boolean): QueryVisibility =>
  typeof value === 'boolean' ? (value ? 'front' : 'hidden') : value;

const isPaged = (data: unknown): data is InfiniteData<unknown> =>
  Boolean(data && typeof data === 'object' && Array.isArray((data as InfiniteData<unknown>).pages));

const isGenreCoverKey = (key: readonly unknown[]) =>
  key[0] === 'library' && key[1] === 'albums' && key[2] === 'genre' && key[4] === 'cover';

export function canWarmRefetch(query: Query): boolean {
  if (noWarmRefetch.has(String(query.queryKey[0]))) return false;
  if (isPaged(query.state.data) && query.state.data.pages.length > maxWarmPages) return false;
  return true;
}

/**
 * Refetches active queries that the server says changed, matched to their screen's visibility:
 * - `front` queries refetch at once on the first change, then at most once per `intervalMs`.
 * - `warm` queries (mounted hidden root tabs: Home, Library, Search) coalesce behind a short
 *   quiet delay and calmer interval so they stay up to date off-screen without hammering the
 *   server during bursts (such as library scans) or janking the front screen.
 * - `hidden` queries (frozen pushed screens) are only marked stale and refetch when shown again.
 */
export class ChangeRefetch {
  /** When each query was last refetched from here, by its hash. */
  private readonly last = new Map<string, number>();
  private readonly due = new Map<string, { query: Query; timer: unknown; warm: boolean }>();

  /** `visibility`: whether a query is `front`, `warm` or `hidden` (`queryVisibility`). */
  constructor(
    private readonly client: QueryClient,
    private readonly visibility: VisibilityLookup = () => 'front',
    private readonly intervalMs = changeRefetchMs,
    private readonly clock: Clock = systemClock,
  ) {}

  changed(keys: readonly QueryKey[]): void {
    const active = new Map<string, { query: Query; mode: 'front' | 'warm' }>();
    for (const queryKey of keys) {
      void this.client.invalidateQueries({ queryKey, refetchType: 'none' });
      for (const query of this.client.getQueryCache().findAll({ queryKey, type: 'active' })) {
        const mode = toVisibility(this.visibility(query.queryHash));
        if (mode === 'front') active.set(query.queryHash, { query, mode: 'front' });
        else if (mode === 'warm' && canWarmRefetch(query) && !active.has(query.queryHash)) active.set(query.queryHash, { query, mode: 'warm' });
      }
    }
    for (const { query, mode } of active.values()) {
      if (mode === 'front') this.scheduleFront(query);
      else this.scheduleWarm(query);
    }
  }

  /** Marks `keys` stale and refreshes only `warm` hidden root tabs, leaving `front` queries to the caller's optimistic state. */
  changedWarm(keys: readonly QueryKey[]): void {
    const warm = new Map<string, Query>();
    for (const queryKey of keys) {
      void this.client.invalidateQueries({ queryKey, refetchType: 'none' });
      for (const query of this.client.getQueryCache().findAll({ queryKey, type: 'active' })) {
        if (toVisibility(this.visibility(query.queryHash)) === 'warm' && canWarmRefetch(query)) warm.set(query.queryHash, query);
      }
    }
    for (const query of warm.values()) this.scheduleWarm(query);
  }

  /** Queues already-invalidated `warm` queries (for example after a reconnect) on the warm cadence. */
  warm(queries: Iterable<Query>): void {
    for (const query of queries) {
      if (query.isActive() && canWarmRefetch(query)) this.scheduleWarm(query);
    }
  }

  /**
   * Cancels pending background timers for queries whose screen just came to the front:
   * `showScreen` refetches any still-invalidated ones immediately, so these timers must not
   * trigger a duplicate fetch afterward.
   */
  promote(hashes: ReadonlySet<string>): void {
    const now = this.clock.now();
    for (const hash of hashes) {
      const pending = this.due.get(hash);
      if (pending) {
        this.clock.clearTimeout(pending.timer);
        this.due.delete(hash);
      }
      const query = this.client.getQueryCache().get(hash);
      if (query?.state.isInvalidated) this.last.set(hash, now);
    }
  }

  clear(): void {
    for (const { timer } of this.due.values()) this.clock.clearTimeout(timer);
    this.due.clear();
  }

  private scheduleFront(query: Query): void {
    const existing = this.due.get(query.queryHash);
    if (existing) {
      if (!existing.warm) return;
      this.clock.clearTimeout(existing.timer);
      this.due.delete(query.queryHash);
    }
    const wait = (this.last.get(query.queryHash) ?? -Infinity) + this.intervalMs - this.clock.now();
    if (wait <= 0 && query.state.fetchStatus !== 'fetching') {
      this.refetch(query);
      return;
    }
    const timer = this.clock.setTimeout(() => {
      this.due.delete(query.queryHash);
      const mode = toVisibility(this.visibility(query.queryHash));
      if (!query.isActive() || mode === 'hidden') return;
      if (mode === 'warm') {
        if (canWarmRefetch(query)) this.scheduleWarm(query);
        return;
      }
      this.scheduleFront(query);
    }, Math.max(wait, this.intervalMs / 2));
    this.due.set(query.queryHash, { query, timer, warm: false });
  }

  private scheduleWarm(query: Query): void {
    if (this.due.has(query.queryHash)) return;
    const genreCover = isGenreCoverKey(query.queryKey);
    const delayMs = genreCover ? warmGenreCoverDelayMs : warmRefetchDelayMs;
    const intervalMs = genreCover ? warmGenreCoverMs : Math.max(this.intervalMs, warmRefetchMs);
    const wait = (this.last.get(query.queryHash) ?? -Infinity) + intervalMs - this.clock.now();
    const afterMs = Math.max(delayMs, wait);
    const timer = this.clock.setTimeout(() => {
      this.due.delete(query.queryHash);
      if (!query.isActive() || !query.state.isInvalidated) return;
      const mode = toVisibility(this.visibility(query.queryHash));
      if (mode === 'hidden') return;
      if (mode === 'front') {
        this.scheduleFront(query);
        return;
      }
      if (!canWarmRefetch(query)) return;
      if (query.state.fetchStatus === 'fetching') {
        this.scheduleWarm(query);
        return;
      }
      this.refetch(query);
    }, afterMs);
    this.due.set(query.queryHash, { query, timer, warm: true });
  }

  private refetch(query: Query): void {
    this.last.set(query.queryHash, this.clock.now());
    void this.client.refetchQueries({ queryKey: query.queryKey, exact: true, type: 'active' }, { cancelRefetch: false });
  }
}
