import { useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { ListSlot, Lists, NativeList, type ListSection, type ListSnapshot, type NativeListProps } from '../../modules/lists';
import { useArtworkSources } from '../data/artwork';
import { useViewerId } from './viewerId';
import { useCollectionMarks } from '../downloads/DownloadsProvider';
import { scrollEdgeFade, scrollEdgeReveal } from '../edgeStops';
import { coverArt, collectionTile, gridSection, joinSections, plainTile, rowsSection, titleSection } from '../native/browseList';
import { useListData, useListId } from '../native/nativeList';
import { useBrowseEvents, useListTheme, type BrowseTarget } from '../native/useBrowseList';
import { ScrollEdge } from '../ScrollEdge';
import { radii } from '../theme';
import { useCollectionActions } from './collectionActions';
import { useContentWidth } from './contentWidth';
import type { LibraryGroup, LibraryListProps } from './LibraryList';
import { useNativeSongRows } from './nativeSongRows';
import { readableTrailing } from './regularLayout';
import { gutter, songListInset } from './shared';
import { songSwipes } from './songListItems';
import { TopBarSlots } from './topBar';

export type { LibraryGroup, LibraryListHandle, LibraryListProps } from './LibraryList';

/** A row's cover in the list view. */
const rowCover = 50;
/** The list's sections, by what they hold. */
const ids = { header: 'header', controls: 'controls', songsTitle: 'songs-title', songs: 'songs', footer: 'footer' } as const;
/** Room above a section's title among the collections (Pinned, Made for You). */
const groupTop = 14;
const songSection = `section:${ids.songs}`;

/** The Library's group of pinned collections (`LibraryScreen`'s groups). */
const pinnedGroup = 'pinned';

/**
 * The Library's list on iOS: one native list (`modules/lists`, list mode). Its collections are a
 * grid of tiles or rows, and its songs are song rows, all UIKit cells drawn from data, so neither
 * a fling nor a change of sort, category or view mounts any React. The page's title, buttons,
 * search field and sort (`header`) and what is under the rows (`footer`) are React Native, each
 * drawn once in the list (`ListSlot`); the status bar's edge shows over it as it scrolls.
 */
export function LibraryList({ handle, mode, items, groups: anyGroups, controls, controlsBefore, songs, showSongHeading, columns, tileSize, header, footer, onEndReached,
  top, contentTop, bottomInset, onOpen, bar }: LibraryListProps) {
  const listId = useListId('library');
  const theme = useListTheme();
  const source = useArtworkSources();
  const viewerId = useViewerId();
  const actionsFor = useCollectionActions();
  const markOf = useCollectionMarks();
  const width = useContentWidth();
  useImperativeHandle(handle, () => ({ scrollToTop: animated => void Lists?.scrollToTop(listId, animated) }), [listId]);
  const hasSongs = songs.tracks.length > 0;
  // Collections come first, so the songs' end loads the next page only where there are only songs (the Songs category).
  const rows = useNativeSongRows(useMemo(() => hasSongs ? [{ id: ids.songs, songs }] : [], [hasSongs, songs]),
    { onEndReached: items.length ? undefined : onEndReached });

  const groups: readonly LibraryGroup[] = useMemo(() => anyGroups ?? [{ id: 'all', items }], [anyGroups, items]);
  // Each group's collections, as a grid of tiles or as rows, under its title when it has one.
  const collections = useMemo(() => groups.map(group => {
    // Under the Pinned heading a tile needs no pin of its own.
    const plain = { pinnedSection: group.id === pinnedGroup };
    const section = mode === 'grid'
      ? gridSection(`grid:${group.id}`, group.items.map(item => plainTile(collectionTile(item, coverArt(item, tileSize, radii.tile, source), { menu: true, mark: markOf(item), viewerId }), plain)), { columns, size: tileSize, inset: gutter })
      : rowsSection(`rows:${group.id}`, group.items.map(item => plainTile(collectionTile(item, coverArt(item, rowCover, radii.rowCover, source), { menu: true, mark: markOf(item), viewerId }), plain)), { size: rowCover, inset: gutter, trailing: readableTrailing(width, gutter, gutter) });
    return { group, section };
  }), [columns, groups, markOf, mode, source, tileSize, viewerId, width]);
  const songRows = rows.ids.get(ids.songs);
  const { snapshot, data } = useMemo(() => {
    const parts = [{ sections: [{ id: ids.header, kind: 'tiles' as const, items: [], slot: 'header' }] as ListSection[], items: {} }];
    const controlsSlot = { sections: [{ id: ids.controls, kind: 'tiles' as const, items: [], slot: 'controls' }] as ListSection[], items: {} };
    const before = controlsBefore ?? groups[0]?.id;
    for (const { group, section } of collections) {
      if (controls && group.id === before) parts.push(controlsSlot);
      if (group.title && group.items.length) parts.push(titleSection(`title:${group.id}`, { title: group.title, top: groupTop }, gutter));
      parts.push(section);
    }
    if (controls && !collections.some(({ group }) => group.id === before)) parts.push(controlsSlot);
    const built = joinSections([
      ...parts,
      ...showSongHeading && songRows?.length ? [titleSection(ids.songsTitle, { title: 'Songs', top: 18 }, gutter)] : [],
    ]);
    const sections: ListSection[] = [
      ...built.sections,
      // Song rows start where song lists do and end on the gutter, among rows that stand on it,
      // or at a readable width in a wide window.
      ...songRows?.length ? [{ id: songSection, kind: 'song' as const, items: songRows, inset: songListInset, insetTrailing: readableTrailing(width, gutter, gutter) }] : [],
      { id: ids.footer, kind: 'tiles', items: [], slot: 'footer' },
    ];
    return {
      snapshot: { sections, bottomPadding: bottomInset, swipes: songSwipes, fullSwipe: ['leading'] } satisfies ListSnapshot,
      data: { ...built.items, ...rows.items },
    };
  }, [bottomInset, collections, controls, controlsBefore, groups, rows.items, showSongHeading, songRows]);
  useListData(listId, snapshot, data);

  const byKey = useMemo(() => new Map(groups.flatMap(group => group.items.map(item => [item.key, item] as const))), [groups]);
  const find = useCallback((key: string): BrowseTarget | undefined => {
    const collection = byKey.get(key);
    return collection && { collection };
  }, [byKey]);
  const browse = useBrowseEvents(listId, { find, onOpen, actionsFor: target => target.collection ? actionsFor(target.collection) : [] });
  const onAction = useCallback<NativeListProps['onAction']>(event => {
    if (!rows.onAction(event.nativeEvent)) browse.onAction(event);
  }, [browse, rows]);
  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(event => {
    if (!rows.onMenuRequest(event.nativeEvent)) browse.onMenuRequest(event);
  }, [browse, rows]);
  // The last group pages: the others (pins, the day's mixes) are whole.
  const collectionSection = collections.at(-1)?.section.sections[0] ?? { id: '', items: [] as string[] };
  // The collections' next page loads as their end comes near (a chunk of rows past the view).
  const loadNearEnd = useCallback((ranges: VisibleRanges) => {
    const range = ranges[collectionSection.id];
    if (range && collectionSection.items.length && range[1] >= collectionSection.items.length - 1) onEndReached?.();
  }, [collectionSection, onEndReached]);
  // The list reports its ranges again whenever the rows change, but not when paging becomes
  // possible with the end already in view, or a page brings no new rows: then the last ranges,
  // taken with the rows as they still are, are looked at again.
  const endKey = `${collectionSection.id}:${collectionSection.items.length}`;
  const lastRanges = useRef({ ranges: {} as VisibleRanges, endKey: '' });
  const onVisibleRange = useCallback<NativeListProps['onVisibleRange']>(({ nativeEvent: { ranges } }) => {
    lastRanges.current = { ranges, endKey };
    rows.onVisibleRange(ranges);
    loadNearEnd(ranges);
  }, [endKey, loadNearEnd, rows]);
  useEffect(() => {
    if (lastRanges.current.endKey === endKey) loadNearEnd(lastRanges.current.ranges);
  }, [endKey, loadNearEnd]);

  if (!NativeList || !ListSlot) return null;
  return <View style={styles.page}>
    <NativeList style={styles.page} listId={listId} layoutMode="list" theme={theme} headerMode="clip" homeRequest={0}
      onAction={onAction} onMenuRequest={onMenuRequest} onVisibleRange={onVisibleRange} onMove={noop} onRest={noop}>
      <ListSlot name="header" style={styles.slot}><View style={[styles.body, { paddingTop: contentTop }]}>{header}</View></ListSlot>
      {controls && <ListSlot name="controls" style={styles.slot}><View style={styles.body}>{controls}</View></ListSlot>}
      <ListSlot name="footer" style={styles.slot}><View style={styles.body}>{footer}</View></ListSlot>
      {bar ? <TopBarSlots bar={bar} /> : <ListSlot name="edge" overlay reveal={scrollEdgeReveal(top, scrollEdgeFade, contentTop - top)} pointerEvents="none" style={styles.slot}>
        <View style={{ height: top + scrollEdgeFade }}><ScrollEdge solid={top} fade={scrollEdgeFade} contentGap={contentTop - top} /></View>
      </ListSlot>}
    </NativeList>
    {rows.menus}
  </View>;
}

type VisibleRanges = Record<string, [number, number]>;

const noop = () => undefined;

const styles = StyleSheet.create({
  page: { flex: 1 },
  // Laid out by React Native at the list's width, from its top; the list puts it where its section starts.
  slot: { position: 'absolute', top: 0, left: 0, right: 0 },
  body: { paddingHorizontal: gutter },
});
