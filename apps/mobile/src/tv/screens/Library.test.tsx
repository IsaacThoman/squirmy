// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, type ComponentProps, type ReactNode, type Ref } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { SystemButton } from '../Button';
import { LibraryScreen } from './Library';

const chrome = vi.hoisted(() => ({ isOpen: false, settling: false }));
const capabilities = vi.hoisted(() => ({ customMixes: true, playlistFolders: true, external: false, externalKind: '' }));
const folders = vi.hoisted(() => vi.fn(() => ({ data: [{ id: 'one', name: 'Folder' }] })));
const api = vi.hoisted(() => ({ catalog: { tracks: vi.fn() } }));
const playTracks = vi.hoisted(() => vi.fn());
vi.mock('../../account/AccountProvider', () => ({ useSignedInApi: () => api }));
vi.mock('../../library-store/hooks', () => ({ useLibraryStore: () => null }));
vi.mock('../../data/library', () => ({ useTrackStore: () => ({ prime: vi.fn() }) }));
vi.mock('../../player/usePlaybackStatus', () => ({ playbackStatus: { report: vi.fn() } }));
vi.mock('../../library/capabilities', async importOriginal => ({
  ...await importOriginal<typeof import('../../library/capabilities')>(), useCapabilities: () => capabilities,
}));
vi.mock('react-native', () => {
  const host = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
  return {
    View: host, ScrollView: host, Text: host, StyleSheet: { create: (styles: unknown) => styles },
    FlatList: ({ ListHeaderComponent }: { ListHeaderComponent: ReactNode }) => ListHeaderComponent,
    useWindowDimensions: () => ({ height: 1080 }),
    TVFocusGuideView: ({ children, destinations, autoFocus }: { children?: ReactNode; destinations?: HTMLElement[]; autoFocus?: boolean }) =>
      createElement('div', { 'data-destination': destinations?.[0]?.textContent, 'data-guide': autoFocus }, children),
  };
});
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('../../data/queries', () => {
  const list = () => ({ data: {}, items: [] });
  const useLibraryList = (kind: string, sort: string) => kind === 'tracks'
    ? { items: [{ id: sort }], hasNextPage: true, data: { pages: [{ nextCursor: 'after' }] } } : list();
  return { useGenres: () => ({}), useLibraryItems: list, useLibraryList, useAllPlaylists: list, usePlaylistFolders: folders };
});
vi.mock('../../downloads/DownloadsProvider', () => ({ useAvailability: () => ({ canPlay: () => true }) }));
vi.mock('../../library/links', () => ({}));
vi.mock('../../library/shared', () => ({ likedCollection: () => ({ key: 'liked' }), recentCollection: () => ({ key: 'recent' }) }));
vi.mock('../../playback', () => ({ usePlaybackActions: () => ({ playTracks }) }));
vi.mock('../../ui', () => ({ Icon: () => null }));
vi.mock('../Button', () => ({
  SystemButton: ({ label, accessibilityLabel, onPress, disabled, menu }: ComponentProps<typeof SystemButton>) => menu
    ? createElement('div', null, 'Sort', menu.actions.map(action =>
      createElement('button', { key: action.id, onClick: () => menu.onAction(action.id) }, action.title)))
    : createElement('button', { onClick: onPress, disabled }, label ?? accessibilityLabel),
}));
vi.mock('../Focusable', () => ({
  Focusable: ({ ref, accessibilityLabel, accessibilityState, onFocus, onBlur, onPress }: {
    ref: Ref<HTMLButtonElement>; accessibilityLabel: string; accessibilityState: { selected: boolean };
    onFocus: () => void; onBlur: () => void; onPress: () => void;
  }) => createElement('button', { ref, 'aria-pressed': accessibilityState.selected, onFocus, onBlur, onClick: onPress }, accessibilityLabel),
}));
vi.mock('../menus', () => ({ useEnsureOwnPlaylists: () => undefined }));
vi.mock('../OfflineMark', () => ({ OfflineMark: () => null }));
vi.mock('../Page', () => ({ Backdrop: () => null }));
vi.mock('../Sidebar', () => ({ TabRoot: ({ children }: { children: ReactNode }) => children, useSidebarChrome: () => chrome }));
vi.mock('../SongRow', () => ({}));
vi.mock('../pages/CollectionGrid', () => ({ CollectionGrid: ({ header }: { header: ReactNode }) => header, MoreSpinner: () => null }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  chrome.isOpen = chrome.settling = false;
  capabilities.customMixes = capabilities.playlistFolders = true;
  capabilities.external = false;
  capabilities.externalKind = '';
  vi.clearAllMocks();
});

it('plays only the newly sorted Songs when Play is pressed again before the first order loads', async () => {
  const pending = Promise.withResolvers<unknown>();
  api.catalog.tracks.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ items: [{ id: 'next' }], nextCursor: null });
  const screen = render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(LibraryScreen)));
  fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
  const play = screen.getByRole('button', { name: 'Play' });
  fireEvent.click(play);
  expect(play.textContent).toBe('Loading…');
  fireEvent.click(screen.getByRole('button', { name: 'Artist' }));
  expect(play.textContent).toBe('Play');
  fireEvent.click(play);
  await act(async () => pending.resolve({ items: [{ id: 'old' }], nextCursor: null }));
  expect(api.catalog.tracks.mock.calls.map(([request]) => request.sort)).toEqual(['recent', 'artist']);
  expect(playTracks).toHaveBeenCalledExactlyOnceWith([{ id: 'artist' }, { id: 'next' }], expect.anything());
});

it.each([true, false])('gates Mixes and playlist folders when supported is %s', supported => {
  capabilities.customMixes = capabilities.playlistFolders = supported;
  const screen = render(createElement(LibraryScreen));
  expect(Boolean(screen.queryByRole('button', { name: 'Mixes' }))).toBe(supported);
  fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
  expect(folders).toHaveBeenCalledWith(supported);
  expect(Boolean(screen.queryByRole('button', { name: 'Folder' }))).toBe(supported);
});

it.each(['subsonic', 'jellyfin', 'plex', 'emby'])('shows only supported library controls on %s', externalKind => {
  Object.assign(capabilities, { external: true, externalKind, customMixes: false, playlistFolders: false });
  const screen = render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(LibraryScreen)));
  expect(screen.queryByRole('button', { name: 'On this server' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Mixes' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
  expect(screen.queryByRole('button', { name: 'Folder' })).toBeNull();
  // Liked Songs is always present. Subsonic has no listening-history playlist.
  expect(screen.getByText(externalKind === 'subsonic' ? '1 playlist' : '2 playlists')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
  expect(Boolean(screen.queryByText('Sort'))).toBe(externalKind !== 'subsonic');
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
});

it('waits for sustained focus, cancels on blur and targets the selected category on return', () => {
  vi.useFakeTimers();
  const screen = render(createElement(LibraryScreen));
  const albums = screen.getByRole('button', { name: 'Albums' });
  const all = screen.getByRole('button', { name: 'All' });
  fireEvent.focus(albums);
  act(() => vi.advanceTimersByTime(219));
  expect(all.getAttribute('aria-pressed')).toBe('true');
  act(() => vi.advanceTimersByTime(1));
  expect(albums.getAttribute('aria-pressed')).toBe('true');
  fireEvent.blur(albums);
  fireEvent.focus(all);
  fireEvent.blur(all);
  act(() => vi.advanceTimersByTime(300));
  expect(albums.getAttribute('aria-pressed')).toBe('true');
  expect(albums.closest('[data-destination]')?.getAttribute('data-destination')).toBe('Albums');
  const header = screen.getByText('Sort').closest('[data-guide]');
  expect(header?.getAttribute('data-guide')).toBe('true');
  expect(header?.contains(screen.getByText('0 albums'))).toBe(true);
});

it('ignores focus while the sidebar opens and settles, including a pending switch', () => {
  vi.useFakeTimers();
  const screen = render(createElement(LibraryScreen));
  const albums = screen.getByRole('button', { name: 'Albums' });
  const all = screen.getByRole('button', { name: 'All' });
  fireEvent.click(albums);
  fireEvent.focus(all);
  chrome.isOpen = true;
  screen.rerender(createElement(LibraryScreen));
  act(() => vi.advanceTimersByTime(300));
  expect(albums.getAttribute('aria-pressed')).toBe('true');
  fireEvent.focus(all);
  act(() => vi.advanceTimersByTime(300));
  expect(albums.getAttribute('aria-pressed')).toBe('true');
  chrome.isOpen = false;
  chrome.settling = true;
  screen.rerender(createElement(LibraryScreen));
  fireEvent.focus(all);
  act(() => vi.advanceTimersByTime(300));
  expect(albums.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(all);
  expect(all.getAttribute('aria-pressed')).toBe('true');
});

it('cancels pending selection when the Library unmounts', () => {
  vi.useFakeTimers();
  const screen = render(createElement(LibraryScreen));
  fireEvent.focus(screen.getByRole('button', { name: 'Albums' }));
  expect(vi.getTimerCount()).toBe(1);
  screen.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
