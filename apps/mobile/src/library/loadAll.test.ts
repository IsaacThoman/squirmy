import type { TrackSummary } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import { loadRest, uniqueTracks } from './loadAll';

describe('loadRest', () => {
  it('fetches the pages after the loaded ones until the list ends', async () => {
    const fetchPage = vi.fn(async (cursor: string) => cursor === 'a'
      ? { items: [3, 4], nextCursor: 'b' }
      : { items: [5], nextCursor: null });
    expect(await loadRest([1, 2], 'a', fetchPage)).toEqual([1, 2, 3, 4, 5]);
    expect(fetchPage.mock.calls).toEqual([['a', 200], ['b', 200]]);
  });

  it('stops at the limit', async () => {
    const fetchPage = vi.fn(async () => ({ items: [3, 4, 5], nextCursor: 'more' }));
    expect(await loadRest([1, 2], 'a', fetchPage, 4)).toEqual([1, 2, 3, 4]);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('makes no request when everything is loaded', async () => {
    const fetchPage = vi.fn();
    expect(await loadRest([1], null, fetchPage)).toEqual([1]);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('stops on cancellation even when a page was already in memory', async () => {
    const controller = new AbortController();
    const fetchPage = vi.fn(async () => {
      controller.abort();
      return { items: [2], nextCursor: 'more' };
    });
    await expect(loadRest([1], 'a', fetchPage, 10, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(loadRest([1], 'b', fetchPage, 10, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});

describe('uniqueTracks', () => {
  it('keeps the first appearance of each track, in order', () => {
    const tracks = ['a', 'b', 'a', 'c', 'b'].map(id => ({ id }) as TrackSummary);
    expect(uniqueTracks(tracks).map(track => track.id)).toEqual(['a', 'b', 'c']);
    expect(uniqueTracks(tracks)[0]).toBe(tracks[0]);
  });
});
