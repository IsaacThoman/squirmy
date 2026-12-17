import { formatTotalDuration } from '@squirmy/client-core';
import type { Artwork, TrackSummary } from '@squirmy/contracts';
import { useCallback, type ComponentPropsWithRef, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type FlatListProps, type ScrollView } from 'react-native';
import Animated, { Extrapolation, interpolate, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { playActions } from '../../library/albumActions';
import type { RowAction } from '../../library/BrowseControls';
import { heartButton } from '../../library/heart';
import type { TrackActionOptions } from '../../library/trackActions';
import { useTvAccessibility } from '../appearance';
import { ArtworkBackdrop } from '../ArtworkBackdrop';
import { SystemButton } from '../Button';
import { songCountSentence } from '../format';
import { artworkInk, ArtworkSurface } from '../ink';
import { libraryActionLabel } from '../menuModel';
import { rowsMenu } from '../menus';
import { OfflineMark } from '../OfflineMark';
import { SongRow } from '../SongRow';
import { colors, tv, type } from '../theme';
import { MoreSpinner } from './CollectionGrid';

export const artSize = 800;

type StageProps = {
  art: ReactElement;
  backdrop: Artwork | null;
};

/** One vertical scroller. FlatList supplies its window of cells as children and attaches its ref here. */
function TrackScroll({ art, scrollY, children, below, ...props }: ComponentPropsWithRef<typeof ScrollView> & {
  art: ReactElement; scrollY: SharedValue<number>; below?: ReactNode;
}) {
  const { reduceMotion } = useTvAccessibility();
  const trackStageHeight = useSharedValue(0);
  const artColumnHeight = useSharedValue(0);
  const pinned = useAnimatedStyle(() => {
    const maxPin = Math.max(0, trackStageHeight.value - artColumnHeight.value);
    const translateY = maxPin > 0 ? interpolate(scrollY.value, [0, maxPin], [0, maxPin], Extrapolation.CLAMP) : 0;
    const scale = reduceMotion ? 1 : interpolate(scrollY.value, [0, 320], [1, 0.96], Extrapolation.CLAMP);
    return { transform: [{ translateY }, { scale }] };
  });
  return <Animated.ScrollView {...props} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} scrollEventThrottle={16}>
    <View style={styles.stage} onLayout={event => { trackStageHeight.value = event.nativeEvent.layout.height; }}>
      <Animated.View pointerEvents="none" style={pinned} onLayout={event => { artColumnHeight.value = event.nativeEvent.layout.height; }}>
        {art}
      </Animated.View>
      <View style={styles.column}>{children}</View>
    </View>
    {below}
  </Animated.ScrollView>;
}

type SongList = Pick<FlatListProps<TrackSummary>, 'data' | 'renderItem' | 'keyExtractor' | 'ListHeaderComponent' | 'ListFooterComponent' | 'onEndReached'>;

/** The album's full-width shelves follow the measured stage, so the cover leaves with the last track. */
export function TrackStagePage({ art, backdrop, children, below, list }: StageProps & {
  children?: ReactNode; below?: ReactNode; list?: SongList;
}) {
  const { height } = useWindowDimensions();
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler(event => { scrollY.value = event.contentOffset.y; });
  return <View style={styles.page}>
    <ArtworkBackdrop artwork={backdrop} />
    <ArtworkSurface>
      {list ? <Animated.FlatList {...list} style={[styles.scroll, { height }]} onScroll={onScroll}
        renderScrollComponent={props => <TrackScroll {...props} art={art} scrollY={scrollY} />}
        onEndReachedThreshold={2} initialNumToRender={10} maxToRenderPerBatch={8} windowSize={7} removeClippedSubviews={false} />
        : <TrackScroll art={art} scrollY={scrollY} onScroll={onScroll} style={styles.scroll} below={below}>{children}</TrackScroll>}
      <OfflineMark />
    </ArtworkSurface>
  </View>;
}

/** Keep the server's total when available. A partial page only knows a lower bound. */
export function trackFacts(tracks: readonly TrackSummary[], durationMs?: number | null, hasMore = false) {
  if (!tracks.length) return null;
  const count = songCountSentence(tracks.length, hasMore);
  const duration = durationMs || tracks.reduce((sum, track) => sum + track.durationMs, 0);
  if (duration <= 0) return count;
  const length = formatTotalDuration(duration);
  return `${count} · ${hasMore && !durationMs ? `${length} so far` : length}`;
}

type Props = StageProps & {
  title: string;
  credit?: string;
  facts?: string;
  durationMs?: number;
  hasMore?: boolean;
  /** Who added each song, in a collaborative playlist. */
  addedBy?: readonly (string | null | undefined)[];
  buttons?: ReactNode;
  description?: string | null;
  tracks: readonly TrackSummary[];
  keys?: readonly string[];
  rowMenu?: (index: number) => TrackActionOptions | undefined;
  onPlay: (index: number) => void;
  onEndReached?: () => void;
  loadingMore?: boolean;
  empty?: ReactNode;
};

export function TrackListPage({ art, backdrop, title, credit, facts, durationMs, hasMore, addedBy, buttons, description, tracks, keys, rowMenu, onPlay, onEndReached, loadingMore = false, empty }: Props) {
  const renderItem = useCallback(({ item: track, index }: { item: TrackSummary; index: number }) => <SongRow track={track} cover
    subtitle={track.artistCredit} addedBy={addedBy?.[index]} menu={rowMenu?.(index)} onPress={() => onPlay(index)} />, [addedBy, onPlay, rowMenu]);
  const keyExtractor = useCallback((track: TrackSummary, index: number) => keys?.[index] ?? `${track.id}:${index}`, [keys]);
  const count = trackFacts(tracks, durationMs, hasMore);
  return <TrackStagePage art={art} backdrop={backdrop} list={{
    data: tracks, renderItem, keyExtractor, onEndReached,
    ListHeaderComponent: <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>{title}</Text>
      {credit ? <Text style={styles.credit} numberOfLines={1}>{credit}</Text> : null}
      {facts ? <Text style={styles.facts} numberOfLines={2}>{facts}</Text> : null}
      {count ? <Text style={styles.count}>{count}</Text> : null}
      {buttons ? <View style={styles.buttons}>{buttons}</View> : null}
      {description ? <Text style={styles.description} numberOfLines={3}>{description}</Text> : null}
      {!tracks.length && empty}
    </View>,
    ListFooterComponent: <MoreSpinner loading={loadingMore} />,
  }} />;
}

export function SaveButton({ liked, name, failure, onPress }: {
  liked: boolean; name: string; failure?: boolean; onPress: () => void;
}) {
  const heart = heartButton(liked, name, failure);
  return <SystemButton icon={heart.icon} tint={heart.failed ? colors.danger : heart.selected ? colors.liked : undefined}
    accessibilityLabel={heart.failed ? heart.label : libraryActionLabel(heart.selected, name)} onPress={onPress} />;
}

export function ListButtons({ title, songs, playable, play, enqueue, more, extra, busy }: {
  title: string; songs: boolean; playable: boolean; play: (shuffle: boolean) => void; enqueue: (placement: 'next' | 'last') => void;
  more?: readonly RowAction[]; extra?: ReactNode; busy?: 'play' | 'shuffle' | null;
}) {
  const rows = [...playActions(playable, { play, enqueue }).slice(2), ...more ?? []];
  return <>
    {songs && <SystemButton label={busy === 'play' ? 'Loading…' : 'Play'} icon="play.fill" prominent disabled={!playable} onPress={() => play(false)} />}
    {songs && <SystemButton icon="shuffle" accessibilityLabel={busy === 'shuffle' ? 'Loading…' : 'Shuffle'} disabled={!playable} onPress={() => play(true)} />}
    {extra}
    {rows.length > 0 && <SystemButton icon="ellipsis" accessibilityLabel={`More options for ${title}`} menu={rowsMenu(rows)} />}
  </>;
}

export function ListEmptyMessage({ title, description }: { title: string; description: string }) {
  return <View style={styles.empty}>
    <Text style={styles.emptyTitle}>{title}</Text>
    <Text style={styles.emptyText}>{description}</Text>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  scroll: { overflow: 'visible' },
  content: { paddingTop: tv.pushedTop, paddingBottom: 120 },
  stage: { flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: tv.gutter, gap: 80, marginBottom: tv.shelfGap },
  column: { flex: 1, marginHorizontal: -30 },
  header: { paddingHorizontal: 30, paddingTop: 10, marginBottom: 24 },
  title: { ...type.collectionTitle, color: artworkInk.text },
  credit: { ...type.title3, fontWeight: '500', color: artworkInk.secondary, marginTop: 6 },
  facts: { ...type.callout, color: artworkInk.secondary, marginTop: 14 },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 24, marginTop: 36 },
  description: { ...type.callout, color: artworkInk.secondary, marginTop: 28 },
  count: { ...type.body, color: artworkInk.secondary, marginTop: 8 },
  empty: { marginTop: 60, gap: 12 },
  emptyTitle: { ...type.title3, color: artworkInk.text },
  emptyText: { ...type.body, color: artworkInk.secondary },
});
