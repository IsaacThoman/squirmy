// @vitest-environment jsdom
import type { MixSummary } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '../test/render';
import { LibraryScreen } from './Library';
import type { TitleMenuProps } from './library/BrowseControls';
import type { Collection } from './library/collections';
import type { LibraryListProps } from './library/LibraryList';

const daily: MixSummary = {
  id: 'daily', name: 'Daily Mix', description: '', artworks: [], trackCount: 10, durationMs: 10000,
  generatedAt: '2026-12-01T00:00:00Z', seed: null, liked: true, custom: false,
};
const personal = { ...daily, id: 'mine', name: 'Night Drive', custom: true };
const likedMixes = vi.fn();
function emptyList() { return { data: [], items: [] }; }
vi.mock('./data/queries', () => ({
  useHome: (enabled: boolean) => ({ data: enabled ? { sections: [{ id: 'made-for-you', kind: 'items', items: [{ kind: 'mix', mix: daily }] }] } : undefined }),
  useAllLikedMixes: () => likedMixes(),
  useLibraryItems: emptyList, useAllPlaylists: emptyList, useServerAlbums: emptyList,
  usePlaylistFolders: emptyList, useLibraryList: emptyList, useLibraryMatches: () => ({}), useLibraryAlbumIds: () => ({}),
  libraryMatchMinLength: 2,
}));
vi.mock('./library/LibraryList', () => ({
  LibraryList: ({ header, groups }: LibraryListProps) => <>{header}{groups?.map(group =>
    <section key={group.id} aria-label={group.title}>
      <h2>{group.title}</h2>{group.items.map(item => <div key={item.key}>{item.title}</div>)}
    </section>)}</>,
}));
vi.mock('./library/BrowseControls', () => ({
  TitleMenu: ({ sections, onChange }: TitleMenuProps<string>) => sections.flatMap(section => section.options.map(option =>
    <button key={option} onClick={() => onChange(option)}>{option}</button>)),
  BrowseButton: () => null, BarButtons: () => null, LibraryViewMenu: () => null, LibrarySort: () => null,
}));
vi.mock('./library/shared', async () => ({
  ...await import('./library/collections'), gutter: 22, OfflineBadge: () => null,
  tapFeedback: vi.fn(), useCollectionDim: () => (item: Collection) => item,
}));
vi.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => {} }) }));
vi.mock('./theme', () => ({ createThemedStyles: () => () => ({}), radii: {} }));
vi.mock('./data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('./tabChrome', () => ({ useFloatingNav: () => ({ contentTop: 0, top: 0, side: 0 }) }));
vi.mock('./library/topBar', () => ({ listTopBar: vi.fn() }));
vi.mock('./library/MaterialTab', () => ({ materialTabs: false, tabGutter: 22, useTabScroll: vi.fn() }));
vi.mock('./library/libraryView', async () => {
  const { useState } = await import('react');
  return {
    libraryCategories: ['Library', 'Playlists', 'Mixes', 'Albums', 'Artists', 'Songs'],
    useLibraryCategory: () => useState('Library'),
    useLibraryView: () => ({ list: true, size: 'medium' }),
  };
});
vi.mock('./library/useLocalSearch', () => ({ useLocalSearch: () => null }));
vi.mock('./playback', () => ({ usePlaybackActions: () => ({}) }));
// The other tabs exported from Library.tsx have their own native screens and data providers.
vi.mock('./account/AccountProvider', () => ({}));
vi.mock('./downloads/DownloadsProvider', () => ({}));
vi.mock('./data/library', () => ({}));
vi.mock('./library/HomeList', () => ({}));
vi.mock('./library/SearchList', () => ({}));
vi.mock('./library/SystemSearchBar', () => ({}));
vi.mock('./library/useSearchList', () => ({}));
vi.mock('./library/AlbumButtons', () => ({}));
vi.mock('./library/collectionActions', () => ({}));
vi.mock('./material', () => ({}));
vi.mock('./ui', () => ({}));

describe('Library → Mixes', () => {
  function openMixes(saved: MixSummary[]) {
    likedMixes.mockReturnValue({ data: saved, items: saved });
    render(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mixes' }));
  }

  it('shows personal mixes first and lists a saved daily mix just once, under Made for You', () => {
    openMixes([daily, personal]);
    expect(screen.getAllByRole('heading').map(heading => heading.textContent)).toEqual(['Your Mixes', 'Made for You']);
    expect(within(screen.getByRole('region', { name: 'Your Mixes' })).getByText('Night Drive')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Made for You' })).getByText('Daily Mix')).toBeTruthy();
    expect(screen.getAllByText('Daily Mix')).toHaveLength(1);
  });

  it('omits Your Mixes when only the daily mix is available', () => {
    openMixes([]);
    expect(screen.getAllByRole('heading').map(heading => heading.textContent)).toEqual(['Made for You']);
    expect(screen.getByText('Daily Mix')).toBeTruthy();
  });
});
