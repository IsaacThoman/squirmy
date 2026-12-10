import type { SearchFilter } from '@squirmy/client-core';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { ListSlot, Lists, NativeList, type ListItem, type ListSection, type ListSnapshot, type NativeListProps } from '../../modules/lists';
import { useArtworkSources } from '../data/artwork';
import { useViewerId } from './viewerId';
import { useCollectionMarks } from '../downloads/DownloadsProvider';
import { coverArt, collectionTile, noteSection, rowsSection, titleSection } from '../native/browseList';
import { useListData, useListId } from '../native/nativeList';
import { useBrowseEvents, useListTheme, type BrowseTarget } from '../native/useBrowseList';
import { ScrollEdge } from '../ScrollEdge';
import { useNativeSongRows } from './nativeSongRows';
import { RecentHeading, resultCollection, resultCover, underSearchField, type SearchListProps } from './searchResults';
import { resultGroups } from './searchGroups';
import { resultRuns, type CollectionResult, type ResultRun } from './searchRuns';
import { gutter, songListInset, songRowLead } from './shared';
import { useContentWidth } from './contentWidth';
import { readableTrailing } from './regularLayout';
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
  onEndReached, bottomInset, onOpen, grouped, onSeeAll }: SearchListProps) {
  const listId = useListId('search');
  // Results a keystroke behind fade only once their answer is slow: one that comes at once
  // (most of them) replaces them with no flash of fading out and back.
  const faded = useAfter(stale, staleFadeDelay);
  const theme = useListTheme();
  const source = useArtworkSources();
  const viewerId = useViewerId();
  const markOf = useCollectionMarks();
  // In a wide window (an iPad's) the results stop at a readable width, as the Library's rows do,
  // so a title stays near its heart and ⋯; on a phone they end on the gutter.
  const width = useContentWidth();
  const rowsEnd = readableTrailing(width, gutter, gutter);
  // Everything found is a Top Result, then a section of each kind under its title; a search of one
  // kind, and the recently viewed, are one run of rows. A run's songs start where those before it end.
  // Only where kinds mix (the Top Result, the recently viewed) does a row say its kind ("Song ·").
  const parts = useMemo((): { title?: { id: string; text: string; filter?: SearchFilter }; mixed: boolean; runs: ResultRun[] }[] => {
    if (!grouped || !active) return [{ mixed: !active, runs: resultRuns(shown) }];
    let start = 0;
    return resultGroups(shown).map(group => {
      const runs = resultRuns(group.items).map(run => run.kind === 'songs' ? { ...run, start: run.start + start } : run);
      start += group.items.filter(item => item.type === 'track').length;
      return { title: { id: group.id, text: group.title, filter: group.filter }, mixed: group.id === topGroup, runs };
    });
  }, [active, grouped, shown]);
  const runs = useMemo(() => parts.flatMap(part => part.runs.map(run => ({ ...run, mixed: part.mixed }))), [parts]);
  const songSections = useMemo(() => runs.flatMap(run => run.kind !== 'songs' ? [] : [{
    id: run.id,
    songs: {
      // An earlier search's results, faded, offer no swipe actions.
      ...songs, tracks: run.tracks, noSwipes: stale, kind: run.mixed ? songs.kind : undefined,
      onPlay: index => songs.onPlay(run.start + index),
      ...songs.onUnavailable ? { onUnavailable: (index: number) => songs.onUnavailable?.(run.start + index) } : {},
      ...songs.onContinue ? { onContinue: (index: number) => songs.onContinue?.(run.start + index) } : {},
    } satisfies SongListProps,
  }]), [runs, songs, stale]);
  const rows = useNativeSongRows(songSections);

  const { snapshot, data } = useMemo(() => {
    const sections: ListSection[] = [{ id: 'header', kind: 'collection', items: [], slot: 'header' }];
    const items: Record<string, ListItem> = { ...rows.items };
    for (const { title, runs } of parts) {
      if (title) {
        const built = titleSection(`title:${title.id}`, {
          title: title.text, top: sections.length > 1 ? sectionTop : 4,
          ...title.filter && onSeeAll ? { action: { title: 'See All', label: `See all ${title.text.toLowerCase()}`, icon: 'chevron.right' } } : {},
        }, gutter, rowsEnd);
        sections.push(...built.sections);
        Object.assign(items, built.items);
      }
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
        // The Top Result stands out from the rows under it: its cover is twice theirs, as Apple Music's is.
        const size = title?.id === topGroup ? featuredCover : resultCover;
        const tiles = run.items.map(item => {
          const collection = collectionDim(resultCollection(item, link));
          const tile = collectionTile(collection, coverArt(collection, size, size === featuredCover ? 12 : 8, source), { menu: menuFor(item).length > 0, mark: markOf(collection), viewerId });
          return stale ? { ...tile, disabled: true } : tile;
        });
        const built = rowsSection(run.id, tiles, { size, inset: gutter, trailing: rowsEnd });
        sections.push(...built.sections);
        Object.assign(items, built.items);
      }
    }
    sections.push({ id: 'footer', kind: 'collection', items: [], slot: 'footer' });
    return { snapshot: { sections, bottomPadding: bottomInset, swipes: songSwipes, fullSwipe: ['leading'] } satisfies ListSnapshot, data: items };
  }, [bottomInset, collectionDim, link, markOf, menuFor, onSeeAll, parts, rows.ids, rows.items, rowsEnd, source, stale, viewerId]);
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
    onTitleAction: item => {
      const filter = parts.find(part => item === `title:${part.title?.id}`)?.title?.filter;
      if (filter && !stale) onSeeAll?.(filter);
    },
    actionsFor: target => {
      const item = target.collection && byKey.get(target.collection.key);
      return item ? menuFor(item) : [];
    },
  });
  const onAction = useCallback<NativeListProps['onAction']>(event => {
    // An earlier search's results, faded, neither play nor open.
    if (stale) return;
    if (!rows.onAction(event.nativeEvent)) browse.onAction(event);
  }, [browse, rows, stale]);
  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(event => {
    if (stale) {
      void Lists?.provideMenu(event.nativeEvent.request, '[]');
      return;
    }
    if (!rows.onMenuRequest(event.nativeEvent)) browse.onMenuRequest(event);
  }, [browse, rows, stale]);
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
    rows.onVisibleRange(ranges);
    loadNearEnd(ranges);
  }, [endKey, loadNearEnd, rows]);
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

/** The Top Result's group (`resultGroups`), and its cover. */
const topGroup = 'top';
const featuredCover = resultCover * 2;

/** How long an earlier search's results stay at full strength while this one's load. */
const staleFadeDelay = 300;

/** Room over each section's title after the first. */
const sectionTop = 18;

const noop = () => undefined;

const styles = StyleSheet.create({
  page: { flex: 1 },
  stale: { opacity: 0.6 },
  slot: { position: 'absolute', top: 0, left: 0, right: 0 },
  // Under the search field, a little apart from it, on the gutter.
  body: { paddingTop: 12, paddingHorizontal: gutter },
  footer: { paddingHorizontal: gutter },
});
