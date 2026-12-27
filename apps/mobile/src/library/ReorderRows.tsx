import type { TrackSummary } from '@squirmy/contracts';
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, useNativeGesture, usePanGesture, type NativeGesture } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  measure, scrollTo, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useFrameCallback, useSharedValue, withSpring,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { appBar, elevation, haptics, motion, shape, type as typeScale, useM3Colors, withAlpha } from '../material';
import { Cover, Icon } from '../ui';
import { edgeScrollStep, heldRow, rowShift } from './reorder';
import type { SongListProps } from './SongList';

/**
 * A playlist while it is reordered (Android): a virtualized `Animated.FlatList` with a single
 * shared drag state across all visible rows (mirroring Android `QueuePage.tsx`). Pressing a row's
 * handle lifts it (elevation level 3, 3% larger, on `surfaceContainerHigh`, with Android's drag
 * haptic); it follows the finger on the UI thread while neighbouring rows make room on a spring,
 * and the list auto-scrolls while the row is held near its top or bottom edge. Letting go moves
 * the item (`playlist.onMove`); TalkBack moves a row via the handle's increment/decrement actions.
 */

const rowHeight = 64;
/** How much larger a lifted row is drawn. */
const liftScale = 1.03;
/** How close to an edge, in dp, a held row starts the list scrolling, and how fast at the edge. */
const edgeZone = 96;
const edgeSpeed = 14;
/** Virtualized rendering window while reordering. */
const reorderInitialBatch = 14;
const reorderBatch = 12;
const reorderWindow = 9;

type ReorderItem = { track: TrackSummary; itemId: string; index: number };

const reorderKey = (item: ReorderItem) => item.itemId;
const reorderItemLayout = (_data: ArrayLike<ReorderItem> | null | undefined, index: number) => ({
  length: rowHeight,
  offset: rowHeight * index,
  index,
});

type ReorderMotion = {
  scrollGesture: NativeGesture;
  from: SharedValue<number>;
  destination: SharedValue<number>;
  offset: SharedValue<number>;
  translation: SharedValue<number>;
  finger: SharedValue<number>;
  dragScroll: SharedValue<number>;
  dragVersion: SharedValue<number>;
  currentVersion: SharedValue<number>;
  lastIndex: SharedValue<number>;
};

type ReorderHandlers = {
  onLift: (itemId: string) => void;
  onDropStart: () => void;
  onCommit: (itemId: string, index: number) => void;
  onRemove: (itemId: string) => void;
};

const ReorderMotionContext = createContext<ReorderMotion | null>(null);
const ReorderHandlersContext = createContext<ReorderHandlers | null>(null);

/** How tall a list's content is, which a held row needs to know how far it can scroll the list: pass `onContentSizeChange` to the list. */
export function useListContentHeight() {
  const content = useSharedValue(0);
  const onContentSizeChange = useCallback((_width: number, height: number) => {
    content.value = height;
  }, [content]);
  return { content, onContentSizeChange };
}

/**
 * The rows of a playlist being reordered, rendered in a virtualized `Animated.FlatList` so huge
 * playlists mount only the visible screen's rows and gesture recognizers instead of thousands.
 */
export function ReorderRows({ songs, header, footer, scrollOffset, bottomInset }: {
  songs: SongListProps;
  header?: ReactElement;
  footer?: ReactElement | false;
  scrollOffset: SharedValue<number>;
  /** What covers the list's bottom (the mini-player and navigation bar); the page's top app bar covers its top. */
  bottomInset: number;
}) {
  const coveredTop = useSafeAreaInsets().top + appBar.small;
  const playlist = songs.playlist!;
  const { itemIds } = playlist;
  const list = useAnimatedRef<Animated.FlatList<ReorderItem>>();
  const { content, onContentSizeChange } = useListContentHeight();
  const scrollGesture = useNativeGesture();

  const version = useOrderVersion(itemIds);
  const motionState: ReorderMotion = {
    scrollGesture,
    from: useSharedValue(-1),
    destination: useSharedValue(-1),
    offset: useSharedValue(0),
    translation: useSharedValue(0),
    finger: useSharedValue(Number.NaN),
    dragScroll: useSharedValue(0),
    dragVersion: useSharedValue(-1),
    currentVersion: useSharedValue(version),
    lastIndex: useSharedValue(itemIds.length - 1),
  };
  const motionRef = useRef(motionState);
  const m = motionRef.current;
  const { from, destination, offset, translation, finger, dragScroll, dragVersion, currentVersion, lastIndex } = m;

  useLayoutEffect(() => {
    currentVersion.value = version;
    lastIndex.value = itemIds.length - 1;
  }, [currentVersion, itemIds.length, lastIndex, version]);

  useEffect(() => {
    scrollOffset.value = 0;
  }, [scrollOffset]);

  const [liftedId, setLiftedId] = useState<string | null>(null);
  const latest = useRef({ playlist, version });
  latest.current = { playlist, version };

  // Active only while a row is held: scrolls near the edges and keeps the held row under the finger.
  const autoScroll = useFrameCallback(() => {
    if (from.value < 0 || dragVersion.value !== currentVersion.value) return;
    const box = measure(list);
    if (!box) return;
    const top = box.pageY;
    const height = box.height;
    const y = finger.value - top;
    const step = edgeScrollStep(y, coveredTop + edgeZone, height - bottomInset - edgeZone, edgeZone, edgeSpeed);
    if (!step) return;
    const max = Math.max(0, content.value - height);
    const next = Math.max(0, Math.min(max, scrollOffset.value + step));
    if (next === scrollOffset.value) return;
    dragScroll.value += next - scrollOffset.value;
    scrollOffset.value = next;
    scrollTo(list, 0, next, false);
    const held = heldRow(from.value, translation.value + dragScroll.value, lastIndex.value, rowHeight);
    offset.value = held.offset;
    if (held.destination !== destination.value) {
      destination.value = held.destination;
      scheduleOnRN(haptics.segmentTick);
    }
  }, false);

  const autoScrollRef = useRef(autoScroll);
  autoScrollRef.current = autoScroll;

  const release = useCallback(() => {
    autoScrollRef.current.setActive(false);
    from.value = -1;
    destination.value = -1;
    offset.value = 0;
    translation.value = 0;
    finger.value = Number.NaN;
    setLiftedId(null);
  }, [destination, finger, from, offset, translation]);

  // Clear lifted cell z-index once the reordered order lands.
  useLayoutEffect(() => {
    if (liftedId !== null && dragVersion.value !== version) {
      setLiftedId(null);
    }
  }, [dragVersion, liftedId, version]);

  const handlers = useMemo<ReorderHandlers>(() => ({
    onLift: itemId => {
      haptics.dragStart();
      setLiftedId(itemId);
      autoScrollRef.current.setActive(true);
    },
    onDropStart: () => {
      autoScrollRef.current.setActive(false);
    },
    onCommit: (itemId, index) => {
      const current = latest.current.playlist.itemIds.indexOf(itemId);
      if (current < 0 || current === index) {
        release();
        return;
      }
      haptics.gestureEnd();
      latest.current.playlist.onMove(itemId, index);
      // The move redraws the rows in their new order; should it not (nothing changed after all),
      // the rows go back to their places rather than staying held.
      const moved = currentVersion.value;
      setTimeout(() => {
        if (currentVersion.value === moved && dragVersion.value === moved) release();
      }, 2000);
    },
    onRemove: itemId => {
      haptics.confirm();
      latest.current.playlist.onRemove(itemId);
    },
  }), [currentVersion, dragVersion, release]);

  const onScroll = useAnimatedScrollHandler(event => {
    scrollOffset.value = event.contentOffset.y;
  });

  const rows = useMemo<ReorderItem[]>(() => {
    const out = new Array<ReorderItem>(songs.tracks.length);
    for (let index = 0; index < songs.tracks.length; index++) {
      out[index] = { track: songs.tracks[index]!, itemId: itemIds[index]!, index };
    }
    return out;
  }, [itemIds, songs.tracks]);

  const count = itemIds.length;
  const renderItem = useCallback(({ item }: { item: ReorderItem }) => (
    <EditRow track={item.track} itemId={item.itemId} index={item.index} lastIndex={count - 1} version={version} />
  ), [count, version]);

  // Keep the dragged cell elevated above sibling virtualized cell wrappers.
  const cellStyle = useCallback(({ item }: { item: ReorderItem }) => (
    item.itemId === liftedId ? styles.liftedCell : undefined
  ), [liftedId]);

  return (
    <ReorderMotionContext.Provider value={m}>
      <ReorderHandlersContext.Provider value={handlers}>
        <GestureDetector gesture={scrollGesture}>
          <Animated.FlatList
            ref={list}
            data={rows}
            renderItem={renderItem}
            keyExtractor={reorderKey}
            getItemLayout={reorderItemLayout}
            extraData={liftedId}
            CellRendererComponentStyle={cellStyle}
            strictMode
            initialNumToRender={reorderInitialBatch}
            maxToRenderPerBatch={reorderBatch}
            windowSize={reorderWindow}
            removeClippedSubviews={false}
            onContentSizeChange={onContentSizeChange}
            onScroll={onScroll}
            scrollEventThrottle={16}
            ListHeaderComponent={header}
            ListFooterComponent={footer || undefined}
            contentInsetAdjustmentBehavior="never"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: bottomInset }}
          />
        </GestureDetector>
      </ReorderHandlersContext.Provider>
    </ReorderMotionContext.Provider>
  );
}

/** A number that changes whenever the rows' order does (and only then), without allocating a joined string. */
function useOrderVersion(itemIds: readonly string[]) {
  const last = useRef<{ ids: readonly string[]; version: number }>({ ids: [], version: 0 });
  const prev = last.current.ids;
  let same = prev === itemIds;
  if (!same && prev.length === itemIds.length) {
    same = true;
    for (let i = 0; i < prev.length; i++) {
      if (prev[i] !== itemIds[i]) { same = false; break; }
    }
  }
  if (!same) last.current = { ids: itemIds, version: last.current.version + 1 };
  return last.current.version;
}

const EditRow = memo(function EditRow({ track, itemId, index, lastIndex, version }: {
  track: TrackSummary; itemId: string; index: number; lastIndex: number; version: number;
}) {
  const colors = useM3Colors();
  const m = useContext(ReorderMotionContext)!;
  const { onLift, onDropStart, onCommit, onRemove } = useContext(ReorderHandlersContext)!;
  const { from, destination, offset, translation, finger, dragScroll, dragVersion } = m;
  const drag = usePanGesture({
    enabled: lastIndex > 0,
    activeOffsetY: [-2, 2],
    failOffsetX: [-24, 24],
    block: m.scrollGesture,
    onActivate: event => {
      // One row at a time: another stays put until the last drop has landed.
      if (from.value >= 0 && dragVersion.value === version) return;
      dragVersion.value = version;
      from.value = index;
      destination.value = index;
      offset.value = 0;
      translation.value = 0;
      dragScroll.value = 0;
      finger.value = event.absoluteY;
      scheduleOnRN(onLift, itemId);
    },
    onUpdate: event => {
      if (from.value !== index || dragVersion.value !== version) return;
      finger.value = event.absoluteY;
      translation.value = event.translationY;
      const moved = event.translationY + dragScroll.value;
      const held = heldRow(index, moved, lastIndex, rowHeight);
      offset.value = held.offset;
      if (held.destination !== destination.value) {
        destination.value = held.destination;
        scheduleOnRN(haptics.segmentTick);
      }
    },
    onDeactivate: event => {
      if (from.value !== index || dragVersion.value !== version) return;
      // Let go: the list stops scrolling while the row settles.
      finger.value = Number.NaN;
      scheduleOnRN(onDropStart);
      const next = event.canceled ? index : destination.value;
      destination.value = next;
      offset.value = withSpring((next - index) * rowHeight, motion.spatial.default, finished => {
        if (finished) scheduleOnRN(onCommit, itemId, next);
      });
    },
  });
  const lifted = useAnimatedStyle(() => {
    const dragging = from.value >= 0 && dragVersion.value === version;
    if (!dragging) {
      return { zIndex: 0, elevation: 0, backgroundColor: 'transparent', transform: [{ translateY: 0 }, { scale: withSpring(1, motion.spatial.fast) }] };
    }
    if (from.value === index) {
      // Lifted: raised and a little larger, settling back to size on a spring when let go.
      return {
        zIndex: 2, elevation: elevation.level3, backgroundColor: colors.surfaceContainerHigh,
        transform: [{ translateY: offset.value }, { scale: withSpring(liftScale, motion.spatial.fast) }],
      };
    }
    const shift = rowShift(index, from.value, destination.value, rowHeight);
    return {
      zIndex: 0, elevation: 0, backgroundColor: 'transparent',
      transform: [{ translateY: withSpring(shift, motion.spatial.default) }, { scale: 1 }],
    };
  });
  return <Animated.View style={[styles.row, lifted]}>
    <Cover artwork={track.album?.artwork} size={48} radius={shape.small} style={{ backgroundColor: track.album?.artwork?.color ?? colors.surfaceContainerHighest }} />
    <View style={styles.text}>
      <Text numberOfLines={1} style={[styles.title, { color: colors.onSurface }]}>{track.title}</Text>
      <Text numberOfLines={1} style={[styles.credit, { color: colors.onSurfaceVariant }]}>{track.artistCredit}</Text>
    </View>
    <Pressable onPress={() => onRemove(itemId)} accessibilityRole="button" accessibilityLabel={`Remove ${track.title} from the playlist`}
      android_ripple={{ color: withAlpha(colors.onSurfaceVariant, 0.12), borderless: true, radius: 20 }} style={styles.remove}>
      <Icon name="xmark" size={24} color={colors.onSurfaceVariant} />
    </Pressable>
    <GestureDetector gesture={drag}>
      <View style={styles.handle} accessible accessibilityRole="adjustable" accessibilityLabel={`Move ${track.title}`}
        accessibilityValue={{ min: 1, max: lastIndex + 1, now: index + 1 }}
        accessibilityActions={[{ name: 'increment', label: 'Move down' }, { name: 'decrement', label: 'Move up' }]}
        onAccessibilityAction={event => {
          const next = index + (event.nativeEvent.actionName === 'increment' ? 1 : -1);
          if (next >= 0 && next <= lastIndex) onCommit(itemId, next);
        }}>
        <Icon name="line.3.horizontal" size={24} color={colors.onSurfaceVariant} />
      </View>
    </GestureDetector>
  </Animated.View>;
});

const styles = StyleSheet.create({
  row: { height: rowHeight, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, gap: 16, borderRadius: shape.medium },
  liftedCell: { zIndex: 2, elevation: elevation.level3 },
  remove: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1 },
  title: { ...typeScale.bodyLargeEmphasized },
  credit: { ...typeScale.bodyMedium },
  handle: { width: 48, height: 56, alignItems: 'center', justifyContent: 'center', marginLeft: -8 },
});

