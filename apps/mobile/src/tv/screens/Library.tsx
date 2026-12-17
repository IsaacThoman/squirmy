import type { AlbumSummary, LibraryItem, LibrarySort, TrackSummary } from '@squirmy/contracts';
import { useCallback, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactElement, type ReactNode, type Ref } from 'react';
import { ActivityIndicator, FlatList, ScrollView, StyleSheet, Text, TVFocusGuideView, useWindowDimensions, View } from 'react-native';
import type { Api } from '../../account/AccountProvider';
import { useTrackStore } from '../../data/library';
import {
  useAllLikedMixes, useAllPlaylists, useGenreAlbums, useGenres, useHistory, useLibraryItems, useLibraryList, useLikedTracks, usePlaylistFolders, useServerAlbums,
} from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { playAllFailure } from '../../library/failures';
import { loadRest, maxPlayed } from '../../library/loadAll';
import { emptyServer } from '../../library/libraryEmpty';
import { pageHref, type Page } from '../../library/links';
import {
  albumCollection, artistCollection, likedCollection, mixCollection, playlistCollection, recentCollection, useCollectionDim, type Collection,
} from '../../library/shared';
import { pinnedFirst, playlistsShown } from '../../library/playlistFolders';
import { sortOptions, type SortName } from '../../library/sorting';
import { useCollectionStart } from '../../library/useCollectionStart';
import { usePlayAll } from '../../library/usePlayAll';
import { usePlaybackActions } from '../../playback';
import { playbackStatus } from '../../player/usePlaybackStatus';
import { Icon } from '../../ui';
import { Button, SystemButton } from '../Button';
import { Focusable } from '../Focusable';
import { songCountSentence } from '../format';
import { OfflineMark } from '../OfflineMark';
import { Backdrop, InlineFailure } from '../Page';
import { TabRoot } from '../Sidebar';
import { SongRow, SongTableHeader } from '../SongRow';
import { colors, tv, type } from '../theme';
import { CollectionGrid, MoreSpinner } from '../pages/CollectionGrid';
import {
  categories, categorySort, categorySorts, countLabel, defaultCategorySort, genreCategory, genreOf, listSort, playlistsSubtitle, serverCategory, sortLabel,
  type Category, type CategoryId,
} from './libraryCategories';

// The TV guide forwards its host view ref, which the generated React Native types omit.
type Pane = { requestTVFocus?: () => void };
const ContentGuide: ComponentType<ComponentProps<typeof TVFocusGuideView> & { ref: Ref<Pane> }> = TVFocusGuideView;

/** Where the categories and the page beside them begin, under the sidebar's pill. */
const top = 150;
const listLeft = 50;
const listWidth = 330;
const contentLeft = 440;
const contentWidth = 1920 - contentLeft - tv.gutter;
const columns = 5;
const tile = Math.floor((contentWidth - tv.tileGap * (columns - 1)) / columns);
/** Library genres listed under the categories. */
const genreLimit = 12;

/**
 * The Library, laid out as the system's music app lays out its own: categories down the left
 * (All, which is the phone's Library with its pins first, then playlists, artists, albums and
 * songs, the server's music and the library's genres) and the chosen one's tiles or songs
 * beside them, each with its sorts. Focus resting on a category shows it; moving right goes into
 * it, and left comes back to the category it shows.
 */
export function LibraryScreen() {
  const [selected, setSelected] = useState<CategoryId>('all');
  const [chosen, setChosen] = useState<Partial<Record<CategoryId, SortName>>>({});
  const genres = useGenres();
  const genreItems = useMemo(() => (genres.data ?? []).slice(0, genreLimit).map(genre => genreCategory(genre.name)), [genres.data]);
  // Select immediately so a quick Right never enters a previous category while a timer is pending.
  const pane = useRef<Pane>(null);
  const enter = () => pane.current?.requestTVFocus?.();
  const all = [...categories, serverCategory, ...genreItems];
  const category = all.find(item => item.id === selected) ?? categories[0]!;
  const sort = categorySort(selected, chosen[selected]);
  const setSort = (name: SortName) => setChosen(current => ({ ...current, [selected]: name }));

  const row = (item: Category) => <CategoryRow key={item.id} category={item} selected={item.id === selected}
    preferred={item.id === 'all'} onFocus={setSelected} onPress={enter} />;
  return <TabRoot><View style={styles.page}>
    <Backdrop />
    <TVFocusGuideView autoFocus style={styles.categories}>
      <ScrollView style={styles.visible} contentContainerStyle={styles.categoryList} showsVerticalScrollIndicator={false}>
        {categories.map(row)}
        <View style={styles.divider} />
        {row(serverCategory)}
        {genreItems.length > 0 && <Text style={styles.groupTitle}>Genres</Text>}
        {genreItems.map(row)}
      </ScrollView>
    </TVFocusGuideView>
    {/* Right from any category enters the page beside it, at what was focused there last, whatever the rows' heights. */}
    <ContentGuide ref={pane} autoFocus style={styles.content}>
      <CategoryContent key={category.id} category={category} sort={sort} onSort={setSort} />
    </ContentGuide>
    <OfflineMark />
  </View></TabRoot>;
}

function CategoryRow({ category, selected, preferred, onFocus, onPress }: {
  category: Category; selected: boolean; preferred: boolean; onFocus: (id: CategoryId) => void; onPress: () => void;
}) {
  const genre = genreOf(category.id) !== null;
  return <Focusable accessibilityRole="button" accessibilityLabel={category.title} accessibilityState={{ selected }}
    hasTVPreferredFocus={preferred} scale={1.04} onFocus={() => onFocus(category.id)} onPress={onPress}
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

function libraryCollection(item: LibraryItem, sort: SortName): Collection {
  const pinned = { pinned: item.pinned };
  switch (item.kind) {
    case 'liked': return { ...likedCollection(link), ...pinned };
    case 'playlist': return { ...playlistCollection(item.playlist, link), ...pinned };
    case 'album': return { ...albumCollection(item.album, link, albumSubtitle(item.album, sort)), ...pinned };
    case 'artist': return { ...artistCollection(item.artist, link), ...pinned };
    case 'mix': return { ...mixCollection(item.mix, link), ...pinned };
  }
}

/** The phone's Library: everything saved, the pins first. It always has Liked Songs. */
function AllContent({ category, sort, onSort }: ContentProps) {
  const list = useLibraryItems(sortOptions[sort]);
  const items = useMemo(() => list.items.map(item => libraryCollection(item, sort)), [list.items, sort]);
  const next = (api: Api, cursor: string) => api.catalog.items({ sort: sortOptions[sort], cursor, limit: 60 })
    .then(page => ({ ...page, items: page.items.map(item => libraryCollection(item, sort)) }));
  return <Grid category={category} detail={countLabel(list.items.length, !list.hasNextPage, 'item')} sort={sort} onSort={onSort} list={list} items={items}
    buttons={<GridPlayback title="Library" items={items} cursor={list.data?.pages.at(-1)?.nextCursor} next={next} />} />;
}

/**
 * Liked Songs and history, then the playlists the viewer can see, as the phone lists them: the
 * pins first, the folders as buttons over them, and a folder's playlists once it is opened.
 */
function PlaylistsContent({ category, sort, onSort }: ContentProps) {
  const list = useAllPlaylists();
  const folders = usePlaylistFolders(true);
  const history = useHistory();
  // The Library's own list says which playlists are pinned; All has it already.
  const library = useLibraryItems(sortOptions[defaultCategorySort('all')]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const folder = folders.data?.find(item => item.id === folderId);
  const pins = useMemo(() => new Set(library.items.flatMap(item => !item.pinned ? []
    : item.kind === 'liked' ? [likedCollection(link).key] : item.kind === 'playlist' ? [item.playlist.id] : [])), [library.items]);
  const items = useMemo(() => {
    const shown = playlistsShown(list.items, { folder, folders: folders.data, searching: false }).map(playlist => playlistCollection(playlist, link));
    return pinnedFirst(folder ? shown : [likedCollection(link), recentCollection(link), ...shown], pins);
  }, [folder, folders.data, list.items, pins]);
  const shownFolders = folder ? [] : folders.data ?? [];
  return <Grid category={category} title={folder?.name} detail={playlistsSubtitle(folder ? items.length : list.items.length, !folder, !list.hasNextPage)}
    sort={sort} onSort={onSort} list={list} items={items}
    buttons={<>
      {folder && <Button label="All Folders" icon="chevron.left" onPress={() => setFolderId(null)} />}
      {list.data && <GridPlayback title={folder?.name ?? category.title} items={items} history={history} />}
    </>}
    extra={shownFolders.length > 0 && <View style={styles.folders}>
      {shownFolders.map(item => <Button key={item.id} label={item.name} icon="folder" accessibilityLabel={`Open folder ${item.name}`} onPress={() => setFolderId(item.id)} />)}
    </View>}
    empty={folder && <Empty icon="folder" title="This Folder Is Empty" description="Move playlists into this folder on the web." />} />;
}

/** Mixes in the viewer's library, pins first: the ones they made, and the ones they hearted to keep. */
function MixesContent({ category, sort, onSort }: ContentProps) {
  const list = useAllLikedMixes();
  const library = useLibraryItems(sortOptions[defaultCategorySort('all')]);
  const pins = useMemo(() => new Set(library.items.flatMap(item => item.pinned && item.kind === 'mix' ? [item.mix.id] : [])), [library.items]);
  const items = useMemo(() => pinnedFirst(list.items.map(mix => ({ ...mixCollection(mix, link), pinned: pins.has(mix.id) })), pins), [list.items, pins]);
  return <Grid category={category} detail={countLabel(items.length, !list.hasNextPage, 'mix', 'mixes')}
    sort={sort} onSort={onSort} list={list} items={items}
    empty={<Empty icon="waveform" title="No Mixes Yet" description="Make a mix on your phone or the web, or heart one from Home or Similar songs to keep it here." />} />;
}

function ArtistsContent({ category, sort, onSort }: ContentProps) {
  // Artists are listed by name, as on web.
  const list = useLibraryList('artists', 'title');
  const items = useMemo(() => list.items.map(artist => artistCollection(artist, link)), [list.items]);
  return <Grid category={category} detail={countLabel(items.length, !list.hasNextPage, 'artist')} sort={sort} onSort={onSort} list={list} items={items}
    empty={<Empty icon="music.mic" title="No Artists Yet" description="Artists you save, and the artists of albums you save, show up here." />} />;
}

function AlbumsContent({ category, sort, onSort }: ContentProps) {
  const list = useLibraryList('albums', listSort(sort));
  const next = (api: Api, cursor: string) => api.catalog.albums({ sort: listSort(sort), cursor, limit: 60 })
    .then(page => ({ ...page, items: page.items.map(album => albumCollection(album, link)) }));
  const items = useMemo(() => list.items.map(album => albumCollection(album, link, albumSubtitle(album, sort))), [list.items, sort]);
  return <Grid category={category} detail={countLabel(items.length, !list.hasNextPage, 'album')} sort={sort} onSort={onSort} list={list} items={items}
    buttons={<GridPlayback title={category.title} items={items} cursor={list.data?.pages.at(-1)?.nextCursor} next={next} />}
    empty={<Empty icon="square.stack" title="No Albums Yet" description="Albums you save show up here, with the albums you upload." />} />;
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
    empty={<Empty icon="square.stack" title="No Albums Yet" description={`Albums tagged ${category.title} show up here.`} />} />;
}

/** A category's tiles, under its title, how many there are, and its sorts. */
function Grid({ category, title, detail, sort, onSort, list, items, buttons, extra, empty }: {
  category: Category; title?: string; detail: string | null; sort: SortName; onSort: (name: SortName) => void; list: Paged; items: readonly Collection[];
  /** Beside the sorts, such as All folders inside a playlist folder. */
  buttons?: ReactNode;
  /** Over the tiles, such as the playlist folders. */
  extra?: ReactNode;
  empty?: ReactElement | false;
}) {
  return <CollectionGrid items={items} columns={columns} size={tile} onEndReached={list.loadMore} contentStyle={styles.listContent}
    header={<>
      <Header category={category} title={title} detail={list.data ? detail ?? undefined : undefined} sort={sort} onSort={onSort} buttons={buttons} />
      {extra}
      <ListState list={list} what={libraryWhat(category)} empty={list.data && !items.length && !list.hasNextPage && empty ? empty : undefined} />
    </>}
    footer={<MoreSpinner loading={list.isFetchingNextPage} />} />;
}

function PlayButtons({ busy, play }: { busy: 'play' | 'shuffle' | null; play: (shuffle: boolean) => void }) {
  return <>
    <SystemButton label={busy === 'play' ? 'Loading…' : 'Play'} icon="play.fill" width={222} onPress={() => play(false)} />
    <SystemButton label={busy === 'shuffle' ? 'Loading…' : 'Shuffle'} icon="shuffle" width={236} onPress={() => play(true)} />
  </>;
}

/** Keep the grid's sort and folder scope. Resolve its collections only on Play, in small batches
 * so an unsynced library doesn't request every album at once. A song shared by lists plays once. */
function GridPlayback({ title, items, cursor, next, history }: {
  title: string;
  items: readonly Collection[];
  cursor?: string | null;
  next?: (api: Api, cursor: string) => Promise<{ items: Collection[]; nextCursor: string | null }>;
  history?: ReturnType<typeof useHistory>;
}) {
  const starts = useCollectionStart();
  const tracks = useTrackStore();
  const actions = usePlaybackActions();
  const { canPlay } = useAvailability();
  const dim = useCollectionDim();
  const liked = useLikedTracks(items.some(item => item.kind === 'liked'));
  const playable = (item: Collection) => {
    if (item.kind === 'liked') return (liked.all ?? liked.items).some(canPlay) || liked.hasNextPage;
    if (item.kind === 'recent') return history && (history.items.some(entry => canPlay(entry.track)) || history.hasNextPage);
    return !item.empty && !dim(item).dim;
  };
  if (!items.some(playable)) return null;

  const play = (shuffle: boolean) => starts.run(shuffle ? 'shuffle' : 'play', async (api, live) => {
    const index = starts.store?.serves() ? starts.store.index : undefined;
    const load = async (item: Collection): Promise<readonly TrackSummary[]> => {
      switch (item.kind) {
        case 'album': {
          const album = index?.album(item.key) ?? await api.catalog.album(item.key);
          return album.discs.flatMap(disc => disc.tracks);
        }
        case 'playlist': {
          const playlist = index?.playlist(item.key) ?? await api.userdata.playlist(item.key);
          return playlist.items.map(entry => entry.track);
        }
        case 'mix': return (index?.mix(item.key) ?? await api.radio.mix(item.key)).tracks;
        case 'artist': return (await api.catalog.artist(item.key)).topTracks;
        case 'liked': {
          if (liked.all) return liked.all;
          const first = liked.data?.pages.length ? liked.data : null;
          const likes = first ? { items: liked.items, nextCursor: first.pages.at(-1)?.nextCursor } : await api.userdata.likes('track', { limit: 200 });
          return loadRest(likes.items, likes.nextCursor, (cursor, limit) => {
            if (!live()) throw new Error('Selection changed');
            return api.userdata.likes('track', { cursor, limit });
          });
        }
        case 'recent': {
          if (!history) return [];
          const plays = await loadRest(history.items, history.data?.pages.at(-1)?.nextCursor, (cursor, limit) => {
            if (!live()) throw new Error('Selection changed');
            return api.userdata.history({ cursor, limit });
          });
          return plays.map(entry => entry.track);
        }
      }
    };
    const songs = new Map<string, TrackSummary>();
    let page = items;
    let after = cursor;
    while (live()) {
      for (let i = 0; i < page.length && live(); i += 4) {
        const batch = await Promise.all(page.slice(i, i + 4).filter(item => item.kind === 'liked' || playable(item)).map(load));
        for (const group of batch) for (const song of group) {
          if (canPlay(song) && !songs.has(song.id)) songs.set(song.id, song);
          if (songs.size === maxPlayed) return [...songs.values()];
        }
      }
      if (!after || !next || !live()) break;
      const more = await next(api, after);
      page = more.items;
      after = more.nextCursor;
    }
    return [...songs.values()];
  }, songs => {
    if (!songs.length) return playbackStatus.report({ message: 'No songs are available to play' });
    tracks.prime(songs);
    actions.playTracks(songs, { shuffle, context: { type: 'other', id: null, title } });
  }, `Couldn’t play “${title}”`);
  return <PlayButtons busy={starts.pending('play') ? 'play' : starts.pending('shuffle') ? 'shuffle' : null} play={play} />;
}

const tracksPage = (sort: LibrarySort) => (api: Api, cursor: string, limit: number) => api.catalog.tracks({ sort, cursor, limit });
const songContext = { type: 'other', id: null, title: 'Songs' } as const;

/** The library's songs as a list, with Play and Shuffle for all of them. */
function SongsContent({ category, sort, onSort }: ContentProps) {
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
  const render = useCallback(({ item: track, index }: { item: TrackSummary; index: number }) => <SongRow track={track} columns="wide"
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
    ListHeaderComponent={<View>
      <Header category={category} detail={list.data ? songCountSentence(list.items.length, list.hasNextPage) : undefined} sort={sort} onSort={onSort}
        buttons={playable && <PlayButtons busy={playAll.busy} play={play} />} />
      {list.items.length > 0 && <SongTableHeader />}
      {playAll.failed && <Text style={styles.note}>{playAllFailure}</Text>}
      <ListState list={list} what={libraryWhat(category)} empty={list.data && !list.items.length
        ? <Empty icon="music.note" title="No Songs Yet" description="Songs you save, and the songs of albums you save, show up here." /> : undefined} />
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
  const sorts = categorySorts(category.id);
  return <View style={styles.header}>
    <View style={styles.headerWords}>
      <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>{title ?? category.title}</Text>
      {detail && <Text style={styles.detail} numberOfLines={1}>{detail}</Text>}
    </View>
    <TVFocusGuideView autoFocus style={styles.headerButtons}>
      {buttons}
      {sorts.length > 1 && <SystemButton icon="arrow.up.arrow.down" label={`Sort: ${sortLabel(sort)}`} menu={{
        actions: sorts.map(name => ({ id: name, title: sortLabel(name), checked: name === sort })),
        onAction: id => onSort(id as SortName),
      }} />}
    </TVFocusGuideView>
  </View>;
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
  categories: { position: 'absolute', left: listLeft, top: 0, bottom: 0, width: listWidth },
  categoryList: { paddingTop: top, paddingBottom: 80, gap: 4 },
  category: { flexDirection: 'row', alignItems: 'center', gap: 20, height: 72, borderRadius: 36, paddingHorizontal: 22 },
  categorySelected: { backgroundColor: colors.platterStrong },
  categoryFocused: { backgroundColor: colors.focused },
  categoryIcon: { width: 34, alignItems: 'center' },
  categoryLabel: { ...type.body, fontWeight: '500', flexShrink: 1 },
  divider: { height: 1, backgroundColor: colors.hairline, marginVertical: 22, marginHorizontal: 6 },
  groupTitle: { ...type.caption, color: colors.tertiary, marginTop: 22, marginBottom: 6, marginHorizontal: 22 },
  content: { position: 'absolute', left: contentLeft, right: 0, top: 0, bottom: 0 },
  listContent: { paddingTop: top, paddingBottom: 120, paddingRight: tv.gutter },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 76, marginBottom: 40 },
  headerWords: { flex: 1, paddingRight: 24 },
  title: { ...type.headline, fontWeight: '700' },
  detail: { ...type.caption, fontSize: 25, fontWeight: '400', marginTop: 2 },
  headerButtons: { flexDirection: 'row', alignItems: 'center', gap: 24 },
  loading: { marginTop: 80, alignSelf: 'flex-start' },
  note: { ...type.body, color: colors.secondary },
  empty: { alignItems: 'center', gap: 18, paddingVertical: 100, paddingHorizontal: 40 },
  emptyText: { ...type.body, color: colors.secondary, textAlign: 'center', maxWidth: 1000 },
  folders: { flexDirection: 'row', flexWrap: 'wrap', gap: 24, marginTop: -10, marginBottom: 40 },
});
