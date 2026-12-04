import { homeSectionTitled } from '@squirmy/client-core';
import type { HomeSection, StationSummary } from '@squirmy/contracts';
import { useCallback, useImperativeHandle, useMemo } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { ListSlot, Lists, NativeList, type ListSection, type ListSnapshot, type NativeListProps } from '../../modules/lists';
import { useArtworkSources } from '../data/artwork';
import { useCollectionMarks } from '../downloads/DownloadsProvider';
import { scrollEdgeFade, scrollEdgeReveal } from '../edgeStops';
import { coverArt, collectionTile, gridSection, joinSections, railSection, stationKey, stationTile, titleSection } from '../native/browseList';
import { useListData, useListId } from '../native/nativeList';
import { useBrowseEvents, useListTheme, type BrowseTarget } from '../native/useBrowseList';
import { usePlaybackActions } from '../playback';
import { ScrollEdge } from '../ScrollEdge';
import { radii } from '../theme';
import { useCollectionActions } from './collectionActions';
import { homeRailItems, homeRailSize, homeSeeAllPress, type HomeListProps } from './homeRails';
import { homeSongLimit } from './homeSeeAll';
import { useNativeSongRows } from './nativeSongRows';
import { stationSubtitle } from './pageText';
import { gutter, largeTextScale, railTileSize, songListInset, tapFeedback, useCollectionDim, type Collection } from './shared';
import type { SongListProps } from './SongList';
import { shortListSeparatorEnd, songSwipes } from './songListItems';

export type { HomeListProps } from './homeRails';

/** Room above each section of Home. */
const sectionTop = 26;

/** Jump back in is a grid of pills, two to a row (one at accessibility sizes), at most this many: what to pick up again, at a glance. */
const pillLimit = 8;
/** A pill's cover, as `BrowseMetrics.pillHeight` draws it; between pills (`pillGap`). */
const pillCover = 56;
const pillGap = 8;
/** Room above the pills, which have no title: closer under the page's title than a section's title stands. */
const pillTop = 8;

/**
 * Home on iOS: one native list (`modules/lists`, list mode). Each section is its title (with See
 * all where it leads somewhere), then a rail of tiles, a native collection view of its own that
 * scrolls sideways, or its first songs as song rows. Nothing in it is a React view but the page's
 * title and buttons (`header`, a `ListSlot`), so neither scrolling Home nor a rail runs React.
 */
export function HomeList({ handle, header, sections, link, onOpen, onTrackMenu, stations, top, contentGap, bottomInset }: HomeListProps) {
  const listId = useListId('home');
  const theme = useListTheme();
  const source = useArtworkSources();
  const actionsFor = useCollectionActions();
  const collectionDim = useCollectionDim();
  const markOf = useCollectionMarks();
  const actions = usePlaybackActions();
  const { width, fontScale } = useWindowDimensions();
  useImperativeHandle(handle, () => ({ scrollToTop: animated => void Lists?.scrollToTop(listId, animated) }), [listId]);

  // Each songs section's first few, played with the rest of the section.
  const songSections = useMemo(() => sections.flatMap(section => {
    if (section.kind !== 'tracks') return [];
    const context = { type: 'other' as const, id: section.id, title: section.title };
    const songs: SongListProps = {
      tracks: section.tracks.slice(0, homeSongLimit), onTrackMenu: track => onTrackMenu(track), context,
      onPlay: start => actions.playTracks(section.tracks, { start, context }),
      onContinue: start => actions.continueFrom(section.tracks, start, context),
    };
    return [{ id: section.id, songs }];
  }), [actions, onTrackMenu, sections]);
  const rows = useNativeSongRows(songSections);

  /** Each rail's collections, dimmed for the viewer, and its stations. */
  const rails = useMemo(() => new Map(sections.filter(section => section.kind !== 'tracks').map(section => [section.id,
    homeRailItems(section, link).map(item => 'preset' in item ? item : collectionDim(item))])), [collectionDim, link, sections]);

  const { snapshot, data } = useMemo(() => {
    const parts = [{ sections: [{ id: 'header', kind: 'tiles' as const, items: [], slot: 'header' }] as ListSection[], items: {} }];
    for (const section of sections) {
      if (!homeSectionTitled(section)) {
        // Square covers fill the pill's start, its corners clipping them; round ones stay round.
        // It has no title: the pills say what they are, and it leads the page. At accessibility
        // text sizes one to a row, as the grids drop a column, so a title wraps into words.
        const columns = fontScale >= largeTextScale ? 1 : 2;
        const pillWidth = Math.floor((width - gutter * 2 - pillGap * (columns - 1)) / columns);
        const pills = (rails.get(section.id) ?? []).slice(0, pillLimit).map(item => 'preset' in item
          ? stationTile(item, {
            size: pillCover, radius: 0, subtitle: stationSubtitle(stations, item.id), offline: stations.offline, starting: stations.starting,
          }, source)
          : collectionTile(item, coverArt(item, pillCover, 0, source), { menu: true, mark: markOf(item) }));
        parts.push(gridSection(`pills:${section.id}`, pills, { columns, size: pillWidth, inset: gutter, pill: true, top: pillTop }));
        continue;
      }
      const seeAll = homeSeeAllPress(section, { link, onOpen }, tapFeedback) !== undefined;
      parts.push(titleSection(`title:${section.id}`, {
        title: section.title, top: sectionTop,
        ...seeAll ? { action: { title: 'See all', label: `See all ${section.title.toLowerCase()}`, icon: 'chevron.right' } } : {},
      }, gutter));
      const songs = rows.ids.get(section.id);
      if (section.kind === 'tracks') {
        // As a short list's (`SongList`): its separators stop short of the row's end.
        if (songs?.length) {
          parts.push({ sections: [{ id: `section:${section.id}`, kind: 'song', items: songs, inset: songListInset, separatorTrailing: shortListSeparatorEnd }], items: {} });
        }
        continue;
      }
      const size = railTileSize(homeRailSize(section), width, fontScale);
      const tiles = (rails.get(section.id) ?? []).map(item => 'preset' in item
        ? stationTile(item, {
          size, radius: radii.tile, subtitle: stationSubtitle(stations, item.id), offline: stations.offline, starting: stations.starting,
        }, source)
        : collectionTile(item, coverArt(item, size, radii.tile, source), { menu: true, mark: markOf(item) }));
      parts.push(railSection(`rail:${section.id}`, tiles, size));
    }
    const built = joinSections(parts);
    return {
      snapshot: { sections: built.sections, bottomPadding: bottomInset, swipes: songSwipes, fullSwipe: ['leading'] } satisfies ListSnapshot,
      data: { ...built.items, ...rows.items },
    };
  }, [bottomInset, fontScale, link, markOf, onOpen, rails, rows.ids, rows.items, sections, source, stations, width]);
  useListData(listId, snapshot, data);

  // What a key names: a collection on a rail, or a station, which plays rather than opens.
  const targets = useMemo(() => {
    const map = new Map<string, BrowseTarget>();
    for (const items of rails.values()) {
      for (const item of items) {
        if ('preset' in item) map.set(stationKey(item.id), { onPress: () => { tapFeedback(); void stations.play(item as StationSummary); } });
        else if (!map.has(item.key)) map.set(item.key, { collection: item as Collection });
      }
    }
    return map;
  }, [rails, stations]);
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
  const onAction = useCallback<NativeListProps['onAction']>(event => {
    if (!rows.onAction(event.nativeEvent)) browse.onAction(event);
  }, [browse, rows]);
  const onMenuRequest = useCallback<NativeListProps['onMenuRequest']>(event => {
    if (!rows.onMenuRequest(event.nativeEvent)) browse.onMenuRequest(event);
  }, [browse, rows]);
  const onVisibleRange = useCallback<NativeListProps['onVisibleRange']>(({ nativeEvent: { ranges } }) => rows.onVisibleRange(ranges), [rows]);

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
