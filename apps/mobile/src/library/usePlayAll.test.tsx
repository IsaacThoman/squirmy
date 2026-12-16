// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type LibrarySort, type Page, type TrackSummary } from '@squirmy/contracts';
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '../../test/render';
import { track } from '../library-store/testRows';
import { maxPlayed } from './loadAll';
import { usePlayAll } from './usePlayAll';
import { playbackStatus } from '../player/usePlaybackStatus';

const context = vi.hoisted(() => ({ api: {}, prime: vi.fn() }));
vi.mock('../account/AccountProvider', () => ({ useSignedInApi: () => context.api }));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => null }));
vi.mock('../data/library', () => ({ useTrackStore: () => ({ prime: context.prime }) }));
vi.mock('../player/usePlaybackStatus', () => ({ playbackStatus: { report: vi.fn() } }));

const earlier = track('one', null);
const selected = track('two', null);
const next = track('three', null);
const items = [...Array<TrackSummary>(maxPlayed).fill(earlier), selected];

function page(fetchPage: () => Promise<Page<TrackSummary>>, all?: TrackSummary[], windowSize?: number) {
  const client = new QueryClient();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => usePlayAll({
    list: { items, all, hasNextPage: true, data: { pages: [{ items, nextCursor: 'after' }] } },
    tracksOf: rows => [...rows], fetchPage, windowSize,
  }), { wrapper });
}

afterEach(() => vi.clearAllMocks());

it('keeps a selection past the command limit in a synced list', () => {
  const fetch = vi.fn();
  const { result } = page(fetch, [...items, next]);
  const play = vi.fn();
  result.current.run(maxPlayed, false, play);
  expect(play.mock.calls[0]![0].slice(maxPlayed)).toEqual([selected, next]);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps the selected index and the following page when reading from the server', async () => {
  const { result } = page(async () => ({ items: [next], nextCursor: null }));
  const play = vi.fn();
  await act(async () => result.current.run(maxPlayed, false, play));
  expect(play.mock.calls[0]![0].slice(maxPlayed)).toEqual([selected, next]);
  expect(context.prime).toHaveBeenCalledOnce();
});

it('honours the latest tap and stops requesting pages for a selection it replaced', async () => {
  const pending = Promise.withResolvers<Page<TrackSummary>>();
  const fetch = vi.fn().mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ items: [next], nextCursor: null });
  const { result } = page(fetch, undefined, 300);
  const first = vi.fn();
  const second = vi.fn();
  act(() => {
    result.current.run(maxPlayed - 1, false, first);
    result.current.run(maxPlayed - 1, false, first);
  });
  expect(fetch).toHaveBeenCalledOnce();
  await act(async () => result.current.run(maxPlayed, false, second));
  expect(second).toHaveBeenCalledOnce();
  expect(result.current.busy).toBeNull();
  await act(async () => pending.resolve({ items: [next], nextCursor: 'another' }));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(first).not.toHaveBeenCalled();
  expect(context.prime).toHaveBeenCalledOnce();
});

it.each([
  { change: 'a new sort', sort: 'artist', song: selected },
  { change: 'a new sort with the same first song', sort: 'artist', song: earlier },
  { change: 'a list update', sort: 'title', song: selected },
] as const)('honours a second tap at the same index after $change', async ({ sort, song }) => {
  const client = new QueryClient();
  const pending = Promise.withResolvers<Page<TrackSummary>>();
  const fetchPage = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ items: [next], nextCursor: null });
  const { result, rerender } = renderHook(({ row, order }: { row: TrackSummary; order: LibrarySort }) => usePlayAll({
    list: { items: [row], hasNextPage: true, data: { pages: [{ items: [row], nextCursor: 'after' }] } },
    tracksOf: rows => [...rows], fetchPage, windowSize: 300, sort: order,
  }), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    initialProps: { row: earlier, order: 'title' as LibrarySort },
  });
  const play = vi.fn();
  act(() => result.current.run(0, false, play));
  rerender({ row: { ...earlier, liked: true }, order: 'title' });
  act(() => result.current.run(0, false, play));
  expect(fetchPage).toHaveBeenCalledOnce();
  rerender({ row: song, order: sort });
  await act(async () => result.current.run(0, false, play));
  expect(play).toHaveBeenCalledExactlyOnceWith([song, next]);
  await act(async () => pending.resolve({ items: [earlier], nextCursor: 'unused' }));
  expect(fetchPage).toHaveBeenCalledTimes(2);
  expect(play).toHaveBeenCalledOnce();
  expect(result.current.busy).toBeNull();
});

it('keeps a cached selection when an earlier request fails', async () => {
  const pending = Promise.withResolvers<Page<TrackSummary>>();
  const { result } = page(() => pending.promise, undefined, 300);
  const play = vi.fn();
  act(() => result.current.run(maxPlayed, false, play));
  act(() => result.current.run(0, false, play));
  await act(async () => pending.reject(new Error('Server offline')));
  expect(play).toHaveBeenCalledOnce();
  expect(play.mock.calls[0]![0]).toHaveLength(300);
  expect(result.current.failed).toBeNull();
});

it('loads past unavailable songs to reject an oversized queue edit together', async () => {
  const fetch = vi.fn().mockResolvedValueOnce({ items: [next], nextCursor: 'more' })
    .mockResolvedValueOnce({ items: [next], nextCursor: null });
  const { result } = page(fetch);
  const add = vi.fn();
  let excluded = 0;
  await act(async () => result.current.enqueue(() => ++excluded > 2, add));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(add.mock.calls[0]![0]).toHaveLength(maxPlayed + 1);
});

it('leaves the queue alone if the full list could not be loaded', async () => {
  const { result } = page(async () => { throw new Error('Offline'); });
  const add = vi.fn();
  await act(async () => result.current.enqueue(song => song !== earlier, add));
  expect(add).not.toHaveBeenCalled();
  expect(playbackStatus.report).toHaveBeenCalledWith({ message: expect.stringContaining('Nothing was added') });
});

it('loads the same bounded window from the chosen row with or without scrolling first', async () => {
  const following = Array<TrackSummary>(300).fill(next);
  const fetch = vi.fn(async () => ({ items: following, nextCursor: 'unused' }));
  const cold = page(fetch, undefined, 300);
  const warm = page(fetch, [...items, ...following], 300);
  const play = vi.fn();
  await act(async () => cold.result.current.run(maxPlayed, false, play));
  warm.result.current.run(maxPlayed, false, play);
  expect(fetch).toHaveBeenCalledOnce();
  const first = play.mock.calls[0]![0];
  expect(first.length).toBe(maxPlayed + 300);
  expect(first[maxPlayed]).toBe(selected);
  expect(first).toEqual(play.mock.calls[1]![0]);
});

it('discards an old account’s pending page before requesting more or starting playback', async () => {
  const pending = Promise.withResolvers<Page<TrackSummary>>();
  const fetch = vi.fn(() => pending.promise);
  const { result, rerender } = page(fetch);
  const play = vi.fn();
  act(() => result.current.run(maxPlayed, false, play));
  context.api = {};
  rerender();
  await act(async () => pending.resolve({ items: [next], nextCursor: 'more' }));
  expect(fetch).toHaveBeenCalledOnce();
  expect(context.prime).not.toHaveBeenCalled();
  expect(play).not.toHaveBeenCalled();
});
