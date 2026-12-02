import type { DehydratedState } from '@tanstack/react-query';
import { queryKeys } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { firstPagesOnly, isDetailKey, keptPages } from './cacheBudget';

const hour = 3600_000;
const now = 100 * hour;
const budget = { detailMaxAgeMs: 24 * hour, maxDetails: 2, maxDetailsLength: 100 };

function query(queryKey: unknown[], data: unknown, dataUpdatedAt = now) {
  return { queryKey, queryHash: JSON.stringify(queryKey), state: { data, dataUpdatedAt, status: 'success' } } as unknown as DehydratedState['queries'][number];
}

const state = (...queries: DehydratedState['queries']): DehydratedState => ({ queries, mutations: [] });

describe('firstPagesOnly', () => {
  it('keeps the first page of a list and nothing after it', () => {
    const pages = { pages: [{ items: [1] }, { items: [2] }, { items: [3] }], pageParams: [undefined, 'a', 'b'] };
    const [liked] = firstPagesOnly(state(query(['likes', 'track'], pages))).queries;
    expect(liked!.state.data).toEqual({ pages: [{ items: [1] }], pageParams: [undefined] });
  });

  it('leaves data that is not paged, and detail pages, as they are', () => {
    const home = query(['home'], { sections: [] });
    const album = query(['album', 'a'], { pages: [{}, {}], pageParams: [1, 2] });
    expect(firstPagesOnly(state(home, album)).queries).toEqual([home, album]);
  });
});

describe('keptPages', () => {
  const page = (hash: string, age: number, length = 10) => ({ hash, updatedAt: now - age, length });

  it('keeps the most recent pages, none older than the limit', () => {
    const kept = keptPages([page('old', 25 * hour), page('a', 3 * hour), page('b', hour), page('c', 2 * hour)], now, budget);
    expect(kept.map(item => item.hash)).toEqual(['b', 'c']);
  });

  it('keeps pages within their total length, skipping one too large for what is left', () => {
    const kept = keptPages([page('a', hour, 60), page('big', 2 * hour, 50), page('small', 3 * hour, 30)], now, { ...budget, maxDetails: 5 });
    expect(kept.map(item => item.hash)).toEqual(['a', 'small']);
  });
});

describe('isDetailKey', () => {
  it('tells pages of one item from lists', () => {
    expect([['album', 'x'], ['artist', 'x'], ['track', 'x'], ['playlists', 'x']].every(isDetailKey)).toBe(true);
    expect([['playlists', 'list'], ['likes', 'track'], ['home'], ['library', 'albums', 'recent']].some(isDetailKey)).toBe(false);
  });

  it('counts mixes as detail pages, by mix id and by seed', () => {
    expect([queryKeys.mix('mix'), queryKeys.similarMix('track', 'song'), queryKeys.similarMix('album', 'album')].every(isDetailKey)).toBe(true);
    expect(isDetailKey(queryKeys.home())).toBe(false);
  });
});
