import { useCallback, useMemo } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { ListSlot, NativeList } from '../../modules/lists';
import { useArtworkSources } from '../data/artwork';
import { useViewerId } from './viewerId';
import { useCollectionMarks } from '../downloads/DownloadsProvider';
import { collectionTile, coverArt, joinSections, railSection, titleSection } from '../native/browseList';
import { useListId } from '../native/nativeList';
import { useBrowseEvents, type BrowseTarget } from '../native/useBrowseList';
import { radii } from '../theme';
import { useCollectionActions } from './collectionActions';
import { gutter, railTileSize, useCollectionDim } from './shared';
import type { SongListPageProps, SongPageRail } from './SongListPage';
import { useSongListView } from './useSongListView';
import { useBrowseFrame } from './contentWidth';
import { wideRailTile } from './regularLayout';

export { shortListSeparatorEnd } from './songListItems';
export type { SongListPageProps, SongPageRail, SongPageSection } from './SongListPage';

/** The page draws the status bar's edge and the overscroll's fill inside the list (`edge`, the header's own fill). */
export const songListDrawsEdge = true;

/** Room above a cover rail section's title, matching `Pages.tsx`'s `styles.section` (`marginTop: 28`). */
const railSectionTop = 28;
/** Default cover width of a collection rail (`CollectionRail`). */
const railBaseSize = 131;

/**
 * A page of songs as one native list (`modules/lists` in list mode): the page's header, then each
 * section's songs (under its heading, a disc's, when it has one), then the footer, any cover rails
 * (as native `browseTitle` and `rail` cells, with no SwiftUI `Host` views to mount during a zoom),
 * and any trailing slot (`after`). The header, headings, footer and trailing content are React
 * Native (`ListSlot`), and the song rows and cover rails are the list's own UIKit cells: scrolling
 * runs no JavaScript and no React.
 */
export function SongListPage({ sections, header, footer, rails, after, onOpen, edge, bottomInset, inset, insetTrailing, onEndReached }: SongListPageProps) {
  const listId = useListId('songs');
  const source = useArtworkSources();
  const viewerId = useViewerId();
  const actionsFor = useCollectionActions();
  const collectionDim = useCollectionDim();
  const markOf = useCollectionMarks();
  const { fontScale } = useWindowDimensions();
  const { width, margins } = useBrowseFrame();

  const dimmedRails = useMemo(() => rails?.map(rail => ({
    ...rail,
    items: rail.items.map(collectionDim),
  })), [collectionDim, rails]);

  const builtRails = useMemo(() => {
    if (!dimmedRails?.length) return undefined;
    const size = railTileSize(railBaseSize, width, fontScale, wideRailTile);
    const parts = [];
    for (const rail of dimmedRails) {
      parts.push(titleSection(`title:${rail.id}`, {
        title: rail.title, top: railSectionTop,
        ...rail.onSeeAll ? { action: { title: 'See All', label: `See all ${rail.title.toLowerCase()}`, icon: 'chevron.right' } } : {},
      }, gutter));
      const tiles = rail.items.map(item => collectionTile(item, coverArt(item, size, radii.tile, source), { menu: true, mark: markOf(item), viewerId }));
      parts.push(railSection(`rail:${rail.id}`, tiles, size));
    }
    return joinSections(parts);
  }, [dimmedRails, fontScale, markOf, source, viewerId, width]);

  const targets = useMemo(() => {
    const map = new Map<string, BrowseTarget>();
    for (const rail of dimmedRails ?? []) {
      for (const item of rail.items) {
        if (!map.has(item.key)) map.set(item.key, { collection: item });
      }
    }
    return map;
  }, [dimmedRails]);
  const find = useCallback((key: string) => targets.get(key), [targets]);
  const railsByTitle = useMemo(() => new Map((rails ?? []).map((rail): [string, SongPageRail] => [`title:${rail.id}`, rail])), [rails]);
  const browse = useBrowseEvents(listId, {
    find,
    onOpen: onOpen ?? noop,
    actionsFor: target => target.collection ? actionsFor(target.collection) : [],
    onTitleAction: item => railsByTitle.get(item)?.onSeeAll?.(),
  });

  const view = useSongListView(sections, {
    listId, header: true, footer: Boolean(footer),
    extraSections: builtRails?.sections, extraItems: builtRails?.items, after: Boolean(after),
    inset, insetTrailing, bottomPadding: bottomInset, onEndReached,
    onBrowseAction: builtRails ? browse.onAction : undefined,
    onBrowseMenuRequest: builtRails ? browse.onMenuRequest : undefined,
  });
  if (!NativeList || !Slot) return null;
  return <View style={[styles.page, margins]}>
    <NativeList style={styles.page} {...view.listProps}>
      <Slot name="header" style={styles.slot}>{header}</Slot>
      {sections.map(section => section.heading
        && <Slot key={section.id} name={`heading:${section.id}`} style={styles.slot}>{section.heading}</Slot>)}
      {footer ? <Slot name="footer" style={styles.slot}>{footer}</Slot> : null}
      {after ? <Slot name="after" style={styles.slot}>{after}</Slot> : null}
      {edge ? <Slot name="edge" overlay reveal={edge.reveal} pointerEvents="none" style={styles.slot}>{edge.element}</Slot> : null}
    </NativeList>
    {view.menus}
  </View>;
}

const Slot = ListSlot;
const noop = () => undefined;

const styles = StyleSheet.create({
  page: { flex: 1 },
  // Laid out by React Native at the list's width, from its top; the list puts it where its section starts.
  slot: { position: 'absolute', top: 0, left: 0, right: 0 },
});
