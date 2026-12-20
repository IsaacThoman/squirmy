import type { TrackSummary } from '@squirmy/contracts';
import { Image } from 'expo-image';
import type { Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, type ReactElement } from 'react';
import { PixelRatio, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useArtworkSources } from '../data/artwork';
import { useRealtime } from '../data/realtime';
import { isAccessibilitySize } from '../fontScale';
import { usePlaybackActions } from '../playback';
import Animated, { useAnimatedRef, useAnimatedScrollHandler, useSharedValue, type AnimatedRef, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { nearListEnd, playSongRow, songRows, type SongRowHandlers, type SongRowItem } from './rows';
import { gutter, SectionHeader } from '../material';
import { CollectionRail, type Collection } from './shared';
import type { SongListProps } from './SongList';
import { rowCoverSize, rowHeight, SongRow, songRowHeight } from './songListRows';
import { ReorderRows, useListContentHeight } from './ReorderRows';
import { useTrackActionRunner } from './trackActions';

/** A section of a page's songs: its rows, and what is drawn above them (a disc's heading). */
export type SongPageSection = {
  id: string;
  songs: SongListProps;
  heading?: ReactElement;
  /**
   * How far before a row's end its separator stops: `shortListSeparatorEnd` where the rows were a
   * short list's (an album's), which stopped there; a long list's reach the row's end.
   */
  separatorTrailing?: number;
};

/** A horizontal rail of collections drawn in a song list page (native cells on iOS, `CollectionRail` elsewhere). */
export type SongPageRail = {
  id: string;
  title: string;
  items: readonly Collection[];
  onSeeAll?: () => void;
};

export { shortListSeparatorEnd } from './songListItems';

export type SongListPageProps = {
  sections: readonly SongPageSection[];
  /** Above the songs: the page's cover, title and buttons. */
  header: ReactElement;
  /** Under the songs: what a record's back says, a spinner while the next page loads. */
  footer?: ReactElement | false;
  /** Cover rails under `footer` (an album's Other versions and More by): native cells on iOS, `CollectionRail` elsewhere. */
  rails?: readonly SongPageRail[];
  /** Under `rails`: content after the rails, such as an album's Similar songs. */
  after?: ReactElement | false;
  /** Opens a rail tile's page (used by the native list on iOS). */
  onOpen?: (href: Href) => void;
  /** The status bar's edge, over the page; it shows as the page scrolls from the first offset to the second (iOS). */
  edge?: { element: ReactElement; reveal: readonly [number, number] };
  /** Space under the last of it, for the mini-player and the tab bar. */
  bottomInset: number;
  /** The rows' inset from each side of the screen, and from the trailing side where it differs. */
  inset: number;
  insetTrailing?: number;
  onEndReached?: () => void;
  /** Set to the page's scroll offset on the UI thread, where the page draws its status bar edge itself (`songListDrawsEdge` false). */
  scrollOffset: SharedValue<number>;
};

/** The page draws its status bar edge and overscroll fill itself, from `scrollOffset`. */
export const songListDrawsEdge = false;

/**
 * A page of songs, on platforms without the native list: every section (including multi-disc
 * albums with disc headings) is flattened into one virtualized `FlatList` (`LongSongList`).
 */
export function SongListPage({ sections, header, footer, rails, after, bottomInset, inset, onEndReached, scrollOffset }: SongListPageProps) {
  const hasRails = Boolean(rails?.length);
  const tail: ReactElement | false = footer || hasRails || after ? <>
    {footer || null}
    {rails?.map(rail => <View key={rail.id} style={styles.section}>
      <SectionHeader title={rail.title} actionLabel={rail.onSeeAll ? 'See all' : undefined} onAction={rail.onSeeAll} style={styles.heading} />
      <CollectionRail items={rail.items} />
    </View>)}
    {after || null}
  </> : false;
  return <LongSongList sections={sections} header={header} footer={tail} onEndReached={onEndReached} scrollOffset={scrollOffset}
    bottomInset={bottomInset} inset={inset} />;
}

const styles = StyleSheet.create({
  section: { marginTop: 28 },
  heading: { paddingHorizontal: gutter },
});

/** Rows drawn per batch as a long list scrolls, and how many screens of them are kept. */
const listBatch = 14;
const listWindow = 7;

type SongListEntry =
  | { kind: 'heading'; key: string; element: ReactElement }
  | { kind: 'row'; key: string; sectionIndex: number; item: SongRowItem; noSwipes?: boolean; quietHearts?: boolean };

const entryKey = (entry: SongListEntry) => entry.key;

/** Stable per-section handlers so flattened multi-disc rows preserve `SongRow` memoization. */
function useSectionHandlers(sections: readonly SongPageSection[], playback: ReturnType<typeof usePlaybackActions>) {
  const latest = useRef({ sections, playback });
  latest.current = { sections, playback };
  const cache = useRef(new Map<number, SongRowHandlers>());
  return useCallback((sectionIndex: number): SongRowHandlers => {
    let handlers = cache.current.get(sectionIndex);
    if (!handlers) {
      handlers = {
        play: index => {
          const songs = latest.current.sections[sectionIndex]?.songs;
          if (songs) playSongRow(songs, index, latest.current.playback);
        },
        unavailable: index => latest.current.sections[sectionIndex]?.songs.onUnavailable?.(index),
        menu: (track, index) => latest.current.sections[sectionIndex]?.songs.onTrackMenu(track, index),
        remove: itemId => latest.current.sections[sectionIndex]?.songs.playlist?.onRemove(itemId),
        continueFrom: index => {
          const songs = latest.current.sections[sectionIndex]?.songs;
          if (!songs) return;
          if (songs.onContinue) songs.onContinue(index);
          else if (songs.context) latest.current.playback.continueFrom(songs.tracks, index, songs.context);
        },
      };
      cache.current.set(sectionIndex, handlers);
    }
    return handlers;
  }, []);
}

function flattenSections(sections: readonly SongPageSection[]): {
  entries: SongListEntry[];
  hasHeadings: boolean;
  uniformHeight: boolean;
} {
  const entries: SongListEntry[] = [];
  let hasHeadings = false;
  let uniformHeight = true;
  sections.forEach((section, sectionIndex) => {
    if (section.heading) {
      hasHeadings = true;
      uniformHeight = false;
      entries.push({ kind: 'heading', key: `${section.id}:heading`, element: section.heading });
    }
    const { tracks, only, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, context, onUnavailable, noSwipes, quietHearts } = section.songs;
    if (numbered) uniformHeight = false;
    const rows = songRows({ tracks, only, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, context, opens: Boolean(onUnavailable) });
    for (const item of rows) {
      entries.push({ kind: 'row', key: `${section.id}:${item.key}`, sectionIndex, item, noSwipes, quietHearts });
    }
  });
  return { entries, hasHeadings, uniformHeight };
}

/** A page that is mostly a list of songs: the header scrolls above rows drawn as they come into view. */
function LongSongList({ sections, header, footer, onEndReached, scrollOffset, bottomInset, inset }: {
  sections: readonly SongPageSection[]; header: ReactElement; footer?: ReactElement | false; onEndReached?: () => void;
  scrollOffset: SharedValue<number>; bottomInset: number; inset: number;
}) {
  const { fontScale } = useWindowDimensions();
  const { offline } = useRealtime();
  const handlersFor = useSectionHandlers(sections, usePlaybackActions());
  const { run } = useTrackActionRunner();
  const { entries, hasHeadings, uniformHeight } = useMemo(() => flattenSections(sections), [sections]);
  const prefetchTracks = useMemo(() => {
    if (sections.length === 0) return noTracks;
    if (sections.length === 1) return sections[0]!.songs.numbered ? noTracks : sections[0]!.songs.tracks;
    if (sections.every(section => section.songs.numbered)) return noTracks;
    return sections.flatMap(section => section.songs.numbered ? [] : section.songs.tracks);
  }, [sections]);
  const prefetch = useCoverPrefetch(prefetchTracks);
  // Which stretch of rows the screen has reached, from the scroll offset on the UI thread: JavaScript
  // hears of it once per `prefetchStep` rows, not per scroll event.
  const reached = useSharedValue(0);
  const prefetchFrom = useCallback((stretch: number) => prefetch.current(stretch * prefetchStep), [prefetch]);
  const renderItem = useCallback(({ item: entry }: { item: SongListEntry }) => {
    if (entry.kind === 'heading') return entry.element;
    const row = <SongRow item={entry.item} handlers={handlersFor(entry.sectionIndex)} run={run}
      noSwipes={entry.noSwipes} quietHeart={entry.quietHearts} />;
    return inset ? <View style={{ marginHorizontal: inset }}>{row}</View> : row;
  }, [handlersFor, inset, run]);

  const accessible = isAccessibilitySize(fontScale);
  const twoLineHeight = songRowHeight(fontScale, false);
  const oneLineHeight = songRowHeight(fontScale, true);
  const offsets = useMemo(() => {
    if (accessible || hasHeadings || uniformHeight) return null;
    const out = new Int32Array(entries.length + 1);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const single = entry.kind === 'row' && typeof entry.item.number === 'number' && !entry.item.showArtist && !offline;
      out[i + 1] = out[i]! + (single ? oneLineHeight : twoLineHeight);
    }
    return out;
  }, [accessible, entries, hasHeadings, offline, oneLineHeight, twoLineHeight, uniformHeight]);
  const getItemLayout = useMemo(() => {
    if (accessible || hasHeadings) return undefined;
    if (!offsets) {
      return (_data: ArrayLike<SongListEntry> | null | undefined, index: number) => ({
        length: twoLineHeight,
        offset: twoLineHeight * index,
        index,
      });
    }
    return (_data: ArrayLike<SongListEntry> | null | undefined, index: number) => {
      const offset = offsets[index] ?? 0;
      const next = offsets[index + 1];
      return { length: next !== undefined ? next - offset : twoLineHeight, offset, index };
    };
  }, [accessible, hasHeadings, offsets, twoLineHeight]);

  const list = useAnimatedRef<Animated.FlatList<SongListEntry>>();
  const { content, onContentSizeChange } = useListContentHeight();
  const editingSection = sections.find(section => section.songs.playlist?.editing);
  const editing = Boolean(editingSection);
  // Going in or out of reordering the page above the rows comes or goes, so the place in the list
  // would no longer match the bar: both start again from the top.
  const wasEditing = useRef(editing);
  useEffect(() => {
    if (wasEditing.current === editing) return;
    wasEditing.current = editing;
    list.current?.scrollToOffset({ offset: 0, animated: false });
    scrollOffset.value = 0;
  }, [editing, list, scrollOffset]);
  const onScroll = useAnimatedScrollHandler(event => {
    scrollOffset.value = event.contentOffset.y;
    if (!editing && onEndReached && nearListEnd(event.contentOffset.y, event.layoutMeasurement.height, event.contentSize.height)) scheduleOnRN(onEndReached);
    const stretch = Math.floor((event.contentOffset.y + event.layoutMeasurement.height) / (rowHeight * prefetchStep));
    if (stretch > reached.value) {
      reached.value = stretch;
      scheduleOnRN(prefetchFrom, stretch);
    }
  });
  // A playlist being reordered draws every row at once, with a handle to drag and a button to
  // remove, as the footer of this same list: the header stays mounted (hidden meanwhile).
  const tail = editingSection
    ? <><ReorderRows songs={editingSection.songs} list={list as unknown as AnimatedRef<Animated.FlatList<SongRowItem>>} scrollOffset={scrollOffset} content={content} bottomInset={bottomInset} />{footer || null}</>
    : footer || undefined;
  // The native stack finds its content scroll view through the page's first child.
  // While reordering, the list doesn't claim the touch as it scrolls under a held row (React Native's
  // responder would, and that cancels the row's drag).
  return <Animated.FlatList ref={list} disableScrollViewPanResponder={editing} onContentSizeChange={onContentSizeChange} data={editing ? noEntries : entries} renderItem={renderItem}
    keyExtractor={entryKey} getItemLayout={getItemLayout} strictMode ListHeaderComponent={header} ListFooterComponent={tail}
    initialNumToRender={listBatch} maxToRenderPerBatch={listBatch} windowSize={listWindow}
    contentInsetAdjustmentBehavior="never" onScroll={onScroll} scrollEventThrottle={16}
    contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false} />;
}

const noEntries: SongListEntry[] = [];
const noTracks: readonly TrackSummary[] = [];

/** Rows below the screen whose covers are fetched ahead of a fling, and how many rows the screen moves before the next batch. */
const prefetchAhead = 40;
const prefetchStep = 20;
const prefetchConcurrency = 4;

type PrefetchJob = { id: string; uri: string; key: string; pixels: number };

/**
 * Fetches the covers of the rows below the screen before they scroll into view, at the rows'
 * size and under the same cache key as `Cover`, so a first fling finds them on the device
 * rather than starting a download per row as each one mounts. Skips the initial visible batch,
 * starts after the first frame, caps concurrent loads, and stops on unmount.
 */
function useCoverPrefetch(tracks: readonly TrackSummary[]) {
  const source = useArtworkSources();
  const done = useRef(new Set<string>());
  const queue = useRef<PrefetchJob[]>([]);
  const inFlight = useRef(0);
  const active = useRef(true);
  const lastFrom = useRef(listBatch);
  const run = useRef((_from: number) => {});

  const drain = useCallback(() => {
    while (active.current && inFlight.current < prefetchConcurrency && queue.current.length > 0) {
      const next = queue.current.shift()!;
      inFlight.current += 1;
      Image.loadAsync({ uri: next.uri, cacheKey: next.key }, { maxWidth: next.pixels, maxHeight: next.pixels })
        .then(
          image => { image.release(); },
          () => { done.current.delete(next.id); },
        )
        .finally(() => {
          inFlight.current -= 1;
          if (active.current) drain();
        });
    }
  }, []);

  run.current = (from: number) => {
    if (!active.current) return;
    const pixels = Math.round(rowCoverSize * PixelRatio.get());
    const start = Math.max(listBatch, from);
    lastFrom.current = start;
    const end = Math.min(tracks.length, start + prefetchAhead);
    for (let index = start; index < end; index++) {
      const artwork = tracks[index]?.album?.artwork;
      if (!artwork || done.current.has(artwork.id)) continue;
      const cover = source(artwork, rowCoverSize);
      if (!cover) continue;
      done.current.add(artwork.id);
      queue.current.push({ id: artwork.id, uri: cover.uri, key: cover.key, pixels });
    }
    drain();
  };

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      queue.current.length = 0;
    };
  }, []);

  // Wait until after the initial frame so off-screen prefetches never compete with visible rows.
  useEffect(() => {
    if (tracks.length <= listBatch) return;
    const frame = requestAnimationFrame(() => run.current(lastFrom.current));
    return () => {
      cancelAnimationFrame(frame);
      for (const item of queue.current) done.current.delete(item.id);
      queue.current.length = 0;
    };
  }, [tracks]);

  return run;
}
