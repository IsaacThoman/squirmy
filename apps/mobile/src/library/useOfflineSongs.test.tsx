// @vitest-environment jsdom
import { queryKeys, type LibrarySort, type TrackSummary } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '../../test/render';
import { canPlay } from '../downloads/model';
import { LibraryIndex } from '../library-store/model';
import { library, page, playlist, track } from '../library-store/testRows';
import { createScreenShown, ScreenShownContext, setScreenShown } from '../screenVisibility';
import { useOfflineSongs } from './useOfflineSongs';

function accountStore() {
  const index = new LibraryIndex();
  index.loaded = true;
  return { index, subscribe: index.subscribe, getVersion: index.getVersion };
}
let store: ReturnType<typeof accountStore>;
let downloads: TrackSummary[];
let streams: TrackSummary[];
const manager = { tracks: vi.fn(() => downloads), isDownloaded: (id: string) => downloads.some(song => song.id === id) };
const cache = { tracks: vi.fn(() => streams) };
const trackStore = { prime: vi.fn() };
const viewer = { role: 'member' as const, canAcquire: false, allowsExplicit: false, blockedArtistIds: ['blocked'] };
const availability = {
  viewer,
  downloaded: manager.isDownloaded,
  canPlay: (song: TrackSummary) => canPlay(song, {
    offline: true, viewer, onDevice: id => manager.isDownloaded(id) || streams.some(track => track.id === id),
  }),
};
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => store }));
vi.mock('../data/library', () => ({ useTrackStore: () => trackStore }));
vi.mock('../downloads/DownloadsProvider', () => ({ useDownloadManager: () => manager, useAvailability: () => availability }));
vi.mock('../streamingCache/context', () => ({ useStreamingCache: () => cache }));

beforeEach(() => {
  store = accountStore();
  downloads = [];
  streams = [];
  vi.clearAllMocks();
});

function renderSongs(cached: TrackSummary[] = [], client = new QueryClient(), shown = createScreenShown(true)) {
  return renderHook(({ sort, enabled }: { sort: LibrarySort; enabled: boolean }) => useOfflineSongs(cached, sort, enabled), {
    initialProps: { sort: 'recent' as LibrarySort, enabled: true },
    wrapper: ({ children }) => <QueryClientProvider client={client}><ScreenShownContext value={shown}>{children}</ScreenShownContext></QueryClientProvider>,
  });
}

it('fills an empty Songs cache when the device library arrives, excluding unrelated playlist entries', () => {
  const { index } = store;
  const liked = track('liked', null, { liked: true });
  const first = track('first', 'album');
  const extra = track('extra', null, { inLibrary: false });
  const kept = track('kept', null, { inLibrary: false });
  const list = playlist('mix', [extra, kept, first]);
  downloads = [kept];
  streams = [first, extra];
  index.loaded = false;
  const { result } = renderSongs();
  expect(result.current).toEqual({ tracks: [], queue: [], loading: true });
  expect(trackStore.prime).not.toHaveBeenCalled();
  act(() => {
    index.addSnapshotPage(page({
      library: library([list.id]), playlists: [list], tracks: [liked, extra, first, track('first', 'other'), kept],
    }));
    index.loaded = true;
    index.changed();
  });
  expect(result.current?.tracks.map(row => row.id)).toEqual([first.id, kept.id, liked.id]);
  expect(trackStore.prime).toHaveBeenLastCalledWith(result.current?.tracks.slice(0, 2));
  act(() => { index.putTrack({ ...liked, inLibrary: false, liked: false }); index.changed(); });
  expect(result.current?.tracks.map(row => row.id)).toEqual([first.id, kept.id]);
});

it('keeps server order within availability groups and applies current restrictions to old copies', () => {
  const missing = track('missing', null);
  const blocked = track('blocked', null, { blocked: true });
  const artist = track('artist', null, { artists: [{ id: 'blocked', name: 'Blocked' }] });
  const explicit = track('explicit', null, { explicit: true });
  const saved = track('saved', null);
  const cached = track('cached', null);
  downloads = [saved, { ...blocked, blocked: false }, explicit, artist];
  streams = [cached];
  store.index.putTrack(blocked);
  const { result } = renderSongs([missing, cached, artist, ...downloads]);
  expect(result.current?.tracks).toEqual([cached, saved, missing, artist, blocked, explicit]);
  expect(trackStore.prime).toHaveBeenCalledExactlyOnceWith([cached, saved, artist, blocked]);
});

it('uses standalone file restrictions before saved pages without losing album or membership', () => {
  const client = new QueryClient();
  const standalone = track('standalone', 'album');
  const unblocked = track('unblocked', 'album', { blocked: true });
  const explicit = track('explicit', null);
  const artist = track('artist', null);
  const synced = track('synced', null);
  store.index.putTrack(synced);
  downloads = [
    { ...standalone, blocked: true, album: null },
    { ...synced, blocked: true },
  ];
  streams = [
    standalone,
    { ...unblocked, blocked: false, album: null, inLibrary: false },
    { ...explicit, explicit: true },
    { ...artist, artists: [{ id: 'blocked', name: 'Blocked' }] },
  ];
  client.setQueryData([...queryKeys.libraryTracks(), 'list', 'title'], { pages: [{ items: [explicit, artist], nextCursor: null }] });
  const { result } = renderSongs([standalone, unblocked, synced], client);
  const restored = { ...unblocked, blocked: false };
  const blocked = { ...standalone, blocked: true };
  expect(result.current?.tracks).toEqual([restored, synced, blocked, streams[2], streams[3]]);
  expect(trackStore.prime).toHaveBeenCalledExactlyOnceWith([restored, synced, blocked, streams[3]]);
});

it('sorts the playable and unavailable groups by title or artist, including pages saved in other orders', () => {
  const client = new QueryClient();
  const first = track('one', null, { title: 'The Fir', artistCredit: 'Willow' });
  const second = track('two', null, { title: 'Oak', artistCredit: 'The Elm' });
  downloads = [second, first];
  const old = [track('other', null, { title: 'Ash' }), track('third', null, { title: 'A Birch', artistCredit: 'Ash' })];
  client.setQueryData([...queryKeys.libraryTracks(), 'list', 'recent'], { pages: [{ items: old, nextCursor: null }] });
  const { result, rerender } = renderSongs([], client);
  rerender({ sort: 'title', enabled: true });
  expect(result.current?.tracks).toEqual([first, second, old[0], old[1]]);
  rerender({ sort: 'artist', enabled: true });
  expect(result.current?.tracks).toEqual([second, first, old[1], old[0]]);
});

it('defers work while covered or disabled, and drops a previous account at equal store versions', () => {
  const previous = store;
  const first = track('first', null);
  previous.index.putTrack(first);
  const walk = vi.spyOn(previous.index.tracks, 'values');
  const shown = createScreenShown(false);
  const { result, rerender } = renderSongs([], new QueryClient(), shown);
  expect(walk).not.toHaveBeenCalled();
  expect(manager.tracks).not.toHaveBeenCalled();
  act(() => setScreenShown(shown, true));
  expect(result.current?.tracks).toEqual([first]);
  rerender({ sort: 'recent', enabled: true });
  expect(walk).toHaveBeenCalledOnce();
  store = accountStore();
  const next = track('next', null);
  store.index.putTrack(next);
  rerender({ sort: 'recent', enabled: true });
  expect(result.current?.tracks).toEqual([next]);
  rerender({ sort: 'recent', enabled: false });
  act(() => { previous.index.changed(); store.index.changed(); });
  expect(result.current).toBeUndefined();
  expect(manager.tracks).toHaveBeenCalledTimes(2);
});
