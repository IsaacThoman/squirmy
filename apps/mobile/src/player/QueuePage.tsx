import { createContext, memo, use, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import { Pressable, StyleSheet, useWindowDimensions, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, useCompetingGestures, useNativeGesture, usePanGesture, type NativeGesture } from 'react-native-gesture-handler';
import Animated, {
  measure, scrollTo, useAnimatedReaction, useAnimatedRef, useAnimatedStyle, useFrameCallback, useReducedMotion,
  FadeIn, FadeOut, useScrollOffset, useSharedValue, withSpring, withTiming, ZoomIn, ZoomOut, type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import type { QueueEntry, TrackSummary } from '@squirmy/contracts';
import { useTrack, useTrackStore } from '../data/library';
import { useRealtime } from '../data/realtime';
import { useCanPlay, useViewer } from '../downloads/DownloadsProvider';
import {
  Button, ConnectedButtonGroup, Dialog, elevation, Fab, gutter, haptics, IconButton, listPressDelay, motion, shape, state, Text, useM3Colors, useM3Scheme, withAlpha,
} from '../material';
import { useAddedBy, useCurrentTrackId, usePlaybackActions, usePlaybackModes, useSessionQueue } from '../playback';
import { announce } from '../inlineFeedback';
import { Cover, Icon } from '../ui';
import {
  movableParts, moveQueueRow, queueDragParts, queueDropSlot, queueEdgeScroll, queueItemHeights, queueItemOffsets, queuePageItems, queueSlotTop,
  queueSwipeOutcome, queueSwipeThreshold, type QueueDragPart, type QueuePageItem,
} from './queueLayout';
import {
  autoplayHint, isUpcoming, queueAcross, queueHistoryPrompt, queueMoveNotice, queuePartEntries, queueRowSwipes, queueStep, queueSwipes, upcomingLists, upcomingMoves,
  type QueueEdits, type QueuePart, type QueueTarget,
} from './queueList';
import { pendingQueueRow, queueRow, type QueueList } from './session';
import { HOST_CONTROLS_MESSAGE } from './playbackStatus';
import { playbackStatus } from './usePlaybackStatus';
import { useQueueEdits } from './useQueueEdits';
import { BackdropContext, backdropColorAt, tonalOn } from './backdrop';

export type QueueProps = {
  onTrackMenu: (trackId: string, albumId: string | null) => void;
  /** Whether the page is the one shown; opened again, the iOS page goes back to the song playing. */
  selected?: boolean;
  /** The page shows the song playing in its own scrolling (`queueShowsNowPlaying`); not in the iPad's pane. */
  nowPlaying?: boolean;
  /**
   * Set by such a page to how far the song playing is from where it rests: as it comes to rest,
   * and as the page is left, so the player's artwork starts from there. Never while it scrolls.
   */
  nowPlayingShift?: SharedValue<number>;
  /** 1 while the page's own song playing (its artwork and lines) shows; 0 while the player's are on their way to or from it. */
  nowPlayingArtwork?: Readonly<Pick<SharedValue<number>, 'value'>>;
};

/** This page leaves the song playing to the player, above it. */
export const queueShowsNowPlaying = false;

type RowItem = Extract<QueuePageItem, { kind: 'row' }>;
type Zone = 'history' | 'home' | 'queue';

const coverSize = 48;
/** How far from where it rests the page counts as scrolled into the history (or the queue). */
const zoneSlop = 24;
const lists: Record<'manual' | 'upNext' | 'autoplay', QueueList> = { manual: 'manual', upNext: 'context', autoplay: 'autoplay' };

/**
 * The list's motion, one set for the whole page (rows hold no shared values of their own): the
 * row being dragged and where it is over, the row being swiped, and the gap a removed row leaves
 * as the rows under it close up. Read and written on the UI thread by the rows' gestures.
 */
type QueueMotion = {
  listRef: ReturnType<typeof useAnimatedRef<Animated.FlatList<QueuePageItem>>>;
  scroll: SharedValue<number>;
  maxScroll: SharedValue<number>;
  width: SharedValue<number>;
  rowHeight: SharedValue<number>;
  reduceMotion: boolean;
  scrollGesture: NativeGesture;
  drag: {
    /** The dragged entry's id; '' while nothing is. */
    key: SharedValue<string>;
    part: SharedValue<string>;
    from: SharedValue<number>;
    /** The part and place it is over: its own, or another part of what plays next. */
    toPart: SharedValue<string>;
    to: SharedValue<number>;
    /** The finger's travel since the row lifted, and the scroll then. */
    y: SharedValue<number>;
    scrollStart: SharedValue<number>;
    fingerY: SharedValue<number>;
    listTop: SharedValue<number>;
    listHeight: SharedValue<number>;
    dropping: SharedValue<boolean>;
    /** Each movable list's entry ids as they were when the row lifted (`orderBefore`). */
    ids: SharedValue<Record<string, string[]>>;
  };
  swipe: { key: SharedValue<string>; x: SharedValue<number>; armed: SharedValue<boolean> };
  gap: { part: SharedValue<string>; index: SharedValue<number>; shift: SharedValue<number>; ids: SharedValue<string[]> };
  /** Each movable list's entry ids in the order the page last drew them. */
  partIds: SharedValue<Record<string, string[]>>;
  /** Where each part of what plays next starts and how many rows it has, as the page last drew them (`queueDropSlot`). */
  dragParts: SharedValue<QueueDragPart[]>;
};

type QueueHandlers = {
  play: (part: QueuePart, entryId: string, track: TrackSummary) => void;
  menu: (trackId: string, albumId: string | null) => void;
  lift: (entryId: string) => void;
  drop: (entryId: string, part: QueuePart, from: number, toPart: string, to: number) => void;
  move: (entryId: string, part: QueuePart, to: number) => void;
  /** Move up or Move down: a place in its part, or across into the part shown above or below. */
  step: (entryId: string, part: QueuePart, direction: 'up' | 'down') => void;
  remove: (entryId: string, title: string, part: QueuePart) => void;
  /** Add to queue: the song joins the end of Next in queue, staying where it is; one of Next in queue moves to its end. */
  enqueue: (entryId: string, part: QueuePart, track: TrackSummary | undefined) => void;
  swiping: () => void;
  /** What the listener may change of the queue (`queueEdits`). */
  edits: QueueEdits;
  /** Rows of what plays next can be dragged: every one has a handle (`upcomingMoves`). */
  drags: boolean;
  /** Whether a part's rows can step up or down into the part shown next to it. */
  across: (part: QueuePart) => { above: boolean; below: boolean };
};

const MotionContext = createContext<QueueMotion | null>(null);
const HandlersContext = createContext<QueueHandlers | null>(null);

/**
 * Android's queue, under Now Playing's compact header (which shows the song playing). The
 * Shuffle / Repeat / Autoplay toggle group is pinned at its top, then one virtualized list, as iOS
 * lays it out: Listening history and Previous from above, out of view; the page rests on Next in
 * queue, Next from (or an empty state) and Autoplay's suggestions, fading out at its bottom edge
 * over the transport rather than cut by it. A row of what plays next moves by a long press
 * anywhere on it or by its handle, within its part or into Next in queue, Next from or the
 * suggestions. Any row swipes end to start to leave the queue or the
 * history (with Undo on the player), and start to end to add its song to the end of Next in
 * queue, staying where it is (a row of Next in queue moves to its end instead), as on iOS.
 * Scrolled up into the history, a button brings the page
 * back. Every item has a fixed height (`queueItemHeights`), so the list's geometry is exact.
 */
export default function QueuePage({ onTrackMenu, selected = true }: QueueProps) {
  const colors = useM3Colors();
  const queue = useSessionQueue();
  const modes = usePlaybackModes();
  const currentTrackId = useCurrentTrackId();
  const actions = usePlaybackActions();
  const edits = useQueueEdits();
  const store = useTrackStore();
  const { fontScale } = useWindowDimensions();
  const heights = useMemo(() => queueItemHeights(fontScale), [fontScale]);
  const { items, home } = useMemo(
    () => queuePageItems({ queue, autoplay: modes.autoplay, context: modes.context, currentTrackId, control: edits.control }),
    [currentTrackId, edits.control, modes.autoplay, modes.context, queue],
  );
  const offsets = useMemo(() => queueItemOffsets(items, heights), [heights, items]);
  const homeOffset = offsets[home]!;
  const listEnd = offsets[items.length]!;

  const listRef = useAnimatedRef<Animated.FlatList<QueuePageItem>>();
  const scroll = useScrollOffset(listRef);
  const scrollGesture = useNativeGesture();
  const reduceMotion = useReducedMotion();
  const motionState: QueueMotion = {
    listRef,
    scroll,
    maxScroll: useSharedValue(0),
    width: useSharedValue(0),
    rowHeight: useSharedValue(heights.row),
    reduceMotion,
    scrollGesture,
    drag: {
      key: useSharedValue(''), part: useSharedValue(''), from: useSharedValue(-1), toPart: useSharedValue(''), to: useSharedValue(-1),
      y: useSharedValue(0), scrollStart: useSharedValue(0), fingerY: useSharedValue(0), listTop: useSharedValue(0), listHeight: useSharedValue(0),
      dropping: useSharedValue(false), ids: useSharedValue<Record<string, string[]>>({}),
    },
    swipe: { key: useSharedValue(''), x: useSharedValue(0), armed: useSharedValue(false) },
    gap: { part: useSharedValue(''), index: useSharedValue(-1), shift: useSharedValue(0), ids: useSharedValue<string[]>([]) },
    partIds: useSharedValue<Record<string, string[]>>({}),
    dragParts: useSharedValue<QueueDragPart[]>([]),
  };
  // One object for the page's life: its parts are shared values and refs that never change.
  const motionRef = useRef(motionState);
  motionRef.current.reduceMotion = reduceMotion;
  const m = motionRef.current;
  const { drag, swipe, gap, maxScroll, rowHeight, partIds, dragParts } = m;
  useEffect(() => {
    const ids: Record<string, string[]> = {};
    for (const item of items) if (item.kind === 'row') (ids[item.part] ??= []).push(item.entry.id);
    partIds.set(ids);
    dragParts.set(queueDragParts(items, offsets));
  }, [dragParts, items, offsets, partIds]);

  const [viewport, setViewport] = useState(0);
  const [lifted, setLifted] = useState<string | null>(null);
  const [zone, setZone] = useState<Zone>('home');
  const [confirmClear, setConfirmClear] = useState(false);
  const homeValue = useSharedValue(homeOffset);
  // The history's headings, pinned to the top of the page while their rows scroll under it, each
  // pushed up and out by the heading after it (Previous from, then Next from), as sticky headers
  // are. Both are drawn and placed on the UI thread from the scroll, so neither lags a frame behind
  // the list and lies over the heading that follows it.
  const pinnable = useMemo(() => items.flatMap((item, index) => item.kind === 'heading' && index < home
    ? [{ key: item.key, offset: offsets[index]!, title: item.title, action: item.action }]
    : []).map((pin, index, all) => ({ ...pin, until: all[index + 1]?.offset ?? homeOffset })), [home, homeOffset, items, offsets]);
  // The pinned heading takes the backdrop's colour where it sits, so rows go under it cleanly.
  const backdrop = use(BackdropContext);
  const { height: screenHeight } = useWindowDimensions();
  const pageRef = useRef<ComponentRef<typeof View>>(null);
  const [pageTop, setPageTop] = useState(0);
  const togglesHeight = edits.control ? heights.toggles : 0;
  const pinColor = backdrop ? backdropColorAt(backdrop, (pageTop + togglesHeight + heights.heading / 2) / screenHeight) : colors.surface;
  // In dark, the toggles that are off are tonal containers on the backdrop where they sit (light keeps the scheme's pale ones).
  const { dark } = useM3Scheme();
  const toggleOff = dark && backdrop ? tonalOn(backdropColorAt(backdrop, (pageTop + heights.toggles / 2) / screenHeight)) : undefined;
  // Under "Back to Up next", the rows fade into the backdrop's colour where the button floats.
  const backColor = backdrop ? backdropColorAt(backdrop, (pageTop + viewport - backSlotHeight / 2) / screenHeight) : colors.surface;
  const backScrim = useMemo(() => [withAlpha(backColor, 0), withAlpha(backColor, 0.92), backColor] as const, [backColor]);
  // Room under the last item for Up next to reach the top of the list, and at least for the last
  // row to scroll fully clear of the fade at the list's bottom edge.
  const footer = Math.max(gutter + listFade, viewport - (listEnd - homeOffset));

  useEffect(() => {
    homeValue.set(homeOffset);
    maxScroll.set(Math.max(0, listEnd + footer - viewport));
    rowHeight.set(heights.row);
  }, [footer, heights.row, homeOffset, homeValue, listEnd, maxScroll, rowHeight, viewport]);

  // Edge scrolling while a dragged row is held near the top or bottom of the list.
  const autoScroll = useFrameCallback(() => {
    if (drag.key.value === '' || drag.dropping.value || drag.listHeight.value <= 0) return;
    const speed = queueEdgeScroll(drag.fingerY.value, drag.listTop.value, drag.listHeight.value);
    // No further than the first place of what plays next, or its last.
    const parts = dragParts.value;
    const first = parts[0];
    const last = parts[parts.length - 1];
    const atTop = !first || (drag.toPart.value === first.part && drag.to.value <= 0);
    const atEnd = !last || (drag.toPart.value === last.part && drag.to.value >= (last.part === drag.part.value ? last.count - 1 : last.count));
    if (!speed || (speed < 0 && atTop) || (speed > 0 && atEnd)) return;
    const next = Math.max(0, Math.min(maxScroll.value, scroll.value + speed));
    if (next === scroll.value) return;
    scrollTo(listRef, 0, next, false);
    scroll.value = next;
    const slot = queueDropSlot(parts, drag.part.value, drag.from.value, drag.y.value + next - drag.scrollStart.value, rowHeight.value);
    if (slot.part !== drag.toPart.value || slot.index !== drag.to.value) {
      drag.toPart.value = slot.part;
      drag.to.value = slot.index;
      scheduleOnRN(tick);
    }
  }, false);

  // Which part of the page is in view, for the button back and for keeping the view still.
  useAnimatedReaction(() => {
    const y = scroll.value;
    const rest = homeValue.value;
    return y < rest - zoneSlop ? 'history' : y > rest + zoneSlop ? 'queue' : 'home';
  }, (next, previous) => {
    if (next !== previous) scheduleOnRN(setZone, next);
  });

  // What the handlers read when a gesture ends, without making them new on every render.
  const latest = useRef({ queue, modes, onTrackMenu, autoScroll });
  latest.current = { queue, modes, onTrackMenu, autoScroll };
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The moves end on the UI thread at once; the lifted cell's place above its neighbours goes with
  // the next render.
  const endMotion = useCallback(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = null;
    latest.current.autoScroll.setActive(false);
    drag.key.set('');
    drag.part.set('');
    drag.toPart.set('');
    drag.dropping.set(false);
    drag.y.set(0);
    swipe.key.set('');
    swipe.x.set(0);
    gap.part.set('');
    gap.index.set(-1);
    gap.shift.set(0);
  }, [drag, gap, swipe]);
  const reset = useCallback(() => {
    endMotion();
    setLifted(null);
  }, [endMotion]);

  // A change waits for the queue to take it; if the queue never does (refused), the rows go back.
  const settleLater = useCallback(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(reset, 1500);
  }, [reset]);

  // The rows are redrawn where the queue now has them. A dropped row and a closed gap need no
  // reset to look right then: the rows' styles tell the old order from the new one on the UI thread
  // (`orderBefore`), so they are right in whichever frame the new rows land. The moves are cleared
  // a few frames on, once that has surely happened: cleared here, the shared values reached the UI
  // thread before the reordered rows did, and for two frames the rows were drawn back in their
  // old places over the new ones. A queue change under a drag that is still held (a song ended)
  // ends the drag where it was. The state goes a frame later: an update made here is a nested
  // one, and with the list's own (VirtualizedList re-renders itself from componentDidUpdate) such
  // updates crashed the app with "Maximum update depth exceeded".
  useLayoutEffect(() => {
    if (drag.key.get() === '' && gap.part.get() === '' && swipe.key.get() === '') return;
    const settling = (drag.key.get() !== '' && drag.dropping.get()) || gap.part.get() !== '';
    if (!settling) {
      endMotion();
      requestAnimationFrame(() => setLifted(null));
      return;
    }
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(reset, settleFrames);
  }, [drag, endMotion, gap, items, reset, swipe]);

  useEffect(() => () => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
  }, []);

  const move = useCallback((id: string, part: QueuePart, to: number) => {
    const entries = queuePartEntries(latest.current.queue, part);
    const message = moveQueueRow(entries, id, to, actions.moveInQueue, entry => store.get(entry.trackId, entry.albumId)?.title);
    if (message) announce(message);
  }, [actions, store]);

  // Into another part of what plays next, with Undo on the player. Whether the queue took it.
  const moveAcross = useCallback((id: string, part: QueuePart, target: QueueTarget) => {
    const entry = queuePartEntries(latest.current.queue, part).find(candidate => candidate.id === id);
    if (!entry) return false;
    const title = store.get(entry.trackId, entry.albumId)?.title;
    const notice = queueMoveNotice(target.part, latest.current.modes.context, title);
    if (!actions.moveInQueue(id, target.index, upcomingLists[target.part], notice)) return false;
    announce(title ? `${notice.message}: ${title}` : notice.message);
    return true;
  }, [actions, store]);

  const drags = upcomingMoves(queue, modes.autoplay, edits);
  // Which parts show, as a key: a row's Move up and Move down change only when it does.
  const shownKey = [queue.manual.length > 0, queue.queue.length > 0, modes.autoplay && queue.autoplayQueue.length > 0].join();

  const handlers = useMemo<QueueHandlers>(() => ({
    play: (part, entryId, track) => {
      if (!edits.control) {
        haptics.reject();
        playbackStatus.report({ message: HOST_CONTROLS_MESSAGE });
        return;
      }
      if (part === 'history') actions.playNow(track);
      else actions.playQueueEntry(entryId);
    },
    menu: (trackId, albumId) => latest.current.onTrackMenu(trackId, albumId),
    lift: entryId => {
      haptics.dragStart();
      setLifted(entryId);
      latest.current.autoScroll.setActive(true);
    },
    drop: (entryId, part, from, toPart, to) => {
      latest.current.autoScroll.setActive(false);
      if (!edits.move) return reset();
      const entries = queuePartEntries(latest.current.queue, part);
      if (entries[from]?.id !== entryId) return reset();
      if (toPart !== part && isUpcoming(toPart)) {
        if (moveAcross(entryId, part, { part: toPart, index: to })) settleLater();
        else reset();
      } else if (to !== from) {
        move(entryId, part, to);
        settleLater();
      } else {
        reset();
      }
    },
    move,
    step: (entryId, part, direction) => {
      if (!edits.move || !isUpcoming(part)) return;
      const { queue: current, modes: playing } = latest.current;
      const target = queueStep(current, playing.autoplay, part, entryId, direction);
      if (!target) return;
      if (target.part === part) move(entryId, part, target.index);
      else moveAcross(entryId, part, target);
    },
    remove: (entryId, title, part) => {
      const found = queuePartEntries(latest.current.queue, part).find(entry => entry.id === entryId);
      if (!found || !edits.remove(found, part)) return;
      actions.removeWithUndo(entryId, title || undefined, part === 'history' || part === 'previous' ? 'history' : 'queue');
      settleLater();
    },
    enqueue: (entryId, part, track) => {
      if (part === 'manual') {
        if (!edits.move) return;
        const end = latest.current.queue.manual.length - 1;
        if (end < 0 || !latest.current.queue.manual.some(entry => entry.id === entryId)) return;
        haptics.confirm();
        return move(entryId, part, end);
      }
      if (!edits.enqueue || !track) return;
      if (actions.enqueue([track], 'last')) haptics.confirm();
    },
    swiping: settleLater,
    edits,
    drags,
    across: part => queueAcross(latest.current.queue, latest.current.modes.autoplay, part),
    // `shownKey`: the rows' Move up and Move down (`across`) follow the parts shown.
  }), [actions, drags, edits, move, moveAcross, reset, settleLater, shownKey]);

  const scrollHome = useCallback((animated: boolean) => {
    listRef.current?.scrollToOffset({ offset: homeValue.get(), animated });
  }, [homeValue, listRef]);

  // Opened, and opened again, the page rests on Up next at the top of the list.
  const wasSelected = useRef(false);
  useEffect(() => {
    if (!viewport) return;
    const opening = selected && !wasSelected.current;
    wasSelected.current = selected;
    // A frame on, once the footer that lets the toggles reach the top is laid out.
    if (opening) requestAnimationFrame(() => scrollHome(false));
  }, [scrollHome, selected, viewport]);

  // Resting on the toggles as the history above them grows (a song ended), the page stays on
  // them. `maintainVisibleContentPosition` does this natively; this catches the change it
  // cannot anchor (the row it held on left the list) and is a no-op otherwise.
  const zoneRef = useRef(zone);
  zoneRef.current = zone;
  const shownHome = useRef(homeOffset);
  useLayoutEffect(() => {
    if (shownHome.current === homeOffset) return;
    shownHome.current = homeOffset;
    if (zoneRef.current === 'home' && selected) requestAnimationFrame(() => scrollHome(false));
  }, [homeOffset, scrollHome, selected]);

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    m.width.set(width);
    setViewport(height);
    pageRef.current?.measureInWindow((_, y) => setPageTop(y));
  }, [m]);

  const onHeadingAction = useCallback((action: 'clearHistory' | 'clearQueue') => {
    if (!edits.control) return;
    if (action === 'clearHistory') setConfirmClear(true);
    else actions.clearQueue();
  }, [actions, edits.control]);

  const renderItem = useCallback(({ item }: { item: QueuePageItem }) => {
    switch (item.kind) {
      case 'row': return <QueueRow item={item} rowHeight={heights.row} />;
      case 'heading': return <Heading item={item} height={heights.heading} onAction={onHeadingAction} />;
      case 'autoplay': return <AutoplayHeading on={item.on} control={edits.control} height={heights.autoplay} />;
      case 'empty': return <EmptyUpNext autoplay={item.autoplay} edits={edits} height={heights.empty} />;
    }
  }, [edits, heights, onHeadingAction]);

  const getItemLayout = useCallback((_: ArrayLike<QueuePageItem> | null | undefined, index: number) => ({
    length: offsets[index + 1]! - offsets[index]!, offset: offsets[index]!, index,
  }), [offsets]);

  // The dragged row draws over its neighbours.
  const cellStyle = useCallback(({ item }: { item: QueuePageItem }) =>
    item.kind === 'row' && item.entry.id === lifted ? styles.liftedCell : undefined, [lifted]);

  return <View style={styles.page} ref={pageRef}>
    {edits.control && <QueueToggles height={heights.toggles} offColor={toggleOff} />}
    <MotionContext.Provider value={m}>
      <HandlersContext.Provider value={handlers}>
        <GestureDetector gesture={m.scrollGesture}>
          <Animated.FlatList
            ref={listRef}
            data={items}
            renderItem={renderItem}
            keyExtractor={itemKey}
            getItemLayout={getItemLayout}
            initialScrollIndex={home}
            extraData={lifted}
            CellRendererComponentStyle={cellStyle}
            strictMode
            initialNumToRender={14}
            maxToRenderPerBatch={12}
            windowSize={9}
            // Rows above and below the screen stay attached, so their covers load as they mount (out of
            // view) rather than once scrolled in: a clipped row's image has no size until it is attached,
            // and the history showed its covers' colour for a few frames as it was pulled into view.
            removeClippedSubviews={false}
            onLayout={onLayout}
            // History arriving above keeps the view on Up next. Only there: on in the history, it moved
            // the view as the rows above it were drawn in, so the top rows stayed under the pinned
            // heading, out of reach, and a pull there snapped back.
            maintainVisibleContentPosition={zone === 'home' ? visiblePosition : undefined}
            contentInsetAdjustmentBehavior="never"
            showsVerticalScrollIndicator={false}
            // Rows going under the transport fade out rather than being cut through.
            fadingEdgeLength={{ start: 0, end: listFade }}
            ListFooterComponent={<View style={{ height: footer }} />}
          />
        </GestureDetector>
      </HandlersContext.Provider>
    </MotionContext.Provider>
    {/* Opaque, with an edge where the rows go under it, so a row half under it reads as scrolled away rather than cut. */}
    {pinnable.length ? <View pointerEvents="box-none" style={[styles.pinSlot, { top: togglesHeight, height: heights.heading + 1 }]}>
      {pinnable.map(pin => <PinnedHeading key={pin.key} from={pin.offset} until={pin.until} height={heights.heading} scroll={scroll}
        color={pinColor} title={pin.title} action={pin.action} onAction={onHeadingAction} />)}
    </View> : null}
    {/* A small extended FAB, raised off the page, floating over the list's foot on a scrim in the
        backdrop's colour, so no row or heading shows half-faded under or beside it. The FAB
        scales in and out, as a FAB does: Android does not fade an elevated view's shadow with
        its parent, so a fade left an empty shadowed pill over the queue for a frame or two. */}
    {zone === 'history' && <Animated.View pointerEvents="none" entering={FadeIn.duration(motion.duration.short4)} exiting={FadeOut.duration(motion.duration.short4)}
      style={[styles.backScrim, { height: backSlotHeight + backScrimFade }]}>
      <LinearGradient style={StyleSheet.absoluteFill} colors={backScrim} locations={[0, backScrimFade / (backSlotHeight + backScrimFade), 1]} />
    </Animated.View>}
    {zone === 'history' && <Animated.View pointerEvents="box-none" entering={ZoomIn.duration(motion.duration.short4)} exiting={ZoomOut.duration(motion.duration.short4)}
      style={[styles.backSlot, { height: backSlotHeight }]}>
      <Fab icon="arrow.down" label="Back to Up next" color="secondaryContainer" onPress={() => scrollHome(true)} />
    </Animated.View>}
    <Dialog
      visible={confirmClear}
      title={`${queueHistoryPrompt.label}?`}
      text={queueHistoryPrompt.detail}
      confirm={{ label: 'Clear history', onPress: () => { setConfirmClear(false); actions.clearHistory(); } }}
      dismiss={{ label: 'Cancel', onPress: () => setConfirmClear(false) }}
      onDismiss={() => setConfirmClear(false)}
    />
  </View>;
}

const itemKey = (item: QueuePageItem) => item.key;
// Haptics the gestures play from the UI thread, as plain functions rather than the whole set.
const tick = haptics.segmentTick;
const confirmed = haptics.confirm;
const visiblePosition = { minIndexForVisible: 0 };
/** How long after a drop or removal reaches the list its moves are cleared, in ms (a few frames). */
const settleFrames = 120;
/** How far over the list's bottom edge its rows fade out. */
const listFade = 32;
/** "Back to Up next"'s room at the list's foot (a 56 dp FAB with space around it), and the scrim's fade above it. */
const backSlotHeight = 76;
const backScrimFade = 40;
/** How much a held row grows as it lifts. */
const liftScale = 1.03;

type Mode = 'shuffle' | 'repeat' | 'autoplay';

/**
 * Shuffle, Repeat and Autoplay as Expressive's connected button group of toggle buttons, extra
 * small, so the list keeps the room: three equal buttons 2 dp apart, each filling with `primary`
 * and rounding its inner corners off when on, `secondaryContainer` with small inner corners when
 * off. Repeat goes off, all, one: its icon says which.
 */
const QueueToggles = memo(function QueueToggles({ height, offColor }: { height: number; offColor?: string }) {
  const colors = useM3Colors();
  const { shuffle, repeat, autoplay } = usePlaybackModes();
  const actions = usePlaybackActions();
  const value = useMemo(() => [shuffle && 'shuffle', repeat !== 'off' && 'repeat', autoplay && 'autoplay'].filter(Boolean) as Mode[], [autoplay, repeat, shuffle]);
  const options = useMemo(() => [
    { key: 'shuffle', icon: 'shuffle', label: 'Shuffle' },
    { key: 'repeat', icon: repeat === 'one' ? 'repeat.1' : 'repeat', label: 'Repeat', accessibilityLabel: repeat === 'one' ? 'Repeat one' : 'Repeat' },
    { key: 'autoplay', icon: 'infinity', label: 'Autoplay' },
  ] as const, [repeat]);
  // In dark, the buttons that are off are tonal containers on the backdrop where they sit (light keeps the scheme's pale ones).
  const off = useMemo(() => ({ container: offColor ?? colors.secondaryContainer, content: offColor ? colors.onSurface : colors.onSecondaryContainer }), [colors, offColor]);
  const change = (next: Mode[]) => {
    const toggled = (['shuffle', 'repeat', 'autoplay'] as const).find(mode => next.includes(mode) !== value.includes(mode));
    if (toggled === 'shuffle') actions.toggleShuffle();
    else if (toggled === 'repeat') actions.cycleRepeat();
    else if (toggled === 'autoplay') actions.toggleAutoplay();
  };
  return <View style={[styles.toggles, { height }]}>
    <ConnectedButtonGroup multiple fill size="xs" accessibilityLabel="Playback modes" options={options} value={value} onChange={change} offColors={off} style={styles.toggleGroup} />
  </View>;
});

/**
 * A history heading pinned over the top of the list while the list is scrolled past it (`from`),
 * until the next heading (`until`) pushes it up and out. Off, it is moved out of its slot rather
 * than hidden, so it takes no touches.
 */
function PinnedHeading({ from, until, height, scroll, color, title, action, onAction }: {
  from: number; until: number; height: number; scroll: SharedValue<number>; color: string;
  title: string; action?: 'clearHistory' | 'clearQueue'; onAction: (action: 'clearHistory' | 'clearQueue') => void;
}) {
  const colors = useM3Colors();
  const style = useAnimatedStyle(() => {
    const y = scroll.value;
    const pushed = Math.min(0, until - height - y);
    return { transform: [{ translateY: y > from && pushed > -height ? pushed : -height - 2 }] };
  });
  return <Animated.View style={[styles.pinned, { height, backgroundColor: color, borderBottomColor: colors.outlineVariant }, style]}>
    <HeadingContent title={title} action={action} onAction={onAction} />
  </Animated.View>;
}

const Heading = memo(function Heading({ item, height, onAction }: {
  item: Extract<QueuePageItem, { kind: 'heading' }>; height: number; onAction: (action: 'clearHistory' | 'clearQueue') => void;
}) {
  return <View style={[styles.heading, { height }]}>
    <HeadingContent title={item.title} detail={item.detail} action={item.action} onAction={onAction} />
  </View>;
});

/**
 * A heading, as iOS's: its title bold (titleMedium emphasized, in `onSurface`), how many songs it
 * has under it (bodyMedium, `onSurfaceVariant`), and its text button (Clear) at the end.
 */
function HeadingContent({ title, detail, action, onAction }: {
  title: string; detail?: string; action?: 'clearHistory' | 'clearQueue'; onAction: (action: 'clearHistory' | 'clearQueue') => void;
}) {
  const colors = useM3Colors();
  return <View style={[styles.headingRow, action ? styles.headingWithAction : null]}
    accessible={!action} accessibilityRole={action ? undefined : 'header'} accessibilityLabel={action ? undefined : [title, detail].filter(Boolean).join(', ')}>
    <View style={styles.headingTitle} accessible={Boolean(action)} accessibilityRole={action ? 'header' : undefined}
      accessibilityLabel={action ? [title, detail].filter(Boolean).join(', ') : undefined}>
      <Text variant="titleMediumEmphasized" numberOfLines={1}>{title}</Text>
      {detail ? <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={1}>{detail}</Text> : null}
    </View>
    {action
      ? <Button variant="text" label="Clear" accessibilityLabel={action === 'clearQueue' ? 'Clear queue' : queueHistoryPrompt.label}
        onPress={() => onAction(action)} />
      : null}
  </View>;
}

const AutoplayHeading = memo(function AutoplayHeading({ on, control, height }: { on: boolean; control: boolean; height: number }) {
  const colors = useM3Colors();
  return <View style={[styles.heading, styles.autoplayHeading, { height }]}>
    <Icon name="infinity" size={24} color={on ? colors.primary : colors.onSurfaceVariant} filled={on} />
    <View style={styles.headingTitle}>
      <Text variant="titleMediumEmphasized" accessibilityRole="header" numberOfLines={1}>Autoplay</Text>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={1}>
        {autoplayHint(on, control)}.
      </Text>
    </View>
  </View>;
});

const EmptyUpNext = memo(function EmptyUpNext({ autoplay, edits, height }: { autoplay: boolean; edits: QueueEdits; height: number }) {
  const colors = useM3Colors();
  return <View style={[styles.empty, { height }]} accessible>
    <View style={[styles.emptyIcon, { backgroundColor: colors.secondaryContainer }]}>
      <Icon name="music.note.list" size={28} color={colors.onSecondaryContainer} />
    </View>
    <Text variant="titleMediumEmphasized" numberOfLines={1} style={styles.emptyText}>Nothing up next</Text>
    <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={3} style={styles.emptyText}>
      {edits.enqueue ? 'Songs you add to the queue appear here.' : 'Only the host can add songs.'}
      {!autoplay && edits.control ? ' Turn on Autoplay to keep the music going.' : ''}
    </Text>
  </View>;
});

/** What a row shows: its song, or why it is empty, gray when it will be skipped. */
function useRowSong(entry: QueueEntry) {
  const track = useTrack(entry.trackId, entry.albumId);
  const { offline } = useRealtime();
  const playable = useCanPlay(track);
  const viewer = useViewer();
  const addedBy = useAddedBy(entry);
  const row = queueRow(entry, track, { playable, offline, viewer });
  const pending = track ? null : pendingQueueRow(offline);
  const title = pending?.title ?? track?.title ?? '';
  const detail = [pending?.detail || row.detail, addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ');
  return { track, title, detail, pending: pending !== null, unavailable: row.unavailable };
}

const QueueRow = memo(function QueueRow({ item, rowHeight }: { item: RowItem; rowHeight: number }) {
  return <MovableRow item={item} rowHeight={rowHeight} />;
}, (a, b) => a.rowHeight === b.rowHeight && a.item.entry === b.item.entry && a.item.part === b.item.part
  && a.item.index === b.item.index && a.item.total === b.item.total);

/**
 * A row of the queue. A row of what plays next reorders by a long-press drag or its handle; a
 * row of the history or of Previous from plays its song, or opens its menu on a long press. Any
 * row swipes (`queueRowSwipes`). Its gestures read and write the page's one set of shared
 * values; its styles follow them on the UI thread.
 */
function MovableRow({ item, rowHeight }: { item: RowItem; rowHeight: number }) {
  const colors = useM3Colors();
  const handlers = useContext(HandlersContext)!;
  const m = useContext(MotionContext)!;
  const { drag, swipe, gap, scroll, listRef, width } = m;
  const { lift, drop, remove, enqueue, swiping: removing, edits, drags } = handlers;
  const song = useRowSong(item.entry);
  const [swiping, setSwiping] = useState(false);
  const { entry, part, index, total } = item;
  const id = entry.id;
  const movable = movableParts.includes(part);
  // Every row of what plays next has a handle while any can move: the only song of Next in queue
  // can go down into Next from, and back.
  const reorderable = movable && drags;
  const across = handlers.across(part);
  const swipes = queueRowSwipes(entry, part, movable ? { index, total, list: lists[part as keyof typeof lists] } : undefined, {
    queueable: Boolean(song.track) && !song.unavailable, edits,
  });
  const startSwipe = swipes.leading[0] ? queueSwipes[swipes.leading[0]] : null;
  const endSwipe = swipes.trailing[0] ? queueSwipes[swipes.trailing[0]] : null;
  const canStart = startSwipe !== null;
  const canEnd = endSwipe !== null;
  const title = song.track?.title ?? '';
  const lifted = colors.surfaceContainerHigh;
  const reduceMotion = m.reduceMotion;

  const begin = (absoluteY: number) => {
    'worklet';
    if (drag.key.value !== '') return;
    swipe.key.value = '';
    drag.key.value = id;
    drag.part.value = part;
    drag.from.value = index;
    drag.toPart.value = part;
    drag.to.value = index;
    drag.y.value = 0;
    drag.scrollStart.value = scroll.value;
    drag.fingerY.value = absoluteY;
    drag.dropping.value = false;
    drag.ids.value = m.partIds.value;
    const box = measure(listRef);
    drag.listTop.value = box ? box.pageY : 0;
    drag.listHeight.value = box ? box.height : 0;
    scheduleOnRN(lift, id);
  };
  const follow = (translationY: number, absoluteY: number) => {
    'worklet';
    if (drag.key.value !== id || drag.dropping.value) return;
    drag.y.value = translationY;
    drag.fingerY.value = absoluteY;
    const slot = queueDropSlot(m.dragParts.value, part, index, translationY + scroll.value - drag.scrollStart.value, rowHeight);
    if (slot.part !== drag.toPart.value || slot.index !== drag.to.value) {
      drag.toPart.value = slot.part;
      drag.to.value = slot.index;
      scheduleOnRN(tick);
    }
  };
  const end = (canceled: boolean) => {
    'worklet';
    if (drag.key.value !== id || drag.dropping.value) return;
    drag.dropping.value = true;
    const toPart = canceled ? part : drag.toPart.value;
    const to = canceled ? index : drag.to.value;
    drag.toPart.value = toPart;
    drag.to.value = to;
    // Into its slot, then the queue takes the move; the rows stay put until it has.
    const parts = m.dragParts.value;
    const landing = queueSlotTop(parts, toPart, to, rowHeight) - queueSlotTop(parts, part, index, rowHeight);
    drag.y.value = withSpring(landing - (scroll.value - drag.scrollStart.value), motion.spatial.default, () => {
      scheduleOnRN(drop, id, part, index, toPart, to);
    });
  };

  const hold = usePanGesture({
    enabled: reorderable,
    activateAfterLongPress: 300,
    onActivate: event => begin(event.absoluteY),
    onUpdate: event => follow(event.translationY, event.absoluteY),
    onDeactivate: event => end(event.canceled),
  });
  const handlePan = usePanGesture({
    enabled: reorderable,
    activeOffsetY: [-4, 4],
    failOffsetX: [-16, 16],
    block: m.scrollGesture,
    onActivate: event => begin(event.absoluteY),
    onUpdate: event => follow(event.translationY, event.absoluteY),
    onDeactivate: event => end(event.canceled),
  });
  const swipePan = usePanGesture({
    enabled: canStart || canEnd,
    activeOffsetX: [-16, 16],
    failOffsetY: [-12, 12],
    onActivate: () => {
      if (drag.key.value !== '' || gap.part.value !== '') return;
      swipe.key.value = id;
      swipe.x.value = 0;
      swipe.armed.value = false;
      scheduleOnRN(setSwiping, true);
    },
    onUpdate: event => {
      if (swipe.key.value !== id) return;
      // Towards an edge with no action the row only gives a little.
      const x = event.translationX;
      swipe.x.value = x > 0 && !canStart ? Math.min(12, x / 4) : x < 0 && !canEnd ? Math.max(-12, x / 4) : x;
      const armed = Math.abs(swipe.x.value) >= queueSwipeThreshold(width.value);
      if (armed !== swipe.armed.value) {
        swipe.armed.value = armed;
        scheduleOnRN(tick);
      }
    },
    onDeactivate: event => {
      if (swipe.key.value !== id) return;
      const outcome = event.canceled ? 'none' : queueSwipeOutcome(swipe.x.value, event.velocityX, width.value, { start: canStart, end: canEnd });
      if (outcome === 'remove') {
        scheduleOnRN(confirmed);
        scheduleOnRN(removing);
        // Out over the error container, then the rows under it close the gap, then it leaves the queue.
        swipe.x.value = withSpring(-width.value, { ...motion.spatial.default, velocity: event.velocityX, overshootClamping: true }, finished => {
          if (!finished) return;
          gap.ids.value = m.partIds.value[part] ?? [];
          gap.part.value = part;
          gap.index.value = index;
          gap.shift.value = 0;
          gap.shift.value = withSpring(-rowHeight, { ...motion.spatial.default, overshootClamping: true }, () => {
            scheduleOnRN(remove, id, title, part);
          });
        });
        return;
      }
      if (outcome === 'queue') scheduleOnRN(enqueue, id, part, song.track);
      swipe.x.value = withSpring(0, { ...motion.spatial.default, velocity: event.velocityX }, finished => {
        if (swipe.key.value === id) {
          // Swiped again before it was back.
          if (!finished) return;
          swipe.key.value = '';
        }
        scheduleOnRN(setSwiping, false);
      });
    },
  });
  const rowGesture = useCompetingGestures(swipePan, hold);

  // The row's place: lifted under the finger, making room for the dragged row, or closing a gap.
  const placeStyle = useAnimatedStyle(() => {
    const key = drag.key.value;
    const involved = drag.part.value === part || drag.toPart.value === part;
    // Dropped, or a row removed above, and the list already draws the new order: nothing to move.
    if ((key !== '' && drag.dropping.value && involved && !orderBefore(drag.ids.value[part] ?? [], id, index))
      || (gap.part.value === part && !orderBefore(gap.ids.value, id, index))) {
      return { transform: [{ translateY: 0 }, { scale: 1 }], opacity: 1 };
    }
    if (key === id) {
      const scale = drag.dropping.value ? 1 : liftScale;
      return {
        transform: [
          { translateY: drag.y.value + scroll.value - drag.scrollStart.value },
          { scale: reduceMotion ? scale : withSpring(scale, motion.spatial.default) },
        ],
        opacity: 1,
      };
    }
    let shift = 0;
    if (key !== '' && involved) {
      const from = drag.from.value;
      const to = drag.to.value;
      if (drag.part.value === part && drag.toPart.value === part) {
        if (index > from && index <= to) shift = -rowHeight;
        else if (index < from && index >= to) shift = rowHeight;
      } else if (drag.part.value === part) {
        // Its row is over another part: the rows under it close up.
        if (index > from) shift = -rowHeight;
      } else if (index >= to) {
        // The row is over this part: the rows from its place make room.
        shift = rowHeight;
      }
    }
    let opacity = 1;
    if (gap.part.value === part) {
      if (index > gap.index.value) shift = gap.shift.value;
      else if (index === gap.index.value) opacity = Math.max(0, 1 + gap.shift.value / rowHeight);
    }
    const settled = gap.part.value === part || key === '' || reduceMotion;
    return {
      transform: [{ translateY: settled ? shift : withSpring(shift, motion.spatial.default) }, { scale: 1 }],
      opacity,
    };
  });
  // The raised surface under a held row: it rises as the row lifts and sinks back as it settles.
  const surfaceStyle = useAnimatedStyle(() => {
    const held = drag.key.value === id && !drag.dropping.value;
    if (reduceMotion) return { opacity: held ? 1 : 0 };
    return { opacity: withTiming(held ? 1 : 0, { duration: held ? motion.duration.short4 : motion.duration.medium2 }) };
  });
  const slideStyle = useAnimatedStyle(() => ({ transform: [{ translateX: swipe.key.value === id ? swipe.x.value : 0 }] }));

  const onAccessibilityAction = (event: AccessibilityActionEvent) => {
    switch (event.nativeEvent.actionName) {
      case 'moveUp': return handlers.step(id, part, 'up');
      case 'moveDown': return handlers.step(id, part, 'down');
      case 'queue': return handlers.enqueue(id, part, song.track);
      case 'remove': return handlers.remove(id, title, part);
    }
  };

  return <Animated.View style={placeStyle}>
    <Animated.View pointerEvents="none" style={[styles.liftedSurface, { backgroundColor: lifted }, surfaceStyle]} />
    {swiping ? <SwipeBackdrop id={id} start={startSwipe?.icon} end={endSwipe?.icon} /> : null}
    <GestureDetector gesture={rowGesture} touchAction="pan-y">
      <Animated.View style={slideStyle}>
        <RowBody song={song} rowHeight={rowHeight}
          onPress={() => { if (song.track && !song.unavailable) handlers.play(part, id, song.track); }}
          // The history's rows don't move: a long press opens their menu.
          onLongPress={reorderable ? undefined : () => { haptics.longPress(); handlers.menu(entry.trackId, entry.albumId); }}
          onMenu={() => handlers.menu(entry.trackId, entry.albumId)}
          accessibilityActions={[
            ...reorderable && (index > 0 || across.above) ? [{ name: 'moveUp', label: 'Move up' }] : [],
            ...reorderable && (index + 1 < total || across.below) ? [{ name: 'moveDown', label: 'Move down' }] : [],
            ...startSwipe ? [{ name: 'queue', label: startSwipe.title }] : [],
            ...endSwipe ? [{ name: 'remove', label: endSwipe.title }] : [],
          ]}
          onAccessibilityAction={onAccessibilityAction}
          handle={reorderable ? <GestureDetector gesture={handlePan}>
            <View style={styles.handle} onStartShouldSetResponder={() => true} importantForAccessibility="no-hide-descendants">
              <Icon name="line.3.horizontal" size={24} color={colors.onSurfaceVariant} />
            </View>
          </GestureDetector> : null} />
      </Animated.View>
    </GestureDetector>
  </Animated.View>;
}

/**
 * Whether a row is still drawn where it was when a move began: its index then (in `ids`) is the
 * one it is drawn with. Once the list draws the new order, every row the move shifted has another.
 */
function orderBefore(ids: readonly string[], id: string, index: number): boolean {
  'worklet';
  return ids.indexOf(id) === index;
}

/** Behind a swiped row: Add to queue (tertiary) from its start, Remove (error) from its end, as far as it has moved. */
function SwipeBackdrop({ id, start, end }: { id: string; start: string | undefined; end: string | undefined }) {
  const colors = useM3Colors();
  const { swipe } = useContext(MotionContext)!;
  const startStyle = useAnimatedStyle(() => ({ width: swipe.key.value === id ? Math.max(0, swipe.x.value) : 0 }));
  const endStyle = useAnimatedStyle(() => ({ width: swipe.key.value === id ? Math.max(0, -swipe.x.value) : 0 }));
  const iconStyle = useAnimatedStyle(() => ({ transform: [{ scale: withSpring(swipe.armed.value ? 1.2 : 1, motion.spatial.fast) }] }));
  return <View style={StyleSheet.absoluteFill} pointerEvents="none" importantForAccessibility="no-hide-descendants">
    {start ? <Animated.View style={[styles.backdrop, styles.backdropStart, { backgroundColor: colors.tertiaryContainer }, startStyle]}>
      <Animated.View style={iconStyle}><Icon name={start} size={24} color={colors.onTertiaryContainer} /></Animated.View>
    </Animated.View> : null}
    {end ? <Animated.View style={[styles.backdrop, styles.backdropEnd, { backgroundColor: colors.errorContainer }, endStyle]}>
      <Animated.View style={iconStyle}><Icon name={end} size={24} color={colors.onErrorContainer} /></Animated.View>
    </Animated.View> : null}
  </View>;
}

/** A queue row: cover, title, credit (and who added it), its menu, and a drag handle where it reorders. */
function RowBody({ song, rowHeight, onPress, onLongPress, onMenu, handle, accessibilityActions, onAccessibilityAction }: {
  song: ReturnType<typeof useRowSong>;
  rowHeight: number;
  onPress: () => void;
  onLongPress?: () => void;
  onMenu: () => void;
  handle?: React.ReactNode;
  accessibilityActions?: { name: string; label: string }[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
}) {
  const colors = useM3Colors();
  const { track, title, detail, pending, unavailable } = song;
  return <Pressable
    onPress={onPress}
    onLongPress={onLongPress}
    // A pull that starts on a row scrolls without lighting it, as the other lists do.
    unstable_pressDelay={listPressDelay}
    android_ripple={{ color: withAlpha(colors.onSurface, state.pressed * 1.6), foreground: true }}
    accessibilityRole="button"
    accessibilityLabel={[title, detail].filter(Boolean).join(', ')}
    accessibilityState={{ disabled: unavailable }}
    accessibilityActions={accessibilityActions}
    onAccessibilityAction={onAccessibilityAction}
    style={[styles.row, { height: rowHeight }, handle ? styles.rowWithHandle : null]}>
    <View style={[styles.rowSong, unavailable && styles.unavailable]}>
      {/* Until its song arrives, a tonal square holds the cover's place. */}
      {track
        ? <Cover artwork={track.album?.artwork} size={coverSize} radius={shape.small} style={{ backgroundColor: track.album?.artwork?.color ?? colors.surfaceContainerHighest }} />
        : <View style={[styles.coverPlaceholder, { backgroundColor: colors.surfaceContainerHighest }]}>
          <Icon name="music.note" size={20} color={colors.onSurfaceVariant} />
        </View>}
      <View style={styles.rowCopy}>
        <Text variant="bodyLargeEmphasized" numberOfLines={1} color={pending ? colors.onSurfaceVariant : colors.onSurface}>{title}</Text>
        {detail ? <Text variant="bodyMedium" numberOfLines={1} color={colors.onSurfaceVariant}>{detail}</Text> : null}
      </View>
    </View>
    <IconButton icon="ellipsis" accessibilityLabel={`Options for ${track?.title || 'this song'}`} onPress={onMenu} />
    {handle}
  </Pressable>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  liftedCell: { zIndex: 1 },
  // A held row is a card at level 4, as Material draws a dragged list item.
  liftedSurface: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: shape.large, elevation: elevation.level4 },
  toggles: { justifyContent: 'center', paddingHorizontal: gutter, paddingBottom: 4 },
  toggleGroup: { alignSelf: 'stretch' },
  heading: { justifyContent: 'flex-end' },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingLeft: gutter, paddingRight: gutter, paddingBottom: 8 },
  headingWithAction: { paddingRight: 4 },
  pinSlot: { position: 'absolute', left: 0, right: 0, overflow: 'hidden' },
  pinned: { position: 'absolute', top: 0, left: 0, right: 0, justifyContent: 'flex-end', borderBottomWidth: StyleSheet.hairlineWidth },
  backSlot: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', justifyContent: 'center', alignItems: 'center' },
  backScrim: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  coverPlaceholder: { width: coverSize, height: coverSize, borderRadius: shape.small, alignItems: 'center', justifyContent: 'center' },
  headingTitle: { flex: 1, minWidth: 0 },
  autoplayHeading: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingTop: 12, paddingHorizontal: gutter },
  empty: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: gutter * 2, gap: 4 },
  emptyIcon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  emptyText: { textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: gutter, paddingRight: 4 },
  rowWithHandle: { paddingRight: 0 },
  rowSong: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 16 },
  rowCopy: { flex: 1, minWidth: 0 },
  unavailable: { opacity: state.disabledContent },
  handle: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  backdrop: { position: 'absolute', top: 4, bottom: 4, borderRadius: shape.large, overflow: 'hidden', justifyContent: 'center' },
  backdropStart: { left: 0, alignItems: 'flex-start', paddingLeft: 24 },
  backdropEnd: { right: 0, alignItems: 'flex-end', paddingRight: 24 },
});
