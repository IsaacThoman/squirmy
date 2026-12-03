import type { Href } from 'expo-router';
import { useCallback, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedScrollHandler, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { nearListEnd, type SongRowItem } from './rows';
import { CollectionRail, SectionTitle, type Collection } from './shared';
import { SongList, type SongListProps } from './SongList';
import { useSongListItems } from './songListRows';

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
  /** The status bar's edge, over the page; it shows as the page scrolls from the first offset to the second (iOS). */
  edge?: { element: ReactElement; reveal: readonly [number, number] };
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
      <SectionTitle title={rail.title} onPress={rail.onSeeAll} />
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
  const renderRow = items.renderItem;
  const renderItem = useCallback((info: { item: SongRowItem }) => <View style={{ marginHorizontal: inset }}>{renderRow(info)}</View>, [inset, renderRow]);
  const onScroll = useAnimatedScrollHandler(event => {
    scrollOffset.value = event.contentOffset.y;
    if (onEndReached && nearListEnd(event.contentOffset.y, event.layoutMeasurement.height, event.contentSize.height)) scheduleOnRN(onEndReached);
  });
  // The native stack finds its content scroll view through the page's first child.
  return <Animated.FlatList data={items.data} renderItem={renderItem} keyExtractor={items.keyExtractor}
    ListHeaderComponent={header} ListFooterComponent={footer || undefined}
    initialNumToRender={listBatch} maxToRenderPerBatch={listBatch} windowSize={listWindow}
    contentInsetAdjustmentBehavior="never" onScroll={onScroll} scrollEventThrottle={16}
    contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false} />;
}
