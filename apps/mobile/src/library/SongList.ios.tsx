import { useContext, useMemo } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { NativeList } from '../../modules/lists';
import { useListId } from '../native/nativeList';
import { SpreadSongs, useContentWidth } from './contentWidth';
import { songColumns } from './regularLayout';
import type { SongListProps } from './SongList';
import { shortListSeparatorEnd } from './songListItems';
import { useSongListView } from './useSongListView';

export type { SongListProps } from './SongList';

/** A row's height at the usual text sizes, and the least it gets; larger text makes it taller. */
const rowHeight = 56;
/** Between the columns of a spread list, as between a grid's tiles. */
const columnGap = 24;

/**
 * A short list of songs inside a page that scrolls (an artist's top songs, a Home row, Similar
 * songs' columns), as a native list (`modules/lists` in list mode) that doesn't scroll and is as
 * tall as its rows (`fitsContent`): the system's separators, swipe actions and context menus, and
 * nothing for React to draw per row. Rows sit at the list's edges, which the page insets.
 *
 * Under `SpreadSongs` in a wide window the songs go into columns side by side, filled top to
 * bottom (an artist's five top songs: three, then two), so a row's heart stays near its title.
 */
export function SongList(props: SongListProps) {
  const spread = useContext(SpreadSongs);
  const width = useContentWidth();
  const { fontScale } = useWindowDimensions();
  const columns = spread && !props.playlist ? songColumns(width, props.tracks.length, fontScale) : 1;
  if (columns <= 1) return <OneList {...props} />;
  const rows = Math.ceil(props.tracks.length / columns);
  return <View style={styles.columns}>
    {Array.from({ length: columns }, (_, column) => <View key={column} style={styles.column}>
      <OneList {...part(props, column * rows, rows)} />
    </View>)}
  </View>;
}

/** The songs from `start`, `count` of them, with indices passed back as the whole list's. */
function part(props: SongListProps, start: number, count: number): SongListProps {
  const end = start + count;
  const { onUnavailable, onContinue } = props;
  return {
    ...props,
    tracks: props.tracks.slice(start, end),
    addedByNames: props.addedByNames?.slice(start, end),
    onPlay: index => props.onPlay(start + index),
    onUnavailable: onUnavailable && (index => onUnavailable(start + index)),
    onTrackMenu: (track, index) => props.onTrackMenu(track, start + index),
    onContinue: onContinue && (index => onContinue(start + index)),
  };
}

function OneList(props: SongListProps) {
  const listId = useListId('song-list');
  const sections = useMemo(() => [{ id: 'songs', songs: props, separatorTrailing: shortListSeparatorEnd }], [props]);
  const view = useSongListView(sections, { listId, header: false, footer: false, inset: 0, bottomPadding: 0 });
  if (!NativeList) return null;
  // At least as tall as its rows at the usual text size until the list says how tall they are.
  return <View>
    <NativeList {...view.listProps} scrollEnabled={false} fitsContent style={{ minHeight: props.tracks.length * rowHeight }} />
    {view.menus}
  </View>;
}

const styles = StyleSheet.create({
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: columnGap },
  column: { flex: 1, minWidth: 0 },
});
