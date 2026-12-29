import { albumPresentation, canFetch, headingTitle, searchContext, type SearchFilter, type SearchItem } from '@squirmy/client-core';
import type { AlbumSummary, ArtistSummary, HomeSection, LibraryItem, MixSummary, PlaybackContext, PlaylistSummary, TrackSummary } from '@squirmy/contracts';
import { useNavigation, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PropsWithChildren, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { useAccount, useWantlistEnabled } from './account/AccountProvider';
import { dismissKeyboard } from './keyboard';
import { shade } from './data/color';
import {
  libraryMatchLimit, libraryMatchMinLength, useAllLikedMixes, useAllPlaylists, useDiscoverMixes, useGenreCovers, useGenres, useHome, useLibraryAlbumIds, usePlaylistFolders,
  useLibraryItems, useLibraryList, useLibraryMatches, useServerAlbums,
} from './data/queries';
import { useLibraryActions, useLikeFailures, useTrackStore } from './data/library';
import { useDownloadsSummary, useViewer } from './downloads/DownloadsProvider';
import {
  AccountButton, BarButtons, BrowseButton, GenreGrid, LibrarySort, LibraryViewMenu, SearchField, TitleMenu,
  type RowAction, type SearchHandle,
} from './library/BrowseControls';
import { HomeList } from './library/HomeList';
import {
  FilterChips, MaterialLoadingIndicator, materialTabs, ScopeChip, SearchViewHeader, TabAppBar, tabBarEnd, tabGutter, TabSection, TabTitle, useTabScroll, type ChipGroup,
} from './library/MaterialTab';
import { LibraryList, type LibraryGroup, type LibraryListHandle } from './library/LibraryList';
import { SearchList } from './library/SearchList';
import { playableFirst } from './native/browseList';
import { emptyServer } from './library/libraryEmpty';
import { shownMatches } from './library/librarySearch';
import { localResults } from './library/localSearch';
import { useLocalSearch } from './library/useLocalSearch';
import { useOfflineSongs } from './library/useOfflineSongs';
import { usePlayAll } from './library/usePlayAll';
import { playAllFailure } from './library/failures';
import {
  catalogNoteText, firstSearch, moreFailedText, reuseUnchanged, searchEnd, searchFilterLabels, searchNotice, searchNoticeText, searchPlaceholders, type ShownItems,
} from './library/search';
import { useRecentSearches, useSearchList } from './library/useSearchList';
import { defaultSort, serverDefaultSort, serverSort, serverSortNames, sortNames, sortOptions, type ServerSortName, type SortName } from './library/sorting';
import type { Page } from './library/links';
import { BrowseBackButton } from './library/AlbumButtons';
import { albumPlaylistSheet, useAlbumPlayer } from './library/collectionActions';
import { albumActions, libraryEntry } from './library/albumActions';
import {
  liftPinnedCollections, uniqueCollections, useCapabilities, visibleLibraryCategories, visibleSearchFilters, visibleSearchSections,
} from './library/capabilities';
import { similarSongsId } from './library/similarSongs';
import { useContentWidth } from './library/contentWidth';
import { chooseLibraryView, gridLayout, gridSizesFor, libraryViewIcons, libraryViewOption, libraryViewTitles, wrapGridScale } from './library/gridLayout';
import { genreColumns as wideGenreColumns } from './library/regularLayout';
import { setLibraryView, useLibraryCategory, useLibraryView, type LibraryCategory } from './library/libraryView';
import { displayFontScale, isAccessibilitySize } from './fontScale';
import {
  albumCollection, artistCollection, BusyIndicator, contentUnderTitle, EmptyState, gutter, largeTextScale, likedCollection, matches,
  mixCollection, OfflineBadge, playlistCollection, pushedNavGap, QueryState, SectionTitle, tapFeedback, titleRowHeight, useCollectionDim, type Collection,
} from './library/shared';
import { useOffline, useScanProgress } from './data/realtime';
import { homeEmpty } from './library/homeEmpty';
import { pinnedFirst, playlistsShown } from './library/playlistFolders';
import type { SongListProps } from './library/SongList';
import { usePlaybackActions } from './playback';
import { createThemedStyles, radii, useColors } from './theme';
import { Cover } from './ui';
import { deviceNoun } from './thisDevice';
import { useAfter } from './library/useAfter';
import { serverPageTitle } from './library/homeHeading';
import { navButtonHeight, useFloatingNav } from './tabChrome';
import { tabRowContentGap, tabRowTitleSize, tabRowTitleWidth } from './library/tabTitleRow';


export type BrowseProps = {
  /** Where a page lives in this tab. Tiles link there so the page can zoom out of their cover. */
  link: (page: Page, id: string) => Href;
  onOpen: (href: Href) => void;
  onTrackMenu: (track: TrackSummary, playlist?: { id: string; itemId: string }) => void;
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

/** How far a list row, a collection's or a song's, pads its cover from its top (`BrowseMetrics.rowPadding`). */
const rowCoverPadding = 7;
/** The field starts at the same height on Library and Search. */
const searchUnderTitle = 6;
/** Folder rows and group headings sit closer to the title than tiles. */
const controlsUnderTitle = 10;

/** A tab's title row in the iPad's tab bar row: its top, and the width its title has before the tabs. */
type InlineRow = { top: number; titleWidth: number };

/**
 * Where a tab's title row goes. Home, the Library and Search all put theirs in the same place,
 * so their titles never move as the tabs change.
 *
 * On an iPad with the tabs floating at the top, the row is the tab bar's (`inline`): the title
 * before the tabs, its buttons after them, as a pushed page's Back and buttons are, and the page's
 * content starts `tabRowContentGap` under the tabs (`contentTop`). Elsewhere (the iPhone, a narrow
 * window, the accessibility text sizes, or where the title and buttons would not fit beside the
 * tabs) the row is `rowTop`, `gap` under `top`, the safe area's, which the status bar's soft edge covers.
 */
function useTitleRow(gap: number): { top: number; rowTop: number; contentTop: number; inline: InlineRow | null } {
  const nav = useFloatingNav(gap);
  const { fontScale } = useWindowDimensions();
  const top = nav.contentTop;
  const titleWidth = tabRowTitleWidth({ inTabBar: nav.inTabBar, side: nav.side, gutter, accessibilitySize: isAccessibilitySize(fontScale) });
  if (titleWidth === null) return { top, rowTop: top + gap, contentTop: top + gap, inline: null };
  return { top, rowTop: nav.top, contentTop: top + tabRowContentGap, inline: { top: nav.top, titleWidth } };
}

/**
 * A tab's title, then the offline mark and the buttons, on one row that scrolls with the page.
 * `inline` (`useTitleRow`): in the iPad's tab bar row instead, pinned there over the page's soft
 * edge as a pushed page's buttons are, the tabs between the title and the buttons.
 */
function TitleRow({ title, inline, style, children }: PropsWithChildren<{ title: ReactNode; inline?: InlineRow | null; style?: StyleProp<ViewStyle> }>) {
  const styles = useStyles();
  const end = <View style={styles.titleEnd}>
    {/* The symbol alone: with the word beside it, a title such as Playlists broke apart. */}
    <OfflineBadge iconOnly />
    {children}
  </View>;
  if (inline) {
    return <View pointerEvents="box-none" style={[styles.tabRow, { top: inline.top }]}>
      <View style={[styles.tabRowTitle, { width: inline.titleWidth }]}>{title}</View>
      {end}
    </View>;
  }
  return <View style={[styles.pageHeader, style]}>
    <View style={[styles.titleSlot, styles.flex]}>{title}</View>
    {end}
  </View>;
}

/** A plain tab title (Home's): beside the iPad's tabs, one line at the row's size, shrinking rather than growing with the text size. */
function PlainTitle({ title, inline }: { title: string; inline: boolean }) {
  const styles = useStyles();
  return <Text accessibilityRole="header" maxFontSizeMultiplier={inline ? 1 : displayFontScale} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65}
    style={[styles.pageTitle, inline && styles.tabRowTitleText, styles.flex]}>{title}</Text>;
}

export function HomeScreen({ link: anyLink, onOpen: anyOnOpen, onTrackMenu: anyOnTrackMenu, onOpenAccount, bottomInset = 155 }: BrowseProps) {
  const styles = useStyles();
  // One of each for the screen's life, so the rails, which take them, are not drawn again for them.
  const link = useStableLink(anyLink);
  const latest = useRef({ onOpen: anyOnOpen, onTrackMenu: anyOnTrackMenu });
  latest.current = { onOpen: anyOnOpen, onTrackMenu: anyOnTrackMenu };
  const onOpen = useCallback((href: Href) => latest.current.onOpen(href), []);
  const onTrackMenu = useCallback<BrowseProps['onTrackMenu']>((track, playlist) => latest.current.onTrackMenu(track, playlist), []);
  const { top, contentTop, inline } = useTitleRow(12);
  const { state } = useAccount();
  const capabilities = useCapabilities();
  const home = useHome();
  const wantlist = useWantlistEnabled() && capabilities.wantlist;
  // A Home saved before the wantlist was switched off may still have it.
  const sections = useMemo(
    () => (home.data?.sections ?? []).filter(section => sectionSize(section) > 0
      && (wantlist || section.id !== 'wantlist')
      && (capabilities.customMixes || section.id !== 'made-for-you')),
    [capabilities.customMixes, home.data?.sections, wantlist],
  );
  const viewer = useViewer();
  const router = useRouter();
  const list = useRef<LibraryListHandle>(null);
  // Re-tapping Home goes back to its top, as the system's tabs do.
  useTabRetap(() => list.current?.scrollToTop(true));
  // Android: Material's large top app bar, which follows the list's scroll on the UI thread.
  const scrollY = useTabScroll();
  const accountButton = onOpenAccount && state.status === 'signedIn'
    && <AccountButton name={state.user.displayName ?? state.user.username} onPress={() => { tapFeedback(); onOpenAccount(); }} />;
  const states = <>
    {!home.data && <QueryState query={home} what="your music" />}
    {home.data && !sections.length && <HomeEmptyState
      canFindMusic={!capabilities.external && canFetch(viewer)}
      isAdmin={!capabilities.external && state.status === 'signedIn' && state.user.role === 'admin'}
      external={capabilities.external}
      onFindMusic={() => { tapFeedback(); router.navigate('/(tabs)/(search)'); }}
    />}
  </>;

  // With large text on a narrow phone the title shrinks to stay on one line.
  const titleRow = <TitleRow inline={inline} style={styles.homeHeader} title={<PlainTitle title="Home" inline={Boolean(inline)} />}>
    {accountButton}
  </TitleRow>;

  return <View style={styles.page}>
    <HomeList handle={list} sections={sections} link={link} onOpen={onOpen} onTrackMenu={onTrackMenu} scrollY={scrollY}
      top={materialTabs ? 0 : top} contentGap={materialTabs ? 0 : contentTop - top} titleRow={inline ? inline.top + navButtonHeight : undefined} bottomInset={bottomInset} header={materialTabs ? <>
      <TabTitle title="Listen now" inline endRoom={tabBarEnd(0, Boolean(onOpenAccount))} />
      {states}
    </> : <>
      {!inline && titleRow}
      {states}
    </>} />
    {!materialTabs && inline && titleRow}
    {materialTabs && <TabAppBar title="Listen now" scrollY={scrollY} account={onOpenAccount} />}
  </View>;
}


/** Isolated so scan progress socket ticks only subscribe while Home is actually empty. */
function HomeEmptyState({ canFindMusic, isAdmin, external, onFindMusic }: {
  canFindMusic: boolean; isAdmin: boolean; external: boolean; onFindMusic: () => void;
}) {
  const scan = useScanProgress();
  const empty = homeEmpty({ canFindMusic, isAdmin, scan: external ? null : scan, external });
  return <EmptyState icon={empty.icon} title={empty.title} description={empty.description}
    action={empty.findMusic ? { title: materialTabs ? 'Find music' : 'Find Music', onPress: onFindMusic } : undefined} />;
}

/** Whether the active account keeps any downloads on this device, so they remain reachable even if new downloads are disallowed. */
function useHasDownloads(): boolean {
  const summary = useDownloadsSummary();
  if (!summary) return false;
  return summary.collections.length > 0 || summary.count > 0 || summary.pending > 0 || summary.failed > 0;
}

/** iOS: each category's symbol in the title's menu, as Apple Music's Library lists them. */
const categoryIcons: Record<LibraryCategory, string> = {
  Library: 'music.note.house', Playlists: 'music.note.list', Mixes: 'waveform', Albums: 'square.stack', Artists: 'music.mic', Songs: 'music.note',
};
const categoryIcon = (category: LibraryCategory) => categoryIcons[category];
/**
 * iOS: the Library's title and buttons where its page draws them, shown in place of the page
 * until the tab is first chosen (`BrowseIndex`), so its first frame is the page's top rather than
 * a bare one. The page itself draws only once chosen: at launch it would cost Home's first frames.
 */
export function LibraryPlaceholder({ onOpenDownloads }: Pick<BrowseProps, 'onOpenDownloads'>) {
  const styles = useStyles();
  const titleRow = useTitleRow(12);
  const offline = useOffline();
  const capabilities = useCapabilities();
  const hasDownloads = useHasDownloads();
  const sections = useMemo(() => [{ options: visibleLibraryCategories(capabilities) }], [capabilities]);
  // The page's own buttons in their places (`LibraryScreen`'s `barButtons` for Library), so the glass
  // keeps its width as the page takes over.
  const buttons = [
    ...!offline && capabilities.playlists ? [{ icon: 'plus', label: capabilities.customMixes ? 'New' : 'New playlist', onPress: () => undefined }] : [],
    ...onOpenDownloads && (capabilities.canDownload || hasDownloads) ? [{ icon: 'arrow.down', label: 'Downloads', onPress: onOpenDownloads }] : [],
    { icon: 'magnifyingglass', label: 'Search library', onPress: () => undefined },
    { icon: 'ellipsis', label: 'Sort and view', onPress: () => undefined },
  ];
  const row = <TitleRow inline={titleRow.inline} style={styles.libraryHeader}
    title={<TitleMenu title="Library" hint="Chooses what the library shows" sections={sections} icon={categoryIcon} value="Library"
      inline={Boolean(titleRow.inline)} onChange={() => undefined} />}>
    <BarButtons buttons={buttons} />
  </TitleRow>;
  return <View style={styles.page}>
    {titleRow.inline ? row : <View style={[styles.placeholderHeader, { paddingTop: titleRow.rowTop }]}>{row}</View>}
  </View>;
}

/** iOS: Search's title and field in their places until the tab is first chosen, as `LibraryPlaceholder` stands for the Library. */
export function SearchPlaceholder() {
  const styles = useStyles();
  const { rowTop, contentTop, inline } = useTitleRow(12);
  const capabilities = useCapabilities();
  const scopes = useMemo(() => visibleSearchSections(capabilities, { titleCase: true }), [capabilities]);
  return <View style={[styles.page, { paddingTop: inline ? contentTop : rowTop }]}>
    <TitleRow inline={inline} title={<TitleMenu title="Search" hint="Chooses what Search finds" sections={scopes} icon={scopeIcon} value="all"
      label={searchMenuLabel} inline={Boolean(inline)} onChange={() => undefined} />} />
    <View style={[styles.searchHeader, inline && styles.searchHeaderInline]}><SearchField value="" onChange={noChange} placeholder={searchPlaceholders.all} /></View>
  </View>;
}
const noChange = () => undefined;

const songSorts = sortNames.filter(name => name !== 'Recently played' && name !== 'Year');
const offlineFirst = 'Available offline first';
const offlineSongSorts = [offlineFirst, 'Title', 'Artist'] as const;

/** Where the Library's Songs play from. */
const songsContext: PlaybackContext = { type: 'other', id: null, title: 'Songs' };

/** The space a pushed page keeps over its title for the floating back button (`albumNavSize` on the other pages). */
const backButtonSpace = pushedNavGap + navButtonHeight;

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
  const collectionDim = useMadeOnce(useCollectionDim({ labelOffline: true }));
  const offline = useOffline();
  const capabilities = useCapabilities();
  const hasDownloads = useHasDownloads();
  const categories = useMemo(() => visibleLibraryCategories(capabilities), [capabilities]);
  const librarySections = useMemo(() => [{ options: categories }], [categories]);
  const libraryChips = useMemo<readonly ChipGroup<LibraryCategory>[]>(() => [{ options: categories.filter(item => item !== 'Library') }], [categories]);
  const floatingNav = useFloatingNav(pushedNavGap);
  const { contentTop: top } = floatingNav;
  const contentGap = 12;
  const titleRow = useTitleRow(contentGap);
  const { fontScale } = useWindowDimensions();
  const width = useContentWidth();
  const actions = usePlaybackActions();
  const list = useRef<LibraryListHandle>(null);
  useTabRetap(() => list.current?.scrollToTop(true));
  const [sortName, setSortName] = useState<SortName>(server ? serverDefaultSort : defaultSort);
  const [songSortName, setSongSortName] = useState<SortName>(serverDefaultSort);
  const [rawCategory, setCategory] = useLibraryCategory(materialTabs && !server);
  const category: LibraryCategory = categories.includes(rawCategory) ? rawCategory : 'Library';
  const showSongs = category === 'Songs';
  const view = useLibraryView();
  const gridView = !view.list;
  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [folderId, setFolderId] = useState<string | null>(null);
  const playlistScope = category === 'Playlists';
  const mixScope = capabilities.customMixes && category === 'Mixes';
  const albumScope = !server && category === 'Albums';
  const artistScope = !server && category === 'Artists';
  const folders = usePlaylistFolders(playlistScope && capabilities.playlistFolders);
  const currentFolder = capabilities.playlistFolders ? folders.data?.find(folder => folder.id === folderId) : undefined;
  const albumOrdersOnly = server || (capabilities.external && albumScope);
  const effectiveSortName: SortName = albumOrdersOnly && sortName === 'Recently played' ? serverDefaultSort : sortName;
  const sort = sortOptions[effectiveSortName];
  // iOS: at accessibility sizes the collections are rows, several to a screen rather than one
  // huge tile; from the largest standard size the grid has fewer, wider columns, so titles wrap.
  const rowsOnly = !materialTabs && isAccessibilitySize(fontScale);
  const { columns, tileSize, gap } = gridLayout(width, materialTabs ? fontScale : wrapGridScale(fontScale), view.size, tabGutter);
  // The day's mixes (Home's Made for You), under the ones made or saved in Mixes.
  const home = useHome(mixScope && !server);
  const scrollY = useTabScroll();
  const libraryItems = useLibraryItems(sort, !server);
  // Without a synced library store (external accounts, or before initial sync), Albums and Artists
  // page their own endpoints directly instead of filtering mixed pages of Library items.
  const pagedLibrary = capabilities.external || !libraryItems.all;
  const usePagedAlbums = albumScope && pagedLibrary;
  const usePagedArtists = artistScope && pagedLibrary;
  const albumSort = sort === 'played' ? 'recent' : sort;
  const pagedAlbums = useLibraryList('albums', albumSort, usePagedAlbums);
  const pagedArtists = useLibraryList('artists', 'title', usePagedArtists);
  const serverAlbums = useServerAlbums(server && sort !== 'played' ? sort : serverSort(serverDefaultSort), server);
  const offlineSongs = !server && showSongs && offline;
  // Subsonic keeps its server order. Android can still sort the device's own songs offline.
  const fixedSongOrder = capabilities.externalKind === 'subsonic' && !offlineSongs;
  const songSort = fixedSongOrder || sortOptions[songSortName] === 'played' ? 'recent' : sortOptions[songSortName];
  const songs = useLibraryList('tracks', songSort, showSongs && !offlineSongs);
  // Match the web Library. Continue beyond the visible page without loading the
  // whole server, even when the user starts near the end of the rows on screen.
  const playSongs = usePlayAll({
    list: songs, sort: songSort, windowSize: 300,
    fetchPage: (api, cursor, limit) => api.catalog.tracks({ sort: songSort, cursor, limit }),
    tracksOf: rows => [...rows],
  });
  const startSongs = useRef(playSongs.run);
  startSongs.current = playSongs.run;
  const library = server ? serverAlbums : showSongs ? songs : usePagedAlbums ? pagedAlbums : usePagedArtists ? pagedArtists : libraryItems;
  // A single character narrows what is loaded. Longer queries search the server's library, or
  // offline what the phone holds of it (`useLocalSearch`), ranked the same way.
  const searching = [...query.trim()].length >= libraryMatchMinLength;
  const localSongs = useOfflineSongs(songs.items, songSort, offlineSongs && !searching);
  // A Subsonic Library search stays in its selected folder. Only Squirmy needs the
  // additional check for personal library membership when showing the results.
  const personalLibrary = !server && !capabilities.external;
  const libraryFound = useLibraryMatches(offline || playlistScope || mixScope ? '' : query, server ? 'server' : 'library');
  const searchingDevice = searching && offline && !playlistScope && !mixScope;
  const localFound = useLocalSearch(query, personalLibrary ? 'library' : 'all', searchingDevice);
  // Every playlist and saved mix, so one far down the list is found too.
  const playlists = useAllPlaylists((playlistScope || (searching && category === 'Library')) && !server);
  const likedMixes = useAllLikedMixes(capabilities.customMixes && (mixScope || (searching && category === 'Library')) && !server);
  // A synced Library already holds every album. Use that list to check membership, avoiding
  // a second walk of up to ten album pages on the first search. On this server keeps all matches.
  const needsAlbumMembership = searching && !offline && personalLibrary && !playlistScope && !mixScope && !showSongs && category !== 'Artists';
  const storedAlbums = useMemo(() => needsAlbumMembership && libraryItems.all
    ? { ids: libraryItems.all.flatMap(item => item.kind === 'album' ? [item.album.id] : []), complete: true }
    : undefined, [libraryItems.all, needsAlbumMembership]);
  const albumIds = useLibraryAlbumIds(needsAlbumMembership && !storedAlbums);
  // A list that could not be read cannot rule a match out.
  const membership = useMemo(() => storedAlbums ?? albumIds.data ?? (albumIds.isError ? { ids: [], complete: false } : undefined),
    [albumIds.data, albumIds.isError, storedAlbums]);
  const pending = offline ? localFound === undefined : libraryFound.pending || (needsAlbumMembership && !membership && albumIds.isPending);
  const matched = useMemo(() => offline ? localResults(localFound ?? [])
    : libraryFound.data && shownMatches(libraryFound.data, personalLibrary ? 'library' : 'server', membership),
  [libraryFound.data, localFound, membership, offline, personalLibrary]);
  // An offline search can finish even if the library's list has never been cached.
  const active = playlistScope ? playlists : mixScope ? likedMixes : searching && !offline ? libraryFound : library;
  const hasAnswer = searchingDevice ? !pending : Boolean(active.data);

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
      case 'mix': return { ...mixCollection(item.mix, link), ...pinned };
    }
  }, [albumSubtitle, link]));
  const serverCollection = useMadeOnce(useCallback((album: AlbumSummary) => albumCollection(album, link, albumSubtitle(album)), [albumSubtitle, link]));
  const playlistItem = useMadeOnce(useCallback((playlist: PlaylistSummary) => playlistCollection(playlist, link), [link]));
  const mixItem = useMadeOnce(useCallback((mix: MixSummary) => mixCollection(mix, link), [link]));
  const discoverMixes = useDiscoverMixes(mixScope && !server && !offline && capabilities.customMixes);
  const discoverSections = useMemo(
    () => (discoverMixes.data?.sections ?? []).filter(section =>
      typeof section?.category === 'string' && typeof section.title === 'string' && Array.isArray(section.items)),
    [discoverMixes.data],
  );
  const madeForYou = useMemo(() => {
    const discoverDaily = discoverSections.find(one => one.category === 'daily')?.items
      .filter(mix => typeof mix?.id === 'string' && typeof mix?.name === 'string');
    if (discoverDaily?.length) return discoverDaily.map(mixItem);
    const section = home.data?.sections.find(one => one.id === 'made-for-you');
    return section?.kind === 'items' ? section.items.flatMap(item => item.kind === 'mix' ? [mixItem(item.mix)] : []) : [];
  }, [discoverSections, home.data, mixItem]);
  const albumItem = useMadeOnce(useCallback((album: AlbumSummary) => albumCollection(album, link), [link]));
  const artistItem = useMadeOnce(useCallback((artist: ArtistSummary) => artistCollection(artist, link), [link]));
  const liked = useMemo(() => likedCollection(link), [link]);
  const allItems = useMemo(() => {
    const raw = server ? serverAlbums.items.map(serverCollection) : libraryItems.items.map(libraryCollection);
    const deduped = uniqueCollections(raw);
    return !server && capabilities.external ? liftPinnedCollections(deduped) : deduped;
  }, [capabilities.external, libraryCollection, libraryItems.items, server, serverAlbums.items, serverCollection]);
  // Nothing typed keeps everything: no need to compare each name with it.
  const filtering = Boolean(query.trim());
  const listed = useMemo(() => {
    const found = (item: Collection) => !filtering || matches(query, item.title, item.subtitle);
    if (showSongs) return [];
    const playedOrder = sort === 'played' && (playlistScope || mixScope)
      ? new Map(allItems.map((item, index) => [item.key, index]))
      : undefined;
    if (playlistScope) {
      if (offline && !playlists.data && !currentFolder) {
        return allItems.filter(item => (item.kind === 'playlist' || item.kind === 'liked') && found(item)).map(collectionDim);
      }
      const nested = playlistsShown(playlists.items, { folder: currentFolder, folders: capabilities.playlistFolders ? folders.data : undefined, searching: filtering });
      const pins = new Set(allItems.filter(item => item.pinned && (item.kind === 'playlist' || item.kind === 'liked')).map(item => item.key));
      return pinnedFirst([...(currentFolder ? [] : [liked]), ...nested.map(playlistItem)].filter(found).map(collectionDim), pins, playedOrder);
    }
    if (mixScope) {
      if (offline && !likedMixes.data) {
        return allItems.filter(item => item.kind === 'mix' && found(item)).map(collectionDim);
      }
      const pins = new Set(allItems.filter(item => item.pinned && item.kind === 'mix').map(item => item.key));
      return pinnedFirst(likedMixes.items.map(mix => mixItem(mix)).filter(found).map(collectionDim), pins, playedOrder);
    }
    if (usePagedAlbums && !searching) {
      if (offline && !pagedAlbums.data) {
        return allItems.filter(item => item.kind === 'album' && found(item)).map(collectionDim);
      }
      const pinned = allItems.filter(item => item.pinned && item.kind === 'album');
      const items = uniqueCollections([...pinned, ...pagedAlbums.items.map(serverCollection)]);
      return pinnedFirst(items.filter(found).map(collectionDim), new Set(pinned.map(item => item.key)));
    }
    if (usePagedArtists && !searching) {
      if (offline && !pagedArtists.data) {
        return allItems.filter(item => item.kind === 'artist' && found(item)).map(collectionDim);
      }
      const pinned = allItems.filter(item => item.pinned && item.kind === 'artist');
      const items = uniqueCollections([...pinned, ...pagedArtists.items.map(artistItem)]);
      return pinnedFirst(items.filter(found).map(collectionDim), new Set(pinned.map(item => item.key)));
    }
    const categoryMatches = (item: Collection) => category === 'Library' || (category === 'Albums' ? item.kind === 'album' : item.kind === 'artist');
    // Keep instant local matches visible while the debounced server search is still pending, so
    // typing a 2nd character in Library search never blanks out visible albums and artists.
    if (!searching || (!offline && !matched)) return allItems.filter(item => categoryMatches(item) && found(item)).map(collectionDim);
    const matchingPlaylists = server ? [] : [liked, ...playlists.items.map(playlistItem)].filter(found);
    const matchingMixes = server || !capabilities.customMixes ? [] : likedMixes.items.map(mixItem).filter(found);
    return [
      ...matchingPlaylists,
      ...matchingMixes,
      ...(matched?.albums ?? []).map(albumItem),
      ...(matched?.artists ?? []).map(artistItem),
    ].filter(categoryMatches).map(collectionDim);
  }, [albumItem, allItems, artistItem, capabilities.customMixes, capabilities.playlistFolders, category, collectionDim, currentFolder, filtering, folders.data,
    liked, likedMixes.data, likedMixes.items, matched, mixItem, mixScope, offline, pagedAlbums.data, pagedAlbums.items, pagedArtists.data, pagedArtists.items,
    playlistItem, playlistScope, playlists.data, playlists.items, query, searching, server, serverCollection, showSongs, sort, usePagedAlbums, usePagedArtists]);
  // Offline, surface what plays first, keeping the chosen order within each part.
  const items = useMemo(() => offline ? playableFirst(listed) : listed, [listed, offline]);
  const tracks = useMemo(() => {
    if (searching) return category === 'Library' || showSongs ? matched?.tracks ?? [] : [];
    if (!showSongs) return [];
    const rows = localSongs?.tracks ?? songs.items;
    return filtering ? rows.filter(track => matches(query, track.title, track.artistCredit, track.album?.title ?? '')) : rows;
  }, [category, filtering, localSongs, matched, query, searching, showSongs, songs.items]);
  const songList = useMemo((): SongListProps => {
    const withSongs = (start: number, play: (list: readonly TrackSummary[]) => void) => {
      if (showSearch) dismissKeyboard();
      // Search matches and offline results are already the intended list.
      if (!showSongs || filtering || offline) play(tracks);
      else startSongs.current(start, false, play);
    };
    return {
      tracks, onTrackMenu: track => onTrackMenu(track), context: songsContext,
      onPlay: start => withSongs(start, list => actions.playTracks(list, { start, context: songsContext })),
      onContinue: start => withSongs(start, list => actions.continueFrom(list, start, songsContext)),
    };
  }, [actions, filtering, offline, onTrackMenu, showSearch, showSongs, tracks]);
  // Mixes includes the day's suggestions even when none have been saved yet. A saved daily
  // mix appears once, with its Library pin and menu. An unsaved suggestion has neither pin state
  // nor membership in the Library's other searches.
  const groups = useMemo((): LibraryGroup[] | undefined => {
    if (!mixScope || server) return undefined;
    const byKey = new Map(items.map(item => [item.key, item]));
    const suggestions = madeForYou.filter(item => !filtering || matches(query, item.title, item.subtitle))
      .map(item => byKey.get(item.key) ?? collectionDim(item));
    const discoverGroups: LibraryGroup[] = discoverSections
      .filter(section => section.category !== 'daily')
      .map(section => ({
        id: `discover:${section.category}`,
        title: materialTabs ? section.title : headingTitle(section.title),
        items: section.items
          .filter(mix => typeof mix?.id === 'string' && typeof mix?.name === 'string')
          .map(mix => byKey.get(mix.id) ?? collectionDim(mixItem(mix)))
          .filter(item => !filtering || matches(query, item.title, item.subtitle, section.title)),
      }))
      .filter(group => group.items.length > 0);
    if (!suggestions.length && !discoverGroups.length) return undefined;
    const made = new Set(suggestions.map(item => item.key));
    const saved = items.filter(item => !made.has(item.key));
    const result: LibraryGroup[] = [];
    if (saved.length) result.push({ id: 'saved', title: materialTabs ? 'Your mixes' : 'Your Mixes', items: saved });
    if (suggestions.length) {
      result.push({
        id: 'made', title: materialTabs ? 'Made for you' : 'Made for You',
        items: offline ? playableFirst(suggestions) : suggestions,
      });
    }
    result.push(...discoverGroups);
    return result;
  }, [collectionDim, discoverSections, filtering, items, madeForYou, mixItem, mixScope, offline, query, server]);
  const empty = !items.length && !tracks.length && !groups?.some(group => group.items.length);
  const grid = gridView && !rowsOnly;
  // The Library always lists Liked Songs, so only the server's music can be empty here.
  const serverEmpty = server && category === 'Library' && !query && library.data && !library.hasNextPage && !serverAlbums.items.length;
  // Counted before what is outside the library is left out: the server stopped at the limit either way.
  const answered = offline ? undefined : libraryFound.data;
  const capped = searching && answered && Math.max(answered.albums.length, answered.tracks.length, answered.artists.length) >= libraryMatchLimit;

  // Android's chips say what is shown; its title stays the Library's. iOS names the page as Home's
  // rail that opens it, newest first (`serverPageTitle`).
  const title = server ? materialTabs ? 'On this server' : serverPageTitle : currentFolder?.name ?? (materialTabs ? 'Library' : category);
  const scrollToTop = () => list.current?.scrollToTop(false);
  const loadMore = !playlistScope && !mixScope && !searching && !offline && library.hasNextPage;
  // A pushed page keeps the top for its floating back button, as the other pages do, unless it is in
  // the tab bar's row. The tab's own title row may share that row itself (`useTitleRow`).
  const inline = onBack || materialTabs ? null : titleRow.inline;
  const contentTop = onBack ? top + (floatingNav.inTabBar ? contentGap : backButtonSpace) : inline ? titleRow.contentTop : titleRow.rowTop;
  // iOS: the first tiles stand as far under the title as Home's, and rows' covers too (rows pad
  // their own). The search field and folder rows sit closer, and a group's title (Your Mixes)
  // keeps its own room above it (`groupTop`).
  const foldersShown = capabilities.playlistFolders && (Boolean(currentFolder) || (playlistScope && !query.trim() && Boolean(folders.data?.length)));
  const titleGap = showSearch && !foldersShown ? searchUnderTitle
    : foldersShown || groups?.[0]?.title ? controlsUnderTitle
    : showSongs || !grid ? contentUnderTitle - rowCoverPadding : contentUnderTitle;
  // With the title beside the iPad's tabs, the first tiles stand as far under them as Home's
  // (its recently played grid's 4 points); rows' covers, the search field and folder rows start at once.
  const inlineLead = titleGap === contentUnderTitle ? 4 : 0;
  const newPlaylist = () => {
    tapFeedback();
    onOpen({ pathname: '/name-playlist', params: { mode: 'create' } });
  };
  const newMix = () => {
    tapFeedback();
    onOpen({ pathname: '/custom-mix' });
  };

  // iOS: a pushed page's buttons (the search and the ⋯) are one glass group in the row of its Back,
  // at the other end (past the tabs where that row is the tab bar's), not beside the large title.
  const inBackRow = onBack !== undefined && !materialTabs;
  const closeSearch = () => { setQuery(''); setShowSearch(false); };
  const closeFolder = () => { setFolderId(null); scrollToTop(); };
  const searchButton = {
    icon: showSearch ? 'xmark' : 'magnifyingglass',
    label: showSearch ? `Close ${server ? 'search of this server' : 'library search'}` : server ? 'Search this server' : 'Search library',
    onPress: () => {
      tapFeedback();
      if (showSearch) return closeSearch();
      // The field opens at the top of the page, which the floating (or pinned, beside the iPad's tabs) button may be far from.
      if (materialTabs || inBackRow || inline) scrollToTop();
      setShowSearch(true);
    },
  };

  // iOS: plain symbols on one glass beside the title on a tab's own page, as Apple Music's
  // Library: + (New Playlist, New Mix), Downloads, the search, and ⋯ with the sort and the view.
  const newPlaylistShown = !offline && !server && capabilities.playlists;
  const newButton = materialTabs || !newPlaylistShown ? null : capabilities.customMixes ? {
    icon: 'plus',
    label: 'New',
    choices: [{
      options: [
        { id: 'new-playlist', title: 'New Playlist', icon: 'music.note.list', onPress: newPlaylist },
        { id: 'new-mix', title: 'New Mix', icon: 'waveform', onPress: newMix },
      ],
    }],
  } : {
    icon: 'plus',
    label: 'New playlist',
    onPress: newPlaylist,
  };
  const showDownloads = Boolean(onOpenDownloads) && !server && (capabilities.canDownload || hasDownloads);
  const choose = <T,>(set: (value: T) => void, value: T) => () => { tapFeedback(); set(value); scrollToTop(); };
  const sortChoices = <T extends string>(options: readonly T[], value: T, set: (value: T) => void) =>
    ({ heading: 'Sort By', options: options.map(option => ({ id: `sort:${option}`, title: headingTitle(option), checked: option === value, onPress: choose(set, option) })) });
  // Matches from the server come best first, whatever the sort. Artist lists on external servers
  // and song lists on Subsonic keep the server's fixed order.
  const hideSort = playlistScope || mixScope || searching || (usePagedArtists && capabilities.external)
    || (showSongs && fixedSongOrder);
  const sortChoice = materialTabs || hideSort ? null : showSongs ? sortChoices(songSorts, songSortName, setSongSortName)
    : albumOrdersOnly ? sortChoices<ServerSortName>(serverSortNames, effectiveSortName === 'Recently played' ? serverDefaultSort : effectiveSortName, setSortName)
    : sortChoices(sortNames, effectiveSortName, setSortName);
  const viewOption = libraryViewOption(view, width);
  const viewChoice = materialTabs || showSongs || rowsOnly ? null : {
    heading: 'View As',
    options: [...gridSizesFor(width), 'list' as const].map(option => ({
      id: `view:${option}`, title: libraryViewTitles[option], icon: libraryViewIcons[option], checked: option === viewOption, onPress: choose(next => setLibraryView(chooseLibraryView(view, next)), option),
    })),
  };
  const arrangeChoices = [sortChoice, viewChoice].filter(choice => choice !== null);
  // Android draws its own app bar (`barActions`).
  const barButtons = materialTabs ? [] : [
    ...newButton ? [newButton] : [],
    ...showDownloads ? [{ icon: 'arrow.down', label: 'Downloads', onPress: () => { tapFeedback(); onOpenDownloads!(); } }] : [],
    searchButton,
    ...arrangeChoices.length ? [{ icon: 'ellipsis', label: sortChoice && viewChoice ? 'Sort and view' : sortChoice ? 'Sort' : 'View', choices: arrangeChoices }] : [],
  ];
  // Don't claim there are no mixes until both the saved list and today's suggestions have answered.
  const waitingForMixes = mixScope && !offline && home.isPending && empty;
  const dailyFailed = mixScope && !offline && home.isError && !home.data && !query && active.data !== undefined;
  // What says why there is nothing to show, or that it is loading.
  const states = <>
    {showSongs && !filtering && playSongs.busy && <BusyIndicator accessibilityLabel="Loading songs" />}
    {showSongs && !filtering && playSongs.failed && <Text style={styles.matchNote}>{playAllFailure}</Text>}
    {offline && pending && empty && <BusyIndicator accessibilityLabel="Searching library" />}
    {!hasAnswer && !offlineSongs && !(offline && (pending || !empty)) && <QueryState query={active} what={server ? 'this server’s music' : 'your library'} />}
    {offlineSongs && empty && localSongs?.loading && <BusyIndicator accessibilityLabel="Loading songs" />}
    {offlineSongs && empty && !localSongs?.loading && !filtering && <EmptyState icon="music.note" title="No songs on this device"
      description="Reconnect to load your library and download songs to play offline." />}
    {waitingForMixes && active.data && <QueryState query={home} what="your mixes" />}
    {!playlistScope && !mixScope && serverEmpty && <EmptyState {...emptyServer} />}
    {mixScope && !waitingForMixes && !dailyFailed && !query && active.data && empty && (materialTabs
      ? <EmptyState icon="waveform" title="No mixes yet"
        description="Make a mix that refreshes on its own, or heart one from Home or Similar songs to keep it here."
        action={!offline && !server ? { title: 'New mix', onPress: newMix } : undefined} />
      : <EmptyState icon="waveform" title="No Mixes" description="Mixes you make or save appear here."
        action={!offline && !server ? { title: 'New Mix', onPress: newMix } : undefined} />)}
    {!playlistScope && !mixScope && !offlineSongs && category !== 'Library' && !query && active.data && empty && !loadMore
      && <EmptyState icon={showSongs ? 'music.note' : 'square.stack'} title={materialTabs ? `No ${category.toLowerCase()} yet` : `No ${category}`}
        description={capabilities.external ? 'Nothing in this library yet.'
          : showSongs ? 'Songs you save, and the songs of albums you save, show up here.' : 'Save music to see it here.'} />}
    {currentFolder && !query && active.data && empty && <EmptyState icon="folder" title={materialTabs ? 'This folder is empty' : 'Empty Folder'}
      description="Move playlists into this folder on the web." />}
    {query && (offlineSongs ? filtering && !localSongs?.loading : hasAnswer) && empty && !loadMore && !waitingForMixes && !(searching && pending) && <EmptyState icon="magnifyingglass" title={materialTabs ? 'Nothing found' : 'No Results'}
      description={materialTabs ? 'Try another search.' : 'Check the spelling or try a new search.'} />}
  </>;
  const findField = showSearch && <View style={styles.librarySearch}>
    <SearchField value={query} onChange={setQuery} placeholder={server ? 'Find on this server' : 'Find in your library'} autoFocus />
  </View>;
  const folderRows = <>
    {/* Keep the focused field above even a long list of folders and clear of the keyboard. */}
    {materialTabs && findField}
    {currentFolder && <View style={styles.sortRow}>
      <BrowseButton label="All playlist folders" title={materialTabs ? 'All folders' : 'All Folders'} icon="chevron.left" onPress={closeFolder} />
    </View>}
    {capabilities.playlistFolders && playlistScope && !currentFolder && !query.trim() && folders.data?.map(folder =>
      <View style={styles.sortRow} key={folder.id}><BrowseButton label={`Open folder ${folder.name}`} title={folder.name} icon="folder"
        onPress={() => { setFolderId(folder.id); scrollToTop(); }} /></View>)}
    {!materialTabs && findField}
  </>;
  /* Android's sort and view, over the list (iOS's are in the bar's ⋯). Matches from the server come best first, whatever the sort. */
  const sortControl = materialTabs && !hideSort && (showSongs
    ? <LibrarySort<SortName | typeof offlineFirst> options={offlineSongs ? offlineSongSorts : songSorts}
      value={offlineSongs && songSortName === 'Recently added' ? offlineFirst : songSortName}
      onChange={next => setSongSortName(next === offlineFirst ? 'Recently added' : next)} />
    : albumOrdersOnly
    ? <LibrarySort<ServerSortName> options={serverSortNames} value={effectiveSortName === 'Recently played' ? serverDefaultSort : effectiveSortName} onChange={setSortName} />
    : <LibrarySort options={sortNames} value={effectiveSortName} onChange={setSortName} />);
  const viewControl = materialTabs && !showSongs && <LibraryViewMenu sizes={gridSizesFor(width)} value={viewOption}
    onChange={option => { tapFeedback(); setLibraryView(chooseLibraryView(view, option)); }} />;
  // Android's app bar: Downloads, then the search of the library.
  const barActions = materialTabs ? [
    ...showDownloads ? [{ icon: 'arrow.down.circle', label: 'Downloads', onPress: onOpenDownloads! }] : [],
    searchButton,
  ] : [];

  const titleRowView = <TitleRow inline={inline} style={[styles.libraryHeader, { marginBottom: titleGap }]} title={server
    ? inline ? <PlainTitle title={title} inline /> : <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={[styles.pageTitle, styles.flex]}>{title}</Text>
    : <TitleMenu title={title} hint="Chooses what the library shows" sections={librarySections} icon={categoryIcon} value={category} inline={Boolean(inline)} onChange={next => {
      tapFeedback();
      setCategory(next);
      setFolderId(null);
      scrollToTop();
    }} />}>
    {!inBackRow && barButtons.length > 0 && <BarButtons buttons={barButtons} />}
  </TitleRow>;

  const nextList = (
    <LibraryList handle={list} mode={grid ? 'grid' : 'list'} items={items} groups={groups} songs={songList} showSongHeading={!showSongs}
      columns={columns} tileSize={tileSize} gap={gap} onEndReached={loadMore ? library.loadMore : undefined} scrollY={scrollY}
      top={top} contentTop={materialTabs ? 0 : contentTop} titleRow={inline ? inline.top + navButtonHeight : undefined} bottomInset={bottomInset} onOpen={onOpen}
      header={materialTabs ? <>
        {/* The title and chips reach the screen's edges; the list pads its rows. */}
        <View style={styles.bleed}>
          <TabTitle title={title} inline={!onBack} endRoom={tabBarEnd(barActions.length, false)} />
          {!server && <FilterChips groups={libraryChips} value={category === 'Library' ? null : category} onChange={next => {
            setCategory(next ?? 'Library');
            setFolderId(null);
            scrollToTop();
          }} />}
        </View>
        {folderRows}
        <View style={styles.sortRow}>
          {sortControl}
          <View style={styles.libraryActions}>
            {/* Where playlists are listed, beside the view (as on iOS), labelled: a FAB here covered the grid's covers and rows' buttons. */}
            {newPlaylistShown && (category === 'Library' || playlistScope) && <BrowseButton label="New playlist" title="New playlist" icon="plus" tonal onPress={newPlaylist} />}
            {newPlaylistShown && mixScope && (!empty || dailyFailed) && <BrowseButton label="New mix" title="New mix" icon="plus" tonal onPress={newMix} />}
            {/* Nothing to arrange in an empty list of mixes. */}
            {!(mixScope && empty) && viewControl}
          </View>
        </View>
        {states}
      </> : <>
        {inline ? <View style={{ height: inlineLead }} /> : titleRowView}
        {folderRows}
        {states}
      </>}
      footer={<>
        {(!playlistScope && !mixScope && (searching ? pending && !empty : library.isFetchingNextPage)) && <BusyIndicator style={styles.more} />}
        {loadMore && !library.isFetchingNextPage && (library.isFetchNextPageError || (!usePagedAlbums && !usePagedArtists && category !== 'Library' && !showSongs)) && <View style={styles.sortRow}>
          <BrowseButton label={library.isFetchNextPageError ? 'Try again' : 'Load more'}
            title={materialTabs ? library.isFetchNextPageError ? 'Try again' : 'Load more' : library.isFetchNextPageError ? 'Try Again' : 'Load More'} onPress={library.loadMore} />
        </View>}
        {dailyFailed && <RetryNote message="Couldn’t load today’s mixes." retrying={home.isFetching} onRetry={() => void home.refetch()} />}
        {materialTabs && groups && !items.length && !query && !offline &&
          <Text style={styles.matchNote}>Open a mix and tap the heart to save it.</Text>}
        {!playlistScope && !mixScope && capped && <Text style={styles.matchNote}>Showing the best {libraryMatchLimit} matches. Type more to narrow them down.</Text>}
      </>} />
  );

  // On a category or sort change a quick first page can arrive while the menu is still
  // closing. Keep the old list visible and inert for that interval instead of flashing an
  // empty snapshot and spinner. A slow response, an error or a real empty list shows as usual.
  const previous = useRef<ReactElement | null>(null);
  const waiting = !materialTabs && !showSearch && !offline && empty && active.isPending;
  const waited = useAfter(waiting, 180);
  const hold = waiting && !waited && previous.current !== null;
  useLayoutEffect(() => {
    if (!hold) previous.current = empty || materialTabs || showSearch ? null : nextList;
  });
  return <View style={styles.page} pointerEvents={hold ? 'none' : 'auto'} accessibilityElementsHidden={hold}>
    {hold ? previous.current : nextList}
    {inline && titleRowView}
    {!materialTabs && onBack && <View pointerEvents="box-none" style={[styles.nav, { top: floatingNav.top }]}>
      <BrowseBackButton onPress={onBack} />
      {barButtons.length > 0 && <View style={styles.navEnd}><BarButtons buttons={barButtons} /></View>}
    </View>}
    {materialTabs && <TabAppBar title={title} scrollY={scrollY} onBack={onBack} actions={barActions}
      onLocalBack={showSearch ? closeSearch : currentFolder ? closeFolder : undefined} />}
  </View>;
}

const searchMenuLabel = (filter: SearchFilter) => filter === 'all' ? 'Everything' : searchFilterLabels[filter];
/** iOS: each scope's symbol in the title's menu, as the Library's categories have theirs. */
const scopeIcons: Record<SearchFilter, string> = {
  all: 'magnifyingglass', track: 'music.note', album: 'square.stack', artist: 'music.mic', playlist: 'music.note.list',
  mix: 'waveform', lyrics: 'quote.bubble', credits: 'person.2',
};
const scopeIcon = (filter: SearchFilter) => scopeIcons[filter];
const recentItems = 10;
/** iOS's titles for what Search says in place of results: title case, as the system's states are. */
const iosNoticeTitles: Partial<Record<NonNullable<ReturnType<typeof searchNotice>>, string>> = {
  failed: 'Search Isn’t Available', catalogEmpty: 'Couldn’t Search the Catalog', noResults: 'No Results', offline: 'No Results', offlineScope: 'You’re Offline',
};
const noItems: readonly SearchItem[] = [];

/**
 * A part of the results that could not be had, said where it is missing (above the rows, or at
 * their end), with Try again; a spinner in its place while it is asked again.
 */
function RetryNote({ message, retrying, onRetry }: { message: string; retrying: boolean; onRetry: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return <View style={styles.retryNote}>
    <Text style={styles.retryNoteText}>{message}</Text>
    {retrying ? <BusyIndicator style={styles.retryBusy} color={colors.muted} accessibilityLabel="Trying again" />
      : <BrowseButton label="Try again" title={materialTabs ? 'Try again' : 'Try Again'} onPress={() => { tapFeedback(); onRetry(); }} />}
  </View>;
}

/** Offline: where Search's results come from, as a section's title over them. */
function ScopeHeading({ title }: { title: string }) {
  const styles = useStyles();
  if (materialTabs) return <TabSection title={title} />;
  return <View style={styles.scopeHeading}>
    <Text accessibilityRole="header" style={[styles.scopeTitle, styles.flex]}>{title}</Text>
  </View>;
}

/**
 * iOS: `children` once a moment has passed, so a search answered quickly never flashes a spinner
 * on an empty page.
 */
function Delayed({ children }: PropsWithChildren) {
  return useAfter(true, spinnerDelay) ? children : null;
}
const spinnerDelay = 400;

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
export function SearchScreen({ link: anyLink, onOpen, onTrackMenu, bottomInset = 155, fetchGenres = true }: BrowseProps & { fetchGenres?: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const width = useContentWidth();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchFilter>('all');
  const capabilities = useCapabilities();
  const allowedFilters = useMemo(() => visibleSearchFilters(capabilities), [capabilities]);
  const activeFilter: SearchFilter = allowedFilters.includes(filter) ? filter : 'all';
  const searchSections = useMemo(() => visibleSearchSections(capabilities), [capabilities]);
  const searchScopes = useMemo(() => visibleSearchSections(capabilities, { titleCase: true }), [capabilities]);
  const searchInput = useRef<SearchHandle>(null);
  // The server returns no matches under two characters. Keeping that empty answer as the
  // previous result would blank the landing page while the first real search is debounced.
  const term = query.trim();
  const active = [...term].length >= 2;
  const list = useSearchList(active ? query : '', activeFilter, { acrossScopes: !materialTabs });
  const recents = useRecentSearches();
  const trackStore = useTrackStore();
  const genres = useGenres(fetchGenres);
  const link = useStableLink(anyLink);
  // At accessibility sizes the history's Clear button goes under its heading, so each word of it keeps a whole line.
  const stackHeading = isAccessibilitySize(fontScale);
  const offline = useOffline();
  const actions = usePlaybackActions();
  const albumPlayer = useAlbumPlayer();
  const viewer = useViewer();
  const { setLiked } = useLibraryActions();
  const likeFailures = useLikeFailures();

  useTabRetap(() => searchInput.current?.focus());
  // Android: the search view is open (Material's search bar expands into it on focus).
  const [searchView, setSearchView] = useState(false);
  // Android: leaving the Search tab collapses the view, as Material's search view does. What was
  // searched stays in the bar, its results under it, until the bar is tapped again.
  const [collapsed, setCollapsed] = useState(false);
  const navigation = useNavigation();
  useEffect(() => {
    if (!materialTabs) return;
    return navigation.getParent()?.addListener('blur', () => {
      searchInput.current?.blur();
      setSearchView(false);
      setCollapsed(true);
    });
  }, [navigation]);
  const scrollY = useTabScroll();

  // iOS: the field has the keyboard.
  const [focused, setFocused] = useState(false);
  // iOS: the title row, where Home's and the Library's are.
  const { rowTop, contentTop, inline } = useTitleRow(12);
  const viewed = useMemo(() => recents.list.slice(0, recentItems), [recents.list]);
  const found = useReusedItems(active ? list.items : null);
  // iOS: a search typed from the landing page keeps that page until its first results are in, or
  // until a moment has passed (`firstSearch`). Later searches keep their results meanwhile
  // (`useSearchList`'s `acrossScopes`).
  const waiting = { ios: !materialTabs, active, answered: list.items !== null, failed: Boolean(list.failed) };
  const waited = useAfter(firstSearch({ ...waiting, waited: false }).firstWait, spinnerDelay);
  const { listActive, spinnerAtOnce } = firstSearch({ ...waiting, waited });
  const shown: readonly SearchItem[] = listActive ? found ?? [] : viewed;
  // Android's linear progress bar signals a refinement immediately. Both lists keep the
  // previous rows in place and fade them only when the new answer is slow.
  const loading = materialTabs && active && !offline && ((list.items === null && !list.failed) || (list.stale && !list.items?.length));
  const listItems = loading ? noItems : shown;

  const tracks = useMemo(() => listItems.flatMap(item => (item.type === 'track' ? [item.track] : [])), [listItems]);
  const searchTerm = useRef('');
  searchTerm.current = listActive ? term : '';
  const addRecent = recents.add;
  const songs = useMemo((): SongListProps => ({
    tracks, kind: 'Song', onTrackMenu: track => { dismissKeyboard(); onTrackMenu(track); },
    onRestart: dismissKeyboard,
    // As on the web, a song that can't play opens its album, where there may be more to say or want.
    onUnavailable: index => {
      dismissKeyboard();
      const track = tracks[index]!;
      if (!track.album) return;
      addRecent({ type: 'track', track });
      onOpen(link('album', track.album.id));
    },
    onPlay: index => {
      dismissKeyboard();
      const track = tracks[index]!;
      addRecent({ type: 'track', track });
      // The song on its own: when it ends, autoplay goes on with music like it, not the rest of what was found.
      // A recent one played while a first search is awaited was not found by it.
      if (offline) trackStore.prime([track]);
      actions.playTracks([track], { start: 0, context: searchContext(searchTerm.current) });
    },
  }), [actions, addRecent, link, offline, onOpen, onTrackMenu, tracks, trackStore]);

  // What a row's menu does, reached through here so the menus need not change with every render.
  const runners = useRef({ albumPlayer, setLiked, onOpen, link, add: recents.add });
  runners.current = { albumPlayer, setLiked, onOpen, link, add: recents.add };
  const menuFor = useCallback((item: Exclude<SearchItem, { type: 'track' }>): RowAction[] => {
    const run = () => runners.current;
    // Offline, as on the tiles (`collectionActions`), only what opens a page is offered.
    const open = (href: Href): RowAction[] => [{ title: 'Open', icon: 'music.note.list', onPress: () => { dismissKeyboard(); run().onOpen(href); } }];
    /** The heart's entry (`libraryEntry`); nothing when the answer does not say, or offline. */
    const saveAction = (type: 'album' | 'artist', id: string, name: string, liked: boolean | undefined): RowAction[] => {
      if (liked === undefined || offline) return [];
      return [libraryEntry({ liked, failed: likeFailures.has(`${type}:${id}`) }, saved => { tapFeedback(); run().setLiked(type, id, saved, name); })];
    };
    if (item.type === 'album') {
      const { album } = item;
      // The album's own menu (`albumActions`), with the heart when the server said whether it is saved.
      const entries = albumActions({
        plays: !offline && albumPresentation(album, viewer) === 'normal', offline, artists: album.artists,
        saved: album.liked === undefined || offline ? undefined : { liked: album.liked, failed: likeFailures.has(`album:${album.id}`) },
      }, {
        play: shuffle => { dismissKeyboard(); tapFeedback(); run().albumPlayer.play(album.id, shuffle); },
        enqueue: placement => run().albumPlayer.enqueue(album.id, album.title, placement),
        openSimilar: capabilities.similarAlbum ? () => { dismissKeyboard(); run().onOpen(run().link('songs', similarSongsId('album', album.id))); } : undefined,
        addToPlaylist: capabilities.playlists ? () => { dismissKeyboard(); run().onOpen(albumPlaylistSheet(album.id)); } : undefined,
        setSaved: saved => { tapFeedback(); run().setLiked('album', album.id, saved, album.title); },
        goToArtist: index => { dismissKeyboard(); run().onOpen(run().link('artist', album.artists[index]!.id)); },
      });
      return entries.length ? entries : open(run().link('album', album.id));
    }
    if (item.type === 'artist') {
      return offline ? open(run().link('artist', item.artist.id)) : saveAction('artist', item.artist.id, item.artist.name, item.artist.liked);
    }
    if (item.type === 'mix') {
      return open(mixCollection(item.mix, run().link).href);
    }
    return open(run().link('playlist', item.playlist.id));
  }, [capabilities.playlists, capabilities.similarAlbum, likeFailures, offline, viewer]);
  const onSelect = useCallback((item: Exclude<SearchItem, { type: 'track' }>) => { dismissKeyboard(); tapFeedback(); runners.current.add(item); }, []);

  const collectionDim = useCollectionDim({ labelOffline: 'search' });

  const genreNames = useMemo(() => (genres.data ?? []).slice(0, 6).map(genre => genre.name), [genres.data]);
  // One genre a row at accessibility text sizes, so its name fits on the tile; on iOS more in a wide
  // window, spread so the last row is as full as the others.
  const genreColumns = materialTabs ? fontScale >= largeTextScale ? 1 : 2 : wideGenreColumns(width, fontScale, genreNames.length);
  const genreWidth = Math.floor((width - tabGutter * 2 - 12 * (genreColumns - 1)) / genreColumns);
  const genreCovers = useGenreCovers(fetchGenres ? genreNames : []);
  const genreGridItems = useMemo(() => genreNames.map((name, index) => {
    const artwork = genreCovers[index]?.artwork;
    return {
      id: name, title: name, width: genreWidth, color: shade(artwork?.color), artwork, dim: offline,
      cover: materialTabs ? <Cover artwork={artwork} size={85} radius={radii.tile} /> : <></>,
      onPress: () => { dismissKeyboard(); onOpen(link('genre', name)); }, href: link('genre', name),
    };
  }), [genreCovers, genreNames, genreWidth, link, offline, onOpen]);

  const retry = () => void list.refetch();
  const notice = active ? searchNotice(list, offline, activeFilter) : null;
  const noticeText = searchNoticeText(notice, { term, filter: activeFilter, device: deviceNoun() });
  const end = active ? searchEnd(list) : null;
  // The expanding Material search view hides its app bar's Offline chip.
  const localScope = offline ? materialTabs ? 'Offline search' : `On This ${deviceNoun()}` : null;
  const narrowedTitle = localScope && (activeFilter === 'all' ? localScope : materialTabs
    ? `${searchMenuLabel(activeFilter)} · Offline` : `${searchMenuLabel(activeFilter)} on This ${deviceNoun()}`);
  const searchSpinner = <BusyIndicator color={colors.muted} accessibilityLabel="Searching" />;
  const header = listActive ? <>
    {narrowedTitle && !notice && <ScopeHeading title={narrowedTitle} />}
    {noticeText && !loading ? <EmptyState icon={noticeText.icon} title={materialTabs ? noticeText.title : iosNoticeTitles[notice!] ?? noticeText.title} description={noticeText.description}
      action={noticeText.retry ? { title: materialTabs ? 'Try again' : 'Try Again', busy: notice === 'catalogEmpty' && list.retrying, onPress: () => { tapFeedback(); retry(); } }
        // Nothing of this kind, so a button searches every kind for the same words.
        : activeFilter !== 'all' && (notice === 'noResults' || notice === 'offlineScope' || notice === 'offline')
          ? { title: materialTabs ? 'Search everything' : 'Search Everything', onPress: () => { tapFeedback(); setFilter('all'); } } : undefined} />
      : loading || notice === 'searching' ? <View style={styles.searching}>
        {materialTabs ? <MaterialLoadingIndicator accessibilityLabel="Searching" />
          // A first search kept the landing page for the moment already: its spinner shows at once.
          : spinnerAtOnce ? searchSpinner : <Delayed>{searchSpinner}</Delayed>}
      </View>
        : notice === 'catalogNote' && <RetryNote message={catalogNoteText} retrying={Boolean(list.retrying)} onRetry={retry} />}
  </> : localScope ? <ScopeHeading title={localScope} /> : undefined;
  const footer = listActive ? (end === 'moreFailed' ? <RetryNote message={moreFailedText} retrying={false} onRetry={list.retryMore!} />
    : end === 'loading' ? <BusyIndicator style={styles.more} color={colors.muted} /> : undefined)
    // iOS: while the field has the keyboard and there are recently viewed items, show them alone,
    // as Apple Music's recent searches. When there are none yet, keep genres instead of going blank.
    : focused && !materialTabs && shown.length > 0 ? undefined
    // Without genres or recently viewed results, the page still says what it is for rather than stand empty.
    : genreNames.length === 0 ? shown.length ? undefined : genres.data
      ? <EmptyState icon="magnifyingglass" title={materialTabs ? 'Search your music' : 'Search Your Music'} description="Find songs, albums, artists and playlists by name." />
      : <QueryState query={genres} what="genres" />
    : <View style={materialTabs ? styles.materialGenres : styles.searchGenres}>
      {materialTabs ? <TabSection title="Browse by genre" /> : <SectionTitle title="Browse by Genre" />}
      <View style={materialTabs ? styles.materialGenreGrid : styles.genres}>
        <GenreGrid columns={genreColumns} items={genreGridItems} />
      </View>
    </View>;

  const searchList = <SearchList shown={listItems} active={listActive} songs={songs} link={link} collectionDim={collectionDim} menuFor={menuFor} onSelect={onSelect}
    stale={listActive && list.stale && !loading} onClearRecents={recents.clear} stackHeading={stackHeading} header={header} footer={footer} scrollY={scrollY}
    onEndReached={listActive ? list.loadMore : undefined} bottomInset={bottomInset} onOpen={onOpen} mixedKinds={activeFilter === 'all'} />;

  if (materialTabs) {
    return <View style={styles.page}>
      <SearchViewHeader title="Search" value={query} onChangeText={setQuery} placeholder={searchPlaceholders[activeFilter]} scrollY={scrollY}
        active={!collapsed && (searchView || query.length > 0)} busy={active && (list.pending || list.stale) && !offline && !loading} inputRef={searchInput}
        onActiveChange={open => {
          setSearchView(open);
          if (open) setCollapsed(false);
          // Closing the search view starts the next search from everything again.
          else setFilter('all');
        }}>
        <ScopeChip groups={searchSections} value={activeFilter} all="all" label={searchMenuLabel} hint="Search in" onChange={setFilter} />
      </SearchViewHeader>
      {searchList}
    </View>;
  }

  // The title, a menu of what Search looks in, as the Library's title is a menu of what it shows,
  // on the row Home's and the Library's titles take; the search field under it; the results under that.
  return <View style={[styles.page, { paddingTop: inline ? contentTop : rowTop }]}>
    <TitleRow inline={inline} title={<TitleMenu title={activeFilter === 'all' ? 'Search' : searchMenuLabel(activeFilter)} hint="Chooses what Search finds"
      sections={searchScopes} icon={scopeIcon} value={activeFilter} label={searchMenuLabel} inline={Boolean(inline)} onChange={next => { tapFeedback(); setFilter(next); }} />} />
    <View style={[styles.searchHeader, inline && styles.searchHeaderInline]}>
      <SearchField inputRef={searchInput} value={query} onChange={setQuery} placeholder={searchPlaceholders[activeFilter]} onFocusChange={setFocused} cancels />
    </View>
    {searchList}
  </View>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  homeHeader: { marginBottom: 19 },
  // iOS's large title: 34 points, bold, as the navigation bar's and the Library's title menu.
  pageTitle: { color: colors.text, fontSize: 34, fontWeight: '700' },
  pageHeader: { marginHorizontal: gutter, flexDirection: 'row', alignItems: 'center', minHeight: titleRowHeight, gap: 12 },
  titleSlot: { flexDirection: 'row', alignItems: 'center', minHeight: titleRowHeight },
  titleEnd: { flexDirection: 'row', alignItems: 'center', gap: 12, marginLeft: 'auto', minHeight: titleRowHeight },
  // The tab bar's row on iPad (`TitleRow`'s `inline`): as tall as the tabs, over the page's soft edge.
  tabRow: {
    position: 'absolute', left: 0, right: 0, zIndex: 2, height: navButtonHeight, flexDirection: 'row', alignItems: 'center', paddingHorizontal: gutter,
  },
  tabRowTitle: { flexDirection: 'row', alignItems: 'center' },
  tabRowTitleText: { fontSize: tabRowTitleSize },
  nav: { position: 'absolute', left: 0, right: 0, zIndex: 2, flexDirection: 'row', alignItems: 'center', paddingHorizontal: gutter },
  navEnd: { marginLeft: 'auto' },
  libraryHeader: { marginHorizontal: 0, marginBottom: contentUnderTitle },
  // Where the list puts its header (`LibraryList`'s slot): the gutter on each side.
  placeholderHeader: { paddingHorizontal: gutter },
  librarySearch: { paddingBottom: materialTabs ? 8 : 16 },
  filters: { paddingHorizontal: gutter, marginTop: 13 },
  sortRow: { flexDirection: 'row', alignItems: 'center', minHeight: 43, marginBottom: 4 },
  libraryActions: { flexDirection: 'row', marginLeft: 'auto' },
  more: { marginVertical: 20 },
  matchNote: { color: colors.quiet, fontSize: 13, textAlign: 'center', marginVertical: 18, marginHorizontal: 12 },
  retryNote: { alignItems: 'center', gap: 2, marginVertical: 12, marginHorizontal: 12 },
  retryNoteText: { color: colors.muted, fontSize: 13, textAlign: 'center', lineHeight: 18 },
  retryBusy: { width: 44, height: 44 },
  searching: { paddingVertical: 48, alignItems: 'center' },
  // Under Search's title, as the Library's search field is under its own.
  searchHeader: { marginHorizontal: gutter, marginTop: searchUnderTitle },
  // Under the iPad's tabs the field starts where the other tabs' content does (`tabRowContentGap`).
  searchHeaderInline: { marginTop: 0 },
  // As a section title in the native list (`BrowseMetrics.sectionFont`, Title 2), and Recently Viewed's heading.
  scopeHeading: { flexDirection: 'row', alignItems: 'center', minHeight: 44, marginTop: 6 },
  scopeTitle: { color: colors.text, fontSize: 22, fontWeight: '700' },
  searchGenres: { marginTop: 22, marginHorizontal: -gutter },
  genres: { paddingHorizontal: gutter },
  // Android's (`materialTabs`).
  bleed: { marginHorizontal: -tabGutter },
  materialGenres: { marginTop: 8 },
  materialGenreGrid: { paddingHorizontal: tabGutter, paddingTop: 4 },
}));
