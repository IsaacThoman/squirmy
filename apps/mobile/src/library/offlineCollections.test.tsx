// @vitest-environment jsdom
import { queryKeys } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DownloadsProvider, useAnyPlayable, useAvailabilityNow, useCanPlay, useKeptCollections } from '../downloads/DownloadsProvider';
import { playlistCollectionId } from '../downloads/model';
import { LibraryIndex } from '../library-store/model';
import { mix, page, playlist, track } from '../library-store/testRows';
import { playableFirst } from '../native/browseList';
import { mixCollection, playlistCollection, useCollectionDim } from './shared';
import { useOfflineView } from './useOfflineView';
import { songRows, playSongRow } from './rows';

const song = track('song', 'album');
const missing = track('missing', null);
const saved = playlist('saved', [missing, song]);
const daily = mix('daily', [song]);
const failed = playlist('failed', [missing]);
const failedId = playlistCollectionId(failed.id);
const failedRow = { id: failedId, kind: 'playlist', playlist: failed, trackIds: [missing.id] };
const link = () => '/' as const;
const list = playlistCollection(saved, link);
const suggestion = mixCollection(daily, link);
const unavailable = playlistCollection(failed, link);

let index: LibraryIndex;
let account: string;
const library = {
  get index() { return index; },
  subscribe: (listener: () => void) => index.subscribe(listener),
  getVersion: () => index.getVersion(),
};
let offline = true;
let downloaded = false;
let cached = true;
const files = new LibraryIndex();
const cache = {
  subscribe: files.subscribe, getFilesVersion: files.getVersion,
  savedTrack: () => cached ? song : undefined,
  tracks: () => cached ? [song] : [], has: (id: string) => cached && id === song.id,
  isBlocked: (_id: string) => false,
  summary: () => ({ count: cached ? 1 : 0 }),
};
const tracks = { prime: vi.fn(), onBlock: () => () => {}, recording: (_id: string): typeof song | undefined => undefined };
let blockedArtistIds: string[];
const manager = {
  subscribeFiles: files.subscribe, getFilesVersion: files.getVersion,
  savedTrack: (id: string) => downloaded && id === song.id ? song : undefined,
  setOptions: vi.fn(), setOnline: vi.fn(), start: vi.fn(), dispose: vi.fn(),
  tracks: () => [missing, song], isDownloaded: (id: string) => downloaded && id === song.id,
  summary: () => ({ count: downloaded ? 1 : 0, collections: [failedRow] }),
  collectionRow: (id: string) => id === failedId ? failedRow : undefined,
};

vi.mock('react-native', () => ({ Platform: { OS: 'android', isTV: false } }));
vi.mock('expo-router', () => ({}));
vi.mock('expo-haptics', () => ({}));
vi.mock('../account/AccountProvider', () => ({
  useSignedInApi: () => ({}), useAccountKey: () => account, useServerUrl: () => 'https://music.example',
  useAccount: () => ({ state: { status: 'signedIn', server: {}, user: { role: 'member', allowsExplicit: false, blockedArtistIds } } }),
}));
vi.mock('../data/accountStorage', () => ({ accountItem: () => ({ read: () => null }) }));
vi.mock('../data/library', () => ({ useTrackStore: () => tracks }));
vi.mock('../data/queries', () => ({ useUserSettings: () => ({}) }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline, onInvalidate: () => () => {} }) }));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => library }));
vi.mock('../player/engine', () => ({ supportedCodecs: vi.fn() }));
vi.mock('../streamingCache/context', () => ({ useStreamingCache: () => cache }));
vi.mock('../downloads/database', () => ({ downloadIndex: vi.fn(), downloadUsageAsync: async () => [] }));
vi.mock('../downloads/files', () => ({ downloadNetwork: () => ({ dispose: vi.fn() }), downloadFiles: vi.fn() }));
vi.mock('../downloads/manager', () => ({ DownloadManager: class { constructor() { return manager; } } }));
vi.mock('../theme', () => ({ createThemedStyles: () => () => ({}) }));
vi.mock('../dialog', () => ({}));
vi.mock('../ui', () => ({}));
vi.mock('./BrowseControls', () => ({}));
vi.mock('./collectionActions', () => ({}));
vi.mock('./SpecialCover', () => ({}));
vi.mock('./MadeCover', () => ({}));
vi.mock('./States', () => ({}));

function renderAvailability(client = new QueryClient(), labelOffline: true | 'search' = true) {
  const wrapper = ({ children }: PropsWithChildren) =>
    <QueryClientProvider client={client}><DownloadsProvider>{children}</DownloadsProvider></QueryClientProvider>;
  return renderHook(() => useCollectionDim({ labelOffline }), { wrapper });
}

beforeEach(() => {
  account = 'account';
  blockedArtistIds = [];
  offline = true;
  cached = true;
  downloaded = false;
  index = new LibraryIndex();
  index.addSnapshotPage(page({ tracks: [song, missing], playlists: [saved], mixes: [daily] }));
  index.loaded = true;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function useOfflineSongCount(tracks: readonly typeof song[], total: number) {
  return useOfflineView(tracks, total, 'playlist').detail?.text ?? null;
}

it('shows playable rows in place and keeps original numbers, credits and actions', () => {
  const entries = [missing, song, missing, song];
  const { result, rerender } = renderHook(() => useOfflineView(entries, 4, 'playlist'), { wrapper: DownloadsProvider });
  expect(result.current.only).toBeUndefined();
  expect(result.current.detail).toMatchObject({ text: '2 of 4 playable now', action: { label: 'Show' } });
  act(() => result.current.detail!.action!.onPress());
  expect(result.current.detail).toMatchObject({ text: '2 of 4 shown', action: { label: 'Show all' } });
  expect(result.current.summary).toContain('2 songs');
  const rows = songRows({ tracks: entries, only: result.current.only, numbered: true, addedByNames: ['X', 'Alex', 'Y', 'Jo'] });
  expect(rows.map(row => [row.index, row.addedByName])).toEqual([[1, 'Alex'], [3, 'Jo']]);
  expect(rows[1]?.number).toBe(song.position ?? 4);
  expect(rows[1]?.key).not.toBe(rows[0]?.key);
  const onPlay = vi.fn();
  playSongRow({ tracks: entries, onPlay, onTrackMenu: vi.fn() }, rows[1]!.index, { restartIfCurrent: () => false, continueFrom: vi.fn() });
  expect(onPlay).toHaveBeenCalledWith(3);
  act(() => result.current.detail!.action!.onPress());
  expect(result.current.only).toBeUndefined();
  act(() => result.current.detail!.action!.onPress());
  offline = false;
  rerender();
  expect(result.current).toEqual({ detail: null, only: undefined });
  offline = true;
  rerender();
  expect(result.current.only).toBeUndefined();
});

it('drops the filter when the only local copy is removed, and hides it for an entirely playable page', () => {
  const entries = [missing, song];
  const { result, rerender } = renderHook((rows: typeof entries) => useOfflineView(rows, rows.length, 'album'), { wrapper: DownloadsProvider, initialProps: entries });
  act(() => result.current.detail!.action!.onPress());
  expect(result.current.only?.has(song)).toBe(true);
  act(() => { cached = false; files.changed(); });
  expect(result.current).toEqual({ detail: { text: '0 of 2 playable now' }, only: undefined });
  act(() => { downloaded = true; files.changed(); });
  expect(result.current.only).toBeUndefined();
  rerender([song]);
  expect(result.current.detail).toEqual({ text: '1 of 1 playable now' });
});

it('keeps Show through a long recount without keeping old matches or their count', () => {
  vi.useFakeTimers();
  const other = track('other', 'album');
  vi.spyOn(cache, 'has').mockImplementation(id => cached && (id === song.id || id === other.id));
  const entries = [song, ...Array.from({ length: 400 }, () => missing), other];
  const { result, rerender } = renderHook((rows: typeof entries) => useOfflineView(rows, rows.length, 'playlist'),
    { wrapper: DownloadsProvider, initialProps: entries });
  act(() => { vi.runAllTimers(); });
  act(() => result.current.detail!.action!.onPress());
  expect(result.current.detail?.text).toBe('2 of 402 shown');
  act(() => { index.putTrack({ ...song, blocked: true }); index.changed(); });
  expect(result.current.only?.has(song)).toBe(false);
  expect(result.current.summary).toBeUndefined();
  act(() => { vi.advanceTimersToNextTimer(); files.changed(); vi.runAllTimers(); });
  act(() => { vi.runAllTimers(); });
  expect(result.current.detail?.text).toBe('1 of 402 shown');
  expect(result.current.only).toEqual(new Set([other]));
  // A local heart changes the row object and the list, but this is still the same page.
  const liked = { ...other, liked: true };
  rerender([...entries.slice(0, -1), liked]);
  act(() => { vi.runAllTimers(); });
  expect(result.current.only).toEqual(new Set([liked]));
  act(() => { cached = false; files.changed(); });
  act(() => { vi.runAllTimers(); });
  expect(result.current.detail?.text).toBe('0 of 402 playable now');
  act(() => { cached = true; files.changed(); });
  act(() => { vi.runAllTimers(); });
  expect(result.current.only).toBeUndefined();
});

it.each(['account', 'page', 'reconnect'] as const)('clears Show on a change of %s during a recount', change => {
  vi.useFakeTimers();
  const entries = [song, ...Array.from({ length: 400 }, () => missing)];
  const { result, rerender } = renderHook((id: string) => useOfflineView(entries, entries.length, id),
    { wrapper: DownloadsProvider, initialProps: 'first' });
  act(() => { vi.runAllTimers(); });
  act(() => result.current.detail!.action!.onPress());
  expect(result.current.only?.has(song)).toBe(true);
  act(() => { files.changed(); });
  act(() => { vi.advanceTimersToNextTimer(); });
  if (change === 'account') account = 'second';
  if (change === 'reconnect') offline = false;
  rerender(change === 'page' ? 'second' : 'first');
  expect(result.current.only).toBeUndefined();
  offline = true;
  rerender(change === 'page' ? 'second' : 'first');
  act(() => { vi.runAllTimers(); });
  expect(result.current.detail?.text).toBe('1 of 401 playable now');
  expect(result.current.only).toBeUndefined();
});

it('counts playlist entries that play now, including duplicate cached songs, as files and restrictions change', () => {
  const entries = [song, song, missing];
  const { result, rerender } = renderHook(() => useOfflineSongCount(entries, 3), { wrapper: DownloadsProvider });
  expect(result.current).toBe('2 of 3 playable now');
  act(() => { cached = false; files.changed(); });
  expect(result.current).toBe('0 of 3 playable now');
  act(() => { downloaded = true; files.changed(); });
  expect(result.current).toBe('2 of 3 playable now');
  act(() => { index.putTrack({ ...song, blocked: true }); index.changed(); });
  expect(result.current).toBe('0 of 3 playable now');
  act(() => { index.putTrack({ ...song, explicit: true }); index.changed(); });
  expect(result.current).toBe('0 of 3 playable now');
  offline = false;
  rerender();
  expect(result.current).toBeNull();
});

it('does no file lookups for incomplete, empty or online collections', () => {
  const read = vi.spyOn(cache, 'has');
  const { result, rerender } = renderHook(({ total, songs }) => useOfflineSongCount(songs, total),
    { wrapper: DownloadsProvider, initialProps: { total: 8, songs: [song] } });
  expect(result.current).toBeNull();
  rerender({ total: 0, songs: [] });
  expect(result.current).toBeNull();
  offline = false;
  rerender({ total: 1, songs: [song] });
  expect(result.current).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it('yields on large pages and never reports a stale or unfinished count', () => {
  vi.useFakeTimers();
  const read = vi.spyOn(cache, 'has');
  const long = Array.from({ length: 600 }, () => song);
  const { result, rerender, unmount } = renderHook((songs: typeof long) => useOfflineSongCount(songs, songs.length),
    { wrapper: DownloadsProvider, initialProps: long });
  expect(result.current).toBeNull();
  expect(read).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersToNextTimer(); });
  expect(read.mock.calls.length).toBeGreaterThan(0);
  expect(read.mock.calls.length).toBeLessThan(long.length);
  expect(result.current).toBeNull();
  act(() => { cached = false; files.changed(); });
  act(() => { vi.runAllTimers(); });
  expect(result.current).toBe('0 of 600 playable now');
  act(() => { cached = true; files.changed(); });
  expect(result.current).toBeNull();
  rerender([song]);
  act(() => { vi.runAllTimers(); });
  expect(result.current).toBe('1 of 1 playable now');
  rerender(long);
  unmount();
  read.mockClear();
  act(() => { vi.runAllTimers(); });
  expect(read).not.toHaveBeenCalled();
});

it('rechecks an old unblocked row at play time and refreshes row and collection buttons', () => {
  const { result } = renderHook(() => ({
    row: useCanPlay(song), collection: useAnyPlayable([song]), commands: useAvailabilityNow(),
  }), { wrapper: DownloadsProvider });
  const buttons = (allowed: boolean) => {
    expect(result.current.row).toBe(allowed);
    expect(result.current.collection).toBe(allowed);
    expect(result.current.commands.fileAllowed(song.id)).toBe(allowed);
    expect(result.current.commands.canPlay(song)).toBe(allowed);
  };
  buttons(true);
  act(() => { index.putTrack({ ...song, blocked: true }); index.changed(); });
  buttons(false);
  act(() => { index.putTrack({ ...song, explicit: true }); index.changed(); });
  buttons(false);
  act(() => { index.putTrack(song); index.changed(); });
  buttons(true);
  index = new LibraryIndex();
  index.loaded = true;
  downloaded = true;
  vi.spyOn(manager, 'savedTrack').mockReturnValue({ ...song, blocked: true });
  act(() => { files.changed(); });
  buttons(false);
});

it('ranks synced playlists and mixes with a cached song above a failed playlist download with no playable file', () => {
  const { result } = renderAvailability();
  const items = [unavailable, list, suggestion].map(result.current);
  expect(playableFirst(items)).toEqual([list, suggestion, { ...unavailable, dim: true, subtitle: 'Unavailable' }]);
  act(() => { cached = false; files.changed(); });
  expect(result.current(list).subtitle).toBe('Unavailable');
  expect(result.current(suggestion).subtitle).toBe('Unavailable');
  act(() => { downloaded = true; files.changed(); });
  expect(result.current(list)).toBe(list);
  expect(result.current(suggestion)).toBe(suggestion);
});

it('keeps an offline playlist recognizable and openable in mixed search results', () => {
  const { result, rerender } = renderAvailability(new QueryClient(), 'search');
  expect(result.current(unavailable)).toEqual({ ...unavailable, dim: true, subtitle: 'Playlist · Can’t play offline' });
  const summary = playlistCollection(playlist('unseen', [song]), link);
  expect(result.current(summary).subtitle).toBe('Playlist · Can’t play offline');
  expect(result.current(list)).toEqual({ ...list, subtitle: 'Playlist · 1 of 2 playable' });
  const incomplete = playlistCollection({ ...saved, trackCount: 5 }, link);
  expect(result.current(incomplete).subtitle).toBe('Playlist · Songs on device');
  const all = playlist('all', [song, song]);
  const long = playlist('long', Array.from({ length: 500 }, () => song));
  act(() => { index.addSnapshotPage(page({ playlists: [all, long] })); index.changed(); });
  expect(result.current(playlistCollection(all, link)).subtitle).toBe('Playlist · All playable');
  expect(result.current(playlistCollection(long, link)).subtitle).toBe('Playlist · Songs on device');
  act(() => { cached = false; files.changed(); });
  expect(result.current(list).subtitle).toBe('Playlist · Can’t play offline');
  offline = false;
  rerender();
  expect(result.current(list)).toBe(list);
});

it('uses an edited playlist page until sync catches up, even when the old list had no playable songs', () => {
  const client = new QueryClient();
  const detail = index.playlist(saved.id)!;
  const edited = { ...detail, updatedAt: '2026-12-01T10:00:00.000Z' };
  index.putPlaylist(playlist('saved', [missing]));
  client.setQueryData(queryKeys.playlist(saved.id), edited);
  const { result } = renderAvailability(client, 'search');
  expect(result.current(list).subtitle).toBe('Playlist · 1 of 2 playable');
  // An older tile can't supply the denominator for the edited page.
  expect(result.current(playlistCollection(playlist('saved', [missing]), link)).subtitle).toBe('Playlist · Songs on device');

  // The next pull is newer than the page, even if the cache was written more recently.
  act(() => {
    index.putPlaylist(playlist('saved', [missing, missing], { updatedAt: '2026-12-02T10:00:00.000Z' }));
    index.changed();
  });
  expect(result.current(list).subtitle).toBe('Playlist · Can’t play offline');
});

it('rechecks a late playlist edit while offline and counts only complete lists', () => {
  const client = new QueryClient();
  const detail = index.playlist(saved.id)!;
  const { result } = renderAvailability(client, 'search');
  expect(result.current(list).subtitle).toBe('Playlist · 1 of 2 playable');
  const key = queryKeys.playlist(saved.id);
  act(() => { client.setQueryData(key, { ...detail, updatedAt: '2026-12-01T10:00:00.000Z', trackCount: 0, items: [] }); });
  expect(result.current(list).subtitle).toBe('Playlist · Can’t play offline');
  act(() => { client.setQueryData(key, { ...detail, updatedAt: '2026-12-02T10:00:00.000Z', trackCount: 3 }); });
  expect(result.current(list).subtitle).toBe('Playlist · Songs on device');
  act(() => { client.setQueryData(key, { ...detail, updatedAt: '2026-12-03T10:00:00.000Z', items: [detail.items[1]!, detail.items[1]!] }); });
  expect(result.current(list).subtitle).toBe('Playlist · All playable');
  act(() => { index.putTrack({ ...song, blocked: true }); index.changed(); });
  expect(result.current(list).subtitle).toBe('Playlist · Can’t play offline');
});

it('uses a complete page at the same revision while waiting for song rows or a removal to settle', () => {
  const client = new QueryClient();
  const detail = index.playlist(saved.id)!;
  const key = queryKeys.playlist(saved.id);
  index.tracks.delete(saved.items[0]!.key);
  const { result } = renderAvailability(client, 'search');
  expect(result.current(list).subtitle).toBe('Playlist · Songs on device');
  act(() => { client.setQueryData(key, detail); });
  expect(result.current(list).subtitle).toBe('Playlist · 1 of 2 playable');
  // The optimistic removal updates the list and its size before the server timestamp.
  act(() => { client.setQueryData(key, { ...detail, trackCount: 1, items: [detail.items[0]!] }); });
  expect(result.current(list).subtitle).toBe('Playlist · Can’t play offline');
  act(() => { client.removeQueries({ queryKey: key }); });
  expect(result.current(list).subtitle).toBe('Playlist · Songs on device');
});

it('follows synced track changes and applies the same viewing restrictions as playback', () => {
  const { result, rerender } = renderAvailability();
  act(() => { index.putTrack({ ...song, blocked: true }); index.changed(); });
  expect(result.current(list).dim).toBe(true);
  act(() => { index.putTrack({ ...song, explicit: true }); index.changed(); });
  expect(result.current(suggestion).dim).toBe(true);
  offline = false;
  rerender();
  expect(result.current(unavailable)).toBe(unavailable);
});

it('requires at least one allowed song before showing a saved album or artist as playable', () => {
  const client = new QueryClient();
  const { result } = renderHook(() => useKeptCollections(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}><DownloadsProvider>{children}</DownloadsProvider></QueryClientProvider>,
  });
  const check = (allowed: boolean) => {
    expect(result.current.albums.has(song.album!.id)).toBe(allowed);
    expect(result.current.artists.has(song.artists[0]!.id)).toBe(allowed);
  };
  check(true);
  act(() => { index.putTrack({ ...song, blocked: true }); index.changed(); });
  check(false);
  act(() => { index.putTrack({ ...song, explicit: true }); index.changed(); });
  check(false);
  act(() => { index.putTrack(song); index.changed(); });
  check(true);
});

it('uses the cached pages before the synced library loads, even for a stream saved without its summary', () => {
  const client = new QueryClient();
  client.setQueryData(queryKeys.mix(daily.id), index.mix(daily.id));
  client.setQueryData(queryKeys.playlist(saved.id), index.playlist(saved.id));
  index.loaded = false;
  vi.spyOn(cache, 'tracks').mockReturnValue([]);
  const { result } = renderAvailability(client);
  expect(result.current(list)).toBe(list);
  expect(result.current(suggestion)).toBe(suggestion);
  expect(result.current(unavailable).subtitle).toBe('Unavailable');
});

it.each([true, false])('checks the queue summary for a stream with no library or saved metadata (offline: %s)', disconnected => {
  offline = disconnected;
  cached = disconnected;
  index = new LibraryIndex();
  index.loaded = true;
  vi.spyOn(cache, 'savedTrack').mockReturnValue(undefined);
  const recording = vi.spyOn(tracks, 'recording').mockReturnValue(song);
  const { result, rerender } = renderHook(useAvailabilityNow, { wrapper: DownloadsProvider });
  expect(result.current.fileAllowed(song.id)).toBe(true);

  blockedArtistIds = [song.artists[0]!.id];
  rerender();
  expect(result.current.fileAllowed(song.id)).toBe(false);
  blockedArtistIds = [];
  rerender();
  expect(result.current.fileAllowed(song.id)).toBe(true);
  recording.mockReturnValue({ ...song, explicit: true });
  expect(result.current.fileAllowed(song.id)).toBe(false);
  // The library can have fresher metadata than an old queue entry.
  index.putTrack(song);
  expect(result.current.fileAllowed(song.id)).toBe(true);
});

it('keeps a confirmed block on a stream without a summary out of search, counts and the file resolver', () => {
  const client = new QueryClient();
  client.setQueryData(queryKeys.playlist(saved.id), index.playlist(saved.id));
  index.loaded = false;
  vi.spyOn(cache, 'tracks').mockReturnValue([]);
  vi.spyOn(cache, 'savedTrack').mockReturnValue(undefined);
  vi.spyOn(tracks, 'recording').mockReturnValue(song);
  const blocked = vi.spyOn(cache, 'isBlocked').mockReturnValue(true);
  const entries = [song, missing];
  const { result } = renderHook(() => ({
    kept: useKeptCollections(), count: useOfflineSongCount(entries, 2), availability: useAvailabilityNow(),
  }), { wrapper: ({ children }) => <QueryClientProvider client={client}><DownloadsProvider>{children}</DownloadsProvider></QueryClientProvider> });
  expect(result.current.kept.playlists.has(saved.id)).toBe(false);
  expect(result.current.count).toBe('0 of 2 playable now');
  expect(result.current.availability.fileAllowed(song.id)).toBe(false);
  act(() => { blocked.mockReturnValue(false); files.changed(); });
  expect(result.current.kept.playlists.has(saved.id)).toBe(true);
  expect(result.current.count).toBe('1 of 2 playable now');
  expect(result.current.availability.fileAllowed(song.id)).toBe(true);
});

it('shares one offline file scan across visible rails, keeping library checks fresh and account providers isolated', () => {
  const scan = vi.spyOn(cache, 'tracks');
  const client = new QueryClient();
  const renderRails = () => renderHook(() => [useKeptCollections(), useKeptCollections(), useKeptCollections()], {
    wrapper: ({ children }) => <QueryClientProvider client={client}><DownloadsProvider>{children}</DownloadsProvider></QueryClientProvider>,
  });
  const view = renderRails();
  scan.mockClear();
  act(() => { files.changed(); });
  expect(scan).toHaveBeenCalledTimes(1);
  expect(view.result.current.every(row => row.playlists.has(saved.id))).toBe(true);
  act(() => { index.putTrack({ ...song, blocked: true }); index.changed(); });
  expect(view.result.current.some(row => row.playlists.has(saved.id))).toBe(false);
  expect(scan).toHaveBeenCalledTimes(1);
  view.rerender();
  expect(scan).toHaveBeenCalledTimes(1);
  renderRails();
  expect(scan.mock.calls.length).toBeGreaterThan(1);
});

it('checks only the lists in use, stopping after the first playable song without composing pages', () => {
  const long = playlist('long', Array(10_000).fill(song));
  index.putPlaylist(long);
  const read = vi.spyOn(index.tracks, 'get');
  const { result, rerender } = renderAvailability();
  expect(read).not.toHaveBeenCalled();
  result.current(playlistCollection(long, link));
  rerender();
  result.current(playlistCollection(long, link));
  expect(read).toHaveBeenCalledTimes(1);
});
