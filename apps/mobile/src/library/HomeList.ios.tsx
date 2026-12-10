import { headingTitle, homeSectionTitled } from '@squirmy/client-core';
import type { HomeSection } from '@squirmy/contracts';
import { useCallback, useImperativeHandle, useMemo, useRef } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { ListSlot, Lists, NativeList, type ListSection, type ListSnapshot, type NativeListProps } from '../../modules/lists';
import { useArtworkSources } from '../data/artwork';
import { useViewerId } from './viewerId';
import { useRealtime } from '../data/realtime';
import { useCollectionMarks } from '../downloads/DownloadsProvider';
import { scrollEdgeFade, scrollEdgeReveal } from '../edgeStops';
import { BrowseItemCache, joinSections, playableFirst, titleSection } from '../native/browseList';
import { useListData, useListId } from '../native/nativeList';
import { useBrowseEvents, useListTheme, type BrowseTarget } from '../native/useBrowseList';
import { usePlaybackActions } from '../playback';
import { ScrollEdge } from '../ScrollEdge';
import { radii } from '../theme';
import { useCollectionActions } from './collectionActions';
import { useContentWidth } from './contentWidth';
import { homeRailHeading, recentlyAddedSection, serverPageTitle } from './homeHeading';
import { recentGrid } from './recentGrid';
import { homeRailItems, homeSeeAllPress, type HomeListProps } from './homeRails';
import { homeSongLimit } from './homeSeeAll';
import { useNativeSongRows } from './nativeSongRows';
import { readableTrailing, twoColumnWidth } from './regularLayout';
import { gutter, largeTextScale, railTileSize, songListInset, tapFeedback, useCollectionDim } from './shared';
import type { SongListProps } from './SongList';
import { shortListSeparatorEnd, songSwipes } from './songListItems';

export type { HomeListProps } from './homeRails';

/** Room above each section of Home. */
const sectionTop = 26;

/** Room above the recently played grid, which has no title: closer under the page's title than a section's title stands. */
const recentTop = 4;
/** Every rail's tiles, whatever they hold, so the rails line up as Apple Music's do: two and a part across a phone. */
const railTile = 146;
/** In a wide window, about how wide a rail's tiles are: as many as fit across the pane, filling it. */
const wideRailTile = 180;
const tileGap = 12;

/**
 * A rail's tiles' side. In a wide window (an iPad's pane) the rails fill it as Apple Music's
 * shelves do: whole tiles across it, edge to edge, rather than a phone's tiles that end midway.
 */
function railSize(width: number, fontScale: number): number {
  if (width < twoColumnWidth || fontScale >= largeTextScale) return railTileSize(railTile, width, fontScale);
  const room = width - gutter * 2;
  const columns = Math.max(3, Math.floor((room + tileGap) / (wideRailTile + tileGap)));
  return Math.floor((room - tileGap * (columns - 1)) / columns);
}

/**
 * Home on iOS: one native list (`modules/lists`, list mode). Each section is its title (with See
 * all where it leads somewhere), then a rail of tiles, a native collection view of its own that
 * scrolls sideways, or its first songs as song rows. Nothing in it is a React view but the page's
 * title and buttons (`header`, a `ListSlot`), so neither scrolling Home nor a rail runs React.
 */
export function HomeList({ handle, header, sections, link, onOpen, onTrackMenu, top, contentGap, bottomInset }: HomeListProps) {
  const listId = useListId('home');
  const theme = useListTheme();
  const source = useArtworkSources();
  const viewerId = useViewerId();
  const actionsFor = useCollectionActions();
  const collectionDim = useCollectionDim();
  const { offline } = useRealtime();
  const markOf = useCollectionMarks();
  const actions = usePlaybackActions();
  const { fontScale } = useWindowDimensions();
  const width = useContentWidth();
  useImperativeHandle(handle, () => ({ scrollToTop: animated => void Lists?.scrollToTop(listId, animated) }), [listId]);

  // Each songs section's first few, played with the rest of the section.
  const songSections = useMemo(() => sections.flatMap(section => {
    if (section.kind !== 'tracks') return [];
    const context = section.mix
      ? { type: 'mix' as const, id: section.mix.id, title: section.mix.name }
      : { type: 'other' as const, id: section.id, title: section.title };
    const songs: SongListProps = {
      tracks: section.tracks.slice(0, homeSongLimit), onTrackMenu: track => onTrackMenu(track), context,
      onPlay: start => actions.playTracks(section.tracks, { start, context }),
      onContinue: start => actions.continueFrom(section.tracks, start, context),
    };
    return [{ id: section.id, songs }];
  }), [actions, onTrackMenu, sections]);
  const rows = useNativeSongRows(songSections);

  /** Each rail's collections, dimmed for the viewer; offline, what plays first. */
  const rails = useMemo(() => new Map(sections.filter(section => section.kind !== 'tracks').map(section => {
    const items = homeRailItems(section, link).map(collectionDim);
    return [section.id, offline ? playableFirst(items) : items];
  })), [collectionDim, link, offline, sections]);

  const itemCache = useRef<BrowseItemCache | null>(null);
  itemCache.current ??= new BrowseItemCache();
  const { snapshot, data } = useMemo(() => {
    const cache = itemCache.current!;
    cache.begin();
    const parts = [{ sections: [{ id: 'header', kind: 'tiles' as const, items: [], slot: 'header' }] as ListSection[], items: {} }];
    for (const section of sections) {
      if (!homeSectionTitled(section)) {
        // It has no title: it leads the page, and its tiles say what they are.
        const recent = recentGrid(width, fontScale);
        const tiles = (rails.get(section.id) ?? []).slice(0, recent.limit).map(item =>
          cache.tile(`recent:${section.id}`, item, { size: recent.size, radius: radii.tile, source, mark: markOf(item), viewerId, menu: true, plain: true }));
        parts.push(cache.gridSection(`recent:${section.id}`, tiles, { columns: recent.columns, size: recent.size, inset: gutter, compact: true, top: recentTop }));
        continue;
      }
      const seeAll = homeSeeAllPress(section, { link, onOpen }, tapFeedback) !== undefined;
      // The server's titles are sentence case; iOS labels its headers in title case, on one line:
      // "Similar to <artist>" in the one font, the artist as written (`homeRailHeading`), and the
      // server's new music as the page it opens is named (`serverPageTitle`).
      const title = section.id === recentlyAddedSection ? serverPageTitle : headingTitle(homeRailHeading(section).title);
      // A list of songs' title ends where its rows do, so See All stays over them in a wide window.
      const titleEnd = section.kind === 'tracks' ? readableTrailing(width, songListInset, songListInset) + gutter - songListInset : gutter;
      parts.push(titleSection(`title:${section.id}`, {
        title, top: sectionTop,
        ...seeAll ? { action: { title: 'See All', label: `See all, ${title}`, icon: 'chevron.right' } } : {},
      }, gutter, titleEnd));
      const songs = rows.ids.get(section.id);
      if (section.kind === 'tracks') {
        // As a short list's (`SongList`): its separators stop short of the row's end. In a wide
        // window the rows stop at a readable width rather than cross it.
        if (songs?.length) {
          const trailing = readableTrailing(width, songListInset, songListInset);
          parts.push({ sections: [{
            id: `section:${section.id}`, kind: 'song', items: songs, inset: songListInset, separatorTrailing: shortListSeparatorEnd,
            ...trailing !== songListInset ? { insetTrailing: trailing } : {},
          }], items: {} });
        }
        continue;
      }
      const size = railSize(width, fontScale);
      const tiles = (rails.get(section.id) ?? []).map(item =>
        cache.tile(`rail:${section.id}`, item, { size, radius: radii.tile, source, mark: markOf(item), viewerId, menu: true, plain: true }));
      parts.push(cache.railSection(`rail:${section.id}`, tiles, size));
    }
    cache.finish();
    const built = joinSections(parts);
    return {
      snapshot: { sections: built.sections, bottomPadding: bottomInset, swipes: songSwipes, fullSwipe: ['leading'] } satisfies ListSnapshot,
      data: { ...built.items, ...rows.items },
    };
  }, [bottomInset, fontScale, link, markOf, onOpen, rails, rows.ids, rows.items, sections, source, viewerId, width]);
  useListData(listId, snapshot, data);

  // What a key names: a collection on a rail.
  const targets = useMemo(() => {
    const map = new Map<string, BrowseTarget>();
    for (const items of rails.values()) {
      for (const item of items) {
        if (!map.has(item.key)) map.set(item.key, { collection: item });
      }
    }
    return map;
  }, [rails]);
  const find = useCallback((key: string) => targets.get(key), [targets]);
  const sectionsById = useMemo(() => new Map(sections.map((section): [string, HomeSection] => [`title:${section.id}`, section])), [sections]);
  const browse = useBrowseEvents(listId, {
    find, onOpen,
    actionsFor: target => target.collection ? actionsFor(target.collection) : [],
    onTitleAction: item => {
      const section = sectionsById.get(item);
      if (section) homeSeeAllPress(section, { link, onOpen }, tapFeedback)?.();
    },
  });
  const { onAction: onSongAction, onMenuRequest: onSongMenuRequest, onVisibleRange: onSongVisibleRange } = rows;
  const onAction = useCallback<NativeListProps['onAction']>(event => {
    if (!onSongAction(event.nativeEvent)) browse.onAction(event);
  }, [browse, onSongAction]);
  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(event => {
    if (!onSongMenuRequest(event.nativeEvent)) browse.onMenuRequest(event);
  }, [browse, onSongMenuRequest]);
  const onVisibleRange = useCallback<NativeListProps['onVisibleRange']>(({ nativeEvent: { ranges } }) => onSongVisibleRange(ranges), [onSongVisibleRange]);

  if (!NativeList || !ListSlot) return null;
  return <View style={styles.page}>
    <NativeList style={styles.page} listId={listId} layoutMode="list" theme={theme} headerMode="clip" homeRequest={0}
      onAction={onAction} onMenuRequest={onMenuRequest} onVisibleRange={onVisibleRange} onMove={noop} onRest={noop}>
      <ListSlot name="header" style={styles.slot}><View style={{ paddingTop: top + contentGap }}>{header}</View></ListSlot>
      <ListSlot name="edge" overlay reveal={scrollEdgeReveal(top, scrollEdgeFade, contentGap)} pointerEvents="none" style={styles.slot}>
        <View style={{ height: top + scrollEdgeFade }}><ScrollEdge solid={top} fade={scrollEdgeFade} contentGap={contentGap} /></View>
      </ListSlot>
    </NativeList>
    {rows.menus}
  </View>;
}

const noop = () => undefined;

const styles = StyleSheet.create({
  page: { flex: 1 },
  slot: { position: 'absolute', top: 0, left: 0, right: 0 },
});
