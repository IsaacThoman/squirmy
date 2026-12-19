import { homeSectionTitled } from '@squirmy/client-core';
import type { HomeSection } from '@squirmy/contracts';
import { memo, useCallback, useImperativeHandle, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedRef, useAnimatedScrollHandler } from 'react-native-reanimated';
import { SectionHeader, Text, gutter, listPressDelay, shape, state, type as typography, useM3Colors, withAlpha } from '../material';
import { useMenuSheet } from '../MenuSheet';
import { usePlaybackActions } from '../playback';
import { unavailableOpacity } from '../theme';
import { CollectionRow, CollectionTile, type RowAction } from './BrowseControls';
import { useCollectionActions } from './collectionActions';
import { collectionLabel } from './collectionLabel';
import { homeRailHeading } from './homeHeading';
import { homeRailItems, homeRailSize, homeSeeAllPress, type HomeListProps } from './homeRails';
import { homeSongLimit } from './homeSeeAll';
import { MixCarousel } from './MixCarousel';
import { CollectionCover, largeTextScale, railTileSize, songListInset, tapFeedback, useCollectionDim, type Collection } from './shared';
import { SongList } from './SongList';
import { ZoomLink, ZoomSource } from './ZoomLink';

/** Jump back in shows at most this many cards, two to a row (one at accessibility text sizes). */
const quickLimit = 8;
const quickGap = 8;
const quickHeight = 56;
const quickPadding = 4;
/** The least room a card's title needs beside its cover, at the default text size: a long word stays whole. */
const quickTextRoom = 76;
/** Between a rail's tiles. */
const railGap = 12;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
/** A card eases down a little while pressed: a CSS transition Reanimated runs on the UI thread, no shared value per card. */
const pressScale = { transitionProperty: 'transform', transitionDuration: 160, transitionTimingFunction: 'ease-out' } as const;

/**
 * One of Jump back in's cards: the cover flush with the card's start (inset for artists or large text),
 * the title beside it, on `surfaceContainerHigh`. A long press shows its menu.
 */
function QuickCardButton({ item, width, inset, actions, onPress, onTouchStart }: {
  item: Collection; width: number; inset: boolean; actions: readonly RowAction[]; onPress?: () => void; onTouchStart?: () => void;
}) {
  const colors = useM3Colors();
  const menu = useMenuSheet();
  const margin = item.round ? 8 : inset ? quickPadding : 0;
  const size = quickHeight - 2 * margin;
  const radius = item.round ? size / 2 : inset ? shape.small : 0;
  const [pressed, setPressed] = useState(false);
  return <AnimatedPressable accessibilityRole="button" accessibilityLabel={collectionLabel(item)} onPress={onPress} onTouchStart={onTouchStart}
    onLongPress={actions.length ? () => menu.open(item.title, actions) : undefined}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)} unstable_pressDelay={listPressDelay}
    android_ripple={{ color: withAlpha(colors.onSurface, state.pressed * 1.6), foreground: true }}
    style={[styles.quick, { width, backgroundColor: colors.surfaceContainerHigh }, pressScale, { transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
    <ZoomSource radius={radius} style={[styles.quickCover, { width: size, height: size, borderRadius: radius, marginHorizontal: margin }, item.dim && styles.dim]}>
      <CollectionCover item={item} size={size} radius={0} />
    </ZoomSource>
    <Text variant="titleSmall" numberOfLines={2} color={item.dim ? withAlpha(colors.onSurface, 0.6) : colors.onSurface} style={styles.quickTitle}>{item.title}</Text>
    {menu.sheet}
  </AnimatedPressable>;
}

/**
 * Jump back in (a section without a title): what to pick up again, at a glance, as a grid of
 * compact cards at the top of Home, as Google's apps lead with their shortcuts.
 */
const QuickGrid = memo(function QuickGrid({ section, link }: { section: HomeSection } & Pick<HomeListProps, 'link'>) {
  const { width, fontScale } = useWindowDimensions();
  const collectionDim = useCollectionDim();
  const actionsFor = useCollectionActions();
  const items = useMemo(() => homeRailItems(section, link).slice(0, quickLimit).map(collectionDim), [collectionDim, link, section]);
  // When wrapped rows can grow past the cover, inset the art evenly. Let the text
  // set the row height so a single-line title still fits the same compact card.
  const inset = (typography.titleSmall.lineHeight * fontScale + quickPadding) * 2 > quickHeight;
  // One to a row where two would leave the title too little room: large text, a narrow phone.
  const twoWide = Math.floor((width - gutter * 2 - quickGap) / 2);
  const columns = fontScale >= largeTextScale || twoWide - quickHeight - 20 < quickTextRoom * fontScale ? 1 : 2;
  const cardWidth = columns === 2 ? twoWide : width - gutter * 2;
  return <View style={styles.quickGrid}>
    {items.map(item => <ZoomLink key={item.key} href={item.href} preview={item.preview}>
      <QuickCardButton item={item} width={cardWidth} inset={inset} actions={actionsFor(item)} />
    </ZoomLink>)}
  </View>;
});

const railKey = (item: Collection) => item.key;
/** The section whose mixes Home shows in a carousel (`MixCarousel`) rather than a rail. */
const madeForYou = 'made-for-you';
const RailGap = () => <View style={styles.railGap} />;

/**
 * A rail with a single collection (a Wantlist of one): a list row, as a song row is placed,
 * rather than one tile with the rest of the width empty after it.
 */
const SingleRow = memo(function SingleRow({ item: base }: { item: Collection }) {
  const collectionDim = useCollectionDim();
  const actionsFor = useCollectionActions();
  const item = collectionDim(base);
  return <View style={styles.single}>
    <CollectionRow title={item.title} subtitle={item.subtitle} size={56} dim={item.dim}
      cover={<CollectionCover item={item} size={56} radius={item.round ? 28 : shape.small} />} href={item.href} preview={item.preview} actions={actionsFor(item)} />
  </View>;
});

/**
 * A rail of tiles that flings sideways. Every tile is the same width, so the list places them
 * without measuring, and keeps a screen's worth either side of what shows.
 */
const Rail = memo(function Rail({ items, size: baseSize }: { items: readonly Collection[]; size: number }) {
  const { width, fontScale } = useWindowDimensions();
  const size = railTileSize(baseSize, width, fontScale);
  const collectionDim = useCollectionDim();
  const actionsFor = useCollectionActions();
  const data = useMemo(() => items.map(collectionDim), [items, collectionDim]);
  const renderItem = useCallback(({ item }: { item: Collection }) => (
    <CollectionTile title={item.title} subtitle={item.subtitle} size={size} dim={item.dim}
      cover={<CollectionCover item={item} size={size} radius={item.round ? size / 2 : shape.medium} />} href={item.href} preview={item.preview} actions={actionsFor(item)} />
  ), [actionsFor, size]);
  const getItemLayout = useCallback((_: unknown, index: number) => ({ length: size + railGap, offset: gutter + (size + railGap) * index, index }), [size]);
  const visible = Math.ceil(width / (size + railGap)) + 1;
  return <FlatList horizontal data={data} renderItem={renderItem} keyExtractor={railKey} ItemSeparatorComponent={RailGap}
    getItemLayout={getItemLayout} initialNumToRender={visible} maxToRenderPerBatch={visible} windowSize={3}
    showsHorizontalScrollIndicator={false} contentContainerStyle={styles.railContent} />;
});

/**
 * One section of Home: its title (titleLarge, emphasized, with See all where it leads
 * somewhere), then a rail of tiles (Made for you's a carousel, a single collection a row) or a
 * few songs, whose rows show a heart only on the liked ones. Drawn again only when its section changes.
 */
const HomeRail = memo(function HomeRail({ section, link, onOpen, onTrackMenu }: { section: HomeSection } & Pick<HomeListProps, 'link' | 'onOpen' | 'onTrackMenu'>) {
  const actions = usePlaybackActions();
  const items = useMemo(() => homeRailItems(section, link), [link, section]);
  const tracks = useMemo(() => section.kind === 'tracks' ? section.tracks.slice(0, homeSongLimit) : [], [section]);
  const context = section.kind === 'tracks' && section.mix
    ? { type: 'mix' as const, id: section.mix.id, title: section.mix.name }
    : { type: 'other' as const, id: section.id, title: section.title };
  const seeAll = homeSeeAllPress(section, { link, onOpen }, tapFeedback);
  return <View style={styles.homeSection}>
    <SectionHeader {...homeRailHeading(section)} actionLabel={seeAll ? 'See all' : undefined} onAction={seeAll} />
    {section.kind !== 'tracks' && (section.id === madeForYou
      ? <MixCarousel items={items} />
      : items.length === 1 ? <SingleRow item={items[0]!} /> : <Rail items={items} size={homeRailSize(section)} />)}
    {section.kind === 'tracks' && <View style={styles.trackList}>
      <SongList tracks={tracks} onTrackMenu={track => onTrackMenu(track)} context={context} quietHearts
        onPlay={start => actions.playTracks(section.tracks, { start, context })}
        onContinue={start => actions.continueFrom(section.tracks, start, context)} />
    </View>}
  </View>;
});

export type { HomeListProps } from './homeRails';

const sectionKey = (section: HomeSection) => section.id;

/**
 * Home on Android: the large title (`header`), Jump back in's cards, then each section's rail or
 * songs, in a virtualized list whose position the top app bar follows on the UI thread
 * (`scrollY`), mounting below-the-fold rails lazily after the first frame. On iOS a native list
 * draws them (`HomeList.ios.tsx`).
 */
export function HomeList({ handle, header, sections, link, onOpen, onTrackMenu, top, contentGap, bottomInset, scrollY }: HomeListProps) {
  const list = useAnimatedRef<Animated.FlatList<HomeSection>>();
  const onScroll = useAnimatedScrollHandler(event => {
    if (scrollY) scrollY.value = event.contentOffset.y;
  });
  useImperativeHandle(handle, () => ({ scrollToTop: animated => list.current?.scrollToOffset({ offset: 0, animated }) }), [list]);
  const renderSection = useCallback(({ item: section }: { item: HomeSection }) => (
    homeSectionTitled(section)
      ? <HomeRail section={section} link={link} onOpen={onOpen} onTrackMenu={onTrackMenu} />
      : <QuickGrid section={section} link={link} />
  ), [link, onOpen, onTrackMenu]);
  const contentStyle = useMemo(() => ({ paddingTop: top + contentGap, paddingBottom: bottomInset }), [bottomInset, contentGap, top]);
  return <Animated.FlatList ref={list} data={sections} renderItem={renderSection} keyExtractor={sectionKey} strictMode
    ListHeaderComponent={header} initialNumToRender={3} windowSize={5} maxToRenderPerBatch={3}
    onScroll={onScroll} scrollEventThrottle={16} contentInsetAdjustmentBehavior="never"
    contentContainerStyle={contentStyle} showsVerticalScrollIndicator={false} />;
}

const styles = StyleSheet.create({
  dim: { opacity: unavailableOpacity },
  homeSection: { marginTop: 24 },
  trackList: { marginHorizontal: songListInset },
  single: { marginHorizontal: songListInset },
  railContent: { paddingHorizontal: gutter },
  railGap: { width: railGap },
  quickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: quickGap, paddingHorizontal: gutter, marginTop: 4 },
  quick: { minHeight: quickHeight, borderRadius: shape.medium, overflow: 'hidden', flexDirection: 'row', alignItems: 'center' },
  quickCover: { overflow: 'hidden' },
  quickTitle: { flex: 1, paddingStart: 12, paddingEnd: 8, paddingVertical: quickPadding },
});
