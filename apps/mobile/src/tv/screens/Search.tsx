import { artTone, searchContext, type SearchFilter, type SearchItem } from '@squirmy/client-core';
import type { AlbumSummary, ArtistSummary, PlaylistSummary, TrackSummary } from '@squirmy/contracts';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useCallback, useMemo, useRef, useState, type ComponentRef, type ReactElement, type RefObject } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { nativeTVSearch } from '../../../modules/tv-search';
import { useLibraryActions, useLiked, useLikeFailure } from '../../data/library';
import { useGenreCovers, useGenres } from '../../data/queries';
import { useRealtime } from '../../data/realtime';
import { useCanPlay } from '../../downloads/DownloadsProvider';
import { pageHref, type Page } from '../../library/links';
import { catalogNoteText, moreFailedText, searchEnd, searchFilterLabels, searchNotice, searchNoticeText } from '../../library/search';
import { albumCollection, albumTypeLabels, artistCollection, playlistCollection, useCollectionDim } from '../../library/shared';
import { libraryEntry } from '../../library/albumActions';
import { useRecentSearches, useSearchList } from '../../library/useSearchList';
import { usePlaybackActions } from '../../playback';
import { Icon } from '../../ui';
import { Artwork } from '../Artwork';
import { Button } from '../Button';
import { Focusable } from '../Focusable';
import { genreTitle } from '../format';
import { GlassPill } from '../GlassSurface';
import type { MenuAction } from '../Menu';
import { useCollectionMenu } from '../menus';
import { OfflineMark } from '../OfflineMark';
import { Backdrop } from '../Page';
import { SidebarPill, TabRoot } from '../Sidebar';
import { useNavigate } from '../routes';
import { colors, tv, type } from '../theme';
import { ResultCard, SongCard } from './ResultCard';
import { genreColumns, resultColumns, searchHeadingTitle, searchRows, type SearchRow } from './searchRows';
import { useTabScroll } from './useTabScroll';

/** The system's search field and its one-row keyboard; null in a build without the native view. */
const NativeSearch = nativeTVSearch();
/**
 * The native field with its one-row keyboard; false shows a row that opens the system's
 * full-screen keyboard instead, should the native one misbehave.
 */
const useNativeField = true;
/** The native field's height, keyboard included, and where the filters under it begin. */
const fieldHeight = 350;
const fieldTop = tv.top;
const fieldGap = 20;
const fieldBottom = fieldTop + fieldHeight + fieldGap;
const stickyQuery = [1]; // The native keyboard occupies the list header at index zero.
type Row = SearchRow | { kind: 'controls'; key: string; content: ReactElement };
const filters: readonly SearchFilter[] = ['all', 'artist', 'album', 'track', 'playlist', 'lyrics', 'credits'];

const contentWidth = 1920 - tv.gutter * 2;
const cardWidth = Math.floor((contentWidth - tv.tileGap * (resultColumns - 1)) / resultColumns);
const genreWidth = Math.floor((contentWidth - tv.tileGap * (genreColumns - 1)) / genreColumns);
/** Results viewed lately, three rows of them. */
const recentItems = 9;
/** Genres to browse, two rows of them. */
const genreCount = genreColumns * 2;
const placeholder = 'Songs, albums, artists, lyrics';
/** Colors for genre tiles whose albums have no artwork color. */
const genreColors = ['#61378B', '#20567E', '#902F52', '#185E4C', '#845020', '#393E8B', '#903D31', '#185C68'];

/**
 * Search: the system's search field at the top with its one-row keyboard, and under it what
 * focus reaches by moving down: the results for what is typed, every kind mixed as the server
 * ranks them, with filters that narrow them to one kind and page further. A song plays on its
 * own (one that cannot play opens its album); anything else opens. Before anything is typed,
 * the results viewed lately and genres to browse.
 */
export function SearchScreen() {
  const [query, setQuery] = useState('');
  const [fieldKey, setFieldKey] = useState(0);
  const [filter, setFilter] = useState<SearchFilter>('all');
  const list = useSearchList(query, filter);
  const recents = useRecentSearches();
  const genres = useGenres();
  const { offline } = useRealtime();
  const term = query.trim();
  // The server answers nothing under two characters; until then the page shows what it had.
  const active = [...term].length >= 2;
  const genreNames = useMemo(() => (genres.data ?? []).slice(0, genreCount).map(genre => genre.name), [genres.data]);
  const covers = useGenreCovers(genreNames);
  const rows = useMemo(() => searchRows({
    active: active && !offline,
    title: filter === 'all' ? 'Top results' : searchFilterLabels[filter],
    items: list.items ?? [],
    recents: recents.list.slice(0, recentItems),
    genres: genreNames,
  }), [active, filter, genreNames, list.items, offline, recents.list]);
  const notice = active ? searchNotice(list, offline) : null;
  const end = active ? searchEnd(list) : null;
  const stale = active && list.stale;
  const listRef = useRef<FlatList<Row>>(null);
  const { height } = useWindowDimensions();
  const onScroll = useTabScroll(listRef);
  // What a song chosen from the results was found by, read when it is chosen: passed to every
  // card, each keystroke would draw them all again.
  const searchTerm = useRef('');
  searchTerm.current = active ? term : '';
  const revealField = useCallback(() => {
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);
  const revealResults = useCallback(() => {
    if (NativeSearch && useNativeField) listRef.current?.scrollToOffset({ offset: fieldBottom, animated: true });
  }, []);
  const clear = () => {
    revealField();
    setQuery('');
    setFilter('all');
    // Native keeps the insertion point and restores its text on pop. Only Clear replaces the field.
    setFieldKey(key => key + 1);
  };

  const renderRow = useCallback(({ item: row }: { item: Row }) => {
    switch (row.kind) {
      case 'controls': return row.content;
      case 'heading': return <View style={styles.heading}>
        <Text accessibilityRole="header" style={styles.headingText}>{searchHeadingTitle(row.title)}</Text>
        {row.clear && <Button label="Clear All" onPress={recents.clear} accessibilityLabel="Clear all recently viewed" />}
      </View>;
      case 'results': return <View style={[styles.row, stale && styles.stale]}>
        {row.items.map(item => <Result key={`${item.type}:${resultId(item)}`} item={item} term={searchTerm} stale={stale} onViewed={recents.add} />)}
      </View>;
      case 'genres': return <View style={styles.row}>
        {row.names.map((name, index) => <GenreTile key={name} name={name} artwork={covers[row.start + index]} fallback={genreColors[(row.start + index) % genreColors.length]!} />)}
      </View>;
    }
  }, [covers, recents.add, recents.clear, stale]);

  const header = <View onFocusCapture={revealField}>
    {/* The sidebar's pill rides at the top of the list, so it scrolls away with the keyboard. */}
    <SidebarPill />
    {NativeSearch && useNativeField
      ? <NativeSearch key={fieldKey} style={styles.field} placeholder={placeholder} onChangeText={event => setQuery(event.nativeEvent.text)} />
      : <FallbackField value={query} onChange={setQuery} />}
  </View>;
  // Only the breadcrumb sticks. The field stays mounted above it and the chips scroll with the results.
  const data: Row[] = [];
  if (term) data.push({ kind: 'controls', key: 'query', content: <View style={styles.queryBar}>
    <GlassPill style={styles.queryPill}>
      <Text style={styles.queryText} numberOfLines={1}>{`Results for “${term}”`}</Text>
      <Focusable accessibilityRole="button" accessibilityLabel="Clear search" onPress={clear} scale={1.05}
        liftStyle={({ focused }) => [styles.clear, focused && styles.chipFocused]}>
        {({ focused }) => <Text style={[styles.clearText, focused && styles.clearFocused]}>Clear</Text>}
      </Focusable>
    </GlassPill>
  </View> });
  data.push({ kind: 'controls', key: 'filters', content: <View>
    {active && !offline && <View style={styles.filters}>
      {filters.map(option => <FilterChip key={option} label={searchFilterLabels[option]} selected={filter === option} onSelect={() => setFilter(option)}
        onFocus={revealResults} />)}
    </View>}
    {notice && <Notice notice={notice} term={term} filter={filter} retrying={Boolean(list.retrying)} onRetry={() => void list.refetch()} />}
    {!active && !rows.length && (genres.isPending ? <ActivityIndicator style={styles.spinner} color={colors.secondary} />
      : <Message icon="magnifyingglass" title="Search Your Music" description="Find songs, albums, artists and playlists by name." />)}
  </View> }, ...rows);
  const footer = end === 'moreFailed'
    ? <View style={styles.more}><Text style={styles.noteText}>{moreFailedText}</Text><Button label="Try Again" onPress={list.retryMore!} /></View>
    : end === 'loading' ? <ActivityIndicator style={styles.spinner} color={colors.secondary} /> : <View style={styles.end} />;

  return <TabRoot pill={false}><View style={styles.page}>
    <Backdrop />
    <FlatList
      ref={listRef}
      onScroll={onScroll}
      scrollEventThrottle={100}
      data={data}
      stickyHeaderIndices={term ? stickyQuery : undefined}
      renderItem={renderRow}
      keyExtractor={row => row.key}
      extraData={stale}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      onEndReached={active ? list.loadMore : undefined}
      onEndReachedThreshold={2}
      initialNumToRender={6}
      maxToRenderPerBatch={4}
      windowSize={7}
      removeClippedSubviews={false}
      showsVerticalScrollIndicator={false}
      // A vertical list on the TV sits in a focus guide of no size of its own: it is given the screen's height.
      style={[styles.list, { height }]}
      contentContainerStyle={[styles.content, term && NativeSearch && useNativeField ? { minHeight: height + fieldBottom } : null]}
    />
    <OfflineMark />
  </View></TabRoot>;
}

const resultId = (item: SearchItem) => (item.type === 'track' ? item.track.id : item.type === 'album' ? item.album.id : item.type === 'artist' ? item.artist.id : item.playlist.id);

type ResultProps = { item: SearchItem; term: RefObject<string>; stale: boolean; onViewed: (item: SearchItem) => void };

/** A result as a card. An earlier search's results, faded while this one's load, do nothing when chosen. */
const Result = memo(function Result({ item, term, stale, onViewed }: ResultProps) {
  switch (item.type) {
    case 'track': return <TrackResult track={item.track} matchDetail={item.matchDetail} term={term} stale={stale} onViewed={onViewed} />;
    case 'album': return <AlbumResult album={item.album} stale={stale} onViewed={onViewed} />;
    case 'artist': return <ArtistResult artist={item.artist} stale={stale} onViewed={onViewed} />;
    case 'playlist': return <PlaylistResult playlist={item.playlist} stale={stale} onViewed={onViewed} />;
  }
});

function useLink() {
  const { tab } = useNavigate();
  return useCallback((page: Page, id: string) => pageHref(tab, page, id), [tab]);
}

/** A song found by its lyrics or credits says what matched ("Producer · Name", or the lyric) under its artist, as on the phone. */
function TrackResult({ track, matchDetail, term, stale, onViewed }: {
  track: TrackSummary; matchDetail?: string; term: ResultProps['term']; stale: boolean; onViewed: ResultProps['onViewed'];
}) {
  const playable = useCanPlay(track);
  const actions = usePlaybackActions();
  const { open } = useNavigate();
  return <SongCard track={track} stale={stale} detail={matchDetail} width={cardWidth} onPress={() => {
    if (stale) return;
    onViewed({ type: 'track', track });
    // The song playing (or paused) restarts from the beginning, as its row does.
    if (playable && actions.restartIfCurrent(track.id)) return;
    // As on the web, a song that can't play opens its album, where there may be more to say or want.
    if (!playable) {
      if (track.album) open('album', track.album.id);
      return;
    }
    // The song on its own: when it ends, autoplay goes on with music like it, not the rest of what was found.
    actions.playTracks([track], { start: 0, context: searchContext(term.current) });
  }} />;
}

/**
 * The heart's menu entry, worded by client-core's rule as on the phone's Search rows; null when
 * an older server did not say whether it is saved, or offline. A refused change was set back,
 * and the entry that makes it again says so.
 */
function useSaveEntry(type: 'album' | 'artist', id: string, name: string, known: boolean | undefined) {
  const liked = useLiked(type, id, known);
  const failed = useLikeFailure(type, id) !== undefined;
  const { setLiked } = useLibraryActions();
  const { offline } = useRealtime();
  if (known === undefined || offline) return null;
  const entry = libraryEntry({ liked, failed }, saved => setLiked(type, id, saved, name));
  const action: MenuAction = { id: 'save', title: entry.title, image: entry.icon };
  return { action, run: entry.onPress };
}

function AlbumResult({ album, stale, onViewed }: { album: AlbumSummary; stale: boolean; onViewed: ResultProps['onViewed'] }) {
  const link = useLink();
  const dim = useCollectionDim();
  const menuFor = useCollectionMenu();
  const save = useSaveEntry('album', album.id, album.title, album.liked);
  const { open } = useNavigate();
  const item = dim(albumCollection(album, link));
  // A tile's menu leaves the heart to the album's page; here it goes after Add to playlist, as in the phone's Search.
  const base = menuFor(item);
  const at = base.actions.findIndex(action => action.id === 'playlist') + 1;
  const menu = save && at > 0 ? {
    actions: [...base.actions.slice(0, at), save.action, ...base.actions.slice(at)],
    onAction: (id: string) => (id === save.action.id ? save.run() : base.onAction(id)),
  } : base;
  return <ResultCard item={stale ? null : item} artwork={album.artwork} title={album.title} subtitle={`${albumTypeLabels[album.type]} · ${album.artistCredit}`} dim={item.dim}
    width={cardWidth} menu={stale ? undefined : menu} onPress={() => {
      if (stale) return;
      onViewed({ type: 'album', album });
      open('album', album.id);
    }} />;
}

/** An artist's menu, as the phone's Search row has it: the heart where the server said it. */
function useArtistMenu(artist: ArtistSummary): { actions: MenuAction[]; onAction: (id: string) => void } | undefined {
  const { offline } = useRealtime();
  const save = useSaveEntry('artist', artist.id, artist.name, artist.liked);
  if (offline || !save) return undefined;
  return {
    actions: [save.action],
    onAction: id => {
      if (id === save.action.id) save.run();
    },
  };
}

function ArtistResult({ artist, stale, onViewed }: { artist: ArtistSummary; stale: boolean; onViewed: ResultProps['onViewed'] }) {
  const link = useLink();
  const menu = useArtistMenu(artist);
  const { open } = useNavigate();
  const dim = useCollectionDim();
  const item = dim(artistCollection(artist, link));
  return <ResultCard item={stale ? null : item} artwork={artist.image} circle title={artist.name} subtitle={item.subtitle} dim={item.dim} width={cardWidth}
    menu={stale ? undefined : menu} onPress={() => {
      if (stale) return;
      onViewed({ type: 'artist', artist });
      open('artist', artist.id);
    }} />;
}

function PlaylistResult({ playlist, stale, onViewed }: { playlist: PlaylistSummary; stale: boolean; onViewed: ResultProps['onViewed'] }) {
  const link = useLink();
  const menuFor = useCollectionMenu();
  const { open } = useNavigate();
  const dim = useCollectionDim();
  const item = dim(playlistCollection(playlist, link));
  return <ResultCard item={stale ? null : item} artwork={playlist.artworks[0]} icon="music.note.list" color="#4F416B" title={playlist.name} subtitle={item.subtitle} dim={item.dim}
    width={cardWidth} menu={stale ? undefined : menuFor(item)} onPress={() => {
      if (stale) return;
      onViewed({ type: 'playlist', playlist });
      open('playlist', playlist.id);
    }} />;
}

/** A genre to browse: a large tile in its albums' color, with one of their covers in it. */
const GenreTile = memo(function GenreTile({ name, artwork, fallback }: { name: string; artwork: AlbumSummary | undefined; fallback: string }) {
  const { open } = useNavigate();
  const cover = artwork?.artwork;
  const base = cover?.color || cover?.thumbhash ? artTone(cover) : fallback;
  const title = genreTitle(name);
  return <Focusable accessibilityRole="button" accessibilityLabel={title} onPress={() => open('genre', name)}
    scale={1.06} style={styles.genreSlot} liftStyle={styles.genreLift}>
    {({ focused }) => <View style={[styles.genre, { backgroundColor: base }]}>
      <LinearGradient colors={['rgba(255,255,255,0.12)', 'rgba(0,0,0,0.22)']}
        start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
      {cover && <View style={styles.genreCover}><Artwork artwork={cover} size={120} radius={14} focusEffect={false} /></View>}
      <Text style={styles.genreName} numberOfLines={2}>{title}</Text>
      {focused && <View pointerEvents="none" style={styles.genreRim} />}
    </View>}
  </Focusable>;
});

/** One of the filters over the results: the chosen one is filled, the focused one white. */
function FilterChip({ label, selected, onSelect, onFocus }: { label: string; selected: boolean; onSelect: () => void; onFocus: () => void }) {
  return <Focusable onFocus={onFocus} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={label} onPress={onSelect} scale={1.08}
    liftStyle={({ focused }) => [styles.chip, selected && styles.chipSelected, focused && styles.chipFocused]}>
    {({ focused }) => <Text style={[styles.chipLabel, { color: focused ? colors.onFocused : selected ? colors.text : colors.secondary }]}>{label}</Text>}
  </Focusable>;
}

/**
 * Without the native field, a row that shows what is typed and opens the system's full-screen
 * keyboard when chosen. The input itself stays out of sight: the keyboard screen shows the text.
 */
function FallbackField({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  return <Focusable accessibilityRole="search" accessibilityLabel={value ? `Search, ${value}` : 'Search'} hasTVPreferredFocus
    onPress={() => input.current?.focus()} scale={1.02} style={styles.fallbackBox}
    liftStyle={({ focused }) => [styles.fallback, focused && styles.fallbackFocused]}>
    {({ focused }) => <>
      <Icon name="magnifyingglass" size={44} color={focused ? colors.onFocused : colors.secondary} />
      <Text numberOfLines={1} style={[styles.fallbackText, { color: focused ? colors.onFocused : value ? colors.text : colors.tertiary }]}>
        {value || placeholder}
      </Text>
      <TextInput ref={input} value={value} onChangeText={onChange} placeholder={placeholder} style={styles.hiddenInput}
        autoCorrect={false} autoCapitalize="none" returnKeyType="search" focusable={false} />
    </>}
  </Focusable>;
}

function Notice({ notice, term, filter, retrying, onRetry }: {
  notice: NonNullable<ReturnType<typeof searchNotice>>; term: string; filter: SearchFilter; retrying: boolean; onRetry: () => void;
}) {
  if (notice === 'searching') return <ActivityIndicator style={styles.spinner} color={colors.secondary} accessibilityLabel="Searching" />;
  if (notice === 'catalogNote') return <View style={styles.more}>
    <Text style={styles.noteText}>{catalogNoteText}</Text>
    {retrying ? <ActivityIndicator color={colors.secondary} /> : <Button label="Try Again" onPress={onRetry} />}
  </View>;
  // The phone's words; the TV keeps nothing to search offline.
  const text = searchNoticeText(notice, { term, filter, device: 'Apple TV' });
  if (!text) return null;
  return <Message icon={text.icon} title={text.title} description={text.description}
    onRetry={text.retry && !(notice === 'catalogEmpty' && retrying) ? onRetry : undefined} />;
}

function Message({ icon, title, description, onRetry }: { icon: string; title: string; description: string; onRetry?: () => void }) {
  return <View style={styles.message}>
    <Icon name={icon} size={72} color={colors.secondary} />
    <Text style={type.title3}>{title}</Text>
    <Text style={styles.messageText}>{description}</Text>
    {onRetry && <Button label="Try Again" icon="arrow.clockwise" onPress={onRetry} />}
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  list: { overflow: 'visible' },
  content: { paddingBottom: 120 },
  field: { height: fieldHeight, marginHorizontal: tv.gutter, marginTop: fieldTop, marginBottom: fieldGap, overflow: 'visible' },
  fallbackBox: { marginHorizontal: tv.gutter, marginTop: tv.top, marginBottom: 20 },
  fallback: { flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 32, height: 110, borderRadius: 24, backgroundColor: colors.platter },
  fallbackFocused: { backgroundColor: colors.focused },
  fallbackText: { flex: 1, ...type.title2, fontWeight: '600' },
  hiddenInput: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  queryBar: { alignItems: 'center', paddingTop: 28, paddingBottom: 16 },
  queryPill: { flexDirection: 'row', alignItems: 'center', maxWidth: 900, paddingLeft: 28, paddingRight: 7, height: 66, gap: 24 },
  queryText: { ...type.caption, color: colors.text, flexShrink: 1 },
  clear: { justifyContent: 'center', paddingHorizontal: 24, height: 52, borderRadius: 26, backgroundColor: colors.platterStrong },
  clearText: { ...type.caption, fontWeight: '600', color: colors.text },
  clearFocused: { color: colors.onFocused },
  filters: { flexDirection: 'row', justifyContent: 'center', gap: 20, marginTop: 10, marginBottom: 20 },
  chip: { height: 66, paddingHorizontal: 34, borderRadius: 33, justifyContent: 'center', backgroundColor: 'transparent' },
  chipSelected: { backgroundColor: colors.platterStrong },
  chipFocused: { backgroundColor: colors.focused },
  chipLabel: { ...type.callout, fontWeight: '600' },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 28, marginHorizontal: tv.gutter, marginTop: 36, marginBottom: 22 },
  headingText: { ...type.section },
  row: { flexDirection: 'row', gap: tv.tileGap, marginHorizontal: tv.gutter, marginBottom: tv.tileGap },
  stale: { opacity: 0.5 },
  genreSlot: { flex: 1, maxWidth: genreWidth },
  genreLift: { borderRadius: 22 },
  genre: { height: 172, borderRadius: 22, overflow: 'hidden', justifyContent: 'flex-end' },
  genreRim: { ...StyleSheet.absoluteFill, borderRadius: 22, borderWidth: 2, borderColor: colors.focusRing },
  genreCover: {
    position: 'absolute', right: 12, bottom: -6, transform: [{ rotate: '14deg' }], borderRadius: 14,
    backgroundColor: colors.placeholder, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 9 }, shadowOpacity: 0.55, shadowRadius: 16,
  },
  genreName: {
    ...type.tileTitle, width: '60%', marginLeft: 22, marginBottom: 20, fontWeight: '700',
    textShadowColor: 'rgba(0,0,0,0.42)', textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 4,
  },
  spinner: { marginVertical: 60 },
  more: { alignItems: 'center', gap: 16, marginVertical: 30 },
  noteText: { ...type.body, color: colors.secondary, textAlign: 'center' },
  end: { height: 1 },
  message: { alignItems: 'center', gap: 18, paddingVertical: 80, paddingHorizontal: tv.gutter },
  messageText: { ...type.body, color: colors.secondary, textAlign: 'center', maxWidth: 1000 },
});
