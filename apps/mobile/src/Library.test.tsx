// @vitest-environment jsdom
import type { AlbumSummary, ArtistSummary, LibraryItem, MixSummary } from '@squirmy/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '../test/render';
import { LibraryPlaceholder, LibraryScreen, SearchPlaceholder } from './Library';
import type { BarButtonsProps, BrowseButtonProps, FilterProps, SearchFieldProps, TitleMenuProps } from './library/BrowseControls';
import type { ChipGroup, TabAction } from './library/MaterialTab';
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
const offlineSongs = vi.fn();
const playTracks = vi.fn();
const continueFrom = vi.fn();
const loadSongs = vi.fn();
const libraryMatches = vi.fn();
const localMatches = vi.fn();
const albumIds = vi.fn();
const tapFeedback = vi.fn();
let offline = false;
let android = false;
let suggestions = [daily];
let discoverData: { sections: unknown[]; totalCount: number } | undefined;
let dailyError = false;
const retryDaily = vi.fn();
let folders: { id: string; name: string }[] = [];
let externalAccount: { kind: 'subsonic' | 'jellyfin'; canDownload: boolean } | undefined;
let downloadsSummary: { count: number; pending: number; failed: number; collections: readonly unknown[] } | null = null;
function emptyList() { return { data: [], items: [] }; }
vi.mock('./data/queries', () => ({
  useHome: (enabled: boolean) => ({ isError: dailyError, refetch: retryDaily, data: enabled && !dailyError ? { sections: [{ id: 'made-for-you', kind: 'items', items: suggestions.map(mix => ({ kind: 'mix', mix })) }] } : undefined }),
  useDiscoverMixes: () => ({ data: discoverData }),
  useAllLikedMixes: (enabled: boolean) => likedMixes(enabled),
  useLibraryItems: (sort: string, enabled: boolean) => libraryItemsQuery(sort, enabled),
  useAllPlaylists: emptyList, useServerAlbums: emptyList,
  usePlaylistFolders: (enabled: boolean) => playlistFoldersQuery(enabled),
  useLibraryList: (kind: string, sort: string, enabled: boolean) => libraryListQuery(kind, sort, enabled),
  useLibraryMatches: (...args: unknown[]) => libraryMatches(...args),
  useLibraryAlbumIds: (enabled: boolean) => albumIds(enabled),
  libraryMatchMinLength: 2, libraryMatchLimit: 50,
}));
vi.mock('./library/LibraryList', () => ({
  LibraryList: ({ header, groups, items, footer, songs }: LibraryListProps) => <>{header}
    {songs?.tracks.map((track, index) => <div key={track.id}>
      <button onClick={() => songs.onPlay(index)}>{track.title}</button>
      <button onClick={() => songs.onContinue?.(index)}>Continue from {track.title}</button>
    </div>)}{groups ? groups.map(group =>
    <section key={group.id} aria-label={group.title}>
      <h2>{group.title}</h2>{group.items.map(item => <div key={item.key} data-pinned={item.pinned}>{item.title}</div>)}
    </section>) : <div data-testid="library-items">{items.map(item =>
      <div key={`${item.kind}:${item.key}`} data-pinned={item.pinned}>{item.title}</div>)}</div>}{footer}</>,
}));
vi.mock('./library/BrowseControls', () => ({
  TitleMenu: ({ sections, onChange }: TitleMenuProps<string>) => <div data-testid="title-menu">
    {sections.flatMap(section => section.options.map(option =>
      <button key={option} data-section={section.title ?? ''} onClick={() => onChange(option)}>{option}</button>))}
  </div>,
  BrowseButton: ({ label, onPress }: BrowseButtonProps) => <button onClick={onPress}>{label}</button>,
  SearchField: ({ placeholder, value, onChange }: SearchFieldProps) =>
    <input aria-label={placeholder} value={value} onChange={event => onChange(event.target.value)} />,
  BarButtons: ({ buttons }: BarButtonsProps) => <div>
    {buttons.map(button => button.choices
      ? <div key={button.label} role="menu" aria-label={button.label} data-icon={button.icon}>
        {button.choices.flatMap((group, groupIndex) => group.options.map(option =>
          <button key={`${groupIndex}:${option.id}`} role="menuitem" data-heading={group.heading ?? ''} data-icon={option.icon ?? ''}
            data-checked={option.checked === undefined ? '' : String(option.checked)} onClick={option.onPress}>{option.title}</button>))}
      </div>
      : <button key={button.label} data-icon={button.icon} onClick={button.onPress}>{button.label}</button>)}
  </div>,
  LibraryViewMenu: () => null,
  LibrarySort: ({ options, value, onChange }: FilterProps<string>) =>
    <select aria-label="Sort library" value={value} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option}>{option}</option>)}
    </select>,
}));
vi.mock('./library/shared', async () => ({
  pushedNavGap: 8, titleRowHeight: 48, contentUnderTitle: 23,
  ...await import('./library/collections'), gutter: 22, EmptyState: ({ title }: { title: string }) => <div>{title}</div>, OfflineBadge: () => null,
  QueryState: ({ query }: { query: { isPending?: boolean } }) => query.isPending ? <span>Loading library</span> : <button>Try again</button>,
  BusyIndicator: ({ accessibilityLabel }: { accessibilityLabel: string }) => <span>{accessibilityLabel}</span>,
  matches: (text: string, ...names: string[]) => names.join(' ').toLowerCase().includes(text.toLowerCase()),
  tapFeedback: (...args: unknown[]) => tapFeedback(...args),
  useCollectionDim: () => (item: Collection) => offline && item.key === 'unavailable' ? { ...item, dim: true } : item,
}));
vi.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => {} }) }));
vi.mock('./theme', () => ({ createThemedStyles: () => () => ({}), radii: {}, useColors: () => ({}) }));
vi.mock('./data/realtime', () => ({ useRealtime: () => ({ offline }), useOffline: () => offline }));
vi.mock('./tabChrome', () => ({ navButtonHeight: 44, useFloatingNav: () => ({ contentTop: 0, top: 0, side: 0 }) }));
vi.mock('./library/MaterialTab', () => ({
  get materialTabs() { return android; }, tabGutter: 22, useTabScroll: vi.fn(), tabBarEnd: () => 0,
  TabTitle: ({ title }: { title: string }) => <span>{title}</span>,
  FilterChips: ({ groups, value, onChange }: { groups: ChipGroup<string>[]; value: string | null; onChange: (next: string | null) => void }) =>
    groups.flatMap(group => group.options.map(option => <button key={option} onClick={() => onChange(option === value ? null : option)}>{option}</button>)),
  TabAppBar: ({ actions, onLocalBack }: { actions: TabAction[]; onLocalBack?: () => void }) => <>
    {actions.map(action => <button key={action.label} onClick={action.onPress}>{action.label}</button>)}
    {onLocalBack && <button onClick={onLocalBack}>Android Back</button>}
  </>,
}));
vi.mock('./library/libraryView', async () => {
  const { useState } = await import('react');
  return {
    libraryCategories: ['Library', 'Playlists', 'Mixes', 'Albums', 'Artists', 'Songs'],
    useLibraryCategory: () => useState('Library'),
    useLibraryView: () => ({ list: true, size: 'medium' }),
  };
});
vi.mock('./library/useLocalSearch', () => ({ useLocalSearch: (...args: unknown[]) => localMatches(...args) }));
vi.mock('./library/useOfflineSongs', () => ({ useOfflineSongs: (cached: unknown[], sort: string, enabled: boolean) =>
  enabled ? offlineSongs(cached, sort) : undefined }));
vi.mock('./playback', () => ({ usePlaybackActions: () => ({ playTracks, continueFrom }) }));
vi.mock('./library/usePlayAll', () => ({ usePlayAll: () => ({ run: loadSongs }) }));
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
  android = false;
  suggestions = [daily];
  discoverData = undefined;
  dailyError = false;
  retryDaily.mockReset();
  folders = [];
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
  playlistFoldersQuery.mockImplementation(() => ({ data: folders }));
  offlineSongs.mockReset().mockImplementation(tracks => ({ tracks }));
  playTracks.mockReset();
  continueFrom.mockReset();
  loadSongs.mockReset();
  libraryMatches.mockReset().mockReturnValue({ data: { albums: [], artists: [], tracks: [] } });
  localMatches.mockReset().mockReturnValue(null);
  albumIds.mockReset().mockReturnValue({ isPending: true });
});

describe('Library category changes on iOS', () => {
  function openSongs() {
    libraryItemsQuery.mockReturnValue({ data: [], items: [{ kind: 'liked', pinned: false }] });
    libraryListQuery.mockReturnValue({ isPending: true, items: [] });
    const props = { link: () => '/' as const, onOpen: vi.fn(), onTrackMenu: vi.fn() };
    const { rerender } = render(<LibraryScreen {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    return () => rerender(<LibraryScreen {...props} />);
  }

  it('replaces the grid with songs without displaying an empty list during the first request', () => {
    const refresh = openSongs();
    expect(screen.getByText('Liked Songs')).toBeTruthy();
    expect(screen.queryByText('Loading library')).toBeNull();
    libraryListQuery.mockReturnValue({ data: [], items: [{ id: 'one', title: 'Horizon', artistCredit: 'Echo' }] });
    refresh();
    expect(screen.getByText('Horizon')).toBeTruthy();
    expect(screen.queryByText('Liked Songs')).toBeNull();
  });

  it('lets the loading state through on slow requests and shows a genuinely empty answer immediately', () => {
    vi.useFakeTimers();
    try {
      const refresh = openSongs();
      act(() => vi.advanceTimersByTime(200));
      expect(screen.queryByText('Liked Songs')).toBeNull();
      expect(screen.getByText('Loading library')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Library' }));
      fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
      libraryListQuery.mockReturnValue(emptyList());
      refresh();
      expect(screen.getByText('No Songs')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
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

  it('explains saving a first daily mix on Android', () => {
    android = true;
    openMixes([]);
    expect(screen.getByText('Open a mix and tap the heart to save it.')).toBeTruthy();
  });

  it.each([true, false])('allows retrying daily mixes without hiding existing mixes (saved %s)', saved => {
    android = true;
    dailyError = true;
    openMixes(saved ? [personal] : []);
    if (saved) expect(screen.getByText('Night Drive')).toBeTruthy();
    expect(screen.queryByText('No mixes yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retryDaily).toHaveBeenCalledOnce();
  });

  it('keeps the pin and only one copy of a saved daily mix on Android', () => {
    android = true;
    libraryItemsQuery.mockReturnValue({ data: [], items: [{ kind: 'mix', mix: daily, pinned: true }] });
    openMixes([daily, personal]);
    expect(screen.getAllByRole('heading').map(heading => heading.textContent)).toEqual(['Your mixes', 'Made for you']);
    expect(screen.getByText('Daily Mix').getAttribute('data-pinned')).toBe('true');
    expect(screen.queryByText('No mixes yet')).toBeNull();
  });

  it('keeps playable mixes first when the offline list is regrouped under Made for you', () => {
    android = true;
    offline = true;
    suggestions = [{ ...daily, id: 'unavailable', name: 'Unavailable Mix' }, daily];
    openMixes([daily]);
    const group = within(screen.getByRole('region', { name: 'Made for you' }));
    expect(group.getAllByText(/Mix$/).map(row => row.textContent)).toEqual(['Daily Mix', 'Unavailable Mix']);
  });

  it('finds a daily suggestion in Mixes without offering a pin or adding it to the Library', () => {
    android = true;
    openMixes([]);
    expect(screen.getByText('Daily Mix').hasAttribute('data-pinned')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Search library' }));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'night' } });
    expect(screen.queryByText('Daily Mix')).toBeNull();
    expect(screen.getByText('Nothing found')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'daily' } });
    expect(screen.getByText('Daily Mix')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mixes' }));
    expect(libraryMatches).toHaveBeenLastCalledWith('daily', 'library');
    expect(screen.queryByText('Daily Mix')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Android Back' }));
    expect(screen.queryByText('Daily Mix')).toBeNull();
  });

  it('ignores malformed non-discover sections (such as a Home Jump back in section) in discoverMixes', () => {
    const moodMix: MixSummary = { ...daily, id: 'mood-chill', name: 'Chill Mix', presetSlug: 'mood:chill', presetCategory: 'mood' };
    discoverData = {
      sections: [
        { id: 'jump-back-in', title: 'Jump back in', kind: 'items', items: [{ kind: 'album', album: { id: 'a1', title: 'Album' } }] },
        { category: 'mood', title: 'Moods & vibes', items: [moodMix] },
      ],
      totalCount: 1,
    };
    openMixes([]);
    expect(screen.getAllByRole('heading').map(heading => heading.textContent)).toEqual(['Made for You', 'Moods & vibes']);
    expect(screen.getByText('Chill Mix')).toBeTruthy();
  });
});

describe('Library navigation', () => {
  it('uses the device list for Android Songs offline and returns to the chosen server order on reconnect', () => {
    android = true;
    offline = true;
    const local = [{ id: 'local', title: 'Local song', artistCredit: 'Mira' }];
    libraryListQuery.mockReturnValue({ items: [], isError: true });
    offlineSongs.mockReturnValue({ tracks: [], loading: true });
    const view = <LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />;
    const { rerender } = render(view);
    expect(offlineSongs).not.toHaveBeenCalled();
    const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    tap('Songs');
    expect(libraryListQuery).toHaveBeenLastCalledWith('tracks', 'recent', false);
    expect(screen.queryByText('Try again')).toBeNull();
    expect(screen.getByText('Loading songs')).toBeTruthy();
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('Available offline first');
    offlineSongs.mockReturnValue({ tracks: [], loading: false });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Artist' } });
    expect(screen.getByText('No songs on this device')).toBeTruthy();
    offlineSongs.mockReturnValue({ tracks: local, loading: false });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Title' } });
    expect(offlineSongs).toHaveBeenLastCalledWith([], 'title');
    tap('Local song');
    tap('Continue from Local song');
    expect(playTracks).toHaveBeenCalledWith(local, expect.objectContaining({ start: 0 }));
    expect(continueFrom).toHaveBeenCalledWith(local, 0, expect.objectContaining({ title: 'Songs' }));
    expect(loadSongs).not.toHaveBeenCalled();
    tap('Search library');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'z' } });
    expect(screen.getByText('Nothing found')).toBeTruthy();
    tap('Android Back');
    offline = false;
    libraryListQuery.mockReturnValue({ data: [], items: [{ id: 'server', title: 'Server song', artistCredit: 'Mira' }] });
    rerender(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    expect(libraryListQuery).toHaveBeenLastCalledWith('tracks', 'title', true);
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('Title');
    expect(screen.queryByText('Local song')).toBeNull();
    tap('Server song');
    expect(loadSongs).toHaveBeenCalledExactlyOnceWith(0, false, expect.any(Function));
  });

  it.each([true, false])('only fetches a continuation for an unfiltered online Songs list (Android %s)', material => {
    android = material;
    const titles = [{ id: 'one', title: 'Alpha', artistCredit: 'Echo' }, { id: 'two', title: 'Blue', artistCredit: 'Echo' }];
    libraryListQuery.mockReturnValue({ data: [], items: titles });
    render(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    tap('Songs');
    tap('Blue');
    expect(loadSongs).toHaveBeenCalledExactlyOnceWith(1, false, expect.any(Function));
    loadSongs.mockClear();
    tap('Continue from Blue');
    expect(loadSongs).toHaveBeenCalledExactlyOnceWith(1, false, expect.any(Function));
    const page = [...titles, { id: 'three', title: 'Next', artistCredit: 'Echo' }];
    loadSongs.mock.calls[0]![2](page);
    expect(continueFrom).toHaveBeenCalledExactlyOnceWith(page, 1, expect.objectContaining({ title: 'Songs' }));
    tap('Search library');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'b' } });
    tap('Blue');
    expect(playTracks).toHaveBeenCalledWith([titles[1]], expect.objectContaining({ start: 0 }));
    offline = true;
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    tap('Blue');
    expect(playTracks).toHaveBeenCalledWith(titles, expect.objectContaining({ start: 1 }));
    expect(loadSongs).toHaveBeenCalledOnce();
  });

  it.each([true, false])('uses complete on-device album membership when available (synced = %s)', synced => {
    const album = { id: 'saved', title: 'Tides', artistCredit: 'Mira', artists: [] };
    const items = [{ kind: 'album', album, pinned: false }];
    libraryItemsQuery.mockReturnValue({ data: [], items, all: synced ? items : undefined });
    libraryMatches.mockReturnValue({ data: { albums: [album, { ...album, id: 'other', title: 'Tides elsewhere' }], artists: [], tracks: [] } });
    render(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Search library' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tide' } });
    expect(albumIds).toHaveBeenLastCalledWith(!synced);
    expect(Boolean(screen.queryByText('Tides'))).toBe(synced);
    expect(screen.queryByText('Tides elsewhere')).toBeNull();
  });

  it('opens Find above the folders and handles Back from search, then the folder, then the tab', () => {
    android = true;
    folders = [{ id: 'f', name: 'Evenings' }];
    render(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    tap('Playlists');
    tap('Search library');
    const folder = screen.getByRole('button', { name: 'Open folder Evenings' });
    expect(screen.getByRole('textbox').compareDocumentPosition(folder) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    tap('Android Back');
    tap('Open folder Evenings');
    tap('Search library');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'late' } });
    tap('Android Back');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Evenings')).toBeTruthy();
    tap('Android Back');
    expect(screen.getByText('Open folder Evenings')).toBeTruthy();
    expect(screen.queryByText('Android Back')).toBeNull();
  });

  it.each([false, true])('requests the right server scope on both phones (Android = %s)', material => {
    android = material;
    render(<LibraryScreen server link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Search this server' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tide' } });
    expect(libraryMatches).toHaveBeenLastCalledWith('tide', 'server');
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

  it.each(['subsonic', 'jellyfin'] as const)('keeps the selected %s library and switches to device matches offline', kind => {
    externalAccount = { kind, canDownload: true };
    libraryMatches.mockReturnValue({ data: { albums: [album('remote', 'Tides')], artists: [], tracks: [] } });
    const props = { link: () => '/' as const, onOpen: vi.fn(), onTrackMenu: vi.fn() };
    const { rerender } = render(<LibraryScreen {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Albums' }));
    fireEvent.click(screen.getByRole('button', { name: 'Search library' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tide' } });
    expect(libraryMatches).toHaveBeenLastCalledWith('tide', 'library');
    expect(albumIds).toHaveBeenLastCalledWith(false);
    expect(screen.getByText('Tides')).toBeTruthy();

    offline = true;
    libraryListQuery.mockReturnValue({ items: [], isError: true });
    localMatches.mockReturnValue([{ type: 'album', album: album('local', 'Low Tide') }]);
    rerender(<LibraryScreen {...props} />);
    expect(libraryMatches).toHaveBeenLastCalledWith('', 'library');
    expect(localMatches).toHaveBeenLastCalledWith('tide', 'all', true);
    expect(screen.queryByText('Tides')).toBeNull();
    expect(screen.getByText('Low Tide')).toBeTruthy();
    localMatches.mockReturnValue([]);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tides' } });
    expect(screen.getByText('No Results')).toBeTruthy();
    expect(screen.queryByText('Try again')).toBeNull();
  });

  it('allows local song sorting on Android while Subsonic controls the online order', () => {
    android = offline = true;
    externalAccount = { kind: 'subsonic', canDownload: false };
    downloadsSummary = { count: 1, pending: 0, failed: 0, collections: [] };
    const song = { id: 'saved', title: 'Low Tide', artistCredit: 'Echo' };
    offlineSongs.mockReturnValue({ tracks: [song], loading: false });
    const props = { link: () => '/' as const, onOpen: vi.fn(), onTrackMenu: vi.fn(), onOpenDownloads: vi.fn() };
    const { rerender } = render(<LibraryScreen {...props} />);
    expect(screen.queryByRole('button', { name: 'Mixes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Downloads' }));
    expect(props.onOpenDownloads).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Songs' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Title' } });
    expect(offlineSongs).toHaveBeenLastCalledWith([], 'title');
    fireEvent.click(screen.getByRole('button', { name: 'Low Tide' }));
    expect(playTracks).toHaveBeenCalledWith([song], expect.objectContaining({ start: 0 }));
    expect(loadSongs).not.toHaveBeenCalled();

    offline = false;
    rerender(<LibraryScreen {...props} />);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(libraryListQuery).toHaveBeenLastCalledWith('tracks', 'recent', true);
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
