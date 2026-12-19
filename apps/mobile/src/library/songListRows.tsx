import { memo, useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSpring, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useLiked, useLikeFailure } from '../data/library';
import { useRealtime } from '../data/realtime';
import { useCanPlay, useTrackDownload, useViewer } from '../downloads/DownloadsProvider';
import { DownloadMarkIcon } from '../downloads/DownloadMarkIcon';
import { trackMark, unavailableReason } from '../downloads/model';
import { haptics, listPressDelay, LoadingIndicator, motion, shape, type as typeScale, useM3Colors, withAlpha, type M3Colors } from '../material';
import { isAccessibilitySize } from '../fontScale';
import { PlayingBars } from '../native/PlayingBars';
import { useCurrentElsewhere, useCurrentTrackState, usePlaybackActions, useTrackLoading } from '../playback';
import { STILL_LOADING_LABEL } from '../player/loading';
import { unavailableOpacity, useColors } from '../theme';
import { Cover, Icon } from '../ui';
import { spokenDuration } from './duration';
import { heartButton } from './heart';
import { pressVerb, sameRow, songRowKey, songRows, useSongRowHandlers, type SongListItems, type SongRowHandlers, type SongRowItem } from './rows';
import type { SongListProps } from './SongList';
import { quickActions, songSwipes } from './songListItems';
import { continueAction, useTrackActionRunner, type TrackAction } from './trackActions';
import { offerContinue } from './continueOffer';

/**
 * Android's song row (also the web's mobile build): a Material list item drawn with plain React
 * Native views, cheap enough for lists of thousands. No Compose host, no shared value or gesture
 * until a finger moves it sideways, Android's native ripple as the pressed state. A press plays,
 * a long press opens the song's menu; the heart and the menu are the row's only buttons, and a
 * row shows no length (an album's header has its total, and TalkBack says each song's).
 *
 * Swipes are Android's (Gmail's) full swipes rather than a tray of buttons: drag the row past
 * the threshold and let go, and the action runs as the row springs back. Towards the end: Play
 * next; towards the start: Add to queue, or Remove from playlist on a playlist one can edit.
 * The menu has every one of them too, and TalkBack offers them as actions on the row.
 */

/** A row with a cover (two lines), and a numbered row on an album page (one or two lines). */
export const rowHeight = 64;
const numberedHeight = 56;
const coverSize = 48;
/** The size a row draws its cover at, which covers are fetched ahead at. */
export const rowCoverSize = coverSize;
/** How far a swipe goes before letting go runs its action. */
const swipeThreshold = 0.28;

/** Fixed row height when `!isAccessibilitySize(fontScale)`, matching `SongRow`'s layout. */
export function songRowHeight(fontScale: number, singleLine = false): number {
  const line = (height: number) => Math.ceil(height * fontScale);
  return singleLine
    ? Math.max(numberedHeight, line(24) + 16)
    : Math.max(rowHeight, line(24) + line(20) + 16);
}

/** A short list's rows, each a React Native row. */
export function SongListRows(props: SongListProps) {
  const handlers = useSongRowHandlers(props, usePlaybackActions());
  const { run } = useTrackActionRunner();
  return songRows({ ...props, opens: Boolean(props.onUnavailable) }).map(item => <SongRow key={item.key} item={item} handlers={handlers} run={run} noSwipes={props.noSwipes} quietHeart={props.quietHearts} />);
}

/** The rows of a long list, for a virtualized list to render. */
export function useSongListItems(props: SongListProps): SongListItems {
  const { tracks, only, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, context, onUnavailable } = props;
  const handlers = useSongRowHandlers(props, usePlaybackActions());
  const { run } = useTrackActionRunner();
  const opens = Boolean(onUnavailable);
  const data = useMemo(() => songRows({ tracks, only, numbered, playlist, album, artist, kind, addedByNames, forceUnavailable, context, opens }), [album, artist, context, forceUnavailable, numbered, only, playlist, tracks, kind, addedByNames, opens]);
  const renderItem = useCallback(({ item }: { item: SongRowItem }) => <SongRow item={item} handlers={handlers} run={run} />, [handlers, run]);
  return { data, renderItem, keyExtractor: songRowKey, rowHeight };
}

type Run = ReturnType<typeof useTrackActionRunner>['run'];
type Swipe = { action: TrackAction; run: () => void };

export const SongRow = memo(function SongRow({ item, handlers, run, noSwipes, trailing, quietHeart }: {
  item: SongRowItem; handlers: SongRowHandlers; run: Run; noSwipes?: boolean;
  /** The heart only on a liked song (`SongListProps.quietHearts`). */
  quietHeart?: boolean;
  /** In place of the heart and the menu: a playlist's reorder handle while it is edited. */
  trailing?: React.ReactNode;
}) {
  const { track, number, index } = item;
  // The drag handle has a fixed row height. Normal rows can wrap at large text sizes.
  const { fontScale, width } = useWindowDimensions();
  const largeText = isAccessibilitySize(fontScale) && !trailing;
  // Keep room for a word like “Downloaded” before reserving space for two buttons.
  const stacked = largeText && width / fontScale < 190;
  const lines = stacked ? 3 : largeText ? 2 : 1;
  const colors = useM3Colors();
  const palette = useColors();
  const liked = useLiked('track', track.id, track.liked);
  const heart = heartButton(liked, track.title, useLikeFailure('track', track.id));
  const playing = useCurrentTrackState(track.id);
  const elsewhere = useCurrentElsewhere(track.id, item.context);
  const current = playing !== null;
  const canPlay = useCanPlay(track);
  const playable = !item.forceUnavailable && canPlay;
  const { offline } = useRealtime();
  const download = useTrackDownload(track.id);
  const mark = trackMark(download);
  const loading = useTrackLoading(track.id);
  const viewer = useViewer();
  const reason = item.forceUnavailable ?? unavailableReason(track, offline, viewer);
  const numbered = typeof number === 'number';
  const spoken = numbered ? spokenDuration(track.durationMs) : null;
  const onPlay = () => handlers.play(index);
  const onMenu = () => {
    // The song playing from another list: its sheet leads with "Continue from here".
    offerContinue(track.id, elsewhere && playable ? () => handlers.continueFrom(index) : null);
    handlers.menu(track, index);
  };
  // As on iOS: Add to queue from the start, Play next (or Remove from playlist) from the end. A gray
  // song can still be removed from its playlist; only one that plays can be queued, and the song
  // playing is next already.
  const start: Swipe | null = playable ? { action: songSwipes.last, run: () => run(track, quickActions.last) } : null;
  const end: Swipe | null = item.playlist ? { action: songSwipes.remove, run: () => handlers.remove(item.playlist!.itemId) }
    : playable && !current ? { action: songSwipes.next, run: () => run(track, quickActions.next) } : null;
  const swipes = !noSwipes && !trailing && (start || end) ? { start, end } : null;
  // Titles and credits of a gray song take colours that stay readable (3:1); its cover fades.
  // As on iOS, the song paused keeps still bars but loses the playing colour, so it reads as
  // the current song, not one playing.
  const titleColor = !playable ? palette.fadedTitle : playing === 'playing' ? colors.primary : colors.onSurface;
  const creditColor = !playable ? palette.fadedCredit : colors.onSurfaceVariant;
  // Offline, a playable track without a download is in the evictable streaming cache.
  // Keep the status first so long artist credits can't hide it.
  const local = download?.state === 'done' ? 'Downloaded' : 'Cached';
  const availability = playable ? (offline ? local : null) : reason;
  const credit = loading === 'slow' ? STILL_LOADING_LABEL
    : item.showArtist ? [offline ? availability : item.kind, track.artistCredit, item.addedByName && `Added by ${item.addedByName}`].filter(Boolean).join(' · ') : offline ? availability : null;
  const label = `${playable ? `${pressVerb(elsewhere ? null : playing)} ` : ''}${track.title} by ${track.artistCredit}${item.addedByName ? `, added by ${item.addedByName}` : ''}${
    track.explicit ? ', Explicit' : ''}${spoken ? `, ${spoken}` : ''}${availability ? `, ${availability}` : ''}`;
  const a11yActions = [
    ...start ? [{ name: 'start', label: start.action.title }] : [],
    ...end ? [{ name: 'end', label: end.action.title }] : [],
    ...elsewhere && playable ? [{ name: 'continue', label: continueAction.title }] : [],
    { name: 'menu', label: 'More options' },
  ];
  const leading = numbered
    ? <View style={styles.number}>
      {current && loading !== 'none' ? <LoadingIndicator size={28} accessibilityLabel={STILL_LOADING_LABEL} />
        : current ? <PlayingBars playing={playing === 'playing'} color={playing === 'playing' ? colors.primary : colors.onSurface} scale={0.9} />
          : <Text style={[styles.numberText, { color: playable ? colors.onSurfaceVariant : palette.fadedCredit }]}>{number}</Text>}
    </View>
    : <View style={[styles.cover, !playable && styles.faded]}>
      {/* Until the cover decodes, its own colour stands in (no decode at all), so a fast fling shows tonal squares, not blanks. */}
      <Cover artwork={track.album?.artwork} size={coverSize} radius={shape.small}
        style={{ backgroundColor: track.album?.artwork?.color ?? colors.surfaceContainerHighest }} />
      {/* The song playing: the bars over its cover, on a scrim of the cover's own surface. */}
      {current && <View style={[styles.coverScrim, { backgroundColor: withAlpha(colors.scrim, 0.45) }]}>
        {loading !== 'none' ? <LoadingIndicator size={32} accessibilityLabel={STILL_LOADING_LABEL} />
          : <PlayingBars playing={playing === 'playing'} color="#FFFFFF" scale={0.9} />}
      </View>}
    </View>;
  const buttons = trailing ?? <>
    {/* A gray song's buttons fade with its text (still 3:1, and still working): a full-colour heart read as playable. */}
    {(!quietHeart || liked || heart.failed) && <RowButton icon={heart.icon} filled={heart.selected} label={heart.label} selected={liked}
      color={heart.failed ? colors.error : !playable ? palette.fadedCredit : heart.selected ? colors.primary : colors.onSurfaceVariant}
      onPress={() => {
        (liked ? haptics.toggleOff : haptics.toggleOn)();
        run(track, liked ? quickActions.unlike : quickActions.like);
      }} />}
    <RowButton icon="ellipsis.vertical" label={`More options for ${track.title}`} color={playable ? colors.onSurfaceVariant : palette.fadedCredit} onPress={onMenu} />
  </>;
  const singleLine = numbered && !credit;
  const row = <Pressable onPress={playable ? onPlay : item.opens ? () => handlers.unavailable(index) : onMenu}
    onLongPress={() => { haptics.longPress(); onMenu(); }} delayLongPress={400} unstable_pressDelay={listPressDelay}
    android_ripple={{ color: withAlpha(colors.onSurface, 0.12), foreground: true }}
    accessibilityRole="button" accessibilityLabel={label} accessibilityActions={a11yActions}
    onAccessibilityAction={event => {
      const name = event.nativeEvent.actionName;
      if (name === 'start') start?.run();
      else if (name === 'end') end?.run();
      else if (name === 'continue') handlers.continueFrom(index);
      else if (name === 'menu') onMenu();
    }}
    style={[styles.row, largeText && styles.wideText, largeText ? { minHeight: singleLine ? numberedHeight : rowHeight } : { height: songRowHeight(fontScale, singleLine) }]}>
    {leading}
    <View style={styles.text}>
      <View style={styles.titleLine}>
        <Text numberOfLines={lines} style={[styles.title, { color: titleColor }]}>{track.title}</Text>
        {track.explicit && <ExplicitBadge colors={colors} faded={!playable} />}
        {mark && <DownloadMarkIcon mark={mark} size={14} faded={!playable} />}
      </View>
      {credit ? <Text numberOfLines={lines} style={[styles.credit, { color: creditColor }]}>{credit}</Text> : null}
      {stacked && <View style={styles.stackedButtons}>{buttons}</View>}
    </View>
    {!stacked && buttons}
  </Pressable>;
  return swipes ? <SwipeRow start={swipes.start} end={swipes.end} colors={colors} width={width}>{row}</SwipeRow> : row;
}, (a, b) => a.handlers === b.handlers && a.run === b.run && a.noSwipes === b.noSwipes && a.trailing === b.trailing && a.quietHeart === b.quietHeart && sameRow(a.item, b.item));

/** "E", as a small filled badge beside the title. */
function ExplicitBadge({ colors, faded }: { colors: M3Colors; faded: boolean }) {
  return <View style={[styles.explicit, { backgroundColor: faded ? withAlpha(colors.onSurfaceVariant, 0.5) : colors.onSurfaceVariant }]}
    accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Text style={[styles.explicitText, { color: colors.surface }]}>E</Text>
  </View>;
}

/**
 * A row's icon button: 48 dp to touch, a 40 dp circle of ripple, no shared values (a row's
 * buttons are drawn for every row, so they skip the shape morph `IconButton` animates).
 */
function RowButton({ icon, label, color, filled, selected, onPress }: {
  icon: string; label: string; color: string; filled?: boolean; selected?: boolean; onPress: () => void;
}) {
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={selected === undefined ? undefined : { selected }}
    hitSlop={{ left: 2, right: 2 }} android_ripple={{ color: withAlpha(color, 0.12), borderless: true, radius: 20 }} style={styles.button}>
    <Icon name={icon} size={24} color={color} filled={filled} />
  </Pressable>;
}

/**
 * A row that swipes sideways, Gmail's way: the row follows the finger over a coloured track
 * showing what letting go will do, which turns solid with a tick of haptics once past the
 * threshold; letting go there runs it and the row springs home. The track mounts only while a
 * horizontal swipe is active, avoiding hidden views and animated styles on idle rows.
 */
function SwipeRow({ start, end, colors, width, children }: { start: Swipe | null; end: Swipe | null; colors: M3Colors; width: number; children: React.ReactNode }) {
  const x = useSharedValue(0);
  const armed = useSharedValue(0);
  const active = useSharedValue(0);
  const [swiping, setSwiping] = useState(false);
  const threshold = width * swipeThreshold;
  const runStart = () => start?.run();
  const runEnd = () => end?.run();
  const endSwipe = useCallback(() => setSwiping(false), []);
  const pan = usePanGesture({
    activeOffsetX: [-14, 14],
    failOffsetY: [-10, 10],
    onActivate: () => {
      active.value += 1;
      scheduleOnRN(setSwiping, true);
    },
    onUpdate: event => {
      const next = event.translationX;
      x.value = next > 0 ? (start ? next : 0) : (end ? next : 0);
      const past = Math.abs(x.value) > threshold ? 1 : 0;
      if (past !== armed.value) {
        armed.value = past;
        scheduleOnRN(haptics.segmentTick);
      }
    },
    onDeactivate: event => {
      const fired = !event.canceled && Math.abs(x.value) > threshold;
      if (fired) scheduleOnRN(x.value > 0 ? runStart : runEnd);
      armed.value = 0;
      const token = active.value;
      x.value = withSpring(0, motion.spatial.default, finished => {
        if (finished && active.value === token) scheduleOnRN(endSwipe);
      });
    },
  });
  // The row is see-through over its page (a cover's colours); while it moves it is solid, over the track.
  const surface = colors.surfaceContainerLow;
  const moving = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }], backgroundColor: x.value === 0 ? 'transparent' : surface }));
  return <View style={styles.swipe}>
    {swiping && <SwipeTracks start={start?.action} end={end?.action} x={x} threshold={threshold} colors={colors} />}
    <GestureDetector gesture={pan} touchAction="pan-y">
      <Animated.View style={moving}>{children}</Animated.View>
    </GestureDetector>
  </View>;
}

// Only the actions' stable labels and icons belong here. A heart or download update changes
// the row's callbacks, but leaves the tracks alone.
const SwipeTracks = memo(function SwipeTracks({ start, end, x, threshold, colors }: {
  start?: TrackAction; end?: TrackAction; x: SharedValue<number>; threshold: number; colors: M3Colors;
}) {
  return <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    {start && <SwipeTrack swipe={start} side="start" x={x} threshold={threshold} colors={colors} />}
    {end && <SwipeTrack swipe={end} side="end" x={x} threshold={threshold} colors={colors} />}
  </View>;
});

/** What a swipe to one side will do: its icon and name on a container that fills in once past the threshold. */
function SwipeTrack({ swipe, side, x, threshold, colors }: { swipe: TrackAction; side: 'start' | 'end'; x: SharedValue<number>; threshold: number; colors: M3Colors }) {
  const container = swipe.destructive ? colors.errorContainer : colors.secondaryContainer;
  const content = swipe.destructive ? colors.onErrorContainer : colors.onSecondaryContainer;
  const solid = swipe.destructive ? colors.error : colors.primary;
  const onSolid = swipe.destructive ? colors.onError : colors.onPrimary;
  const sign = side === 'start' ? 1 : -1;
  const shown = useAnimatedStyle(() => ({ opacity: sign * x.value > 0 ? 1 : 0 }));
  const fill = useAnimatedStyle(() => ({ opacity: interpolate(sign * x.value, [threshold * 0.9, threshold], [0, 1], 'clamp') }));
  const icon = useAnimatedStyle(() => ({ transform: [{ scale: interpolate(sign * x.value, [threshold * 0.9, threshold], [0.85, 1.1], 'clamp') }] }));
  const body = (tone: string) => <View style={[styles.trackBody, side === 'end' && styles.trackEnd]}>
    <Animated.View style={icon}><Icon name={swipe.icon} size={24} color={tone} /></Animated.View>
    <Text numberOfLines={1} style={[styles.trackLabel, { color: tone }]}>{swipe.title}</Text>
  </View>;
  return <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: container }, shown]}>
    {body(content)}
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: solid }, fill]}>{body(onSolid)}</Animated.View>
  </Animated.View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, gap: 16 },
  wideText: { gap: 10 },
  stackedButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
  number: { width: 28, alignItems: 'center', justifyContent: 'center' },
  numberText: { ...typeScale.bodyLarge, fontVariant: ['tabular-nums'] },
  cover: { width: coverSize, height: coverSize, borderRadius: shape.small, overflow: 'hidden' },
  coverScrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  faded: { opacity: unavailableOpacity },
  text: { flex: 1, justifyContent: 'center', paddingVertical: 8 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { ...typeScale.bodyLargeEmphasized, flexShrink: 1 },
  credit: { ...typeScale.bodyMedium },
  explicit: { width: 16, height: 16, borderRadius: shape.extraSmall, alignItems: 'center', justifyContent: 'center' },
  explicitText: { ...typeScale.labelSmallEmphasized, fontSize: 10, lineHeight: 12, letterSpacing: 0 },
  button: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' },
  swipe: { overflow: 'hidden' },
  trackBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 24 },
  trackEnd: { flexDirection: 'row-reverse' },
  trackLabel: { ...typeScale.labelLarge },
});
