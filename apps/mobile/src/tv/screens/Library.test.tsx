// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, type ReactNode, type Ref } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { LibraryScreen } from './Library';

const chrome = vi.hoisted(() => ({ isOpen: false, settling: false }));
const capabilities = vi.hoisted(() => ({ customMixes: true, playlistFolders: true }));
const folders = vi.hoisted(() => vi.fn(() => ({ data: [{ id: 'one', name: 'Folder' }] })));
vi.mock('../../library/capabilities', () => ({ useCapabilities: () => capabilities }));
vi.mock('react-native', () => {
  const host = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
  return {
    View: host, ScrollView: host, Text: host, StyleSheet: { create: (styles: unknown) => styles },
    TVFocusGuideView: ({ children, destinations, autoFocus }: { children?: ReactNode; destinations?: HTMLElement[]; autoFocus?: boolean }) =>
      createElement('div', { 'data-destination': destinations?.[0]?.textContent, 'data-guide': autoFocus }, children),
  };
});
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('../../data/queries', () => {
  const list = () => ({ data: {}, items: [] });
  return { useGenres: () => ({}), useLibraryItems: list, useLibraryList: list, useAllPlaylists: list, usePlaylistFolders: folders };
});
vi.mock('../../downloads/DownloadsProvider', () => ({}));
vi.mock('../../library/links', () => ({}));
vi.mock('../../library/shared', () => ({ likedCollection: () => ({ key: 'liked' }), recentCollection: () => ({ key: 'recent' }) }));
vi.mock('../../library/usePlayAll', () => ({}));
vi.mock('../../playback', () => ({}));
vi.mock('../../ui', () => ({ Icon: () => null }));
vi.mock('../Button', () => ({ SystemButton: ({ label }: { label?: string }) => createElement('button', null, label ?? 'Sort') }));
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
  folders.mockClear();
});

it.each([true, false])('gates Mixes and playlist folders when supported is %s', supported => {
  capabilities.customMixes = capabilities.playlistFolders = supported;
  const screen = render(createElement(LibraryScreen));
  expect(Boolean(screen.queryByRole('button', { name: 'Mixes' }))).toBe(supported);
  fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
  expect(folders).toHaveBeenCalledWith(supported);
  expect(Boolean(screen.queryByRole('button', { name: 'Folder' }))).toBe(supported);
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
