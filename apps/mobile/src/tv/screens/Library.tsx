import type { AlbumSummary, LibraryItem, LibrarySort, TrackSummary } from '@squirmy/contracts';
import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactElement, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, type Pressable, ScrollView, StyleSheet, Text, TVFocusGuideView, useWindowDimensions, View } from 'react-native';
import type { Api } from '../../account/AccountProvider';
import { useAllLikedMixes, useAllPlaylists, useGenreAlbums, useGenres, useLibraryItems, useLibraryList, usePlaylistFolders, useServerAlbums } from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { liftPinnedCollections, uniqueCollections, useCapabilities } from '../../library/capabilities';
import { playAllFailure } from '../../library/failures';
import { emptyServer } from '../../library/libraryEmpty';
import { pageHref, type Page } from '../../library/links';
import {
  albumCollection, artistCollection, likedCollection, mixCollection, playlistCollection, recentCollection, type Collection,
} from '../../library/shared';
import { pinnedFirst, playlistsShown } from '../../library/playlistFolders';
import { sortOptions, type SortName } from '../../library/sorting';
import { usePlayAll } from '../../library/usePlayAll';
import { usePlaybackActions } from '../../playback';
import { Icon } from '../../ui';
import { SystemButton } from '../Button';
import { Focusable } from '../Focusable';
import { useEnsureOwnPlaylists } from '../menus';
import { OfflineMark } from '../OfflineMark';
import { Backdrop, InlineFailure } from '../Page';
import { TabRoot, useSidebarChrome } from '../Sidebar';
import { SongRow } from '../SongRow';
import { colors, tv, type } from '../theme';
import { CollectionGrid, MoreSpinner } from '../pages/CollectionGrid';
import {
  categories, categorySort, categorySorts, countLabel, defaultCategorySort, genreCategory, genreOf, listSort, serverCategory, type Category, type CategoryId,
} from './libraryCategories';

/** Where the categories and the page beside them begin, under the sidebar's pill. */
const top = tv.top;
// Clip below the pill, with room around the first row for its focus lift.
const railInset = 24;
const fadeHeight = 44;
const railTop = top - fadeHeight - 6;
const listLeft = 50;
const listWidth = 330;
const contentLeft = 440;
const contentWidth = 1920 - contentLeft - tv.gutter;
const columns = 5;
const tile = Math.floor((contentWidth - tv.tileGap * (columns - 1)) / columns);
/** Library genres listed under the categories. */
const genreLimit = 12;
/** How long focus rests on a category before the page beside it changes, so moving past one does not load it. */
const selectDelayMs = 220;

/**
 * The Library, laid out as the system's music app lays out its own: categories down the left
 * (All, which is the phone's Library with its pins first, then playlists, artists, albums and
 * songs, the server's music and the library's genres) and the chosen one's tiles or songs
 * beside them, each with its sorts. Focus resting on a category shows it; moving right goes into
 * it, and left comes back to the category it shows.
 */
export function LibraryScreen() {
  useEnsureOwnPlaylists();
  const { customMixes, external } = useCapabilities();
  const [selected, setSelected] = useState<CategoryId>('all');
  const [chosen, setChosen] = useState<Partial<Record<CategoryId, SortName>>>({});
  const genres = useGenres();
  const genreItems = useMemo(() => (genres.data ?? []).slice(0, genreLimit).map(genre => genreCategory(genre.name)), [genres.data]);
  const [destination, setDestination] = useState<ComponentRef<typeof Pressable> | null>(null);
  const visible = customMixes ? categories : categories.filter(item => item.id !== 'mixes');
  // Other servers already list every accessible album under Albums.
  const all = [...visible, ...(external ? [] : [serverCategory]), ...genreItems];
  const category = all.find(item => item.id === selected) ?? categories[0]!;
  const sort = categorySort(category.id, chosen[category.id]);
  const setSort = (name: SortName) => setChosen(current => ({ ...current, [category.id]: name }));

  const row = (item: Category) => <CategoryRow key={item.id} category={item} selected={item.id === category.id}
    onSelectedRef={setDestination} onPress={setSelected} />;
  return <TabRoot><View style={styles.page}>
    <Backdrop />
    <TVFocusGuideView autoFocus destinations={destination ? [destination] : undefined} style={styles.categories}>
      <ScrollView style={styles.visible} contentContainerStyle={styles.categoryList} showsVerticalScrollIndicator={false}>
        {visible.map(row)}
        {(!external || genreItems.length > 0) && <View style={styles.divider} />}
        {!external && row(serverCategory)}
        {genreItems.length > 0 && <Text style={styles.groupTitle}>Genres</Text>}
        {genreItems.map(row)}
      </ScrollView>
      <LinearGradient pointerEvents="none" colors={[colors.background, colors.background, 'transparent']} locations={[0, 0.25, 1]} style={styles.categoryFade} />
    </TVFocusGuideView>
    {/* Right from any category enters the page beside it, at what was focused there last, whatever the rows' heights. */}
    <TVFocusGuideView autoFocus style={styles.content}>
      <CategoryContent key={category.id} category={category} sort={sort} onSort={setSort} />
    </TVFocusGuideView>
    <OfflineMark />
  </View></TabRoot>;
}

function CategoryRow({ category, selected, onSelectedRef, onPress }: {
  category: Category; selected: boolean; onSelectedRef: (node: ComponentRef<typeof Pressable>) => void; onPress: (id: CategoryId) => void;
}) {
  const genre = genreOf(category.id) !== null;
  const chrome = useSidebarChrome();
  const suspended = chrome?.isOpen || chrome?.settling;
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (pending.current !== null) clearTimeout(pending.current);
    pending.current = null;
  }, []);
  // Focus can pass through All while the sidebar gives it back to the page.
  useEffect(() => cancel, [cancel, suspended]);
  const choose = () => {
    cancel();
    onPress(category.id);
  };
  const focus = () => {
    cancel();
    if (!selected && !suspended) pending.current = setTimeout(choose, selectDelayMs);
  };
  return <Focusable accessibilityRole="button" accessibilityLabel={category.title} accessibilityState={{ selected }}
    ref={node => { if (selected && node) onSelectedRef(node); }}
    hasTVPreferredFocus={selected} scale={1.04} onFocus={focus} onBlur={cancel} onPress={choose}
    liftStyle={({ focused }) => [styles.category, selected && styles.categorySelected, focused && styles.categoryFocused]}>
    {({ focused }) => <>
      {!genre && <View style={styles.categoryIcon}><Icon name={category.icon} size={30} color={focused ? colors.onFocused : selected ? colors.text : colors.secondary} /></View>}
      <Text numberOfLines={1} style={[styles.categoryLabel, { color: focused ? colors.onFocused : selected ? colors.text : colors.secondary }]}>{category.title}</Text>
    </>}
  </Focusable>;
}

type ContentProps = { category: Category; sort: SortName; onSort: (name: SortName) => void };

function CategoryContent(props: ContentProps) {
  const genre = genreOf(props.category.id);
  if (genre !== null) return <GenreContent {...props} genre={genre} />;
  switch (props.category.id) {
    case 'all': return <AllContent {...props} />;
    case 'playlists': return <PlaylistsContent {...props} />;
    case 'mixes': return <MixesContent {...props} />;
    case 'artists': return <ArtistsContent {...props} />;
    case 'albums': return <AlbumsContent {...props} />;
    case 'songs': return <SongsContent {...props} />;
    default: return <ServerContent {...props} />;
  }
}

/** Pages open over the Library's own stack. */
const link = (page: Page, id: string) => pageHref('library', page, id);

/** Sorted by year, an album's year says why it is where it is. */
const albumSubtitle = (album: AlbumSummary, sort: SortName) => (sortOptions[sort] === 'year' && album.year ? `${album.artistCredit} · ${album.year}` : album.artistCredit);

/** A list being loaded a page at a time, as the query hooks return it. */
type Paged = { data?: unknown; isError: boolean; error: unknown; refetch: () => unknown; hasNextPage: boolean; isFetchingNextPage: boolean; loadMore: () => void };

/** The phone's Library: everything saved, the pins first. It always has Liked Songs. */
function AllContent({ category, sort, onSort }: ContentProps) {
  const list = useLibraryItems(sortOptions[sort]);
  const { external } = useCapabilities();
  // The server lists the pins first; whether each item is pinned is known here, so its menu offers Pin or Unpin.
  const collections = useMemo(() => list.items.map((item: LibraryItem): Collection => {
    const pinned = { pinned: item.pinned };
    switch (item.kind) {
      case 'liked': return { ...likedCollection(link), ...pinned };
      case 'playlist': return { ...playlistCollection(item.playlist, link), ...pinned };
      case 'album': return { ...albumCollection(item.album, link, albumSubtitle(item.album, sort)), ...pinned };
      case 'artist': return { ...artistCollection(item.artist, link), ...pinned };
      case 'mix': return { ...mixCollection(item.mix, link), ...pinned };
    }
  }), [list.items, sort]);
  const items = useMemo(() => external ? liftPinnedCollections(uniqueCollections(collections)) : collections, [collections, external]);
  return <Grid category={category} detail={countLabel(items.length, !list.hasNextPage, 'item')} sort={sort} onSort={onSort} list={list} items={items} />;
}

/**
 * Liked Songs and history, then the playlists the viewer can see, as the phone lists them: the
 * pins first, the folders as buttons over them, and a folder's playlists once it is opened.
 */
function PlaylistsContent({ category, sort, onSort }: ContentProps) {
  const list = useAllPlaylists();
  const { playlistFolders, externalKind } = useCapabilities();
  const folders = usePlaylistFolders(playlistFolders);
  const availableFolders = playlistFolders ? folders.data : undefined;
  // The Library's own list says which playlists are pinned; All has it already.
  const library = useLibraryItems(sortOptions[defaultCategorySort('all')]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const folder = availableFolders?.find(item => item.id === folderId);
  const pins = useMemo(() => new Set(library.items.flatMap(item => !item.pinned ? []
    : item.kind === 'liked' ? [likedCollection(link).key] : item.kind === 'playlist' ? [item.playlist.id] : [])), [library.items]);
  const items = useMemo(() => {
    const shown = playlistsShown(list.items, { folder, folders: availableFolders, searching: false }).map(playlist => playlistCollection(playlist, link));
    const history = externalKind === 'subsonic' ? [] : [recentCollection(link)];
    return pinnedFirst(folder ? shown : [likedCollection(link), ...history, ...shown], pins);
  }, [availableFolders, externalKind, folder, list.items, pins]);
  const shownFolders = folder ? [] : availableFolders ?? [];
  return <Grid category={category} title={folder?.name} detail={countLabel(items.length, !list.hasNextPage, 'playlist')}
    sort={sort} onSort={onSort} list={list} items={items}
    buttons={folder && <SystemButton label="All folders" icon="chevron.left" onPress={() => setFolderId(null)} />}
    extra={shownFolders.length > 0 && <View style={styles.folders}>
      {shownFolders.map(item => <SystemButton key={item.id} label={item.name} icon="folder" accessibilityLabel={`Open folder ${item.name}`} onPress={() => setFolderId(item.id)} />)}
    </View>}
    empty={folder && <Empty icon="folder" title="This folder is empty" description="Move playlists into this folder on the web." />} />;
}

/** Mixes in the viewer's library, pins first: the ones they made, and the ones they hearted to keep. */
function MixesContent({ category, sort, onSort }: ContentProps) {
  const list = useAllLikedMixes();
  const library = useLibraryItems(sortOptions[defaultCategorySort('all')]);
  const pins = useMemo(() => new Set(library.items.flatMap(item => item.pinned && item.kind === 'mix' ? [item.mix.id] : [])), [library.items]);
  const items = useMemo(() => pinnedFirst(list.items.map(mix => ({ ...mixCollection(mix, link), pinned: pins.has(mix.id) })), pins), [list.items, pins]);
  return <Grid category={category} detail={countLabel(items.length, !list.hasNextPage, 'mix', 'mixes')}
    sort={sort} onSort={onSort} list={list} items={items}
    empty={<Empty icon="waveform" title="No mixes yet" description="Make a mix on your phone or the web, or heart one from Home or Similar songs to keep it here." />} />;
}

function ArtistsContent({ category, sort, onSort }: ContentProps) {
  const { external } = useCapabilities();
  // Artists are listed by name, as on web.
  const list = useLibraryList('artists', 'title');
  const items = useMemo(() => list.items.map(artist => artistCollection(artist, link)), [list.items]);
  return <Grid category={category} detail={countLabel(items.length, !list.hasNextPage, 'artist')} sort={sort} onSort={onSort} list={list} items={items}
    empty={<Empty icon="music.mic" title="No artists yet" description={external ? 'There are no artists in this library.' : 'Artists you save, and the artists of albums you save, show up here.'} />} />;
}

function AlbumsContent({ category, sort, onSort }: ContentProps) {
  const { external } = useCapabilities();
  const list = useLibraryList('albums', listSort(sort));
  const items = useMemo(() => list.items.map(album => albumCollection(album, link, albumSubtitle(album, sort))), [list.items, sort]);
  return <Grid category={category} detail={countLabel(items.length, !list.hasNextPage, 'album')} sort={sort} onSort={onSort} list={list} items={items}
    empty={<Empty icon="square.stack" title="No albums yet" description={external ? 'There are no albums in this library.' : 'Albums you save show up here, with the albums you upload.'} />} />;
}

/** On this server: the server's albums, whatever is in the library, as Home's See all on the phone. */
function ServerContent({ category, sort, onSort }: ContentProps) {
  const list = useServerAlbums(listSort(sort));
  const items = useMemo(() => list.items.map(album => albumCollection(album, link, albumSubtitle(album, sort))), [list.items, sort]);
  return <Grid category={category} detail={countLabel(items.length, !list.hasNextPage, 'album')} sort={sort} onSort={onSort} list={list} items={items}
    empty={<Empty icon={emptyServer.icon} title={emptyServer.title} description={emptyServer.description} />} />;
}

function GenreContent({ category, sort, onSort, genre }: ContentProps & { genre: string }) {
  const list = useGenreAlbums(genre);
  const items = useMemo(() => list.items.map(album => albumCollection(album, link)), [list.items]);
  return <Grid category={category} detail={countLabel(items.length, !list.hasNextPage, 'album')} sort={sort} onSort={onSort} list={list} items={items}
    empty={<Empty icon="square.stack" title="No albums yet" description={`Albums tagged ${genre} show up here.`} />} />;
}

/** A category's tiles, under its title, how many there are, and its sorts. */
function Grid({ category, title, detail, sort, onSort, list, items, buttons, extra, empty }: {
  category: Category; title?: string; detail: string; sort: SortName; onSort: (name: SortName) => void; list: Paged; items: readonly Collection[];
  /** Beside the sorts, such as All folders inside a playlist folder. */
  buttons?: ReactNode;
  /** Over the tiles, such as the playlist folders. */
  extra?: ReactNode;
  empty?: ReactElement | false;
}) {
  return <CollectionGrid items={items} columns={columns} size={tile} onEndReached={list.loadMore} contentStyle={styles.listContent}
    header={<>
      <Header category={category} title={title} detail={list.data ? detail : undefined} sort={sort} onSort={onSort} buttons={buttons} />
      {extra}
      <ListState list={list} what={libraryWhat(category)} empty={list.data && !items.length && !list.hasNextPage && empty ? empty : undefined} />
    </>}
    footer={<MoreSpinner loading={list.isFetchingNextPage} />} />;
}

const tracksPage = (sort: LibrarySort) => (api: Api, cursor: string, limit: number) => api.catalog.tracks({ sort, cursor, limit });
const songContext = { type: 'other', id: null, title: 'Songs' } as const;

/** The library's songs as a list, with Play and Shuffle for all of them. */
function SongsContent({ category, sort, onSort }: ContentProps) {
  const { external } = useCapabilities();
  const server = listSort(sort);
  const list = useLibraryList('tracks', server);
  const fetchPage = useMemo(() => tracksPage(server), [server]);
  const playAll = usePlayAll({ list, fetchPage, sort: server, tracksOf: items => [...items] });
  const actions = usePlaybackActions();
  const { canPlay } = useAvailability();
  const play = (shuffle: boolean, start?: number) => playAll.run(start, shuffle,
    all => actions.playTracks(all, { start, shuffle, context: songContext }));
  // `playAll` is new each render; the rows reach the latest through a ref, so they are not all drawn again.
  const latest = useRef(play);
  latest.current = play;
  const render = useCallback(({ item: track, index }: { item: TrackSummary; index: number }) => <SongRow track={track} cover album
    onPress={() => latest.current(false, index)} />, []);
  const playable = list.items.some(canPlay);
  const { height } = useWindowDimensions();
  return <FlatList
    data={list.items}
    renderItem={render}
    keyExtractor={track => track.id}
    onEndReached={list.loadMore}
    onEndReachedThreshold={2}
    initialNumToRender={10}
    maxToRenderPerBatch={8}
    windowSize={7}
    removeClippedSubviews={false}
    showsVerticalScrollIndicator={false}
    // A vertical list on the TV sits in a focus guide of no size of its own: it is given the screen's height.
    style={[styles.visible, { height }]}
    contentContainerStyle={styles.listContent}
    ListHeaderComponent={<View style={styles.songsHeader}>
      <Header category={category} detail={list.data ? countLabel(list.items.length, !list.hasNextPage, 'song') : undefined} sort={sort} onSort={onSort}
        buttons={list.items.length > 0 && <>
          <SystemButton label={playAll.busy === 'play' ? 'Loading…' : 'Play'} icon="play.fill" prominent disabled={!playable} onPress={() => play(false)} />
          <SystemButton accessibilityLabel={playAll.busy === 'shuffle' ? 'Loading…' : 'Shuffle'} icon="shuffle" disabled={!playable} onPress={() => play(true)} />
        </>} />
      {playAll.failed && <Text style={styles.note}>{playAllFailure}</Text>}
      <ListState list={list} what={libraryWhat(category)} empty={list.data && !list.items.length
        ? <Empty icon="music.note" title="No songs yet" description={external ? 'There are no songs in this library.' : 'Songs you save, and the songs of albums you save, show up here.'} /> : undefined} />
    </View>}
    ListFooterComponent={<MoreSpinner loading={list.isFetchingNextPage} />}
  />;
}

/**
 * A category's title and how many it holds, with its buttons and sorts on the right, as the
 * system's music app heads its library's lists. The buttons are one focus target from below,
 * however far right they sit.
 */
function Header({ category, title, detail, sort, onSort, buttons }: {
  category: Category; title?: string; detail?: string; sort: SortName; onSort: (name: SortName) => void; buttons?: ReactNode;
}) {
  const { externalKind } = useCapabilities();
  const sorts = externalKind === 'subsonic' && category.id === 'songs' ? [] : categorySorts(category.id);
  return <TVFocusGuideView autoFocus={Boolean(buttons) || sorts.length > 1} style={styles.header}>
    <View style={styles.headerWords}>
      <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>{title ?? category.title}</Text>
      <Text style={styles.detail} numberOfLines={1}>{detail ?? ' '}</Text>
    </View>
    <View style={styles.headerButtons}>
      {buttons}
      {sorts.length > 1 && <SystemButton icon="arrow.up.arrow.down" accessibilityLabel={`Sort, ${sort}`} menu={{
        actions: sorts.map(name => ({ id: name, title: name, checked: name === sort })),
        onAction: id => onSort(id as SortName),
      }} />}
    </View>
  </TVFocusGuideView>;
}

/** What a category's failure says could not load, in the phone's Library's words. */
const libraryWhat = (category: Category) => (category.id === 'server' ? 'this server’s music' : genreOf(category.id) ?? 'your library');

/** Loading a category, why it could not load with Try again, or what to say when it is empty. */
function ListState({ list, what, empty }: { list: Paged; what: string; empty?: ReactElement }) {
  if (!list.data) {
    if (list.isError) return <InlineFailure query={list} what={what} />;
    return <ActivityIndicator style={styles.loading} color={colors.secondary} />;
  }
  return empty ?? null;
}

function Empty({ icon, title, description, children }: { icon: string; title: string; description: string; children?: ReactNode }) {
  return <View style={styles.empty}>
    <Icon name={icon} size={80} color={colors.secondary} />
    <Text style={type.title3}>{title}</Text>
    <Text style={styles.emptyText}>{description}</Text>
    {children}
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  visible: { overflow: 'visible' },
  categories: { position: 'absolute', left: listLeft - railInset, top: railTop, bottom: 0, width: listWidth + 2 * railInset, overflow: 'hidden' },
  categoryList: { paddingHorizontal: railInset, paddingTop: top - railTop, paddingBottom: 80, gap: 4 },
  categoryFade: { position: 'absolute', top: 0, left: 0, right: 0, height: fadeHeight },
  category: { flexDirection: 'row', alignItems: 'center', gap: 20, height: 72, borderRadius: 36, paddingHorizontal: 22 },
  categorySelected: { backgroundColor: colors.platterStrong },
  categoryFocused: { backgroundColor: colors.focused },
  categoryIcon: { width: 34, alignItems: 'center' },
  categoryLabel: { ...type.body, fontWeight: '500', flexShrink: 1 },
  divider: { height: 1, backgroundColor: colors.hairline, marginVertical: 22, marginHorizontal: 6 },
  groupTitle: { ...type.caption, color: colors.tertiary, marginTop: 22, marginBottom: 6, marginHorizontal: 22 },
  content: { position: 'absolute', left: contentLeft, right: 0, top: 0, bottom: 0 },
  listContent: { paddingTop: top, paddingBottom: 120, paddingRight: tv.gutter },
  songsHeader: { paddingHorizontal: 16 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 76, marginBottom: 40 },
  headerWords: { flex: 1 },
  title: { ...type.headline, fontSize: 31, fontWeight: '600' },
  detail: { ...type.caption, fontSize: 25, fontWeight: '400', marginTop: 2 },
  headerButtons: { flexDirection: 'row', alignItems: 'center', gap: 24 },
  loading: { marginTop: 80, alignSelf: 'flex-start' },
  note: { ...type.body, color: colors.secondary },
  empty: { alignItems: 'center', gap: 18, paddingVertical: 100, paddingHorizontal: 40 },
  emptyText: { ...type.body, color: colors.secondary, textAlign: 'center', maxWidth: 1000 },
  folders: { flexDirection: 'row', flexWrap: 'wrap', gap: 24, marginTop: -10, marginBottom: 40 },
});
