import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { usePanGesture, type PanGesture } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming, type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import type { QueueEntry } from '@squirmy/contracts';
import { usePlaybackActions, useSessionSelection } from '../playback';
import { selectionFeedback } from './design';
import { landedPage, nextEntry, previousEntry, skipCommits, skipDirection, swipeOffset, type PendingSkip } from './skipSwipe';
import type { Motion } from './transition';

// Barely overshoots, so a page springing back never shows its neighbour's edge.
const springBack = { damping: 30, stiffness: 320 };
const fadeOutMs = 90;
const fadeInMs = 160;
/** How long a skip may take to show in the session before the pages go back to the song that plays. */
const confirmMs = 600;

type Shown = { id: string | null; page: number };

/** The mini-player's titles and Now Playing's covers each have their own strip. */
export type SkipSwipe = {
  gesture: PanGesture;
  /** The strip's offset in points: minus its page times its width, plus the finger. */
  scroll: SharedValue<number>;
  /** The page the UI thread has the strip on, or on its way to. */
  page: SharedValue<number>;
  width: SharedValue<number>;
  /** The strip's opacity, which cross-fades a skip in place of the slide with Reduce Motion. */
  fade: SharedValue<number>;
  canNext: SharedValue<boolean>;
  canPrevious: SharedValue<boolean>;
  /** The UI thread snapshots the song at release, before the slide can be overtaken. */
  entryId: SharedValue<string | null>;
  /** The song and page the strip last rendered. */
  shown: RefObject<Shown>;
  pending: RefObject<PendingSkip | null>;
  /** Changes the song as a finished swipe does, without the slide: VoiceOver's actions. */
  skip: (direction: 1 | -1) => void;
};

/** The mini-player marks a swipe so releasing it cannot also open Now Playing. */
type Surface = { kind: 'mini'; onActivate: () => void } | { kind: 'artwork'; currentId: string | null; feedback: () => void };

export function useSkipSwipe(motion: Motion, surface: Surface): SkipSwipe {
  const artwork = surface.kind === 'artwork';
  const feedback = artwork ? surface.feedback : selectionFeedback;
  const onActivate = artwork ? undefined : surface.onActivate;
  const actions = usePlaybackActions();
  const reduceMotion = useReducedMotion();
  const scroll = useSharedValue(0);
  const page = useSharedValue(0);
  const width = useSharedValue(0);
  const fade = useSharedValue(1);
  const canNext = useSharedValue(false);
  const canPrevious = useSharedValue(false);
  const entryId = useSharedValue(artwork ? surface.currentId : null);
  const dragging = useSharedValue(false);
  const startOffset = useSharedValue(0);
  const shown = useRef<Shown>({ id: null, page: 0 });
  const pending = useRef<PendingSkip | null>(null);

  const play = (direction: 1 | -1) => {
    if (direction > 0) actions.next();
    else actions.previousTrack();
  };
  const restore = () => {
    const back = shown.current.page;
    scheduleOnUI(() => {
      'worklet';
      if (page.value === back) return;
      page.value = back;
      scroll.value = withSpring(-back * width.value, springBack);
    });
  };
  // A track end or a remote skip can beat the slide to its destination. Never skip twice.
  const land = (direction: 1 | -1, from: string | null) => {
    if (from !== shown.current.id) return restore();
    const skip: PendingSkip = { from: shown.current.id ?? '', direction };
    pending.current = skip;
    play(direction);
    setTimeout(() => {
      if (pending.current !== skip) return;
      pending.current = null;
      restore();
    }, confirmMs);
  };
  const landRef = useRef(land);
  landRef.current = land;
  const landNow = (direction: 1 | -1, from: string | null) => landRef.current(direction, from);
  const activateRef = useRef(onActivate);
  activateRef.current = onActivate;
  const activated = () => activateRef.current?.();

  const gesture = usePanGesture({
    activeOffsetX: artwork ? [-14, 14] : [-12, 12],
    failOffsetY: artwork ? [-12, 12] : [-10, 10],
    maxPointers: 1,
    onActivate: () => {
      'worklet';
      if (width.value <= 0 || (artwork ? !motion.expanding.value : motion.active.value)) return;
      // A skip still sliding into place plays its song now (its animation's callback) and the
      // new swipe carries on from where the strip is.
      cancelAnimation(scroll);
      startOffset.value = scroll.value + page.value * width.value;
      dragging.value = true;
      if (!artwork) scheduleOnRN(activated);
    },
    onUpdate: (event) => {
      'worklet';
      if (!dragging.value || reduceMotion) return;
      const offset = swipeOffset(event.translationX, width.value, canNext.value, canPrevious.value, startOffset.value);
      scroll.value = -page.value * width.value + offset;
    },
    onDeactivate: (event) => {
      'worklet';
      if (!dragging.value) return;
      dragging.value = false;
      const span = width.value;
      const direction = skipDirection(event.translationX);
      const open = direction > 0 ? canNext.value : canPrevious.value;
      if (event.canceled || !open || !skipCommits(event.translationX, event.velocityX)) {
        scroll.value = withSpring(-page.value * span, springBack);
        return;
      }
      page.value += direction;
      const target = -page.value * span;
      const from = entryId.value;
      scheduleOnRN(feedback);
      if (reduceMotion) {
        fade.value = withTiming(0, { duration: fadeOutMs }, () => {
          'worklet';
          scroll.value = target;
          fade.value = withTiming(1, { duration: fadeInMs });
          scheduleOnRN(landNow, direction, from);
        });
        return;
      }
      // Finish at the finger's pace, quickly either way.
      const remaining = Math.abs(target - scroll.value);
      const speed = Math.max(Math.abs(event.velocityX), 900);
      const duration = Math.min(260, Math.max(140, (remaining / speed) * 1500));
      scroll.value = withTiming(target, { duration, easing: Easing.out(Easing.cubic) }, () => {
        'worklet';
        scheduleOnRN(landNow, direction, from);
      });
    },
  });

  return { gesture, scroll, page, width, fade, canNext, canPrevious, entryId, shown, pending, skip: play };
}

/**
 * The songs a swipe would go to, as the session would play them (shuffle, repeat and
 * Autoplay included), on whichever device plays: null where there is none.
 */
export function useSkipEntries(): Neighbours {
  // Picked on each broadcast, but redrawn only when the entries either side change.
  return useSessionSelection(({ session, queue }) => {
    const entries = { ...session, ...queue };
    return { previous: previousEntry(entries), next: nextEntry(entries) };
  }, sameNeighbours);
}

type Neighbours = { previous: QueueEntry | null; next: QueueEntry | null };
const sameNeighbours = (a: Neighbours, b: Neighbours) => a.previous === b.previous && a.next === b.next;

/** Keep a landed page in place across the session update, including when both covers look alike. */
export function useSwipePage(swipe: SkipSwipe | undefined, id: string | null, width: number, hasPrevious: boolean, hasNext: boolean) {
  const [shown, setShown] = useState<Shown>(() => ({ id, page: swipe?.shown.current.page ?? 0 }));
  const page = landedPage(shown, id, swipe?.pending.current ?? null);
  if (shown.id !== id) setShown({ id, page });

  useLayoutEffect(() => {
    if (!swipe) return;
    swipe.shown.current = { id, page };
    swipe.entryId.value = id;
    if (swipe.pending.current && swipe.pending.current.from !== id) swipe.pending.current = null;
  }, [id, page, swipe]);

  useLayoutEffect(() => {
    if (!swipe) return;
    swipe.canNext.value = hasNext;
    swipe.canPrevious.value = hasPrevious;
  }, [hasNext, hasPrevious, swipe]);

  // A player render during a drag must not reset the strip to its resting position.
  const scroll = swipe?.scroll;
  const onPage = swipe?.page;
  const span = swipe?.width;
  useLayoutEffect(() => {
    if (!scroll || !onPage || !span || width <= 0) return;
    scheduleOnUI(() => {
      'worklet';
      span.value = width;
      scroll.value = -onPage.value * width;
    });
  }, [scroll, onPage, span, width]);

  // Only the shared values go to the UI thread: a worklet that captured `swipe` would freeze its refs.
  const fade = swipe?.fade;
  const slide = useAnimatedStyle(() => scroll && fade ? {
    opacity: fade.value,
    transform: [{ translateX: scroll.value }],
  } : {});

  return { page, slide };
}

/**
 * One page of the strip. Given `swipe`, it shows only while the strip puts some of it in view, by
 * the strip's own shared values: a page the strip rests beside stays hidden whatever the view's width.
 */
export function StripPage({ index, swipe, style, children }: { index: number; swipe?: SkipSwipe; style: StyleProp<ViewStyle>; children: ReactNode }) {
  const scroll = swipe?.scroll;
  const span = swipe?.width;
  const inView = useAnimatedStyle(() => (scroll && span ? { opacity: Math.abs(scroll.value + index * span.value) < span.value - 0.5 ? 1 : 0 } : { opacity: 1 }));
  return <Animated.View style={[style, inView]}>{children}</Animated.View>;
}
