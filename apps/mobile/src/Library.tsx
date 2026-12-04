import { albumPresentation, canFetch, searchContext, searchFilters, type SearchFilter, type SearchItem } from '@squirmy/client-core';
import type { AlbumSummary, ArtistSummary, HomeSection, LibraryItem, PlaybackContext, PlaylistSummary, TrackSummary } from '@squirmy/contracts';
import { useNavigation, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type PropsWithChildren, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, Text, useWindowDimensions, View, type ViewStyle } from 'react-native';
import { useAccount, useWantlistEnabled } from './account/AccountProvider';
import { shade } from './data/color';
import {
  libraryMatchLimit, libraryMatchMinLength, useAllPlaylists, useGenreCovers, useGenres, useHome, useLibraryAlbumIds, usePlaylistFolders,
  useLibraryItems, useLibraryList, useLibraryMatches, useServerAlbums,
} from './data/queries';
import { useLibraryActions, useLikeFailures } from './data/library';
import { useViewer } from './downloads/DownloadsProvider';
import {
  BrowseButton, GenreGrid, LibrarySort, LibraryViewMenu, SearchField, TitleMenu,
  type RowAction, type SearchHandle,
} from './library/BrowseControls';
import { HomeList } from './library/HomeList';
import { LibraryList, type LibraryListHandle } from './library/LibraryList';
import { SearchList } from './library/SearchList';
import { emptyServer } from './library/libraryEmpty';
import { shownMatches } from './library/librarySearch';
import { localResults } from './library/localSearch';
import { useLocalSearch } from './library/useLocalSearch';
import {
  catalogNoteText, moreFailedText, reuseUnchanged, searchEnd, searchFilterLabels, searchNotice, searchNoticeText, searchPlaceholders, type ShownItems,
} from './library/search';
import { useRecentSearches, useSearchList } from './library/useSearchList';
import { radioFailure } from './library/failures';
import { defaultSort, serverDefaultSort, serverSort, serverSortNames, sortNames, sortOptions, type ServerSortName, type SortName } from './library/sorting';
import type { Page } from './library/links';
import { AlbumNavButton, BrowseBackButton } from './library/AlbumButtons';
import { albumPlaylistSheet, useAlbumPlayer } from './library/collectionActions';
import { albumActions, libraryEntry } from './library/albumActions';
import { useArtistRadio } from './library/useArtistRadio';
import { similarSongsId } from './library/similarSongs';
import { chooseLibraryView, gridLayout, libraryViewOption, wideGridWidth } from './library/gridLayout';
import { setLibraryView, useLibraryView } from './library/libraryView';
import { displayFontScale, isAccessibilitySize } from './fontScale';
import {
  albumCollection, artistCollection, EmptyState, gutter, largeTextScale, likedCollection, matches,
  OfflineBadge, playlistCollection, QueryState, SectionTitle, tapFeedback, useCollectionDim, type Collection,
} from './library/shared';
import { useRealtime, useScanProgress } from './data/realtime';
import { useStationPlayback, type StationPlayback } from './library/stationPlayback';
import { homeEmpty } from './library/homeEmpty';
import { pinnedFirst, playlistsShown } from './library/playlistFolders';
import type { SongListProps } from './library/SongList';
import { usePlaybackActions } from './playback';
import { createThemedStyles, radii, useColors } from './theme';
import { Cover } from './ui';
import { deviceNoun } from './thisDevice';
import { navButtonHeight, useFloatingNav } from './tabChrome';


export type BrowseProps = {
  /** Where a page lives in this tab. Tiles link there so the page can zoom out of their cover. */
  link: (page: Page, id: string) => Href;
  onOpen: (href: Href) => void;
  onTrackMenu: (track: TrackSummary, playlist?: { id: string; itemId: string }) => void;
  onOpenDevices?: () => void;
  onOpenAccount?: () => void;
  onOpenDownloads?: () => void;
  /** A page pushed over the tab's own: its back button. */
  onBack?: () => void;
  bottomInset?: number;
};

function sectionSize(section: HomeSection) {
  switch (section.kind) {
    case 'albums': return section.albums.length;
    case 'artists': return section.artists.length;
    case 'tracks': return section.tracks.length;
    case 'playlists': return section.playlists.length;
    case 'items': return section.items.length;
    case 'stations': return section.stations.length;
    // A kind from a newer server than this app shows nothing.
    default: return 0;
  }
}

/**
 * `link`, as one function for the screen's life, so what is built from it is not built again
 * on every render: where a page lives in a tab does not change while the tab is on screen.
 */
function useStableLink(link: BrowseProps['link']): BrowseProps['link'] {
  const latest = useRef(link);
  latest.current = link;
  return useCallback((page, id) => latest.current(page, id), []);
}

/**
 * `make`, run once for each source object while `make` stays the same function: the same
 * item keeps the one result made for it, so what is built from it can tell it has not changed.
 */
function useMadeOnce<S extends object, T>(make: (source: S) => T): (source: S) => T {
  const made = useMemo(() => new WeakMap<S, T>(), [make]);
  return useCallback((source: S) => {
    if (!made.has(source)) made.set(source, make(source));
    return made.get(source)!;
  }, [made, make]);
}

/** `stations`, as one object until what it says changes; `play` always reaches the latest. */
function useSteadyStations(stations: StationPlayback): StationPlayback {
  const play = useRef(stations.play);
  play.current = stations.play;
  const { starting, offline, failures } = stations;
  return useMemo(() => ({ play: station => play.current(station), starting, offline, failures }), [failures, offline, starting]);
}

/**
 * Runs `onRetap` when this page's own tab is tapped while the page is on screen. A tap that
 * changes tabs, or that pops a page pushed over this one, does nothing here.
 */
function useTabRetap(onRetap: () => void) {
  const navigation = useNavigation();
  const tabs = useNavigation<{ addListener: (event: 'tabPress', listener: () => void) => () => void }>('/(tabs)');
  const latest = useRef(onRetap);
  latest.current = onRetap;
  useEffect(() => tabs.addListener('tabPress', () => {
    if (navigation.isFocused()) latest.current();
  }), [navigation, tabs]);
}

/** The height of a tab's title row (`pageHeader`). */
const titleRowHeight = 48;
/** The width a tab's title needs beside the tabs at the default text size: "Listen now", the widest, and a little air. */
const tabTitleWidth = 190;

/**
 * Where a tab's title row goes. On iPad it shares the tab bar's row, as a pushed page's buttons
 * do, with the title before the tabs and its buttons after them: `titleRoom` is the width the
 * title has there. Elsewhere, and where the title would not fit before the tabs, the row is `gap`
 * under the safe area. `top` is the safe area's, which the status bar's edge covers.
 */
function useTitleRow(gap: number): { top: number; rowTop: number; titleRoom?: number } {
  const nav = useFloatingNav(gap);
  const { fontScale } = useWindowDimensions();
  const room = nav.side - gutter;
  if (!nav.inTabBar || room < tabTitleWidth * Math.min(fontScale, displayFontScale)) {
    return { top: nav.contentTop, rowTop: nav.contentTop + gap };
  }
  // The row is a little taller than the tabs, and centred on them.
  return { top: nav.contentTop, rowTop: nav.top - (titleRowHeight - navButtonHeight) / 2, titleRoom: room };
}

/** A tab's title and the buttons after it. With `titleRoom` (`useTitleRow`) the tabs are between them. */
function TitleRow({ title, titleRoom, style, children }: PropsWithChildren<{ title: ReactNode; titleRoom?: number; style?: ViewStyle }>) {
  const styles = useStyles();
  // In the tab bar's row a title that wraps, such as a long folder name, grows downward and leaves the buttons beside the tabs.
  return <View style={[styles.pageHeader, titleRoom !== undefined && styles.tabRowHeader, style]}>
    <View style={[styles.titleSlot, titleRoom === undefined ? styles.flex : { width: titleRoom }]}>{title}</View>
    <View style={styles.titleEnd}>{children}</View>
  </View>;
}

export function HomeScreen({ link: anyLink, onOpen: anyOnOpen, onTrackMenu: anyOnTrackMenu, onOpenDevices, onOpenAccount, bottomInset = 155 }: BrowseProps) {
  const styles = useStyles();
  // One of each for the screen's life, so the rails, which take them, are not drawn again for them.
  const link = useStableLink(anyLink);
  const latest = useRef({ onOpen: anyOnOpen, onTrackMenu: anyOnTrackMenu });
  latest.current = { onOpen: anyOnOpen, onTrackMenu: anyOnTrackMenu };
  const onOpen = useCallback((href: Href) => latest.current.onOpen(href), []);
  const onTrackMenu = useCallback<BrowseProps['onTrackMenu']>((track, playlist) => latest.current.onTrackMenu(track, playlist), []);
  const { top, rowTop, titleRoom } = useTitleRow(12);
  const { state } = useAccount();
  const home = useHome();
  const stations = useSteadyStations(useStationPlayback());
  const wantlist = useWantlistEnabled();
  // A Home saved before the wantlist was switched off may still have it.
  const sections = (home.data?.sections ?? []).filter(section => sectionSize(section) > 0 && (wantlist || section.id !== 'wantlist'));
  const viewer = useViewer();
  const router = useRouter();
  const scan = useScanProgress();
  const empty = homeEmpty({ canFindMusic: canFetch(viewer), isAdmin: state.status === 'signedIn' && state.user.role === 'admin', scan });
  const list = useRef<LibraryListHandle>(null);
  // Re-tapping Home goes back to its top, as the system's tabs do.
  useTabRetap(() => list.current?.scrollToTop(true));

  return <View style={styles.page}>
    <HomeList handle={list} sections={sections} link={link} onOpen={onOpen} onTrackMenu={onTrackMenu} stations={stations}
      top={top} contentGap={rowTop - top} bottomInset={bottomInset} header={<>
      <TitleRow titleRoom={titleRoom} style={styles.homeHeader}
        title={<Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={[styles.pageTitle, styles.flex]}>Listen now</Text>}>
        {onOpenDevices && <BrowseButton label="Playback devices" icon={deviceNoun() === 'iPad' ? 'laptopcomputer.and.ipad' : 'laptopcomputer.and.iphone'} glass onPress={onOpenDevices} />}
        {onOpenAccount && <BrowseButton label="Account" icon="person.crop.circle" glass onPress={onOpenAccount} />}
      </TitleRow>
      <OfflineBadge style={styles.homeOffline} />
      {!home.data && <QueryState query={home} what="your music" />}
      {home.data && !sections.length && <EmptyState icon={empty.icon} title={empty.title} description={empty.description}
        action={empty.findMusic ? { title: 'Find music', onPress: () => { tapFeedback(); router.navigate('/(tabs)/(search)'); } } : undefined} />}
    </>} />
  </View>;
}


// What the Library shows, chosen from its title. 'Library' is everything.
const libraryCategories = ['Library', 'Playlists', 'Albums', 'Artists', 'Songs'] as const;
type LibraryCategory = typeof libraryCategories[number];
const librarySections = [{ options: libraryCategories }];
const songSorts = sortNames.filter(name => name !== 'Recently played' && name !== 'Year');

/** Where the Library's Songs play from. */
const songsContext: PlaybackContext = { type: 'other', id: null, title: 'Songs' };

/** The space a pushed page keeps over its title for the floating back button (`albumNavSize` on the other pages). */
const backButtonSpace = 8 + 44;

/**
 * The Library: the user's albums, artists, playlists and Liked Songs. With `server`, On this
 * server (Home's See all): the server's albums, whatever is in the library, with the same
 * grid or list, sorts (but Recently played) and search, and no pins or playlists, as web's.
 */
export function LibraryScreen({ link: anyLink, onTrackMenu, onOpen, onOpenDownloads, onBack, server = false, bottomInset = 155 }: BrowseProps & { server?: boolean }) {
  const styles = useStyles();
  const link = useStableLink(anyLink);
  // Each item keeps the one Collection made for it (`useMadeOnce`), dimmed or not, so a row
  // whose items did not change is the same row and the list skips redrawing it.
  const collectionDim = useMadeOnce(useCollectionDim());
  const { offline } = useRealtime();
  const floatingNav = useFloatingNav(8);
  const { contentTop: top } = floatingNav;
  const contentGap = 12;
  const titleRow = useTitleRow(contentGap);
  const { width, fontScale } = useWindowDimensions();
  const actions = usePlaybackActions();
  const list = useRef<LibraryListHandle>(null);
  useTabRetap(() => list.current?.scrollToTop(true));
  const [sortName, setSortName] = useState<SortName>(server ? serverDefaultSort : defaultSort);
  const [songSortName, setSongSortName] = useState<SortName>(serverDefaultSort);
  const [category, setCategory] = useState<LibraryCategory>('Library');
  const showSongs = category === 'Songs';
  const view = useLibraryView();
  const grid = !view.list;
  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [folderId, setFolderId] = useState<string | null>(null);
  const playlistScope = category === 'Playlists';
  const folders = usePlaylistFolders(playlistScope);
  const currentFolder = folders.data?.find(folder => folder.id === folderId);
  const sort = sortOptions[sortName];
  const { columns, tileSize } = gridLayout(width, fontScale, view.size);
  const libraryItems = useLibraryItems(sort, !server);
  const serverAlbums = useServerAlbums(server && sort !== 'played' ? sort : serverSort(serverDefaultSort), server);
  const songSort = sortOptions[songSortName];
  const songs = useLibraryList('tracks', songSort === 'played' ? 'recent' : songSort, showSongs);
  const library = server ? serverAlbums : showSongs ? songs : libraryItems;
  // A single character narrows what is loaded. Longer queries search the server's library, or
  // offline what the phone holds of it (`useLocalSearch`), ranked the same way.
  const searching = [...query.trim()].length >= libraryMatchMinLength;
  const libraryFound = useLibraryMatches(offline || playlistScope ? '' : query);
  const localFound = useLocalSearch(query, server ? 'all' : 'library', searching && offline && !playlistScope);
  // Every playlist, so one far down the list is found too.
  const playlists = useAllPlaylists((playlistScope || (searching && category === 'Library')) && !server);
  // The search finds albums with any file on the server; the Albums list's own membership
  // decides which of them are in the library (`libraryAlbumMatches`). On this server keeps them all.
  const needsAlbumMembership = !server && !playlistScope && !showSongs && category !== 'Artists';
  const albumIds = useLibraryAlbumIds(searching && needsAlbumMembership);
  // A list that could not be read cannot rule a match out.
  const membership = useMemo(() => albumIds.data ?? (albumIds.isError ? { ids: [], complete: false } : undefined), [albumIds.data, albumIds.isError]);
  const pending = !offline && (libraryFound.pending || (needsAlbumMembership && albumIds.isPending && !albumIds.isError));
  const matched = useMemo(() => localFound ? localResults(localFound)
    : libraryFound.data && shownMatches(libraryFound.data, server ? 'server' : 'library', membership),
  [libraryFound.data, localFound, membership, server]);
  // Offline, the saved list stands for the search: it has its answer already.
  const active = playlistScope ? playlists : searching && !offline ? libraryFound : library;

  // Sorted by year, the year says why an album is where it is.
  const albumSubtitle = useCallback((album: AlbumSummary) => sort === 'year' && album.year ? `${album.artistCredit} · ${album.year}` : album.artistCredit, [sort]);
  // The server lists the pins first; whether each item is pinned is known here, not in a search.
  // The server's albums have no pins: `pinned` stays unknown, so their menus offer none.
  const libraryCollection = useMadeOnce(useCallback((item: LibraryItem): Collection => {
    const pinned = { pinned: item.pinned };
    switch (item.kind) {
      case 'liked': return { ...likedCollection(link), ...pinned };
      case 'playlist': return { ...playlistCollection(item.playlist, link), ...pinned };
      case 'album': return { ...albumCollection(item.album, link, albumSubtitle(item.album)), ...pinned };
      case 'artist': return { ...artistCollection(item.artist, link), ...pinned };
    }
  }, [albumSubtitle, link]));
  const serverCollection = useMadeOnce(useCallback((album: AlbumSummary) => albumCollection(album, link, albumSubtitle(album)), [albumSubtitle, link]));
  const playlistItem = useMadeOnce(useCallback((playlist: PlaylistSummary) => playlistCollection(playlist, link), [link]));
  const albumItem = useMadeOnce(useCallback((album: AlbumSummary) => albumCollection(album, link), [link]));
  const artistItem = useMadeOnce(useCallback((artist: ArtistSummary) => artistCollection(artist, link), [link]));
  const liked = useMemo(() => likedCollection(link), [link]);
  const allItems = useMemo(() => server ? serverAlbums.items.map(serverCollection) : libraryItems.items.map(libraryCollection),
    [libraryCollection, libraryItems.items, server, serverAlbums.items, serverCollection]);
  // Nothing typed keeps everything: no need to compare each name with it.
  const filtering = Boolean(query.trim());
  const items = useMemo(() => {
    const found = (item: Collection) => !filtering || matches(query, item.title, item.subtitle);
    if (showSongs) return [];
    if (playlistScope) {
      if (offline && !playlists.data && !currentFolder) {
        return allItems.filter(item => (item.kind === 'playlist' || item.kind === 'liked') && found(item)).map(collectionDim);
      }
      const nested = playlistsShown(playlists.items, { folder: currentFolder, folders: folders.data, searching: filtering });
      const pins = new Set(allItems.filter(item => item.pinned && (item.kind === 'playlist' || item.kind === 'liked')).map(item => item.key));
      return pinnedFirst([...(currentFolder ? [] : [liked]), ...nested.map(playlistItem)].filter(found).map(collectionDim), pins);
    }
    const categoryMatches = (item: Collection) => category === 'Library' || (category === 'Albums' ? item.kind === 'album' : item.kind === 'artist');
    if (!searching) return allItems.filter(item => categoryMatches(item) && found(item)).map(collectionDim);
    const matchingPlaylists = server ? [] : [liked, ...playlists.items.map(playlistItem)].filter(found);
    return [
      ...matchingPlaylists,
      ...(matched?.albums ?? []).map(albumItem),
      ...(matched?.artists ?? []).map(artistItem),
    ].filter(categoryMatches).map(collectionDim);
  }, [albumItem, allItems, artistItem, category, collectionDim, currentFolder, filtering, folders.data, liked, matched, offline, playlistItem, playlistScope,
    playlists.data, playlists.items, query, searching, server, showSongs]);
  const tracks = useMemo(() => {
    if (searching) return category === 'Library' || showSongs ? matched?.tracks ?? [] : [];
    if (!showSongs) return [];
    return filtering ? songs.items.filter(track => matches(query, track.title, track.artistCredit, track.album?.title ?? '')) : songs.items;
  }, [category, filtering, matched, query, searching, showSongs, songs.items]);
  const songList = useMemo((): SongListProps => ({
    tracks, onTrackMenu: track => onTrackMenu(track), context: songsContext,
    onPlay: start => actions.playTracks(tracks, { start, context: songsContext }),
  }), [actions, onTrackMenu, tracks]);
  const empty = !items.length && !tracks.length;
  // The Library always lists Liked Songs, so only the server's music can be empty here.
  const serverEmpty = server && category === 'Library' && !query && library.data && !library.hasNextPage && !serverAlbums.items.length;
  // Counted before what is outside the library is left out: the server stopped at the limit either way.
  const answered = offline ? undefined : libraryFound.data;
  const capped = searching && answered && Math.max(answered.albums.length, answered.tracks.length, answered.artists.length) >= libraryMatchLimit;

  const title = server ? 'On this server' : currentFolder?.name ?? category;
  const scrollToTop = () => list.current?.scrollToTop(false);
  const loadMore = !playlistScope && !searching && !offline && library.hasNextPage;
  // A pushed page keeps the top for its floating back button, as the other pages do, unless it is in
  // the tab bar's row. The tab's own title row may share that row itself (`useTitleRow`).
  const contentTop = onBack ? top + (floatingNav.inTabBar ? contentGap : backButtonSpace) : titleRow.rowTop;

  const newPlaylist = () => {
    tapFeedback();
    onOpen({ pathname: '/name-playlist', params: { mode: 'create' } });
  };

  // Where a pushed page's Back is in the tab bar's row, its search button goes there too, past the tabs.
  const searchInTabBar = onBack !== undefined && floatingNav.inTabBar;
  const searchButton = {
    icon: showSearch ? 'xmark' : 'magnifyingglass',
    label: showSearch ? `Close ${server ? 'search of this server' : 'library search'}` : server ? 'Search this server' : 'Search library',
    onPress: () => {
      tapFeedback();
      if (showSearch) setQuery('');
      // The field opens at the top of the page, which the floating button may be far from.
      else if (searchInTabBar) scrollToTop();
      setShowSearch(!showSearch);
    },
  };

  return <View style={styles.page}>
    <LibraryList handle={list} mode={grid ? 'grid' : 'list'} items={items} songs={songList} showSongHeading={!showSongs}
      columns={columns} tileSize={tileSize} onEndReached={loadMore ? library.loadMore : undefined}
      top={top} contentTop={contentTop} bottomInset={bottomInset} onOpen={onOpen}
      header={<>
        <TitleRow titleRoom={onBack ? undefined : titleRow.titleRoom} style={styles.libraryHeader} title={server
          ? <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={[styles.pageTitle, styles.flex]}>{title}</Text>
          : <TitleMenu title={title} hint="Chooses what the library shows" sections={librarySections} value={category} onChange={next => {
            tapFeedback();
            setCategory(next);
            setFolderId(null);
            scrollToTop();
          }} />}>
          <OfflineBadge />
          {onOpenDownloads && !server && <BrowseButton glass icon="arrow.down.circle" label="Downloads" onPress={() => { tapFeedback(); onOpenDownloads(); }} />}
          {!searchInTabBar && <BrowseButton glass {...searchButton} />}
        </TitleRow>
        {currentFolder && <View style={styles.sortRow}>
          <BrowseButton label="All playlist folders" title="All folders" icon="chevron.left" onPress={() => { setFolderId(null); scrollToTop(); }} />
        </View>}
        {playlistScope && !currentFolder && !query.trim() && folders.data?.map(folder =>
          <View style={styles.sortRow} key={folder.id}><BrowseButton label={`Open folder ${folder.name}`} title={folder.name} icon="folder"
            onPress={() => { setFolderId(folder.id); scrollToTop(); }} /></View>)}
        {showSearch && <View style={styles.librarySearch}>
          <SearchField value={query} onChange={setQuery} placeholder={server ? 'Find on this server' : 'Find in your library'} autoFocus />
        </View>}
        <View style={styles.sortRow}>
          {/* Matches from the server come best first, whatever the sort. */}
          {!playlistScope && !searching && (showSongs
            ? <LibrarySort options={songSorts} value={songSortName} onChange={setSongSortName} />
            : server
            ? <LibrarySort<ServerSortName> options={serverSortNames} value={sortName === 'Recently played' ? serverDefaultSort : sortName} onChange={setSortName} />
            : <LibrarySort options={sortNames} value={sortName} onChange={setSortName} />)}
          <View style={styles.libraryActions}>
            {!offline && !server && <BrowseButton label="New playlist" icon="plus" onPress={newPlaylist} />}
            {/* A wide window's grid has sizes to choose among, so its button is a menu. */}
            {!showSongs && (width >= wideGridWidth
              ? <LibraryViewMenu value={libraryViewOption(view)} onChange={option => { tapFeedback(); setLibraryView(chooseLibraryView(view, option)); }} />
              : <BrowseButton label={grid ? 'Show list view' : 'Show grid view'} icon={grid ? 'list.bullet' : 'square.grid.2x2'}
                onPress={() => { tapFeedback(); setLibraryView({ ...view, list: grid }); }} />)}
          </View>
        </View>
        {!active.data && !(offline && !empty) && <QueryState query={active} what={server ? 'this server’s music' : 'your library'} />}
        {!playlistScope && serverEmpty && <EmptyState {...emptyServer} />}
        {!playlistScope && category !== 'Library' && !query && active.data && empty && !loadMore
          && <EmptyState icon={showSongs ? 'music.note' : 'square.stack'} title={`No ${category.toLowerCase()} yet`}
            description={showSongs ? 'Songs you save, and the songs of albums you save, show up here.' : 'Save music to see it here.'} />}
        {currentFolder && !query && active.data && empty && <EmptyState icon="folder" title="This folder is empty" description="Move playlists into this folder on the web." />}
        {query && active.data && empty && !loadMore && !(searching && pending) && <EmptyState icon="magnifyingglass" title="Nothing found"
          description="Try another search." />}
      </>}
      footer={<>
        {(!playlistScope && (searching ? pending && !empty : library.isFetchingNextPage)) && <ActivityIndicator style={styles.more} />}
        {loadMore && !library.isFetchingNextPage && (library.isFetchNextPageError || (category !== 'Library' && !showSongs)) && <View style={styles.sortRow}>
          <BrowseButton label={library.isFetchNextPageError ? 'Try again' : 'Load more'}
            title={library.isFetchNextPageError ? 'Try again' : 'Load more'} onPress={library.loadMore} />
        </View>}
        {!playlistScope && capped && <Text style={styles.matchNote}>Showing the best {libraryMatchLimit} matches. Type more to narrow them down.</Text>}
      </>} />
    {onBack && <View pointerEvents="box-none" style={[styles.nav, { top: floatingNav.top }]}>
      <BrowseBackButton onPress={onBack} />
      {searchInTabBar && <View style={styles.navEnd}><AlbumNavButton {...searchButton} /></View>}
    </View>}
  </View>;
}

// What Search finds, chosen from its title. Lyrics and credits look inside songs rather than at names.
const searchSections = [
  { options: searchFilters.filter(filter => filter !== 'lyrics' && filter !== 'credits') },
  { title: 'Words in songs', options: ['lyrics', 'credits'] as const },
];
const searchMenuLabel = (filter: SearchFilter) => filter === 'all' ? 'Everything' : searchFilterLabels[filter];
const recentItems = 10;

/**
 * A part of the results that could not be had, said where it is missing (above the rows, or at
 * their end), with Try again; a spinner in its place while it is asked again.
 */
function RetryNote({ message, retrying, onRetry }: { message: string; retrying: boolean; onRetry: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return <View style={styles.retryNote}>
    <Text style={styles.retryNoteText}>{message}</Text>
    {retrying ? <ActivityIndicator style={styles.retryBusy} color={colors.muted} accessibilityLabel="Trying again" />
      : <BrowseButton label="Try again" title="Try again" onPress={() => { tapFeedback(); onRetry(); }} />}
  </View>;
}

/** `items`, keeping the objects of results that did not change since the last answer (`reuseUnchanged`). */
function useReusedItems(items: readonly SearchItem[] | null): readonly SearchItem[] | null {
  const previous = useRef<ShownItems>(new Map());
  return useMemo(() => {
    if (!items) return null;
    const next = reuseUnchanged(previous.current, items);
    previous.current = next.shown;
    return next.items;
  }, [items]);
}

/**
 * Search: one list of results for what is typed, every kind mixed as the server ranks them,
 * with filters that narrow it to one kind and page further. A song plays with the songs
 * found after it; an artist, album or playlist opens, and a long press or its ellipsis
 * offers what can be done with it. Before anything is typed: recently viewed results and genres.
 */
export function SearchScreen({ link: anyLink, onOpen, onTrackMenu, bottomInset = 155 }: BrowseProps) {
  const colors = useColors();
  const styles = useStyles();
  const { rowTop, titleRoom } = useTitleRow(12);
  const { width, fontScale } = useWindowDimensions();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchFilter>('all');
  const searchInput = useRef<SearchHandle>(null);
  const list = useSearchList(query, filter);
  const recents = useRecentSearches();
  const genres = useGenres();
  const link = useStableLink(anyLink);
  // One genre a row at accessibility text sizes, so its name fits on the tile.
  const genreColumns = fontScale >= largeTextScale ? 1 : 2;
  // At accessibility sizes the history's Clear button goes under its heading, so each word of it keeps a whole line.
  const stackHeading = isAccessibilitySize(fontScale);
  const genreWidth = Math.floor((width - gutter * 2 - 12 * (genreColumns - 1)) / genreColumns);
  const { offline } = useRealtime();
  const actions = usePlaybackActions();
  const albumPlayer = useAlbumPlayer();
  const viewer = useViewer();
  const { setLiked } = useLibraryActions();
  const likeFailures = useLikeFailures();
  // An artist's radio that didn't start: its menu entry says so for a few seconds, and choosing it tries again.
  const radio = useArtistRadio();

  useTabRetap(() => searchInput.current?.focus());

  // The server answers nothing under two characters; keep what was searched before until a search can find something.
  const term = query.trim();
  const active = [...term].length >= 2;
  const viewed = useMemo(() => recents.list.slice(0, recentItems), [recents.list]);
  const found = useReusedItems(active ? list.items : null);
  const shown: readonly SearchItem[] = active ? found ?? [] : viewed;

  const tracks = useMemo(() => shown.flatMap(item => (item.type === 'track' ? [item.track] : [])), [shown]);
  const songs = useMemo((): SongListProps => ({
    tracks, kind: 'Song', onTrackMenu: track => onTrackMenu(track),
    // As on the web, a song that can't play opens its album, where there may be more to say or want.
    onUnavailable: index => {
      const track = tracks[index]!;
      if (!track.album) return;
      recents.add({ type: 'track', track });
      onOpen(link('album', track.album.id));
    },
    onPlay: index => {
      const track = tracks[index]!;
      recents.add({ type: 'track', track });
      // The song on its own: when it ends, autoplay goes on with music like it, not the rest of what was found.
      actions.playTracks([track], { start: 0, context: searchContext(active ? term : '') });
    },
  }), [actions, active, link, onOpen, onTrackMenu, recents, term, tracks]);

  // What a row's menu does, reached through here so the menus need not change with every render.
  const runners = useRef({ albumPlayer, setLiked, radio, onOpen, link, add: recents.add });
  runners.current = { albumPlayer, setLiked, radio, onOpen, link, add: recents.add };
  const menuFor = useCallback((item: Exclude<SearchItem, { type: 'track' }>, radioFailed: boolean): RowAction[] => {
    if (offline) return [];
    const run = () => runners.current;
    /** The heart's entry (`libraryEntry`); nothing when the answer does not say. */
    const saveAction = (type: 'album' | 'artist', id: string, name: string, liked: boolean | undefined): RowAction[] => {
      if (liked === undefined) return [];
      return [libraryEntry({ liked, failed: likeFailures.has(`${type}:${id}`) }, saved => { tapFeedback(); run().setLiked(type, id, saved, name); })];
    };
    if (item.type === 'album') {
      const { album } = item;
      // The album's own menu (`albumActions`), with the heart when the server said whether it is saved.
      return albumActions({
        plays: albumPresentation(album, viewer) === 'normal', offline, artists: album.artists,
        saved: album.liked === undefined ? undefined : { liked: album.liked, failed: likeFailures.has(`album:${album.id}`) },
      }, {
        play: shuffle => { tapFeedback(); run().albumPlayer.play(album.id, shuffle); },
        enqueue: placement => run().albumPlayer.enqueue(album.id, album.title, placement),
        openSimilar: () => run().onOpen(run().link('songs', similarSongsId('album', album.id))),
        addToPlaylist: () => run().onOpen(albumPlaylistSheet(album.id)),
        setSaved: saved => { tapFeedback(); run().setLiked('album', album.id, saved, album.title); },
        goToArtist: index => run().onOpen(run().link('artist', album.artists[index]!.id)),
      });
    }
    if (item.type === 'artist') {
      // The menu has closed, so the player says the radio is on its way, and that it failed if it
      // does (VoiceOver hears both from there).
      return [{
        title: radioFailed ? radioFailure : 'Start radio', icon: radioFailed ? 'exclamationmark.circle' : 'dot.radiowaves.left.and.right', onPress: () => {
          tapFeedback();
          run().radio.start(item.artist);
        },
      }, ...saveAction('artist', item.artist.id, item.artist.name, item.artist.liked)];
    }
    return [{ title: 'Open', icon: 'music.note.list', onPress: () => run().onOpen(run().link('playlist', item.playlist.id)) }];
  }, [likeFailures, offline, viewer]);
  const onSelect = useCallback((item: Exclude<SearchItem, { type: 'track' }>) => { tapFeedback(); runners.current.add(item); }, []);

  const collectionDim = useCollectionDim();

  const genreNames = useMemo(() => (genres.data ?? []).slice(0, 6).map(genre => genre.name), [genres.data]);
  const genreCovers = useGenreCovers(genreNames);

  const retry = () => void list.refetch();
  const notice = active ? searchNotice(list, offline) : null;
  const noticeText = searchNoticeText(notice, { term, filter, device: deviceNoun() });
  const end = active ? searchEnd(list) : null;
  const header = active ? <>
    {noticeText ? <EmptyState icon={noticeText.icon} title={noticeText.title} description={noticeText.description}
      action={noticeText.retry ? { title: 'Try again', busy: notice === 'catalogEmpty' && list.retrying, onPress: () => { tapFeedback(); retry(); } } : undefined} />
      : notice === 'searching' ? <View style={styles.searching}><ActivityIndicator color={colors.muted} accessibilityLabel="Searching" /></View>
        : notice === 'catalogNote' && <RetryNote message={catalogNoteText} retrying={Boolean(list.retrying)} onRetry={retry} />}
  </> : undefined;
  const footer = active ? (end === 'moreFailed' ? <RetryNote message={moreFailedText} retrying={false} onRetry={list.retryMore!} />
    : end === 'loading' ? <ActivityIndicator style={styles.more} color={colors.muted} /> : undefined)
    // Without genres or recently viewed results, the page still says what it is for rather than stand empty.
    : genreNames.length === 0 ? shown.length ? undefined : genres.data
      ? <EmptyState icon="magnifyingglass" title="Search your music" description="Find songs, albums, artists and playlists by name." />
      : <QueryState query={genres} what="genres" />
    : <View style={styles.searchGenres}>
      <SectionTitle title="Browse by genre" />
      <View style={styles.genres}>
        <GenreGrid columns={genreColumns} items={genreNames.map((name, index) => {
          const artwork = genreCovers[index]?.artwork;
          return {
            id: name, title: name, width: genreWidth, color: shade(artwork?.color), artwork,
            cover: <Cover artwork={artwork} size={85} radius={radii.tile} />, onPress: () => onOpen(link('genre', name)),
          };
        })} />
      </View>
    </View>;

  return <View style={[styles.page, { paddingTop: rowTop }]}>
    <TitleRow titleRoom={titleRoom} title={<TitleMenu title={filter === 'all' ? 'Search' : searchFilterLabels[filter]} hint="Chooses what Search finds"
      sections={searchSections} value={filter} label={searchMenuLabel} onChange={next => { tapFeedback(); setFilter(next); }} />}>
      {active && list.pending && !offline && <ActivityIndicator color={colors.muted} />}
      <OfflineBadge />
    </TitleRow>
    <View style={styles.searchHeader}><SearchField inputRef={searchInput} value={query} onChange={setQuery} placeholder={searchPlaceholders[filter]} /></View>
    <SearchList shown={shown} active={active} songs={songs} link={link} collectionDim={collectionDim} menuFor={menuFor} onSelect={onSelect}
      stale={list.stale} radioFailed={radio.failed} onClearRecents={recents.clear} stackHeading={stackHeading} header={header} footer={footer}
      onEndReached={active ? list.loadMore : undefined} bottomInset={bottomInset} onOpen={onOpen} />
  </View>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  homeHeader: { marginBottom: 19 },
  homeOffline: { marginLeft: gutter, marginTop: -9, marginBottom: 19, alignSelf: 'flex-start' },
  pageTitle: { color: colors.text, fontSize: 37, letterSpacing: -1.65, fontWeight: '800' },
  pageHeader: { marginHorizontal: gutter, flexDirection: 'row', alignItems: 'center', minHeight: titleRowHeight, gap: 12 },
  tabRowHeader: { alignItems: 'flex-start' },
  titleSlot: { flexDirection: 'row', alignItems: 'center', minHeight: titleRowHeight },
  titleEnd: { flexDirection: 'row', alignItems: 'center', gap: 12, marginLeft: 'auto', minHeight: titleRowHeight },
  nav: { position: 'absolute', left: 0, right: 0, zIndex: 2, flexDirection: 'row', alignItems: 'center', paddingHorizontal: gutter },
  navEnd: { marginLeft: 'auto' },
  libraryHeader: { marginHorizontal: 0, marginBottom: 10 },
  librarySearch: { paddingBottom: 8 },
  filters: { paddingHorizontal: gutter, marginTop: 13 },
  sortRow: { flexDirection: 'row', alignItems: 'center', minHeight: 43, marginBottom: 4 },
  libraryActions: { flexDirection: 'row', marginLeft: 'auto' },
  more: { marginVertical: 20 },
  matchNote: { color: colors.quiet, fontSize: 13, textAlign: 'center', marginVertical: 18, marginHorizontal: 12 },
  retryNote: { alignItems: 'center', gap: 2, marginVertical: 12, marginHorizontal: 12 },
  retryNoteText: { color: colors.muted, fontSize: 13, textAlign: 'center', lineHeight: 18 },
  retryBusy: { width: 44, height: 44 },
  searching: { paddingVertical: 48, alignItems: 'center' },
  searchHeader: { marginHorizontal: gutter, marginTop: 13 },
  searchGenres: { marginTop: 22, marginHorizontal: -gutter },
  genres: { paddingHorizontal: gutter },
}));
