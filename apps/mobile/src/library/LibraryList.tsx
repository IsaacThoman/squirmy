import { useCallback, useImperativeHandle, useMemo, useRef, type ReactElement, type Ref } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedRef, useAnimatedScrollHandler, type SharedValue } from 'react-native-reanimated';
import type { Href } from 'expo-router';
import { tileDownloadId } from '../downloads/model';
import { gutter, shape } from '../material';
import { CollectionGridRow, CollectionRow } from './BrowseControls';
import { useCollectionActions } from './collectionActions';
import { libraryRows, reuseRows, type LibraryGroup, type LibraryRow } from './libraryRows';
import type { SongListProps } from './SongList';
import { useSongListItems } from './songListRows';
import { CollectionCover, songRowLead, type Collection } from './shared';
import { SectionHeader } from '../material';

/** What a screen can ask of its list. */
export type LibraryListHandle = { scrollToTop: (animated: boolean) => void };

export type LibraryListProps = {
  handle: Ref<LibraryListHandle>;
  mode: 'grid' | 'list';
  items: readonly Collection[];
  /** The songs listed after the collections: the Songs category, or the songs a search found. */
  songs: SongListProps;
  /** The Songs heading over the songs, where they follow collections (not in the Songs category). */
  showSongHeading: boolean;
  columns: number;
  /** A grid tile's width. */
  tileSize: number;
  /** Between the grid's tiles (`gridLayout`): iOS's grid fills its row with it; Android's keeps 12 dp. */
  gap?: number;
  /** Above the rows: the page's title, buttons, search field and sort, or what says why there are none. */
  header: ReactElement;
  /** Under them: loading more, Load more, how many matches were shown. */
  footer: ReactElement;
  onEndReached?: () => void;
  /** The top safe area, and where the content starts below it. */
  top: number;
  contentTop: number;
  bottomInset: number;
  /** iOS: the foot of the tab's title row where it is pinned beside the iPad's tabs, which the soft edge keeps clear (`ScrollEdge`'s `textRow`). */
  titleRow?: number;
  onOpen: (href: Href) => void;
  /** Android: where the list is scrolled, for the top app bar over it (`useTabScroll`). */
  scrollY?: SharedValue<number>;
  /** Collections in sections (Your Mixes, Made for You), in place of one run of `items`. */
  groups?: readonly LibraryGroup[];
};

export type { LibraryGroup } from './libraryRows';

/** Rows drawn per batch, and screens' worth kept around the visible part. */
const libraryBatch = 12;
const libraryWindow = 7;
const libraryRowKey = (row: LibraryRow) => row.key;

/**
 * The Library's list on Android: its collections as a grid of tiles or as rows, then its songs,
 * in a React Native list whose position the top app bar follows on the UI thread (`scrollY`).
 * On iOS the native list (`LibraryList.ios.tsx`) draws it.
 */
export function LibraryList({ handle, mode, items, groups, songs: songProps, showSongHeading, columns, tileSize: size, header, footer, onEndReached, contentTop, bottomInset, scrollY }: LibraryListProps) {
  const collectionActions = useCollectionActions();
  const songs = useSongListItems(songProps);
  const list = useAnimatedRef<Animated.FlatList<LibraryRow>>();
  const onScroll = useAnimatedScrollHandler(event => {
    if (scrollY) scrollY.value = event.contentOffset.y;
  });
  useImperativeHandle(handle, () => ({ scrollToTop: animated => list.current?.scrollToOffset({ offset: 0, animated }) }), [list]);
  const shownRows = useRef<readonly LibraryRow[]>([]);
  const rows = useMemo(() => {
    const next = reuseRows(shownRows.current, libraryRows({ mode, items, groups, songs: songs.data, columns, showSongHeading }));
    shownRows.current = next;
    return next;
  }, [columns, groups, items, mode, showSongHeading, songs.data]);
  const renderSong = songs.renderItem;
  const renderRow = useCallback(({ item: row }: { item: LibraryRow }) => {
    switch (row.kind) {
      case 'song': return <View style={styles.songs}>{renderSong({ item: row.song })}</View>;
      // The list is inset already; the title brings its own inset.
      case 'heading': return <SectionHeader title={row.title} style={styles.songsHeading} />;
      // Tiles keyed by column, as their rows are by place (`libraryRows`): a tile shows the next item rather than being drawn again.
      case 'tiles': return <CollectionGridRow items={row.items.map((item, column) => ({
        id: String(column), title: item.title, subtitle: item.subtitle, size, downloadId: tileDownloadId(item.kind, item.key),
        cover: <CollectionCover item={item} size={size} radius={item.round ? size / 2 : shape.medium} />, href: item.href, preview: item.preview, dim: item.dim, pinned: item.pinned, actions: collectionActions(item),
      }))} />;
      // Placed as a song row is: the row pads its own cover in, as a song row does.
      case 'row': return <View style={styles.songs}>
        <CollectionRow title={row.item.title} subtitle={row.item.subtitle} size={56} dim={row.item.dim} pinned={row.item.pinned}
          downloadId={tileDownloadId(row.item.kind, row.item.key)}
          cover={<CollectionCover item={row.item} size={56} radius={row.item.round ? 28 : shape.small} />} href={row.item.href} preview={row.item.preview} actions={collectionActions(row.item)} />
      </View>;
    }
  }, [collectionActions, renderSong, size]);

  return <>
    {/* `strictMode`: rows are drawn again only when `renderRow` or a row changes, not on every
        render of the screen (a FlatList otherwise hands each row a new renderer every time). */}
    <Animated.FlatList ref={list} data={rows} onScroll={onScroll} scrollEventThrottle={16} renderItem={renderRow} keyExtractor={libraryRowKey} strictMode
      initialNumToRender={libraryBatch} maxToRenderPerBatch={libraryBatch} windowSize={libraryWindow}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      onEndReached={onEndReached} onEndReachedThreshold={1.5}
      contentInsetAdjustmentBehavior="never" showsVerticalScrollIndicator={false}
      contentContainerStyle={[styles.body, { paddingTop: contentTop, paddingBottom: bottomInset }]}
      ListHeaderComponent={header} ListFooterComponent={footer} />
  </>;
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: gutter },
  // Among rows on the gutter, a song row starts where song lists do (`songListInset`) and pads its
  // cover back to the gutter, so covers, titles and separators line up; its menu ends on the gutter too, as theirs do.
  songs: { marginStart: -songRowLead },
  songsHeading: { marginHorizontal: -gutter, marginTop: 16 },
});
