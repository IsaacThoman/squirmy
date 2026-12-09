import type { TrackSummary } from '@squirmy/contracts';
import { Image } from 'expo-image';
import type { Href } from 'expo-router';
import { useCallback, useEffect, useRef, type ReactElement } from 'react';
import { PixelRatio, StyleSheet, View } from 'react-native';
import { useArtworkSources } from '../data/artwork';
import Animated, { useAnimatedRef, useAnimatedScrollHandler, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { nearListEnd, type SongRowItem } from './rows';
import { gutter, SectionHeader } from '../material';
import { CollectionRail, type Collection } from './shared';
import { SongList, type SongListProps } from './SongList';
import { rowCoverSize, rowHeight, useSongListItems } from './songListRows';
import { ReorderRows, useListContentHeight } from './ReorderRows';

/** A section of a page's songs: its rows, and what is drawn above them (a disc's heading). */
export type SongPageSection = {
  id: string;
  songs: SongListProps;
  heading?: ReactElement;
  /**
   * How far before a row's end its separator stops: `shortListSeparatorEnd` where the rows were a
   * short list's (an album's), which stopped there; a long list's reach the row's end.
   */
  separatorTrailing?: number;
};

/** A horizontal rail of collections drawn in a song list page (native cells on iOS, `CollectionRail` elsewhere). */
export type SongPageRail = {
  id: string;
  title: string;
  items: readonly Collection[];
  onSeeAll?: () => void;
};

export { shortListSeparatorEnd } from './songListItems';

export type SongListPageProps = {
  sections: readonly SongPageSection[];
  /** Above the songs: the page's cover, title and buttons. */
  header: ReactElement;
  /** Under the songs: what a record's back says, a spinner while the next page loads. */
  footer?: ReactElement | false;
  /** Cover rails under `footer` (an album's Other versions and More by): native cells on iOS, `CollectionRail` elsewhere. */
  rails?: readonly SongPageRail[];
  /** Under `rails`: content after the rails, such as an album's Similar songs. */
  after?: ReactElement | false;
  /** Opens a rail tile's page (used by the native list on iOS). */
  onOpen?: (href: Href) => void;
  /**
   * The page's top bar, over it; it shows as the page scrolls from the first offset to the second
   * (iOS). `title`, the bar's title, comes in over offsets of its own.
   */
  edge?: { element: ReactElement; reveal: readonly [number, number]; title?: { element: ReactElement; reveal: readonly [number, number] }; conceal?: readonly [number, number] };
  /** Space under the last of it, for the mini-player and the tab bar. */
  bottomInset: number;
  /** The rows' inset from each side of the screen, and from the trailing side where it differs. */
  inset: number;
  insetTrailing?: number;
  onEndReached?: () => void;
  /** Set to the page's scroll offset on the UI thread, where the page draws its status bar edge itself (`songListDrawsEdge` false). */
  scrollOffset: SharedValue<number>;
};

/** The page draws its status bar edge and overscroll fill itself, from `scrollOffset`. */
export const songListDrawsEdge = false;

/**
 * A page of songs, on platforms without the native list: one long list as a `FlatList` drawn as it
 * scrolls into view (`LongSongList`), or an album's discs, each under its heading, in one scroll view.
 */
export function SongListPage({ sections, header, footer, rails, after, bottomInset, inset, onEndReached, scrollOffset }: SongListPageProps) {
  const onScroll = useAnimatedScrollHandler(event => {
    scrollOffset.value = event.contentOffset.y;
    if (onEndReached && nearListEnd(event.contentOffset.y, event.layoutMeasurement.height, event.contentSize.height)) scheduleOnRN(onEndReached);
  });
  const hasRails = Boolean(rails?.length);
  const tail: ReactElement | false = footer || hasRails || after ? <>
    {footer || null}
    {rails?.map(rail => <View key={rail.id} style={styles.section}>
      <SectionHeader title={rail.title} actionLabel={rail.onSeeAll ? 'See all' : undefined} onAction={rail.onSeeAll} style={styles.heading} />
      <CollectionRail items={rail.items} />
    </View>)}
    {after || null}
  </> : false;
  const only = sections.length === 1 && !sections[0]!.heading ? sections[0] : undefined;
  if (only) {
    return <LongSongList songs={only.songs} header={header} footer={tail} onEndReached={onEndReached} scrollOffset={scrollOffset}
      bottomInset={bottomInset} inset={inset} />;
  }
  return <Animated.ScrollView contentInsetAdjustmentBehavior="never" onScroll={onScroll} scrollEventThrottle={16}
    contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false}>
    {header}
    {sections.map(section => <View key={section.id}>
      {section.heading}
      <View style={{ marginHorizontal: inset }}><SongList {...section.songs} /></View>
    </View>)}
    {tail || null}
  </Animated.ScrollView>;
}

const styles = StyleSheet.create({
  section: { marginTop: 28 },
  heading: { paddingHorizontal: gutter },
});

/** Rows drawn per batch as a long list scrolls, and how many screens of them are kept. */
const listBatch = 14;
const listWindow = 7;

/** A page that is mostly a long list of songs: the header scrolls above rows drawn as they come into view. */
function LongSongList({ songs, header, footer, onEndReached, scrollOffset, bottomInset, inset }: {
  songs: SongListProps; header: ReactElement; footer?: ReactElement | false; onEndReached?: () => void;
  scrollOffset: SharedValue<number>; bottomInset: number; inset: number;
}) {
  const items = useSongListItems(songs);
  const prefetch = useCoverPrefetch(songs.numbered ? noTracks : songs.tracks);
  // Which stretch of rows the screen has reached, from the scroll offset on the UI thread: JavaScript
  // hears of it once per `prefetchStep` rows, not per scroll event.
  const reached = useSharedValue(0);
  const prefetchFrom = useCallback((stretch: number) => prefetch.current(stretch * prefetchStep), [prefetch]);
  const renderRow = items.renderItem;
  const renderItem = useCallback((info: { item: SongRowItem }) => <View style={{ marginHorizontal: inset }}>{renderRow(info)}</View>, [inset, renderRow]);
  const list = useAnimatedRef<Animated.FlatList<SongRowItem>>();
  const { content, onContentSizeChange } = useListContentHeight();
  const editing = Boolean(songs.playlist?.editing);
  // Going in or out of reordering the page above the rows comes or goes, so the place in the list
  // would no longer match the bar: both start again from the top.
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (wasEditing.current === editing) return;
    wasEditing.current = editing;
    list.current?.scrollToOffset({ offset: 0, animated: false });
    scrollOffset.value = 0;
  }, [editing, list, scrollOffset]);
  const onScroll = useAnimatedScrollHandler(event => {
    scrollOffset.value = event.contentOffset.y;
    if (!editing && onEndReached && nearListEnd(event.contentOffset.y, event.layoutMeasurement.height, event.contentSize.height)) scheduleOnRN(onEndReached);
    const stretch = Math.floor((event.contentOffset.y + event.layoutMeasurement.height) / (rowHeight * prefetchStep));
    if (stretch > reached.value) {
      reached.value = stretch;
      scheduleOnRN(prefetchFrom, stretch);
    }
  });
  // A playlist being reordered draws every row at once, with a handle to drag and a button to
  // remove, as the footer of this same list: the header stays mounted (hidden meanwhile).
  const tail = editing
    ? <><ReorderRows songs={songs} list={list} scrollOffset={scrollOffset} content={content} bottomInset={bottomInset} />{footer || null}</>
    : footer || undefined;
  // The native stack finds its content scroll view through the page's first child.
  // While reordering, the list doesn't claim the touch as it scrolls under a held row (React Native's
  // responder would, and that cancels the row's drag).
  return <Animated.FlatList ref={list} disableScrollViewPanResponder={editing} onContentSizeChange={onContentSizeChange} data={editing ? noRows : items.data} renderItem={renderItem}
    keyExtractor={items.keyExtractor} ListHeaderComponent={header} ListFooterComponent={tail}
    initialNumToRender={listBatch} maxToRenderPerBatch={listBatch} windowSize={listWindow}
    contentInsetAdjustmentBehavior="never" onScroll={onScroll} scrollEventThrottle={16}
    contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false} />;
}

const noRows: SongRowItem[] = [];
const noTracks: readonly TrackSummary[] = [];

/** Rows below the screen whose covers are fetched ahead of a fling, and how many rows the screen moves before the next batch. */
const prefetchAhead = 40;
const prefetchStep = 20;

/**
 * Fetches the covers of the rows below the screen before they scroll into view, at the rows'
 * size and under the same cache key as `Cover`, so a first fling finds them on the device
 * rather than starting a download per row as each one mounts. Each cover once per list.
 * Returns a ref to call with the first row not yet on screen.
 */
function useCoverPrefetch(tracks: readonly TrackSummary[]) {
  const source = useArtworkSources();
  const done = useRef(new Set<string>());
  const run = useRef((_from: number) => {});
  run.current = (from: number) => {
    const pixels = Math.round(rowCoverSize * PixelRatio.get());
    for (let index = from; index < Math.min(tracks.length, from + prefetchAhead); index++) {
      const artwork = tracks[index]?.album?.artwork;
      if (!artwork || done.current.has(artwork.id)) continue;
      const cover = source(artwork, rowCoverSize);
      if (!cover) continue;
      done.current.add(artwork.id);
      Image.loadAsync({ uri: cover.uri, cacheKey: cover.key }, { maxWidth: pixels, maxHeight: pixels })
        .then(image => image.release(), () => done.current.delete(artwork.id));
    }
  };
  // The first screens' worth as the list opens.
  useEffect(() => {
    run.current(0);
  }, [tracks]);
  return run;
}
