import { StyleSheet, View } from 'react-native';
import { ListSlot, NativeList } from '../../modules/lists';
import type { SongListPageProps } from './SongListPage';
import { useSongListView } from './useSongListView';

export { shortListSeparatorEnd } from './songListItems';
export type { SongListPageProps, SongPageSection } from './SongListPage';

/** The page draws the status bar's edge and the overscroll's fill inside the list (`edge`, the header's own fill). */
export const songListDrawsEdge = true;

/**
 * A page of songs as one native list (`modules/lists` in list mode): the page's header, then each
 * section's songs (under its heading, a disc's, when it has one), then the footer. The header,
 * headings and footer are React Native, each drawn once in the list (`ListSlot`), and the rows
 * are the list's own cells, drawn from data: scrolling runs no JavaScript and no React. Its
 * separators, swipe actions, reorder handles (while a playlist is being reordered) and context
 * menus are the system's list's, as SwiftUI's `List` drew them.
 */
export function SongListPage({ sections, header, footer, edge, bottomInset, inset, insetTrailing, onEndReached }: SongListPageProps) {
  const view = useSongListView(sections, { name: 'songs', header: true, footer: Boolean(footer), inset, insetTrailing, bottomPadding: bottomInset, onEndReached });
  if (!NativeList || !Slot) return null;
  return <View style={styles.page}>
    <NativeList style={styles.page} {...view.listProps}>
      <Slot name="header" style={styles.slot}>{header}</Slot>
      {sections.map(section => section.heading
        && <Slot key={section.id} name={`heading:${section.id}`} style={styles.slot}>{section.heading}</Slot>)}
      {footer ? <Slot name="footer" style={styles.slot}>{footer}</Slot> : null}
      {edge ? <Slot name="edge" overlay reveal={edge.reveal} pointerEvents="none" style={styles.slot}>{edge.element}</Slot> : null}
    </NativeList>
    {view.menus}
  </View>;
}

const Slot = ListSlot;

const styles = StyleSheet.create({
  page: { flex: 1 },
  // Laid out by React Native at the list's width, from its top; the list puts it where its section starts.
  slot: { position: 'absolute', top: 0, left: 0, right: 0 },
});
