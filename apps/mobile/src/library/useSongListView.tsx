import { useCallback, useMemo, useRef, useState } from 'react';
import type { ListItem, ListSection, NativeListProps } from '../../modules/lists';
import { useListData } from '../native/nativeList';
import { usePlayerCovers } from '../player/visibility';
import { unavailableOpacity, useColors } from '../theme';
import { useNativeSongRows } from './nativeSongRows';
import { movedOrder, playlistMoveIndex, songListSnapshot, songRowOfId } from './songListItems';
import type { SongPageSection } from './SongListPage';

/** What a native list of songs is given, but its slots (`ListSlot` children) and style. */
export type SongListViewProps = Pick<NativeListProps, 'listId' | 'layoutMode' | 'theme' | 'headerMode' | 'homeRequest' | 'editing' | 'covered'
  | 'onAction' | 'onMove' | 'onMenuRequest' | 'onVisibleRange' | 'onRest'>;

/**
 * A native list of songs (`modules/lists` in list mode): its sections' rows, sent as they come near
 * the view, and what the list's events do to them (`useNativeSongRows`), with optional header,
 * footer, browse sections (such as an album's rails) and `after` slot. `menus` must be rendered:
 * it answers the rows' menus as they open.
 */
export function useSongListView(sections: readonly SongPageSection[], {
  listId, header, footer, extraSections, extraItems, after, inset, insetTrailing, bottomPadding, onEndReached, onBrowseAction, onBrowseMenuRequest,
}: {
  listId: string; header: boolean; footer: boolean;
  extraSections?: readonly ListSection[]; extraItems?: Readonly<Record<string, ListItem>>; after?: boolean;
  inset: number; insetTrailing?: number; bottomPadding: number; onEndReached?: () => void;
  onBrowseAction?: NativeListProps['onAction']; onBrowseMenuRequest?: NativeListProps['onMenuRequest'];
}): { listProps: SongListViewProps; menus: React.ReactNode } {
  const colors = useColors();
  const songSections = useMemo(() => sections.map(({ id, songs }) => ({ id, songs })), [sections]);
  const rows = useNativeSongRows(songSections, { onEndReached });
  const covered = usePlayerCovers(rows.playingHere);
  // A playlist row dropped in a new place stays there while the playlist takes the move. The
  // order goes out again once the playlist's own changes (`itemIds`: moved, or back if the server
  // refuses), so the row doesn't jump back and then forward again.
  const [dropped, setDropped] = useState<{ section: string; itemIds: readonly string[]; order: readonly string[] } | null>(null);
  const droppedOrder = dropped && sections.find(section => section.id === dropped.section)?.songs.playlist?.itemIds === dropped.itemIds
    ? dropped.order : null;
  const orderOf = (id: string) => (droppedOrder && dropped?.section === id ? droppedOrder : rows.ids.get(id) ?? []);
  const shown = useRef(orderOf);
  shown.current = orderOf;
  // The sections' rows and how they are drawn, not the elements a page made this render.
  const shapes = sections.map(section => `${section.id}:${Boolean(section.heading)}:${section.separatorTrailing ?? 0}:${
    Boolean(section.songs.playlist && section.songs.tracks.length > 1)}`).join('|');
  const shape = useMemo(() => songListSnapshot({
    sections: sections.map(section => ({
      id: section.id, rows: shown.current(section.id), heading: Boolean(section.heading), separatorTrailing: section.separatorTrailing,
      reorder: Boolean(section.songs.playlist && section.songs.tracks.length > 1),
    })),
    header, footer, extra: extraSections, after, inset, insetTrailing, bottomPadding,
    // `shown` reads `rows.ids` and the dropped order.
  }), [rows.ids, droppedOrder, shapes, header, footer, extraSections, after, inset, insetTrailing, bottomPadding]);
  const items = useMemo(() => (extraItems ? { ...rows.items, ...extraItems } : rows.items), [extraItems, rows.items]);
  const { resync } = useListData(listId, shape, items);
  // A playlist being reordered shows its rows' handles.
  const editing = sections.some(section => section.songs.playlist?.editing);

  const { onAction: onSongAction, onMenuRequest: onSongMenuRequest, onVisibleRange: onSongVisibleRange, rowOf } = rows;
  const onAction = useCallback<NativeListProps['onAction']>(event => {
    if (!onSongAction(event.nativeEvent)) onBrowseAction?.(event);
  }, [onBrowseAction, onSongAction]);
  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(event => {
    if (!onSongMenuRequest(event.nativeEvent)) onBrowseMenuRequest?.(event);
  }, [onBrowseMenuRequest, onSongMenuRequest]);
  const onVisibleRange = useCallback<NativeListProps['onVisibleRange']>(({ nativeEvent }) => {
    onSongVisibleRange(nativeEvent.ranges);
  }, [onSongVisibleRange]);
  // A playlist row dragged by its handle: the list says which row it now follows, and the
  // playlist moves it there. A drop the playlist won't take goes back to the list's order at once.
  const onMove = useCallback<NativeListProps['onMove']>(({ nativeEvent: { item, after: afterRow } }) => {
    const moved = rowOf(item);
    const playlist = moved?.songs?.playlist;
    const neighbour = afterRow ? rowOf(afterRow)?.row.playlist?.itemId ?? null : null;
    const index = moved?.row.playlist && playlist && !(afterRow && !neighbour)
      ? playlistMoveIndex(playlist.itemIds, moved.row.playlist.itemId, neighbour) : null;
    const section = songRowOfId(item)?.section;
    const order = section === undefined ? null : movedOrder(shown.current(section), item, afterRow ?? null);
    if (index === null || !moved?.row.playlist || !playlist || section === undefined || !order) {
      resync();
      return;
    }
    setDropped({ section, itemIds: playlist.itemIds, order });
    playlist.onMove(moved.row.playlist.itemId, index);
  }, [resync, rowOf]);

  const theme = useMemo(() => JSON.stringify({
    text: colors.text, muted: colors.muted, quiet: colors.quiet, accent: colors.accent, liked: colors.liked, onAccent: colors.onAccent, danger: colors.danger,
    chip: colors.chip, surface: colors.surface, fadedTitle: colors.fadedTitle, fadedCredit: colors.fadedCredit, fadedOpacity: unavailableOpacity,
    stroke: colors.stroke, nowPlaying: colors.nowPlaying,
  }), [colors]);

  return {
    listProps: {
      listId, layoutMode: 'list', theme, headerMode: 'clip', homeRequest: 0, editing, covered, onAction, onMove, onMenuRequest, onVisibleRange, onRest: noop,
    },
    menus: rows.menus,
  };
}

const noop = () => undefined;
