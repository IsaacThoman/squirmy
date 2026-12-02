import { useCallback, useMemo } from 'react';
import type { NativeListProps } from '../../modules/lists';
import { useListData, useListId } from '../native/nativeList';
import { usePlayerCovers } from '../player/visibility';
import { unavailableOpacity, useColors } from '../theme';
import { useNativeSongRows } from './nativeSongRows';
import { playlistMoveIndex, songListSnapshot } from './songListItems';
import type { SongPageSection } from './SongListPage';

/** What a native list of songs is given, but its slots (`ListSlot` children) and style. */
export type SongListViewProps = Pick<NativeListProps, 'listId' | 'layoutMode' | 'theme' | 'headerMode' | 'homeRequest' | 'editing' | 'covered'
  | 'onAction' | 'onMove' | 'onMenuRequest' | 'onVisibleRange' | 'onRest'>;

/**
 * A native list of songs (`modules/lists` in list mode): its sections' rows, sent as they come near
 * the view, and what the list's events do to them (`useNativeSongRows`), with a header and a footer
 * slot when the page has them. `menus` must be rendered: it answers the rows' menus as they open.
 */
export function useSongListView(sections: readonly SongPageSection[], { name, header, footer, inset, insetTrailing, bottomPadding, onEndReached }: {
  name: string; header: boolean; footer: boolean; inset: number; insetTrailing?: number; bottomPadding: number; onEndReached?: () => void;
}): { listProps: SongListViewProps; menus: React.ReactNode } {
  const colors = useColors();
  const listId = useListId(name);
  const songSections = useMemo(() => sections.map(({ id, songs }) => ({ id, songs })), [sections]);
  const rows = useNativeSongRows(songSections, { onEndReached });
  const covered = usePlayerCovers(rows.playingHere);
  // The sections' rows and how they are drawn, not the elements a page made this render.
  const shapes = sections.map(section => `${section.id}:${Boolean(section.heading)}:${section.separatorTrailing ?? 0}:${
    Boolean(section.songs.playlist && section.songs.tracks.length > 1)}`).join('|');
  const shape = useMemo(() => songListSnapshot({
    sections: sections.map(section => ({
      id: section.id, rows: rows.ids.get(section.id) ?? [], heading: Boolean(section.heading), separatorTrailing: section.separatorTrailing,
      reorder: Boolean(section.songs.playlist && section.songs.tracks.length > 1),
    })),
    header, footer, inset, insetTrailing, bottomPadding,
  }), [rows.ids, shapes, header, footer, inset, insetTrailing, bottomPadding]);
  const { resync } = useListData(listId, shape, rows.items);
  // A playlist being reordered shows its rows' handles.
  const editing = sections.some(section => section.songs.playlist?.editing);

  const onAction = useCallback<NativeListProps['onAction']>(({ nativeEvent }) => {
    rows.onAction(nativeEvent);
  }, [rows]);
  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(({ nativeEvent }) => {
    rows.onMenuRequest(nativeEvent);
  }, [rows]);
  const onVisibleRange = useCallback<NativeListProps['onVisibleRange']>(({ nativeEvent }) => {
    rows.onVisibleRange(nativeEvent.ranges);
  }, [rows]);
  // A playlist row dragged by its handle: the list says which row it now follows, and the
  // playlist moves it there; the list's order goes out again, so a refused move puts it back.
  const onMove = useCallback<NativeListProps['onMove']>(({ nativeEvent: { item, after } }) => {
    resync();
    const moved = rows.rowOf(item);
    const playlist = moved?.songs?.playlist;
    if (!moved?.row.playlist || !playlist) return;
    const neighbour = after ? rows.rowOf(after)?.row.playlist?.itemId ?? null : null;
    if (after && !neighbour) return;
    const index = playlistMoveIndex(playlist.itemIds, moved.row.playlist.itemId, neighbour);
    if (index !== null) playlist.onMove(moved.row.playlist.itemId, index);
  }, [resync, rows]);

  const theme = useMemo(() => JSON.stringify({
    text: colors.text, muted: colors.muted, quiet: colors.quiet, accent: colors.accent, onAccent: colors.onAccent, danger: colors.danger,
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
