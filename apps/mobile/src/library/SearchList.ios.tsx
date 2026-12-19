import { useCallback, useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { ListSlot, Lists, NativeList, type ListItem, type ListSection, type ListSnapshot, type NativeListProps } from '../../modules/lists';
import { useArtworkSources } from '../data/artwork';
import { useViewerId } from './viewerId';
import { useCollectionMarks } from '../downloads/DownloadsProvider';
import { BrowseItemCache, noteSection } from '../native/browseList';
import { useListData, useListId } from '../native/nativeList';
import { useBrowseEvents, useListTheme, type BrowseTarget } from '../native/useBrowseList';
import { ScrollEdge } from '../ScrollEdge';
import { radii } from '../theme';
import { useNativeSongRows } from './nativeSongRows';
import { RecentHeading, resultCollection, resultCover, underSearchField, type SearchListProps } from './searchResults';
import { resultRuns, type CollectionResult } from './searchRuns';
import { gutter, songListInset, songRowLead } from './shared';
import type { SongListProps } from './SongList';
import { songSwipes } from './songListItems';
import { useAfter } from './useAfter';

export type { SearchListProps } from './searchResults';

/**
 * Search's results on iOS: one native list (`modules/lists`, list mode). Songs are song rows, the
 * rest collection rows, UIKit cells drawn from data, so typing changes only the rows whose
 * results changed and mounts no React. What the search has to say (`header`), or the recently
 * viewed heading, and what is under the results (`footer`) are React Native, each drawn once in
 * the list (`ListSlot`). An earlier search's results stay, faded, while this one's load, and
 * nothing in them plays or opens; they fade only if the new ones are slow (`staleFadeDelay`).
 */
export function SearchList({ shown, active, songs, link, collectionDim, menuFor, onSelect, stale, onClearRecents, stackHeading, header, footer,
  onEndReached, bottomInset, onOpen, mixedKinds }: SearchListProps) {
  const listId = useListId('search');
  // Results a keystroke behind fade only once their answer is slow: one that comes at once
  // (most of them) replaces them with no flash of fading out and back.
  const faded = useAfter(stale, staleFadeDelay);
  const theme = useListTheme();
  const source = useArtworkSources();
  const viewerId = useViewerId();
  const markOf = useCollectionMarks();
  // The results end on the gutter, in a wide window (an iPad's) as on a phone, as the Library's rows do.
  const rowsEnd = gutter;
  // Everything found is one list in the order the server ranks it, every kind mixed, as Apple
  // Music's results are; so are the recently viewed. Where kinds mix, each row says its kind
  // ("Song ·", "Album ·"); a search of one kind needs no such word.
  const mixed = !active || Boolean(mixedKinds);
  const runs = useMemo(() => resultRuns(shown), [shown]);
  const songSections = useMemo(() => runs.flatMap(run => run.kind !== 'songs' ? [] : [{
    id: run.id,
    songs: {
      // An earlier search's results offer no swipe actions only once faded, avoiding per-keystroke rewrites.
      ...songs, tracks: run.tracks, noSwipes: faded, kind: mixed ? songs.kind : undefined,
      onPlay: index => songs.onPlay(run.start + index),
      ...songs.onUnavailable ? { onUnavailable: (index: number) => songs.onUnavailable?.(run.start + index) } : {},
      ...songs.onContinue ? { onContinue: (index: number) => songs.onContinue?.(run.start + index) } : {},
    } satisfies SongListProps,
  }]), [faded, mixed, runs, songs]);
  const rows = useNativeSongRows(songSections);

  const itemCache = useRef<BrowseItemCache | null>(null);
  itemCache.current ??= new BrowseItemCache();
  const { snapshot, browseItems } = useMemo(() => {
    const cache = itemCache.current!;
    cache.begin();
    const sections: ListSection[] = [{ id: 'header', kind: 'collection', items: [], slot: 'header' }];
    const items: Record<string, ListItem> = {};
    for (const run of runs) {
      if (run.kind === 'songs') {
        // Song rows start where song lists do and end on the gutter, among rows that stand on it.
        const ids = rows.ids.get(run.id) ?? [];
        if (ids.length) sections.push({ id: `section:${run.id}`, kind: 'song', items: ids, inset: songListInset, insetTrailing: rowsEnd });
        if (run.snippet) {
          const note = noteSection(`note:${run.id}`, run.snippet, { leading: songListInset + songRowLead + resultCover + 12, trailing: rowsEnd });
          sections.push(...note.sections);
          Object.assign(items, note.items);
        }
        continue;
      }
      const tiles = run.items.map(item => {
        const collection = collectionDim(resultCollection(item, link));
        const tile = cache.tile(run.id, collection, { size: resultCover, radius: radii.rowCover, source, mark: markOf(collection), viewerId, menu: menuFor(item).length > 0 });
        return faded ? { ...tile, disabled: true } : tile;
      });
      const built = cache.rowsSection(run.id, tiles, { size: resultCover, inset: gutter, trailing: rowsEnd });
      sections.push(...built.sections);
      Object.assign(items, built.items);
    }
    cache.finish();
    sections.push({ id: 'footer', kind: 'collection', items: [], slot: 'footer' });
    return { snapshot: { sections, bottomPadding: bottomInset, swipes: songSwipes, fullSwipe: ['leading'] } satisfies ListSnapshot, browseItems: items };
  }, [bottomInset, collectionDim, faded, link, markOf, menuFor, rows.ids, rowsEnd, runs, source, viewerId]);
  const data = useMemo(() => ({ ...browseItems, ...rows.items }), [browseItems, rows.items]);
  useListData(listId, snapshot, data);

  const byKey = useMemo(() => {
    const map = new Map<string, CollectionResult>();
    for (const run of runs) if (run.kind === 'rows') for (const item of run.items) map.set(resultCollection(item, link).key, item);
    return map;
  }, [link, runs]);
  const find = useCallback((key: string): BrowseTarget | undefined => {
    const item = byKey.get(key);
    return item && { collection: collectionDim(resultCollection(item, link)), onSelect: () => onSelect(item) };
  }, [byKey, collectionDim, link, onSelect]);
  const browse = useBrowseEvents(listId, {
    find, onOpen,
    actionsFor: target => {
      const item = target.collection && byKey.get(target.collection.key);
      return item ? menuFor(item) : [];
    },
  });
  const { onAction: onSongAction, onMenuRequest: onSongMenuRequest, onVisibleRange: onSongVisibleRange } = rows;
  const onAction = useCallback<NativeListProps['onAction']>(event => {
    // An earlier search's results stop responding once faded; full-opacity results remain tappable.
    if (faded) return;
    if (!onSongAction(event.nativeEvent)) browse.onAction(event);
  }, [browse, faded, onSongAction]);
  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(event => {
    if (faded) {
      void Lists?.provideMenu(event.nativeEvent.request, '[]');
      return;
    }
    if (!onSongMenuRequest(event.nativeEvent)) browse.onMenuRequest(event);
  }, [browse, faded, onSongMenuRequest]);
  const last = snapshot.sections.at(-2);
  // The next page loads as the end of the results comes near.
  const loadNearEnd = useCallback((ranges: VisibleRanges) => {
    const range = last && ranges[last.id];
    if (range && last.items.length && range[1] >= last.items.length - 1) onEndReached?.();
  }, [last, onEndReached]);
  // The list reports its ranges again whenever the rows change, but not when a search can page
  // again with its end already in view, or a page brings no new rows: then the last ranges, taken
  // with the rows as they still are, are looked at again.
  const endKey = last ? `${last.id}:${last.items.length}` : '';
  const lastRanges = useRef({ ranges: {} as VisibleRanges, endKey: '' });
  const onVisibleRange = useCallback<NativeListProps['onVisibleRange']>(({ nativeEvent: { ranges } }) => {
    lastRanges.current = { ranges, endKey };
    onSongVisibleRange(ranges);
    loadNearEnd(ranges);
  }, [endKey, loadNearEnd, onSongVisibleRange]);
  useEffect(() => {
    if (lastRanges.current.endKey === endKey) loadNearEnd(lastRanges.current.ranges);
  }, [endKey, loadNearEnd]);

  if (!NativeList || !ListSlot) return null;
  return <View style={styles.page}>
    <ScrollEdge solid={0} fade={underSearchField} />
    <NativeList style={[styles.page, faded && styles.stale]} listId={listId} layoutMode="list" theme={theme} headerMode="clip" homeRequest={0}
      // VoiceOver loses the results only once they fade: a quick answer keeps its place in them.
      accessibilityElementsHidden={faded} importantForAccessibility={faded ? 'no-hide-descendants' : 'auto'}
      onAction={onAction} onMenuRequest={onMenuRequest} onVisibleRange={onVisibleRange} onMove={noop} onRest={noop}>
      <ListSlot name="header" style={styles.slot}>
        <View style={styles.body}>{active ? header : <>{header}{shown.length ? <RecentHeading stacked={stackHeading} titleCase onClear={onClearRecents} /> : null}</>}</View>
      </ListSlot>
      <ListSlot name="footer" style={styles.slot}><View style={styles.footer}>{footer}</View></ListSlot>
    </NativeList>
    {rows.menus}
  </View>;
}

type VisibleRanges = Record<string, [number, number]>;

/** How long an earlier search's results stay at full strength while this one's load. */
const staleFadeDelay = 300;

const noop = () => undefined;

const styles = StyleSheet.create({
  page: { flex: 1 },
  stale: { opacity: 0.6 },
  slot: { position: 'absolute', top: 0, left: 0, right: 0 },
  // Under the search field, a little apart from it, on the gutter.
  body: { paddingTop: 12, paddingHorizontal: gutter },
  footer: { paddingHorizontal: gutter },
});
