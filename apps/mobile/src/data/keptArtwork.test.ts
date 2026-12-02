import { describe, expect, it, vi } from 'vitest';
import { KeptArtwork, type ArtworkKeeper } from './keptArtwork';

function keeper() {
  const listeners = new Set<() => void>();
  const art = new Map<string, string>();
  let version = 0;
  const value: ArtworkKeeper & { keep(id: string): void; drop(id: string): void; tick(): void; listeners: number } = {
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getArtVersion: () => version,
    artworkUri: id => art.get(id) ?? null,
    keep(id) {
      art.set(id, `file:///${id}.webp`);
      version += 1;
      this.tick();
    },
    drop(id) {
      art.delete(id);
      version += 1;
      this.tick();
    },
    tick: () => listeners.forEach(listener => listener()),
    get listeners() {
      return listeners.size;
    },
  };
  return value;
}

describe('KeptArtwork', () => {
  it('tells only the covers whose copy changed, and nothing on a progress tick', () => {
    const downloads = keeper();
    const store = new KeptArtwork();
    store.setKeepers([downloads]);
    const a = vi.fn();
    const b = vi.fn();
    store.subscribe('a', a);
    store.subscribe('b', b);
    downloads.tick();
    expect(a).not.toHaveBeenCalled();
    downloads.keep('a');
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    expect(store.uri('a')).toBe('file:///a.webp');
    downloads.drop('a');
    expect(a).toHaveBeenCalledTimes(2);
    expect(store.uri('a')).toBeNull();
  });

  it('prefers a download to a cached copy, and listens once to each keeper', () => {
    const downloads = keeper();
    const cache = keeper();
    const store = new KeptArtwork();
    store.setKeepers([downloads, cache]);
    const stops = Array.from({ length: 20 }, () => store.subscribe('a', () => undefined));
    expect(downloads.listeners).toBe(1);
    expect(cache.listeners).toBe(1);
    cache.keep('a');
    expect(store.uri('a')).toBe('file:///a.webp');
    stops.forEach(stop => stop());
    store.dispose();
    expect(downloads.listeners).toBe(0);
  });

  it('tells covers with a copy when the connection goes, and no others', () => {
    const downloads = keeper();
    const store = new KeptArtwork();
    store.setKeepers([downloads]);
    downloads.keep('a');
    const a = vi.fn();
    const b = vi.fn();
    store.subscribe('a', a);
    store.subscribe('b', b);
    store.setOffline(true);
    expect(store.isOffline()).toBe(true);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    store.setOffline(true);
    expect(a).toHaveBeenCalledTimes(1);
  });

  it('looks again when it follows new keepers', () => {
    const store = new KeptArtwork();
    const a = vi.fn();
    store.subscribe('a', a);
    const downloads = keeper();
    downloads.keep('a');
    store.setKeepers([downloads]);
    expect(a).toHaveBeenCalledTimes(1);
    expect(store.uri('a')).toBe('file:///a.webp');
  });

  it('tells a list of many covers when any is kept or dropped, or the connection changes, and not on a tick', () => {
    const downloads = keeper();
    const store = new KeptArtwork();
    store.setKeepers([downloads]);
    const all = vi.fn();
    const stop = store.subscribeAll(all);
    const before = store.version();
    downloads.tick();
    expect(all).not.toHaveBeenCalled();
    downloads.keep('a');
    expect(all).toHaveBeenCalledTimes(1);
    store.setOffline(true);
    store.setOffline(true);
    expect(all).toHaveBeenCalledTimes(2);
    expect(store.version()).toBe(before + 2);
    stop();
    downloads.drop('a');
    expect(all).toHaveBeenCalledTimes(2);
  });
});
