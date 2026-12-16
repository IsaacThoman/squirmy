// @vitest-environment jsdom
import type { MixSummary } from '@squirmy/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '../test/render';
import { LibraryPlaceholder, LibraryScreen } from './Library';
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
const libraryItems = vi.fn();
const librarySongs = vi.fn();
const offlineSongs = vi.fn();
const playTracks = vi.fn();
const continueFrom = vi.fn();
const loadSongs = vi.fn();
const libraryMatches = vi.fn();
const albumIds = vi.fn();
const tapFeedback = vi.fn();
let offline = false;
let android = false;
let suggestions = [daily];
let dailyError = false;
const retryDaily = vi.fn();
let folders: { id: string; name: string }[] = [];
function emptyList() { return { data: [], items: [] }; }
vi.mock('./data/queries', () => ({
  useHome: (enabled: boolean) => ({ isError: dailyError, refetch: retryDaily, data: enabled && !dailyError ? { sections: [{ id: 'made-for-you', kind: 'items', items: suggestions.map(mix => ({ kind: 'mix', mix })) }] } : undefined }),
  useAllLikedMixes: () => likedMixes(),
  useLibraryItems: () => libraryItems(), useAllPlaylists: emptyList, useServerAlbums: emptyList,
  usePlaylistFolders: () => ({ data: folders }), useLibraryList: (...args: unknown[]) => librarySongs(...args), useLibraryMatches: (...args: unknown[]) => libraryMatches(...args),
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
    </section>) : items.map(item => <div key={item.key}>{item.title}</div>)}{footer}</>,
}));
vi.mock('./library/BrowseControls', () => ({
  TitleMenu: ({ sections, onChange }: TitleMenuProps<string>) => sections.flatMap(section => section.options.map(option =>
    <button key={option} onClick={() => onChange(option)}>{option}</button>)),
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
  ...await import('./library/collections'), gutter: 22, EmptyState: ({ title }: { title: string }) => <div>{title}</div>, OfflineBadge: () => null,
  QueryState: () => <button>Try again</button>, BusyIndicator: ({ accessibilityLabel }: { accessibilityLabel: string }) => <span>{accessibilityLabel}</span>,
  matches: (text: string, ...names: string[]) => names.join(' ').toLowerCase().includes(text.toLowerCase()),
  tapFeedback: (...args: unknown[]) => tapFeedback(...args),
  useCollectionDim: () => (item: Collection) => offline && item.key === 'unavailable' ? { ...item, dim: true } : item,
}));
vi.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => {} }) }));
vi.mock('./theme', () => ({ createThemedStyles: () => () => ({}), radii: {}, useColors: () => ({}) }));
vi.mock('./data/realtime', () => ({ useRealtime: () => ({ offline }) }));
vi.mock('./tabChrome', () => ({ useFloatingNav: () => ({ contentTop: 0, top: 0, side: 0 }) }));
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
vi.mock('./library/useLocalSearch', () => ({ useLocalSearch: () => null }));
vi.mock('./library/useOfflineSongs', () => ({ useOfflineSongs: (cached: unknown[], sort: string, enabled: boolean) =>
  enabled ? offlineSongs(cached, sort) : undefined }));
vi.mock('./playback', () => ({ usePlaybackActions: () => ({ playTracks, continueFrom }) }));
vi.mock('./library/usePlayAll', () => ({ usePlayAll: () => ({ run: loadSongs }) }));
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
  android = false;
  suggestions = [daily];
  dailyError = false;
  retryDaily.mockReset();
  folders = [];
  tapFeedback.mockReset();
  likedMixes.mockReturnValue(emptyList());
  libraryItems.mockReturnValue(emptyList());
  librarySongs.mockReturnValue(emptyList());
  offlineSongs.mockReset().mockImplementation(tracks => ({ tracks }));
  playTracks.mockReset();
  continueFrom.mockReset();
  loadSongs.mockReset();
  libraryMatches.mockReturnValue({ data: { albums: [], artists: [], tracks: [] } });
  albumIds.mockReset().mockReturnValue({ isPending: true });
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
    libraryItems.mockReturnValue({ data: [], items: [{ kind: 'mix', mix: daily, pinned: true }] });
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
});

describe('Library navigation', () => {
  it('uses the device list for Android Songs offline and returns to the chosen server order on reconnect', () => {
    android = true;
    offline = true;
    const local = [{ id: 'local', title: 'Local song', artistCredit: 'Mira' }];
    librarySongs.mockReturnValue({ items: [], isError: true });
    offlineSongs.mockReturnValue({ tracks: [], loading: true });
    const view = <LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />;
    const { rerender } = render(view);
    expect(offlineSongs).not.toHaveBeenCalled();
    const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    tap('Songs');
    expect(librarySongs).toHaveBeenLastCalledWith('tracks', 'recent', false);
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
    librarySongs.mockReturnValue({ data: [], items: [{ id: 'server', title: 'Server song', artistCredit: 'Mira' }] });
    rerender(<LibraryScreen link={() => '/'} onOpen={vi.fn()} onTrackMenu={vi.fn()} />);
    expect(librarySongs).toHaveBeenLastCalledWith('tracks', 'title', true);
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('Title');
    expect(screen.queryByText('Local song')).toBeNull();
    tap('Server song');
    expect(loadSongs).toHaveBeenCalledExactlyOnceWith(0, false, expect.any(Function));
  });

  it.each([true, false])('only fetches a continuation for an unfiltered online Songs list (Android %s)', material => {
    android = material;
    const titles = [{ id: 'one', title: 'Alpha', artistCredit: 'Echo' }, { id: 'two', title: 'Blue', artistCredit: 'Echo' }];
    librarySongs.mockReturnValue({ data: [], items: titles });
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
    libraryItems.mockReturnValue({ data: [], items, all: synced ? items : undefined });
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
