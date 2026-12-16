// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { playlist } from '../library-store/testRows';
import { playlistCollectionId, type CollectionDownload, type DownloadMark } from '../downloads/model';
import { CollectionTile } from './BrowseControls';
import { SearchList, type SearchListProps } from './SearchList';

const controls = vi.hoisted(() => ({
  children: ({ children }: { children?: ReactNode }) => children,
  spring: vi.fn((value: number) => value),
  download: vi.fn<(key: string) => CollectionDownload | undefined>(),
}));
vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  useWindowDimensions: () => ({ fontScale: 1 }),
  View: ({ children, pointerEvents, importantForAccessibility }: { children?: ReactNode; pointerEvents?: string; importantForAccessibility?: string }) =>
    <div data-pointer={pointerEvents} data-access={importantForAccessibility}>{children}</div>,
  Pressable: ({ accessibilityLabel, children }: { accessibilityLabel: string; children: ReactNode | ((state: { pressed: boolean }) => ReactNode) }) =>
    <button aria-label={accessibilityLabel}>{typeof children === 'function' ? children({ pressed: false }) : children}</button>,
}));
vi.mock('react-native-reanimated', () => ({
  default: {
    FlatList: ({ data, renderItem }: { data: { key: string }[]; renderItem: (row: { item: unknown }) => ReactNode }) =>
      data.map(item => <div key={item.key}>{renderItem({ item })}</div>),
  },
  useAnimatedScrollHandler: vi.fn(), useAnimatedStyle: vi.fn(), useSharedValue: (value: number) => ({ value }), withSpring: controls.spring,
}));
vi.mock('../material', () => ({
  Text: controls.children, gutter: 16, shape: {}, state: { pressed: 0.1 }, motion: { effects: {} },
  useM3Colors: () => ({}), typeStyle: () => ({}), withAlpha: vi.fn(), listPressDelay: 0,
}));
vi.mock('../theme', () => ({ createThemedStyles: () => () => ({}), radii: {}, unavailableOpacity: 0.5 }));
vi.mock('../MenuSheet', () => ({ useMenuSheet: () => ({}) }));
vi.mock('../data/artworkPreview', () => ({ useArtworkPreview: (artwork: unknown) => artwork }));
vi.mock('../ui', () => ({ Icon: ({ name }: { name: string }) => <span>{name}</span> }));
vi.mock('../downloads/DownloadsProvider', () => ({ useCollectionDownload: controls.download }));
vi.mock('../downloads/DownloadMarkIcon', () => ({ DownloadMarkIcon: ({ mark }: { mark: DownloadMark }) => <span>{mark.symbol}</span> }));
vi.mock('./ZoomLink', () => ({ ZoomLink: controls.children, ZoomSource: controls.children }));
vi.mock('./shared', () => ({ songRowLead: 0, CollectionCover: () => null, albumTypeLabels: {} }));
vi.mock('./songListRows', () => ({ rowCoverSize: 56, useSongListItems: () => ({ data: [] }) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  controls.download.mockReset();
  controls.spring.mockClear();
});

const saved: CollectionDownload = {
  state: 'done', done: 3, total: 3, failed: 0, unavailable: 0, retryable: false, progress: 1, bytes: 2048, wait: null, gone: false,
};

it('shows pin and download state together on a tile and distinguishes missing tracks from a complete download', () => {
  const tile = () => <CollectionTile title="Night drive" subtitle="Playlist" pinned size={130} cover={<div />} href="/" downloadId="id" />;
  const { rerender } = render(tile());
  expect(screen.getByRole('button', { name: 'Night drive, Pinned, Playlist' })).toBeTruthy();
  controls.download.mockReturnValue(saved);
  rerender(tile());
  expect(screen.getByRole('button', { name: 'Night drive, Pinned, Playlist, Downloaded' })).toBeTruthy();
  expect(screen.getByText('pin.fill')).toBeTruthy();
  expect(screen.getByText('arrow.down.circle.fill')).toBeTruthy();
  controls.download.mockReturnValue({ ...saved, state: 'incomplete', done: 2, unavailable: 1 });
  rerender(tile());
  expect(screen.getByRole('button', { name: /2 of 3 downloaded · 1 not available/ })).toBeTruthy();
  expect(screen.queryByText('arrow.down.circle.fill')).toBeNull();
  expect(screen.getByText('exclamationmark.circle')).toBeTruthy();
});

it('blocks touch and TalkBack immediately on stale Android results, delays the fade and restores both with the new answer', () => {
  vi.useFakeTimers();
  const item = playlist('evening', []);
  controls.download.mockReturnValue(saved);
  const props: SearchListProps = {
    active: true, shown: [{ type: 'playlist', playlist: item }], songs: { tracks: [], onPlay: vi.fn(), onTrackMenu: vi.fn() },
    onOpen: vi.fn(), link: () => '/', collectionDim: value => value, menuFor: () => [], onSelect: vi.fn(),
    onClearRecents: vi.fn(), stackHeading: false, stale: false, bottomInset: 0,
  };
  const { rerender } = render(<SearchList {...props} />);
  expect(controls.download).toHaveBeenCalledWith(playlistCollectionId(item.id));
  const row = screen.getByRole('button', { name: /Downloaded/ }).closest('[data-pointer]')!;
  expect(row.getAttribute('data-pointer')).toBe('auto');
  rerender(<SearchList {...props} stale />);
  expect(row.getAttribute('data-pointer')).toBe('none');
  expect(row.getAttribute('data-access')).toBe('no-hide-descendants');
  act(() => { vi.advanceTimersByTime(299); });
  expect(controls.spring.mock.lastCall?.[0]).toBe(1);
  act(() => { vi.advanceTimersByTime(1); });
  expect(controls.spring.mock.lastCall?.[0]).toBeLessThan(1);
  rerender(<SearchList {...props} />);
  expect(controls.spring.mock.lastCall?.[0]).toBe(1);
  expect(row.getAttribute('data-pointer')).toBe('auto');
  expect(row.getAttribute('data-access')).toBe('auto');
});
