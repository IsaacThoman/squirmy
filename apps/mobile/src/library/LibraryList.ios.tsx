import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ListSlot, Lists, NativeList, type ListSection, type ListSnapshot, type NativeListProps } from '../../modules/lists';
import { useArtworkSources } from '../data/artwork';
import { useViewerId } from './viewerId';
import { useCollectionMarks } from '../downloads/DownloadsProvider';
import { scrollEdgeFade, scrollEdgeReveal } from '../edgeStops';
import { BrowseItemCache, joinSections, titleSection } from '../native/browseList';
import { useListData, useListId } from '../native/nativeList';
import { useBrowseEvents, useListTheme, type BrowseTarget } from '../native/useBrowseList';
import { ScrollEdge } from '../ScrollEdge';
import { radii } from '../theme';
import { useCollectionActions } from './collectionActions';
import type { LibraryGroup, LibraryListProps } from './LibraryList';
import { useNativeSongRows } from './nativeSongRows';
import { gutter, songListInset, type Collection } from './shared';
import { songSwipes } from './songListItems';

export type { LibraryGroup, LibraryListHandle, LibraryListProps } from './LibraryList';

/** A row's cover in the list view. */
const rowCover = 50;
/** The list's sections, by what they hold. */
const ids = { header: 'header', songsTitle: 'songs-title', songs: 'songs', footer: 'footer' } as const;
/** Room above a section's title among the collections (Your Mixes, Made for You). */
const groupTop = 14;
const songSection = `section:${ids.songs}`;

/**
 * The Library's list on iOS: one native list (`modules/lists`, list mode). Its collections are a
 * grid of tiles or rows, and its songs are song rows, all UIKit cells drawn from data, so neither
 * a fling nor a change of sort, category or view mounts any React. The page's title, buttons
 * and search field (`header`) and what is under the rows (`footer`) are React Native, each
 * drawn once in the list (`ListSlot`); the status bar's edge shows over it as it scrolls.
 */
export function LibraryList({ handle, mode, items, groups: anyGroups, songs, showSongHeading, columns, tileSize, gap, header, footer, onEndReached,
  top, contentTop, bottomInset, onOpen, titleRow }: LibraryListProps) {
  const listId = useListId('library');
  const theme = useListTheme();
  const source = useArtworkSources();
  const viewerId = useViewerId();
  const actionsFor = useCollectionActions();
  const markOf = useCollectionMarks();
  useImperativeHandle(handle, () => ({ scrollToTop: animated => void Lists?.scrollToTop(listId, animated) }), [listId]);
  const hasSongs = songs.tracks.length > 0;
  // Collections come first, so the songs' end loads the next page only where there are only songs (the Songs category).
  const rows = useNativeSongRows(useMemo(() => hasSongs ? [{ id: ids.songs, songs }] : [], [hasSongs, songs]),
    { onEndReached: items.length ? undefined : onEndReached });

  const [ranges, setRanges] = useState<VisibleRanges>({});
  const groups: readonly LibraryGroup[] = useMemo(() => anyGroups ?? [{ id: 'all', items }], [anyGroups, items]);
  const itemCache = useRef<BrowseItemCache | null>(null);
  itemCache.current ??= new BrowseItemCache();
  // Each group's collections, as a grid of tiles or as rows, under its title when it has one.
  // Only rows near the visible range (~100 tiles/rows) are materialized into `ListItem` payloads.
  const collections = useMemo(() => {
    const cache = itemCache.current!;
    cache.begin();
    const built = groups.map(group => {
      const sectionId = `${mode === 'grid' ? 'grid' : 'rows'}:${group.id}`;
      const section = mode === 'grid'
        ? cache.windowedGridSection(sectionId, group.items, {
          columns, size: tileSize, inset: gutter, gap, range: ranges[sectionId],
          tile: item => cache.tile(sectionId, item, { size: tileSize, radius: radii.tile, source, mark: markOf(item), viewerId, menu: true, plain: true }),
        })
        : cache.windowedRowsSection(sectionId, group.items, {
          size: rowCover, inset: gutter, trailing: gutter, range: ranges[sectionId],
          tile: item => cache.tile(sectionId, item, { size: rowCover, radius: radii.rowCover, source, mark: markOf(item), viewerId, menu: true, plain: true }),
        });
      return { group, section };
    });
    cache.finish();
    return built;
  }, [columns, gap, groups, markOf, mode, ranges, source, tileSize, viewerId]);
  const songRows = rows.ids.get(ids.songs);
  const { snapshot, browseItems } = useMemo(() => {
    const parts = [{ sections: [{ id: ids.header, kind: 'tiles' as const, items: [], slot: 'header' }] as ListSection[], items: {} }];
    for (const { group, section } of collections) {
      if (group.title && group.items.length) parts.push(titleSection(`title:${group.id}`, { title: group.title, top: groupTop }, gutter));
      parts.push(section);
    }
    const built = joinSections([
      ...parts,
      ...showSongHeading && songRows?.length ? [titleSection(ids.songsTitle, { title: 'Songs', top: 18 }, gutter)] : [],
    ]);
    const sections: ListSection[] = [
      ...built.sections,
      // Song rows start where song lists do and end on the gutter, among rows that stand on it.
      ...songRows?.length ? [{ id: songSection, kind: 'song' as const, items: songRows, inset: songListInset, insetTrailing: gutter }] : [],
      { id: ids.footer, kind: 'tiles', items: [], slot: 'footer' },
    ];
    return {
      snapshot: { sections, bottomPadding: bottomInset, swipes: songSwipes, fullSwipe: ['leading'] } satisfies ListSnapshot,
      browseItems: built.items,
    };
  }, [bottomInset, collections, showSongHeading, songRows]);
  const data = useMemo(() => ({ ...browseItems, ...rows.items }), [browseItems, rows.items]);
  useListData(listId, snapshot, data);

  const byKeyRef = useRef<{ groups: readonly LibraryGroup[]; counts: number[]; map: Map<string, Collection> }>({
    groups: [], counts: [], map: new Map(),
  });
  const byKey = useMemo(() => {
    const prev = byKeyRef.current;
    const map = prev.map;
    // Incremental append fast path when the same group structure only grew at the tail.
    const sameStructure = prev.groups.length === groups.length
      && groups.every((group, index) => group.id === prev.groups[index]!.id && group.items.length >= prev.counts[index]!
        && (prev.counts[index]! === 0 || group.items[0] === prev.groups[index]!.items[0]));
    if (sameStructure) {
      for (let g = 0; g < groups.length; g++) {
        const list = groups[g]!.items;
        const from = list === prev.groups[g]!.items ? list.length : prev.counts[g]!;
        for (let i = from; i < list.length; i++) {
          const item = list[i]!;
          map.set(item.key, item);
        }
      }
      prev.groups = groups;
      prev.counts = groups.map(group => group.items.length);
      return map;
    }
    map.clear();
    for (const group of groups) {
      for (let i = 0; i < group.items.length; i++) {
        const item = group.items[i]!;
        map.set(item.key, item);
      }
    }
    prev.groups = groups;
    prev.counts = groups.map(group => group.items.length);
    return map;
  }, [groups]);
  const find = useCallback((key: string): BrowseTarget | undefined => {
    const collection = byKey.get(key);
    return collection && { collection };
  }, [byKey]);
  const browse = useBrowseEvents(listId, { find, onOpen, actionsFor: target => target.collection ? actionsFor(target.collection) : [] });
  const { onAction: onSongAction, onMenuRequest: onSongMenuRequest, onVisibleRange: onSongVisibleRange } = rows;
  const onAction = useCallback<NativeListProps['onAction']>(event => {
    if (!onSongAction(event.nativeEvent)) browse.onAction(event);
  }, [browse, onSongAction]);
  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(event => {
    if (!onSongMenuRequest(event.nativeEvent)) browse.onMenuRequest(event);
  }, [browse, onSongMenuRequest]);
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
  const onVisibleRange = useCallback<NativeListProps['onVisibleRange']>(({ nativeEvent: { ranges: next } }) => {
    lastRanges.current = { ranges: next, endKey };
    setRanges(current => sameVisibleRanges(current, next) ? current : next);
    onSongVisibleRange(next);
    loadNearEnd(next);
  }, [endKey, loadNearEnd, onSongVisibleRange]);
  useEffect(() => {
    if (lastRanges.current.endKey === endKey) loadNearEnd(lastRanges.current.ranges);
  }, [endKey, loadNearEnd]);

  if (!NativeList || !ListSlot) return null;
  return <View style={styles.page}>
    <NativeList style={styles.page} listId={listId} layoutMode="list" theme={theme} headerMode="clip" homeRequest={0}
      onAction={onAction} onMenuRequest={onMenuRequest} onVisibleRange={onVisibleRange} onMove={noop} onRest={noop}>
      <ListSlot name="header" style={styles.slot}><View style={[styles.body, { paddingTop: contentTop }]}>{header}</View></ListSlot>
      <ListSlot name="footer" style={styles.slot}><View style={styles.body}>{footer}</View></ListSlot>
      <ListSlot name="edge" overlay reveal={scrollEdgeReveal(top, scrollEdgeFade, contentTop - top)} pointerEvents="none" style={styles.slot}>
        <View style={{ height: top + scrollEdgeFade }}><ScrollEdge solid={top} fade={scrollEdgeFade} contentGap={contentTop - top} textRow={titleRow} /></View>
      </ListSlot>
    </NativeList>
    {rows.menus}
  </View>;
}

type VisibleRanges = Record<string, [number, number]>;

function sameVisibleRanges(a: VisibleRanges, b: VisibleRanges): boolean {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every(key => a[key]?.[0] === b[key]![0] && a[key]?.[1] === b[key]![1]);
}

const noop = () => undefined;

const styles = StyleSheet.create({
  page: { flex: 1 },
  // Laid out by React Native at the list's width, from its top; the list puts it where its section starts.
  slot: { position: 'absolute', top: 0, left: 0, right: 0 },
  body: { paddingHorizontal: gutter },
});
