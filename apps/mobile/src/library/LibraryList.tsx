import { useCallback, useImperativeHandle, useMemo, useRef, type ReactElement, type Ref } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedRef, useScrollOffset } from 'react-native-reanimated';
import type { Href } from 'expo-router';
import { scrollEdgeFade } from '../edgeFade';
import { ScrollEdge } from '../ScrollEdge';
import { radii } from '../theme';
import { CollectionGridRow, CollectionRow } from './BrowseControls';
import { useCollectionActions } from './collectionActions';
import { libraryRows, reuseRows, type LibraryRow } from './libraryRows';
import type { SongListProps } from './SongList';
import { useSongListItems } from './songListRows';
import { CollectionCover, gutter, SectionTitle, songRowLead, type Collection } from './shared';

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
  /** Above the rows: the page's title, buttons, search field and sort, or what says why there are none. */
  header: ReactElement;
  /** Under them: loading more, Load more, how many matches were shown. */
  footer: ReactElement;
  onEndReached?: () => void;
  /** The top safe area, and where the content starts below it. */
  top: number;
  contentTop: number;
  bottomInset: number;
  onOpen: (href: Href) => void;
};

/** Rows drawn per batch, and screens' worth kept around the visible part. */
const libraryBatch = 12;
const libraryWindow = 7;
const libraryRowKey = (row: LibraryRow) => row.key;

/**
 * The Library's list: its collections as a grid of tiles or as rows, then its songs. A React
 * Native list of Expo UI rows; on iOS the native list (`LibraryList.ios.tsx`) draws it.
 */
export function LibraryList({ handle, mode, items, songs: songProps, showSongHeading, columns, tileSize: size, header, footer, onEndReached, top, contentTop, bottomInset }: LibraryListProps) {
  const collectionActions = useCollectionActions();
  const songs = useSongListItems(songProps);
  const list = useAnimatedRef<Animated.FlatList<LibraryRow>>();
  const scrollOffset = useScrollOffset(list);
  useImperativeHandle(handle, () => ({ scrollToTop: animated => list.current?.scrollToOffset({ offset: 0, animated }) }), [list]);
  const shownRows = useRef<readonly LibraryRow[]>([]);
  const rows = useMemo(() => {
    const next = reuseRows(shownRows.current, libraryRows({ mode, items, songs: songs.data, columns, showSongHeading }));
    shownRows.current = next;
    return next;
  }, [columns, items, mode, showSongHeading, songs.data]);
  const renderSong = songs.renderItem;
  const renderRow = useCallback(({ item: row }: { item: LibraryRow }) => {
    switch (row.kind) {
      case 'song': return <View style={styles.songs}>{renderSong({ item: row.song })}</View>;
      // The list is inset already; the title brings its own inset.
      case 'heading': return <View style={styles.songsHeading}><SectionTitle title={row.title} /></View>;
      // Tiles keyed by column, as their rows are by place (`libraryRows`): a tile shows the next item rather than being drawn again.
      case 'tiles': return <CollectionGridRow items={row.items.map((item, column) => ({
        id: String(column), title: item.title, subtitle: item.subtitle, size,
        cover: <CollectionCover item={item} size={size} />, href: item.href, preview: item.preview, dim: item.dim, pinned: item.pinned, actions: collectionActions(item),
      }))} />;
      case 'row': return <CollectionRow title={row.item.title} subtitle={row.item.subtitle} size={50} dim={row.item.dim} pinned={row.item.pinned}
        cover={<CollectionCover item={row.item} size={50} radius={radii.rowCover} />} href={row.item.href} preview={row.item.preview} actions={collectionActions(row.item)} />;
    }
  }, [collectionActions, renderSong, size]);

  return <>
    {/* `strictMode`: rows are drawn again only when `renderRow` or a row changes, not on every
        render of the screen (a FlatList otherwise hands each row a new renderer every time). */}
    <Animated.FlatList ref={list} data={rows} renderItem={renderRow} keyExtractor={libraryRowKey} strictMode
      initialNumToRender={libraryBatch} maxToRenderPerBatch={libraryBatch} windowSize={libraryWindow}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      onEndReached={onEndReached} onEndReachedThreshold={1.5}
      contentInsetAdjustmentBehavior="never" showsVerticalScrollIndicator={false}
      contentContainerStyle={[styles.body, { paddingTop: contentTop, paddingBottom: bottomInset }]}
      ListHeaderComponent={header} ListFooterComponent={footer} />
    <ScrollEdge solid={top} fade={scrollEdgeFade} scrollOffset={scrollOffset} contentGap={contentTop - top} />
  </>;
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: gutter },
  // Among rows on the gutter, a song row starts where song lists do (`songListInset`) and pads its
  // cover back to the gutter, so covers, titles and separators line up; its menu ends on the gutter too, as theirs do.
  songs: { marginStart: -songRowLead },
  songsHeading: { marginHorizontal: -gutter, marginTop: 18 },
});
