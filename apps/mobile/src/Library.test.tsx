// @vitest-environment jsdom
import type { AlbumSummary, ArtistSummary, LibraryItem, MixSummary } from '@squirmy/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '../test/render';
import { LibraryPlaceholder, LibraryScreen, SearchPlaceholder } from './Library';
import type { BarButtonsProps, TitleMenuProps } from './library/BrowseControls';
import type { Collection } from './library/collections';
import type { LibraryListProps } from './library/LibraryList';

const daily: MixSummary = {
  id: 'daily', name: 'Daily Mix', description: '', artworks: [], trackCount: 10, durationMs: 10000,
  generatedAt: '2026-12-01T00:00:00Z', seed: null, liked: true, custom: false,
};
const personal = { ...daily, id: 'mine', name: 'Night Drive', custom: true };
const likedMixes = vi.fn();
const libraryItemsQuery = vi.fn();
const libraryListQuery = vi.fn();
const playlistFoldersQuery = vi.fn();
const tapFeedback = vi.fn();
let offline = false;
let externalAccount: { kind: 'subsonic' | 'jellyfin'; canDownload: boolean } | undefined;
let downloadsSummary: { count: number; pending: number; failed: number; collections: readonly unknown[] } | null = null;
function emptyList() { return { data: [], items: [] }; }
vi.mock('./data/queries', () => ({
  useHome: (enabled: boolean) => ({ data: enabled ? { sections: [{ id: 'made-for-you', kind: 'items', items: [{ kind: 'mix', mix: daily }] }] } : undefined }),
  useAllLikedMixes: (enabled: boolean) => likedMixes(enabled),
  useLibraryItems: (sort: string, enabled: boolean) => libraryItemsQuery(sort, enabled),
  useAllPlaylists: emptyList, useServerAlbums: emptyList,
  usePlaylistFolders: (enabled: boolean) => playlistFoldersQuery(enabled),
  useLibraryList: (kind: string, sort: string, enabled: boolean) => libraryListQuery(kind, sort, enabled),
  useLibraryMatches: () => ({}), useLibraryAlbumIds: () => ({}),
  libraryMatchMinLength: 2,
}));
vi.mock('./library/LibraryList', () => ({
  LibraryList: ({ header, items, groups }: LibraryListProps) => <>{header}
    {groups ? groups.map(group =>
      <section key={group.id} aria-label={group.title}>
        <h2>{group.title}</h2>{group.items.map(item => <div key={item.key}>{item.title}</div>)}
      </section>)
      : <div data-testid="library-items">{items.map(item => <div key={`${item.kind}:${item.key}`} data-pinned={String(Boolean(item.pinned))}>{item.title}</div>)}</div>}
  </>,
}));
vi.mock('./library/BrowseControls', () => ({
  TitleMenu: ({ sections, onChange }: TitleMenuProps<string>) => <div data-testid="title-menu">
    {sections.flatMap(section => section.options.map(option =>
      <button key={option} data-section={section.title ?? ''} onClick={() => onChange(option)}>{option}</button>))}
  </div>,
  SearchField: () => null,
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
vi.mock('./account/AccountProvider', () => ({
  useAccount: () => ({
    state: { status: 'signedIn', server: { url: 'https://music.example.com', external: externalAccount }, user: { id: 'u1', username: 'u', role: 'member' } },
    api: null,
  }),
  useWantlistEnabled: () => false,
}));
vi.mock('./downloads/DownloadsProvider', () => ({
  useDownloadsSummary: () => downloadsSummary,
}));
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
  externalAccount = undefined;
  downloadsSummary = null;
  tapFeedback.mockReset();
  likedMixes.mockReset();
  likedMixes.mockReturnValue(emptyList());
  libraryItemsQuery.mockReset();
  libraryItemsQuery.mockReturnValue(emptyList());
  libraryListQuery.mockReset();
  libraryListQuery.mockReturnValue(emptyList());
  playlistFoldersQuery.mockReset();
  playlistFoldersQuery.mockReturnValue(emptyList());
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

describe('External account gating in Library and Search', () => {
  const album = (id: string, title: string): AlbumSummary => ({
    id, mbid: null, title, artistCredit: 'Artist', artists: [{ id: 'ar1', name: 'Artist' }],
    year: 2024, type: 'album', artwork: null, availability: 'full', trackCount: 8, ownedTrackCount: 8, liked: false,
  });
  const artist = (id: string, name: string): ArtistSummary => ({
    id, mbid: null, name, image: null, inLibrary: true, blocked: false, liked: false,
  });

  it('omits Mixes, replaces + dropdown with New playlist, supports Recently played sort, and respects canDownload', () => {
    externalAccount = { kind: 'subsonic', canDownload: false };
    const onOpen = vi.fn();
    render(<LibraryScreen link={() => '/'} onOpen={onOpen} onTrackMenu={vi.fn()} onOpenDownloads={vi.fn()} />);

    const menuButtons = within(screen.getByTestId('title-menu')).getAllByRole('button').map(button => button.textContent);
    expect(menuButtons).toEqual(['Library', 'Playlists', 'Albums', 'Artists', 'Songs']);

    // Direct + button for New playlist, no New Mix dropdown.
    expect(screen.queryByRole('menu', { name: 'New' })).toBeNull();
    const newButton = screen.getByRole('button', { name: 'New playlist' });
    fireEvent.click(newButton);
    expect(onOpen).toHaveBeenLastCalledWith({ pathname: '/name-playlist', params: { mode: 'create' } });

    // Downloads button hidden when canDownload is false and there are no existing downloads.
    expect(screen.queryByRole('button', { name: 'Downloads' })).toBeNull();

    // External backends also implement Recently played for the combined view.
    const sortMenu = screen.getByRole('menu', { name: 'Sort and view' });
    const sortItems = within(sortMenu).getAllByRole('menuitem').filter(item => item.getAttribute('data-heading') === 'Sort By');
    expect(sortItems.map(item => item.textContent)).toEqual(['Recently Played', 'Recently Added', 'Title', 'Artist', 'Year']);
    expect(sortItems[0]?.getAttribute('data-checked')).toBe('true');
    expect(libraryItemsQuery).toHaveBeenCalledWith('played', true);

    // Playlist folders and liked mixes stay disabled on external accounts.
    fireEvent.click(screen.getByRole('button', { name: 'Playlists' }));
    expect(playlistFoldersQuery).toHaveBeenLastCalledWith(false);
    expect(likedMixes).toHaveBeenLastCalledWith(false);
  });

  it('keeps Downloads reachable when canDownload is false if existing downloads remain on device', () => {
    externalAccount = { kind: 'jellyfin', canDownload: false };
    downloadsSummary = { count: 3, pending: 0, failed: 0, collections: [] };
    render(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} onOpenDownloads={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Downloads' })).toBeTruthy();
  });

  it('matches the external + and Downloads buttons in LibraryPlaceholder', () => {
    externalAccount = { kind: 'subsonic', canDownload: false };
    const { unmount } = render(<LibraryPlaceholder onOpenDownloads={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'New playlist' }).getAttribute('data-icon')).toBe('plus');
    expect(screen.queryByRole('button', { name: 'Downloads' })).toBeNull();
    expect(within(screen.getByTestId('title-menu')).getAllByRole('button').map(b => b.textContent)).not.toContain('Mixes');
    unmount();

    externalAccount = { kind: 'subsonic', canDownload: true };
    render(<LibraryPlaceholder onOpenDownloads={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Downloads' })).toBeTruthy();
  });

  it('combines paged library items without a synced store and uses paged lists for Albums and Artists', () => {
    externalAccount = { kind: 'jellyfin', canDownload: true };
    const items: LibraryItem[] = [
      { kind: 'liked', pinned: false, playedAt: null },
      { kind: 'album', album: album('a1', 'Unpinned Album'), pinned: false, playedAt: null },
      // Simulates a duplicate across pages and a pinned item arriving on page 2.
      { kind: 'album', album: album('a1', 'Unpinned Album'), pinned: false, playedAt: null },
      { kind: 'album', album: album('a2', 'Pinned Page Two'), pinned: true, playedAt: null },
    ];
    libraryItemsQuery.mockReturnValue({ data: { pages: [{ items, nextCursor: null }] }, items, hasNextPage: false });
    libraryListQuery.mockImplementation((kind: string) => {
      if (kind === 'albums') {
        const list = [album('a1', 'Unpinned Album'), album('a2', 'Pinned Page Two'), album('a3', 'Third Album')];
        return { data: { pages: [{ items: list, nextCursor: null }] }, items: list, hasNextPage: false };
      }
      if (kind === 'artists') {
        const list = [artist('ar1', 'Boards of Canada'), artist('ar2', 'Aphex Twin')];
        return { data: { pages: [{ items: list, nextCursor: null }] }, items: list, hasNextPage: false };
      }
      return emptyList();
    });

    render(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    const allRows = Array.from(screen.getByTestId('library-items').children).map(node => node.textContent);
    // Pinned item from page 2 is lifted first; duplicate a1 is collapsed.
    expect(allRows).toEqual(['Pinned Page Two', 'Liked Songs', 'Unpinned Album']);

    // Switching to Albums pages useLibraryList('albums', ...) directly and lifts pinned albums.
    fireEvent.click(screen.getByRole('button', { name: 'Albums' }));
    expect(libraryListQuery).toHaveBeenCalledWith('albums', 'recent', true);
    const albumRows = Array.from(screen.getByTestId('library-items').children).map(node => node.textContent);
    expect(albumRows).toEqual(['Pinned Page Two', 'Unpinned Album', 'Third Album']);

    // Switching to Artists pages useLibraryList('artists', ...) directly and omits Sort By.
    fireEvent.click(screen.getByRole('button', { name: 'Artists' }));
    expect(libraryListQuery).toHaveBeenCalledWith('artists', 'title', true);
    const artistRows = Array.from(screen.getByTestId('library-items').children).map(node => node.textContent);
    expect(artistRows).toEqual(['Boards of Canada', 'Aphex Twin']);
    expect(screen.queryByRole('menu', { name: 'Sort and view' })).toBeNull();
  });

  it('omits native-only lyrics and credits scopes from SearchPlaceholder on external accounts', () => {
    const { unmount } = render(<SearchPlaceholder />);
    expect(within(screen.getByTestId('title-menu')).getAllByRole('button').map(b => b.textContent))
      .toEqual(['all', 'track', 'album', 'artist', 'playlist', 'lyrics', 'credits']);
    unmount();

    externalAccount = { kind: 'subsonic', canDownload: true };
    render(<SearchPlaceholder />);
    expect(within(screen.getByTestId('title-menu')).getAllByRole('button').map(b => b.textContent))
      .toEqual(['all', 'track', 'album', 'artist', 'playlist']);
  });
});
