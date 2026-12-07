import type { TrackSummary } from '@squirmy/contracts';
import { memo, useCallback, useLayoutEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  measure, scrollTo, useAnimatedStyle, useFrameCallback, useSharedValue, withSpring, type AnimatedRef, type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { appBar, elevation, haptics, motion, shape, type as typeScale, useM3Colors, withAlpha } from '../material';
import { Cover, Icon } from '../ui';
import { edgeScrollStep, heldRow, rowShift } from './reorder';
import type { SongRowItem } from './rows';
import type { SongListProps } from './SongList';

/**
 * A playlist while it is reordered (Android): every song as a row with a remove button and a
 * drag handle at its end. Pressing the handle lifts the row (elevation level 3, 3% larger, on
 * `surfaceContainerHigh`, with Android's drag haptic); it follows the finger on the UI
 * thread while the others make room on a spring, and the list scrolls by itself while the row
 * is held near its top or bottom edge. Letting go moves the item (`playlist.onMove`); the
 * server's answer (or a refusal, put back by the store and said under the header) redraws it.
 * TalkBack moves a row with the handle's increment and decrement actions instead.
 *
 * The rows are all drawn, not virtualized, so a lifted row can travel anywhere: edit mode is
 * entered on purpose and rows here are light (no hearts, no menus).
 */

const rowHeight = 64;
/** How much larger a lifted row is drawn. */
const liftScale = 1.03;
/** How close to an edge, in dp, a held row starts the list scrolling, and how fast at the edge. */
const edgeZone = 96;
const edgeSpeed = 14;

/** How tall a list's content is, which a held row needs to know how far it can scroll the list: pass `onContentSizeChange` to the list. */
export function useListContentHeight() {
  const content = useSharedValue(0);
  const onContentSizeChange = useCallback((_width: number, height: number) => {
    content.value = height;
  }, [content]);
  return { content, onContentSizeChange };
}

/**
 * The rows of a playlist being reordered, drawn inside the page's own list (as its footer, with
 * no other rows) so the header stays mounted and the list keeps its place going in and out.
 */
export function ReorderRows({ songs, list, scrollOffset, content, bottomInset }: {
  songs: SongListProps; list: AnimatedRef<Animated.FlatList<SongRowItem>>; scrollOffset: SharedValue<number>; content: SharedValue<number>;
  /** What covers the list's bottom (the mini-player and navigation bar); the page's top app bar covers its top. */
  bottomInset: number;
}) {
  const coveredTop = useSafeAreaInsets().top + appBar.small;
  const playlist = songs.playlist!;
  const { itemIds } = playlist;
  const from = useSharedValue(-1);
  const destination = useSharedValue(-1);
  const offset = useSharedValue(0);
  // Where the finger is in the window, and how far the list has scrolled under the held row.
  const finger = useSharedValue(0);
  const dragScroll = useSharedValue(0);
  // Which order of the rows a drag belongs to. A drag stays in force (held, settling, then waiting
  // for its move to come back) until the order changes; rows drawn in a newer order ignore it, so
  // they never take an old drag's shift for a frame, and the same order arriving again from the
  // server doesn't cancel a drag in progress.
  const version = useOrderVersion(itemIds);
  const dragVersion = useSharedValue(-1);
  const currentVersion = useSharedValue(version);
  useLayoutEffect(() => {
    currentVersion.value = version;
  }, [currentVersion, version]);
  const latest = useRef(playlist);
  latest.current = playlist;

  // While a row is held near an edge, scroll towards it; the row keeps under the finger.
  useFrameCallback(() => {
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
  });

  const release = useCallback(() => {
    from.value = -1;
    destination.value = -1;
    offset.value = 0;
  }, [destination, from, offset]);
  const commit = useCallback((itemId: string, index: number) => {
    const current = latest.current.itemIds.indexOf(itemId);
    if (current < 0 || current === index) {
      release();
      return;
    }
    haptics.gestureEnd();
    latest.current.onMove(itemId, index);
    // The move redraws the rows in their new order; should it not (nothing changed after all),
    // the rows go back to their places rather than staying held.
    const moved = currentVersion.value;
    setTimeout(() => {
      if (currentVersion.value === moved && dragVersion.value === moved) release();
    }, 2000);
  }, [currentVersion, dragVersion, release]);
  const remove = useCallback((itemId: string) => {
    haptics.confirm();
    latest.current.onRemove(itemId);
  }, []);

  return <View>
    {songs.tracks.map((track, index) => <EditRow key={itemIds[index]} track={track} itemId={itemIds[index]!} index={index}
      lastIndex={itemIds.length - 1} version={version} dragVersion={dragVersion} from={from} destination={destination} offset={offset}
      finger={finger} dragScroll={dragScroll} onCommit={commit} onRemove={remove} />)}
  </View>;
}

/** A number that changes whenever the rows' order does (and only then). */
function useOrderVersion(itemIds: readonly string[]) {
  const last = useRef({ key: '', version: 0 });
  const key = itemIds.join('\n');
  if (key !== last.current.key) last.current = { key, version: last.current.version + 1 };
  return last.current.version;
}

const EditRow = memo(function EditRow({ track, itemId, index, lastIndex, version, dragVersion, from, destination, offset, finger, dragScroll, onCommit, onRemove }: {
  track: TrackSummary; itemId: string; index: number; lastIndex: number; version: number; dragVersion: SharedValue<number>;
  from: SharedValue<number>; destination: SharedValue<number>; offset: SharedValue<number>;
  finger: SharedValue<number>; dragScroll: SharedValue<number>;
  onCommit: (itemId: string, index: number) => void; onRemove: (itemId: string) => void;
}) {
  const colors = useM3Colors();
  const drag = usePanGesture({
    enabled: lastIndex > 0,
    activeOffsetY: [-2, 2],
    failOffsetX: [-24, 24],
    onActivate: event => {
      // One row at a time: another stays put until the last drop has landed.
      if (from.value >= 0 && dragVersion.value === version) return;
      dragVersion.value = version;
      from.value = index;
      destination.value = index;
      offset.value = 0;
      dragScroll.value = 0;
      finger.value = event.absoluteY;
      scheduleOnRN(haptics.dragStart);
    },
    onUpdate: event => {
      if (from.value !== index || dragVersion.value !== version) return;
      finger.value = event.absoluteY;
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
  remove: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1 },
  title: { ...typeScale.bodyLargeEmphasized },
  credit: { ...typeScale.bodyMedium },
  handle: { width: 48, height: 56, alignItems: 'center', justifyContent: 'center', marginLeft: -8 },
});

