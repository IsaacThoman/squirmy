// @vitest-environment jsdom
import type { SearchFilter, Viewer } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '../../test/render';
import { LibraryIndex } from '../library-store/model';
import { album, library, page, track } from '../library-store/testRows';
import { useLocalSearch } from './useLocalSearch';
import { useRecentSearches, useSearchList } from './useSearchList';

function accountStore() {
  const index = new LibraryIndex();
  index.loaded = true;
  return { index, serves: () => true, subscribe: index.subscribe, getVersion: () => index.version };
}
let store: ReturnType<typeof accountStore> | null;
const kept = { albums: new Set<string>(), artists: new Set<string>(), playlists: new Set<string>() };
const search = vi.fn((term: string) => ({ term, query: {} }));
const pages = vi.fn((term: string) => ({ term, query: {} }));
let offline = true;
let viewer: Viewer | null;
let downloaded: TrackSummary[];
const manager = { savedTrack: (id: string) => downloaded.find(track => track.id === id), tracks: () => downloaded, summary: () => ({ collections: [] }) };
vi.mock('../account/AccountProvider', () => ({ useAccountKey: () => 'recent-account' }));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => store }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline }) }));
vi.mock('../data/queries', () => ({
  useSearch: (term: string) => search(term),
  useSearchPages: (term: string) => pages(term),
}));
vi.mock('../downloads/DownloadsProvider', () => ({
  useViewer: () => viewer, useDownloadManager: () => manager, useKeptCollections: () => kept,
  useAvailability: () => ({ canPlay: () => false, offline, viewer }),
}));

beforeEach(() => {
  offline = true;
  viewer = null;
  store = accountStore();
  downloaded = [];
});

it('keeps results while refining a search but forgets them on returning to the landing page', () => {
  offline = false;
  const client = new QueryClient();
  const song = track('winter', 'dawn');
  const library = { artists: [], albums: [], tracks: [song], ranked: [{ type: 'track', id: song.id, score: 1 }] };
  search.mockReturnValueOnce({ term: 'winter', query: { data: { library } } });
  const { result, rerender } = renderHook((text: string) => useSearchList(text, 'all', { acrossScopes: true }), {
    initialProps: 'winter',
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  expect(result.current.items).toHaveLength(1);
  rerender('wintertime');
  expect(result.current.stale).toBe(true);
  expect(result.current.items).toHaveLength(1);
  rerender('');
  rerender('dawn');
  expect(result.current).toMatchObject({ items: null, pending: true, stale: false });
});

it('checks Recently Viewed against standalone downloads, then against the hydrated index', () => {
  const { index } = store!;
  const old = track('feed', 'abc');
  downloaded = [{ ...old, blocked: true }];
  index.loaded = false;
  const { result } = renderHook(() => useRecentSearches());
  act(() => { result.current.add({ type: 'track', track: old }); });
  expect(result.current.list).toEqual([]);
  act(() => { index.loaded = true; index.changed(); });
  expect(result.current.list).toEqual([{ type: 'track', track: downloaded[0] }]);
  act(() => { index.putTrack(track('feed', 'def', { explicit: true })); index.changed(); });
  expect(result.current.list).toEqual([{ type: 'track', track: { ...old, explicit: true } }]);
  act(() => { result.current.clear(); });
});

it('waits for current recording restrictions and keeps the downloaded album across block and unblock', () => {
  const client = new QueryClient();
  const index = store!.index;
  const saved = track('winter', 'single', { position: 2, disc: 3, inLibrary: false });
  const current = track('winter', 'dawn', { blocked: true, explicit: true, liked: true });
  downloaded = [saved];
  index.loaded = false;
  const { result, rerender } = renderHook((text: string) => useSearchList(text, 'track'), {
    initialProps: 'winter',
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  expect(result.current).toMatchObject({ items: [], pending: true });
  rerender('!!!');
  expect(result.current).toMatchObject({ items: [], pending: false });
  rerender('winter');
  act(() => { index.putTrack(current); index.loaded = true; index.changed(); });
  const refreshed = { ...current, album: saved.album, disc: saved.disc, position: saved.position };
  expect(result.current.items).toEqual([{ type: 'track', track: refreshed }]);
  expect(result.current.pending).toBe(false);
  act(() => { index.putTrack({ ...current, blocked: false }); index.changed(); });
  expect(result.current.items).toEqual([{ type: 'track', track: { ...refreshed, blocked: false } }]);
});

it('removes stale search matches on saved pages after a recording is retitled', () => {
  const client = new QueryClient();
  const saved = track('winter', 'single');
  const current = track('winter', 'dawn', { title: 'Spring', blocked: true });
  client.setQueryData(['likes', 'track'], { pages: [{ items: [saved] }] });
  store!.index.putTrack(current);
  const { result } = renderHook(() => useSearchList('winter', 'track'), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  expect(result.current.items).toEqual([]);
});

it.each(['all', 'library'] as const)('hides explicit songs before ranking offline %s results, including stale copies', scope => {
  const client = new QueryClient();
  const flagged = Array.from({ length: 50 }, (_, i) => track(`flagged-${i}`, null, { title: 'Snow', explicit: true }));
  const blocked = track('blocked', null, { title: 'Snow falls', blocked: true });
  const clean = track('clean', null, { title: 'Snow day', explicit: false });
  downloaded = [flagged[0]!];
  for (const song of [...flagged.slice(1), blocked, clean]) store!.index.putTrack(song);
  client.setQueryData(['likes', 'track'], { pages: [{ items: [{ ...flagged[0], explicit: null }] }] });
  viewer = { role: 'member', canAcquire: false, allowsExplicit: false };
  const { result, rerender } = renderHook(() => useLocalSearch('snow', scope, true), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  const allowed = [{ type: 'track', track: blocked }, { type: 'track', track: clean }];
  expect(result.current).toEqual(allowed);
  viewer = { ...viewer, allowsExplicit: true };
  rerender();
  expect(result.current).toHaveLength(50);
  expect(result.current?.[0]).toEqual({ type: 'track', track: flagged[0] });
  viewer = { ...viewer, allowsExplicit: false };
  rerender();
  expect(result.current).toEqual(allowed);
});

it('indexes a synced Library once across edits offline and resumes the current scope on reconnect', () => {
  const client = new QueryClient();
  const index = store!.index;
  const song = track('winter', 'dawn');
  const record = album('dawn', [song]);
  index.addSnapshotPage(page({ library: library([record.id]), tracks: [song], albums: [record] }));
  const read = vi.spyOn(index, 'libraryItems');
  const { result, rerender } = renderHook(({ text, filter }: { text: string; filter: SearchFilter }) => useSearchList(text, filter), {
    initialProps: { text: '', filter: 'all' as SearchFilter },
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  expect(read).not.toHaveBeenCalled();
  rerender({ text: 'dawn', filter: 'all' });
  expect(result.current.items).toContainEqual(expect.objectContaining({ type: 'album' }));
  client.setQueryData(['search', 'combined', 'dawn'], {});
  rerender({ text: 'winter', filter: 'track' });
  expect(result.current.items).toEqual([{ type: 'track', track: song }]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(search).toHaveBeenLastCalledWith('');
  expect(pages).toHaveBeenLastCalledWith('');
  act(() => { index.changed(); });
  expect(read).toHaveBeenCalledTimes(2);
  rerender({ text: 'winter', filter: 'credits' });
  expect(result.current.items).toEqual([]);
  expect(pages).toHaveBeenLastCalledWith('');
  offline = false;
  rerender({ text: 'winter', filter: 'credits' });
  expect(pages).toHaveBeenLastCalledWith('winter');
  expect(result.current.pending).toBe(true);
});

it('replaces the index when switching accounts, even with identical query text, library version and cache size', () => {
  const client = new QueryClient();
  const first = store!;
  const second = accountStore();
  const songs = [track('winter-one', null), track('winter-two', null)];
  first.index.addSnapshotPage(page({ library: library([]), tracks: [songs[0]!] }));
  second.index.addSnapshotPage(page({ library: library([]), tracks: [songs[1]!] }));
  expect(first.getVersion()).toBe(second.getVersion());
  const { result, rerender } = renderHook(() => useSearchList('winter', 'track'), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  expect(result.current.items).toEqual([{ type: 'track', track: songs[0] }]);
  client.clear();
  store = second;
  rerender();
  expect(result.current.items).toEqual([{ type: 'track', track: songs[1] }]);
  act(() => { first.index.changed(); });
  expect(result.current.items).toEqual([{ type: 'track', track: songs[1] }]);
  store = null;
  rerender();
  expect(result.current.items).toEqual([]);
});

it('shows fast synced library hits immediately online and appends broader catalog results underneath without moving them', () => {
  offline = false;
  const client = new QueryClient();
  const songs = Array.from({ length: 7 }, (_, i) => track(`winter-${i + 1}`, 'dawn', { title: `Winter ${i + 1}` }));
  for (const song of songs) store!.index.putTrack(song);
  const catalogHit = track('catalog-winter', 'other', { title: 'Winter' });

  let serverAnswer: { term: string; query: Record<string, unknown> } = { term: '', query: {} };
  search.mockImplementation(() => serverAnswer);

  const { result, rerender } = renderHook((text: string) => useSearchList(text, 'all'), {
    initialProps: 'winter',
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  // Stage 0: instant on-device synced hits (capped at 5) while server request is still in flight.
  expect(result.current.stale).toBe(false);
  expect(result.current.pending).toBe(true);
  expect(result.current.items).toHaveLength(5);
  const initialIds = result.current.items!.map(item => item.type === 'track' ? item.track.id : '');

  // Stage 1: server library arrives with catalogStatus pending; shown rows stay locked at the top.
  serverAnswer = {
    term: 'winter',
    query: {
      data: {
        library: {
          artists: [], albums: [], tracks: [...songs].reverse(),
          ranked: [...songs].reverse().map((s, i) => ({ type: 'track', id: s.id, score: 0.8 - i * 0.01 })),
        },
        catalog: null,
        catalogStatus: 'pending',
      },
    },
  };
  rerender('winter');
  expect(result.current.pending).toBe(true);
  expect(result.current.items!.map(item => item.type === 'track' ? item.track.id : '')).toEqual(initialIds);

  // Stage 2: catalog finishes with a higher-scoring hit; already-shown rows stay anchored and catalog appends underneath.
  serverAnswer = {
    term: 'winter',
    query: {
      data: {
        library: {
          artists: [], albums: [], tracks: [...songs].reverse(),
          ranked: [...songs].reverse().map((s, i) => ({ type: 'track', id: s.id, score: 0.8 - i * 0.01 })),
        },
        catalog: {
          artists: [], albums: [], tracks: [catalogHit],
          ranked: [{ type: 'track', id: catalogHit.id, score: 0.99 }],
        },
        catalogStatus: 'ready',
      },
    },
  };
  rerender('winter');
  expect(result.current.pending).toBe(false);
  const finalIds = result.current.items!.map(item => item.type === 'track' ? item.track.id : '');
  expect(finalIds.slice(0, 5)).toEqual(initialIds);
  expect(finalIds[5]).toBe(catalogHit.id);
  expect(finalIds).toHaveLength(8);
});
