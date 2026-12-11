// @vitest-environment jsdom
import type { MixSummary } from '@squirmy/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '../test/render';
import { LibraryPlaceholder, LibraryScreen } from './Library';
import type { BarButtonsProps, TitleMenuProps } from './library/BrowseControls';
import type { Collection } from './library/collections';
import type { LibraryListProps } from './library/LibraryList';

const daily: MixSummary = {
  id: 'daily', name: 'Daily Mix', description: '', artworks: [], trackCount: 10, durationMs: 10000,
  generatedAt: '2026-12-01T00:00:00Z', seed: null, liked: true, custom: false,
};
const personal = { ...daily, id: 'mine', name: 'Night Drive', custom: true };
const likedMixes = vi.fn();
const tapFeedback = vi.fn();
let offline = false;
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
  BrowseButton: () => null,
  BarButtons: ({ buttons }: BarButtonsProps) => <div>
    {buttons.map(button => button.choices
      ? <div key={button.label} role="menu" aria-label={button.label} data-icon={button.icon}>
        {button.choices.flatMap((group, groupIndex) => group.options.map(option =>
          <button key={`${groupIndex}:${option.id}`} role="menuitem" data-heading={group.heading ?? ''} data-icon={option.icon ?? ''}
            data-checked={option.checked === undefined ? '' : String(option.checked)} onClick={option.onPress}>{option.title}</button>))}
      </div>
      : <button key={button.label} data-icon={button.icon} onClick={button.onPress}>{button.label}</button>)}
  </div>,
  LibraryViewMenu: () => null, LibrarySort: () => null,
}));
vi.mock('./library/shared', async () => ({
  ...await import('./library/collections'), gutter: 22, EmptyState: () => null, OfflineBadge: () => null,
  tapFeedback: (...args: unknown[]) => tapFeedback(...args), useCollectionDim: () => (item: Collection) => item,
}));
vi.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => {} }) }));
vi.mock('./theme', () => ({ createThemedStyles: () => () => ({}), radii: {} }));
vi.mock('./data/realtime', () => ({ useRealtime: () => ({ offline }) }));
vi.mock('./tabChrome', () => ({ useFloatingNav: () => ({ contentTop: 0, top: 0, side: 0 }) }));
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
vi.mock('./keyboard', () => ({ dismissKeyboard: vi.fn() }));
// The other tabs exported from Library.tsx have their own native screens and data providers.
vi.mock('./account/AccountProvider', () => ({}));
vi.mock('./downloads/DownloadsProvider', () => ({}));
vi.mock('./data/library', () => ({}));
vi.mock('./library/HomeList', () => ({}));
vi.mock('./library/SearchList', () => ({}));
vi.mock('./library/useSearchList', () => ({}));
vi.mock('./library/AlbumButtons', () => ({}));
vi.mock('./library/collectionActions', () => ({}));
vi.mock('./material', () => ({}));
vi.mock('./ui', () => ({}));

beforeEach(() => {
  offline = false;
  tapFeedback.mockReset();
  likedMixes.mockReturnValue(emptyList());
});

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

describe('Library + menu', () => {
  it('exposes New Playlist and New Mix in a native dropdown and opens their routes', () => {
    const onOpen = vi.fn();
    render(<LibraryScreen link={() => '/'} onOpen={onOpen} onTrackMenu={vi.fn()} />);

    const menu = screen.getByRole('menu', { name: 'New' });
    expect(menu.getAttribute('data-icon')).toBe('plus');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map(item => ({
      title: item.textContent,
      icon: item.getAttribute('data-icon'),
      heading: item.getAttribute('data-heading'),
      checked: item.getAttribute('data-checked'),
    }))).toEqual([
      { title: 'New Playlist', icon: 'music.note.list', heading: '', checked: '' },
      { title: 'New Mix', icon: 'waveform', heading: '', checked: '' },
    ]);

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'New Playlist' }));
    expect(tapFeedback).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenLastCalledWith({ pathname: '/name-playlist', params: { mode: 'create' } });

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'New Mix' }));
    expect(tapFeedback).toHaveBeenCalledTimes(2);
    expect(onOpen).toHaveBeenLastCalledWith({ pathname: '/custom-mix' });
  });

  it('keeps the + dropdown available across every library category', () => {
    render(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    for (const category of ['Library', 'Playlists', 'Mixes', 'Albums', 'Artists', 'Songs']) {
      fireEvent.click(screen.getByRole('button', { name: category }));
      const menu = screen.getByRole('menu', { name: 'New' });
      expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['New Playlist', 'New Mix']);
    }
  });

  it('omits the + dropdown while offline or browsing server albums', () => {
    offline = true;
    const { unmount } = render(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    expect(screen.queryByRole('menu', { name: 'New' })).toBeNull();
    unmount();

    offline = false;
    render(<LibraryScreen server link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    expect(screen.queryByRole('menu', { name: 'New' })).toBeNull();
  });

  it('matches the + button label in LibraryPlaceholder', () => {
    const { unmount } = render(<LibraryPlaceholder />);
    expect(screen.getByRole('button', { name: 'New' }).getAttribute('data-icon')).toBe('plus');
    unmount();

    offline = true;
    render(<LibraryPlaceholder />);
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull();
  });
});
