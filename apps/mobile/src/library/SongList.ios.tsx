import { useMemo } from 'react';
import { View } from 'react-native';
import { NativeList } from '../../modules/lists';
import { useListId } from '../native/nativeList';
import type { SongListProps } from './SongList';
import { shortListSeparatorEnd } from './songListItems';
import { useSongListView } from './useSongListView';

export type { SongListProps } from './SongList';

/** A row's height at the usual text sizes, and the least it gets; larger text makes it taller. */
const rowHeight = 56;

/**
 * A short list of songs inside a page that scrolls (an artist's top songs, a Home row, Similar
 * songs' columns), as a native list (`modules/lists` in list mode) that doesn't scroll and is as
 * tall as its rows (`fitsContent`): the system's separators, swipe actions and context menus, and
 * nothing for React to draw per row. Rows sit at the list's edges, which the page insets.
 */
export function SongList(props: SongListProps) {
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
