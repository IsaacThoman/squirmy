// @vitest-environment jsdom
import type { AlbumSummary, ArtistSummary, TrackSummary } from '@squirmy/contracts';
import type { SearchFilter, SearchItem } from '@squirmy/client-core';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '../test/render';
import { useNativeSongRows } from './library/nativeSongRows';
import { useSongRowHandlers } from './library/rows';
import type { SearchListProps } from './library/searchResults';

const dismissKeyboard = vi.fn();
const playTracks = vi.fn();
let currentId: string | null = null;
const restartIfCurrent = vi.fn((id: string) => id === currentId);
const addRecent = vi.fn();
const prime = vi.fn();
const playAlbum = vi.fn();
const onOpen = vi.fn();
let capturedList: SearchListProps | null = null;
let capturedFieldOnChange: ((value: string) => void) | null = null;
let android = false;
let offline = false;
let stale = false;
const requested = vi.fn();

function Scope({ onChange }: { onChange: (filter: SearchFilter) => void }) {
  return <button onClick={() => onChange('lyrics')}>Lyrics</button>;
}

const track: TrackSummary = {
  id: 'tr1', mbid: null, title: 'you broke me first', artistCredit: 'Tate McRae', durationMs: 169_000,
  album: { id: 'al1', title: 'TOO YOUNG TO BE SAD', artwork: null },
  disc: 1, position: 1, availability: 'server', liked: false, rating: null, explicit: false,
  hasLyrics: true, inLibrary: false, blocked: false, artists: [{ id: 'ar1', name: 'Tate McRae' }],
};
const artist: ArtistSummary = { id: 'ar1', mbid: null, name: 'Tate McRae', image: null, inLibrary: true, blocked: false, liked: false };
const album: AlbumSummary = {
  id: 'al1', mbid: null, title: 'TOO YOUNG TO BE SAD', artistCredit: 'Tate McRae', artists: [{ id: 'ar1', name: 'Tate McRae' }],
  year: 2021, type: 'album', artwork: null, availability: 'full', trackCount: 6, ownedTrackCount: 6, liked: false,
};
const searchItems: SearchItem[] = [
  { type: 'track', track },
  { type: 'artist', artist },
  { type: 'album', album },
];

vi.mock('./keyboard', () => ({ dismissKeyboard }));
vi.mock('../modules/lists', () => ({ Lists: null }));
vi.mock('./library/trackActions', () => ({ useTrackActionRunner: () => ({ run: vi.fn() }) }));
vi.mock('./data/artwork', () => ({ useArtworkSources: () => vi.fn() }));
vi.mock('./data/queries', () => ({
  useGenres: () => ({ data: [] }),
  useGenreCovers: () => [],
  useHome: () => ({}), useAllLikedMixes: () => ({}), useLibraryItems: () => ({}), useAllPlaylists: () => ({}),
  useServerAlbums: () => ({}), usePlaylistFolders: () => ({}), useLibraryList: () => ({}), useLibraryMatches: () => ({}),
  useLibraryAlbumIds: () => ({}), libraryMatchMinLength: 2, libraryMatchLimit: 50,
}));
vi.mock('./library/SearchList', () => ({
  SearchList: (props: SearchListProps) => {
    capturedList = props;
    return props.header ?? null;
  },
}));
vi.mock('./library/useSearchList', () => ({
  useSearchList: (text: string, filter: SearchFilter) => {
    requested(text, filter);
    return { items: offline && filter === 'lyrics' ? [] : searchItems, stale, pending: stale, failed: false, catalogFailed: false, refetch: vi.fn() };
  },
  useRecentSearches: () => ({ list: [], add: addRecent, clear: vi.fn() }),
}));
vi.mock('./library/BrowseControls', () => ({
  SearchField: ({ onChange }: { onChange: (text: string) => void }) => {
    capturedFieldOnChange = onChange;
    return null;
  },
  TitleMenu: Scope, BrowseButton: () => null, BarButtons: () => null, LibraryViewMenu: () => null, LibrarySort: () => null, GenreGrid: () => null,
}));
vi.mock('./library/shared', async () => ({
  pushedNavGap: 8, titleRowHeight: 48, contentUnderTitle: 23,
  ...await import('./library/collections'), gutter: 22, largeTextScale: 1.5, OfflineBadge: () => null,
  BusyIndicator: () => null, QueryState: () => null, SectionTitle: () => null,
  EmptyState: ({ description, action }: { description: string; action?: { title: string; onPress: () => void } }) =>
    <div>{description}{action && <button onClick={action.onPress}>{action.title}</button>}</div>,
  tapFeedback: vi.fn(), useCollectionDim: () => (item: unknown) => item,
}));
vi.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => {}, getParent: () => ({ addListener: () => () => {} }) }) }));
vi.mock('./theme', () => ({
  createThemedStyles: () => () => ({}), radii: { tile: 8 },
  useColors: () => ({ muted: '#888', text: '#fff', background: '#000' }),
}));
vi.mock('./data/realtime', () => ({ useRealtime: () => ({ offline }), useOffline: () => offline }));
vi.mock('./tabChrome', () => ({ navButtonHeight: 44, useFloatingNav: () => ({ contentTop: 0, top: 0, side: 0 }) }));
vi.mock('./library/MaterialTab', () => ({
  get materialTabs() { return android; }, tabGutter: 22, useTabScroll: vi.fn(),
  ScopeChip: Scope,
  SearchViewHeader: ({ onChangeText, children }: { onChangeText: (text: string) => void; children: ReactNode }) => {
    capturedFieldOnChange = onChangeText;
    return children;
  },
  TabSection: ({ title }: { title: string }) => <h2>{title}</h2>,
}));
vi.mock('./library/contentWidth', () => ({ useBrowseFrame: () => ({ width: 834, margins: {} }) }));
vi.mock('./library/useAfter', () => ({ useAfter: (value: boolean) => value }));
vi.mock('./playback', () => ({
  usePlaybackActions: () => ({ playTracks, restartIfCurrent }),
  useSessionSelection: () => ({ trackId: currentId, playing: false }),
  useTrackLoading: () => 'none',
}));
vi.mock('./library/collectionActions', () => ({
  useAlbumPlayer: () => ({ play: playAlbum, enqueue: vi.fn() }),
  albumPlaylistSheet: (id: string) => `/add-to-playlist?albumId=${id}`,
}));
vi.mock('./data/library', () => ({
  useTrackStore: () => ({ prime }), useLibraryActions: () => ({ setLiked: vi.fn() }), useLikeFailures: () => new Map(), useLikeChanges: () => new Map(),
}));
vi.mock('./downloads/DownloadsProvider', () => ({
  useViewer: () => ({ canAcquire: false, offline: false, downloaded: new Set(), blockedArtists: new Set(), blockedTracks: new Set() }),
  useAvailability: () => ({ canPlay: () => true }), useDownloadManager: () => null,
}));
vi.mock('./account/AccountProvider', () => ({ useAccount: () => ({ state: { status: 'signedIn', server: {} } }) }));
vi.mock('./library/HomeList', () => ({}));
vi.mock('./library/LibraryList', () => ({}));
vi.mock('./library/AlbumButtons', () => ({}));
vi.mock('./library/libraryView', () => ({ libraryCategories: [] }));
vi.mock('./library/useLocalSearch', () => ({ useLocalSearch: () => null }));
vi.mock('./material', () => ({}));
vi.mock('./ui', () => ({ Cover: () => null }));

const { SearchScreen } = await import('./Library');

describe('SearchScreen', () => {
  beforeEach(() => {
    android = offline = stale = false;
    requested.mockClear();
    capturedList = null;
    capturedFieldOnChange = null;
    dismissKeyboard.mockClear();
    playTracks.mockClear();
    currentId = null;
    restartIfCurrent.mockClear();
    addRecent.mockClear();
    prime.mockClear();
    playAlbum.mockClear();
    onOpen.mockClear();
  });

  function renderActiveSearch() {
    render(<SearchScreen link={(page, id) => `/${page}/${id}`} onOpen={onOpen} onTrackMenu={vi.fn()} />);
    act(() => { capturedFieldOnChange?.('tate'); });
    expect(capturedList).not.toBeNull();
    return capturedList!;
  }

  it('keeps a one-character edit out of the results used for the next search', () => {
    renderActiveSearch();
    act(() => { capturedFieldOnChange?.(' 🎵 '); });
    expect(capturedList?.active).toBe(false);
    expect(requested).toHaveBeenLastCalledWith('', 'all');
    act(() => { capturedFieldOnChange?.('🎵a'); });
    expect(requested).toHaveBeenLastCalledWith('🎵a', 'all');
  });

  it('flags a previous answer on Android, but never the recently viewed landing page', () => {
    android = stale = true;
    const list = renderActiveSearch();
    expect(list.stale).toBe(true);
    expect(list.shown).toHaveLength(3);
    act(() => { capturedFieldOnChange?.('t'); });
    expect(capturedList?.active).toBe(false);
    expect(capturedList?.stale).toBe(false);
  });

  it.each([true, false])('recovers from a disconnected Lyrics search without losing the query (Android = %s)', material => {
    android = material;
    const page = <SearchScreen link={() => '/'} onOpen={onOpen} onTrackMenu={vi.fn()} />;
    const { rerender } = render(page);
    act(() => { capturedFieldOnChange?.('tate'); });
    fireEvent.click(screen.getByRole('button', { name: 'Lyrics' }));
    expect(requested).toHaveBeenLastCalledWith('tate', 'lyrics');
    offline = true;
    rerender(<SearchScreen link={() => '/'} onOpen={onOpen} onTrackMenu={vi.fn()} />);
    expect(screen.getByText(/Searching lyrics needs your server/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Search everything/i }));
    expect(requested).toHaveBeenLastCalledWith('tate', 'all');
    expect(screen.getByText(material ? 'Offline search' : 'On This iPhone')).toBeTruthy();
    expect(capturedList?.shown).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Lyrics' }));
    offline = false;
    rerender(<SearchScreen link={() => '/'} onOpen={onOpen} onTrackMenu={vi.fn()} />);
    expect(requested).toHaveBeenLastCalledWith('tate', 'lyrics');
    expect(screen.queryByText(/Searching lyrics needs your server/)).toBeNull();
    expect(capturedList?.shown).toHaveLength(3);
  });

  function tapSong({ songs }: SearchListProps) {
    if (android) {
      const { result } = renderHook(() => useSongRowHandlers(songs, { restartIfCurrent, continueFrom: vi.fn() }));
      result.current.play(0);
    } else {
      const { result } = renderHook(() => useNativeSongRows([{ id: 'results', songs }]));
      result.current.onAction({ type: 'play', item: result.current.ids.get('results')![0]! });
    }
  }

  it.each(['iOS', 'Android'])('dismisses the keyboard when playing a song result on %s', platform => {
    android = platform === 'Android';
    tapSong(renderActiveSearch());
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);
    expect(playTracks).toHaveBeenCalledTimes(1);
    expect(addRecent).toHaveBeenCalledExactlyOnceWith({ type: 'track', track });
    expect(prime).not.toHaveBeenCalled();
  });

  it.each(['iOS', 'Android'])('dismisses the keyboard when restarting a paused result on %s without replacing the queue or updating recents', platform => {
    android = platform === 'Android';
    currentId = track.id;
    tapSong(renderActiveSearch());
    expect(restartIfCurrent).toHaveBeenCalledExactlyOnceWith(track.id, undefined);
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);
    expect(playTracks).not.toHaveBeenCalled();
    expect(addRecent).not.toHaveBeenCalled();
    expect(prime).not.toHaveBeenCalled();
  });

  it('passes the offline result’s current description to the queue before playback', () => {
    offline = true;
    tapSong(renderActiveSearch());
    expect(prime).toHaveBeenCalledExactlyOnceWith(playTracks.mock.calls[0]![0]);
    expect(prime).toHaveBeenCalledBefore(playTracks);
  });

  it('dismisses the keyboard when tapping an unavailable song or selecting a collection result', () => {
    const list = renderActiveSearch();
    list.songs.onUnavailable?.(0);
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith('/album/al1');

    list.onSelect({ type: 'artist', artist });
    expect(dismissKeyboard).toHaveBeenCalledTimes(2);
  });

  it('dismisses the keyboard when playing an album from its Search row menu', () => {
    const list = renderActiveSearch();
    const playAction = list.menuFor({ type: 'album', album }).find(action => action.title === 'Play');
    expect(playAction).toBeDefined();
    playAction!.onPress();
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);
    expect(playAlbum).toHaveBeenCalledWith('al1', false);
  });
});
