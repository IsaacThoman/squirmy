/**
 * Values by key that components read one key at a time (`useSyncExternalStore` with
 * `get`): a change re-renders only the readers of the keys whose value changed, where a
 * context holding the map re-rendered every reader. `all` is the whole map, a new one only
 * when a value changed, for the few readers that need every key.
 */
export class KeyedValues<V> {
  private values: ReadonlyMap<string, V> = new Map();
  private readonly listeners = new Set<() => void>();

  get = (key: string): V | undefined => this.values.get(key);

  all = (): ReadonlyMap<string, V> => this.values;

  /** Sets the value of `key`, or forgets it (`undefined`). Readers hear of it only when it changed. */
  set(key: string, value: V | undefined): void {
    if (value === undefined ? !this.values.has(key) : this.values.get(key) === value) return;
    const next = new Map(this.values);
    if (value === undefined) next.delete(key);
    else next.set(key, value);
    this.values = next;
    this.notify();
  }

  /** Replaces every value. Readers hear of it only when something changed. */
  replace(entries: Iterable<readonly [string, V]>): void {
    const next = new Map(entries);
    if (next.size === this.values.size && [...next].every(([key, value]) => this.values.has(key) && this.values.get(key) === value)) return;
    this.values = next;
    this.notify();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify() {
    for (const listener of [...this.listeners]) listener();
  }
}
