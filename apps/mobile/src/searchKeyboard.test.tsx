// @vitest-environment jsdom
import type { AlbumSummary, ArtistSummary, TrackSummary } from '@squirmy/contracts';
import type { SearchItem } from '@squirmy/client-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '../test/render';
import type { SearchListProps } from './library/searchResults';

const dismissKeyboard = vi.fn();
const playTracks = vi.fn();
const playAlbum = vi.fn();
const onOpen = vi.fn();
let capturedList: SearchListProps | null = null;
let capturedFieldOnChange: ((value: string) => void) | null = null;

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
    return null;
  },
}));
vi.mock('./library/useSearchList', () => ({
  useSearchList: () => ({ items: searchItems, stale: false, pending: false, failed: false, catalogFailed: false, refetch: vi.fn() }),
  useRecentSearches: () => ({ list: [], add: vi.fn(), clear: vi.fn() }),
}));
vi.mock('./library/BrowseControls', () => ({
  SearchField: ({ onChange }: { onChange: (text: string) => void }) => {
    capturedFieldOnChange = onChange;
    return null;
  },
  TitleMenu: () => null, BrowseButton: () => null, BarButtons: () => null, LibraryViewMenu: () => null, LibrarySort: () => null, GenreGrid: () => null,
}));
vi.mock('./library/shared', async () => ({
  ...await import('./library/collections'), gutter: 22, largeTextScale: 1.5, OfflineBadge: () => null,
  BusyIndicator: () => null, EmptyState: () => null, QueryState: () => null, SectionTitle: () => null,
  tapFeedback: vi.fn(), useCollectionDim: () => (item: unknown) => item,
}));
vi.mock('expo-router', () => ({ useNavigation: () => ({ addListener: () => () => {}, getParent: () => ({ addListener: () => () => {} }) }) }));
vi.mock('./theme', () => ({
  createThemedStyles: () => () => ({}), radii: { tile: 8 },
  useColors: () => ({ muted: '#888', text: '#fff', background: '#000' }),
}));
vi.mock('./data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('./tabChrome', () => ({ useFloatingNav: () => ({ contentTop: 0, top: 0, side: 0 }) }));
vi.mock('./library/MaterialTab', () => ({ materialTabs: false, tabGutter: 22, useTabScroll: vi.fn() }));
vi.mock('./library/contentWidth', () => ({ useContentWidth: () => 834 }));
vi.mock('./library/useAfter', () => ({ useAfter: (value: boolean) => value }));
vi.mock('./playback', () => ({ usePlaybackActions: () => ({ playTracks }) }));
vi.mock('./library/collectionActions', () => ({
  useAlbumPlayer: () => ({ play: playAlbum, enqueue: vi.fn() }),
  albumPlaylistSheet: (id: string) => `/add-to-playlist?albumId=${id}`,
}));
vi.mock('./data/library', () => ({ useLibraryActions: () => ({ setLiked: vi.fn() }), useLikeFailures: () => new Set() }));
vi.mock('./downloads/DownloadsProvider', () => ({ useViewer: () => ({ canAcquire: false, offline: false, downloaded: new Set(), blockedArtists: new Set(), blockedTracks: new Set() }) }));
vi.mock('./account/AccountProvider', () => ({ useAccount: () => ({ state: { status: 'signedIn', server: {} } }) }));
vi.mock('./library/HomeList', () => ({}));
vi.mock('./library/LibraryList', () => ({}));
vi.mock('./library/AlbumButtons', () => ({}));
vi.mock('./library/libraryView', () => ({ libraryCategories: [] }));
vi.mock('./library/useLocalSearch', () => ({ useLocalSearch: () => null }));
vi.mock('./material', () => ({}));
vi.mock('./ui', () => ({ Cover: () => null }));

const { SearchScreen } = await import('./Library');

describe('SearchScreen keyboard dismissal', () => {
  beforeEach(() => {
    capturedList = null;
    capturedFieldOnChange = null;
    dismissKeyboard.mockClear();
    playTracks.mockClear();
    playAlbum.mockClear();
    onOpen.mockClear();
  });

  function renderActiveSearch() {
    render(<SearchScreen link={(page, id) => `/${page}/${id}`} onOpen={onOpen} onTrackMenu={vi.fn()} />);
    act(() => { capturedFieldOnChange?.('tate'); });
    expect(capturedList).not.toBeNull();
    return capturedList!;
  }

  it('dismisses the keyboard when playing a song result from Search', () => {
    const list = renderActiveSearch();
    list.songs.onPlay(0);
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);
    expect(playTracks).toHaveBeenCalledTimes(1);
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
