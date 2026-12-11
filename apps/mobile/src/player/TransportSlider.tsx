import * as Haptics from 'expo-haptics';
import { useLayoutEffect, useRef, useState } from 'react';
import { I18nManager, StyleSheet, View, type ViewProps } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedProps, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { SliderBar } from '../../modules/now-playing';
import { clockPosition, stoppedClock, type Clock } from './clock';
import { moveScrub, releaseScrub, scrubStep, startScrub, type Scrub } from './scrub';
import { createThemedStyles, useColors } from '../theme';

/**
 * Where the bar is: a `value` from 0 to `maximum`, or, for the scrubber, the playback `clock`.
 * The native bar (iOS) keeps time with a clock by itself, between renders, and says the time
 * to VoiceOver; the bar drawn with views shows where the clock was set.
 */
type SliderPosition = { value: number; maximum: number; clock?: undefined } | { clock: Clock; value?: undefined; maximum?: undefined };

type TransportSliderProps = SliderPosition & {
  label: string;
  /** False while nothing can see the slider: a clock it keeps waits. */
  running?: boolean;
  accessibilityStep: number;
  valueText?: string;
  onChange: (value: number) => void;
  onPreview?: (value: number | null) => void;
  /**
   * `onPreview` hears of a drag only as it moves the value to another step of this size,
   * counted from either end: the times beside a scrubber change once a second, and so need
   * drawing only then. Left out, it hears of every move.
   */
  previewStep?: number;
  /** A finger has started or stopped dragging. */
  onScrubbing?: (scrubbing: boolean) => void;
  /** Disables dragging and adjustable actions (e.g., while following someone else's Listen Together session). */
  disabled?: boolean;
  /** Called when the user interacts with a disabled slider (e.g., to explain why it is locked). */
  onDisabled?: () => void;
};

const AnimatedSliderBar = SliderBar && Animated.createAnimatedComponent(SliderBar);

const lightImpact = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

/**
 * A thumbless slider, dragged as Apple Music's: the value moves by how far the finger moves,
 * from wherever it was, so touching down never jumps and a tap changes nothing. Past an end
 * the track stretches a little and springs back on release, with a light tap of haptics on
 * arriving at an end. On iOS the track is a native `UISlider`.
 *
 * The drag runs on the UI thread, and so does the bar it moves: a finger never waits for
 * JavaScript, busy as it may be. React hears of the drag as it starts and ends, and of the value
 * as it moves (as often as `previewStep` lets), for what it draws around the bar. While no finger
 * holds it, the native bar takes the value from React with the times beside it, in the same
 * commit: a clock ticking costs the UI thread nothing more. Given a `clock`, the native bar
 * moves with it by itself, and React draws nothing as it ticks.
 */
export default function TransportSlider({
  label, running, accessibilityStep, valueText, onChange, onPreview, previewStep, onScrubbing, disabled = false, onDisabled, ...position
}: TransportSliderProps) {
  const styles = useStyles();
  const colors = useColors();
  const clock = position.clock ?? stoppedClock(position.value, position.maximum);
  const maximum = clock.durationMs;
  /** Where the bar is now: for a clock, where it has got to. */
  const now = () => clockPosition(clock, Date.now());
  const ownClock = position.clock !== undefined && AnimatedSliderBar !== null;
  const rtl = I18nManager.isRTL;
  const width = useSharedValue(0);
  /** The value React has, which the bar shows while no finger holds it: a clock, stopped unless it is the scrubber's. */
  const settled = useSharedValue(clock);
  /**
   * `maximum` alone, for the native bar's animated props, which must not depend on the value:
   * it changes with every tick of the clock, and each change would draw the bar again from the UI thread.
   */
  const limit = useSharedValue(maximum);
  const scrub = useSharedValue<Scrub | null>(null);
  /** As on Apple Music: the track thickens while a finger drags it. */
  const dragging = useSharedValue(false);
  const stretch = useSharedValue(0);
  /**
   * Let go, the bar stays where the finger left it until React has the value it was given: the
   * landing, which React shows until playback gets there. Without it the bar would flick back
   * to the old value for the frames in between.
   */
  const holding = useSharedValue<number | null>(null);
  const step = useSharedValue('');
  // A release re-renders, with the value it committed, and that render hands the bar back to React.
  const [, rerender] = useState(0);
  const released = useRef(false);

  useLayoutEffect(() => {
    settled.set(clock);
    if (limit.get() !== maximum) limit.set(maximum);
    if (!released.current) return;
    released.current = false;
    holding.set(null);
  });

  const update = onPreview ?? onChange;
  const begin = () => onScrubbing?.(true);
  const finish = (committed: number | null) => {
    onScrubbing?.(false);
    if (committed !== null) onChange(committed);
    onPreview?.(null);
    released.current = true;
    rerender(count => count + 1);
  };

  // Declared before the gesture: its callbacks capture what they use when they are made.
  const move = (translation: number) => {
    'worklet';
    const current = scrub.value;
    if (!current) return;
    const moved = moveScrub(current, translation);
    scrub.value = moved.scrub;
    stretch.value = moved.point.stretch;
    if (moved.point.reachedEnd) scheduleOnRN(lightImpact);
    if (previewStep) {
      const next = scrubStep(moved.point.value, current.maximum, previewStep);
      if (next === step.value) return;
      step.value = next;
    }
    scheduleOnRN(update, moved.point.value);
  };

  const disabledRef = useRef(onDisabled);
  disabledRef.current = onDisabled;
  const reportDisabled = () => disabledRef.current?.();

  // Only a sideways drag scrubs: one that moves up or down first is someone scrolling, or
  // swiping Now Playing away, and is left to them.
  const drag = usePanGesture({
    enabled: !disabled,
    maxPointers: 1,
    activeOffsetX: [-8, 8],
    failOffsetY: [-12, 12],
    onActivate: ({ translationX }) => {
      'worklet';
      const from = holding.value ?? clockPosition(settled.value, Date.now());
      scrub.value = startScrub(from, width.value, settled.value.durationMs, rtl);
      step.value = '';
      dragging.value = true;
      scheduleOnRN(begin);
      move(translationX);
    },
    onUpdate: ({ translationX }) => {
      'worklet';
      move(translationX);
    },
    onDeactivate: ({ canceled }) => {
      'worklet';
      const current = scrub.value;
      const committed = current ? releaseScrub(current, canceled) : null;
      scrub.value = null;
      if (committed !== null) holding.value = committed;
      dragging.value = false;
      stretch.value = 0;
      scheduleOnRN(finish, committed);
    },
  });
  const lockedTap = useTapGesture({
    enabled: disabled && Boolean(onDisabled),
    maxDistance: 10,
    onActivate: () => {
      'worklet';
      scheduleOnRN(reportDisabled);
    },
  });
  const gesture = useCompetingGestures(drag, lockedTap);

  const bar = { settled, limit, scrub, holding, dragging, stretch };
  // Where the clock was set: the value itself for a slider without one.
  const fraction = maximum > 0 ? Math.min(1, Math.max(0, clockPosition(clock, clock.at) / maximum)) : 0;
  // The slider for VoiceOver: the view around the bar, or the native bar itself when it keeps
  // the clock, since only it knows the time as the clock ticks.
  const adjustable = {
    accessible: true,
    accessibilityRole: 'adjustable',
    accessibilityLabel: label,
    ...(disabled ? { accessibilityState: { disabled: true } } : {}),
    accessibilityActions: disabled ? [] : [{ name: 'increment' }, { name: 'decrement' }],
    onAccessibilityAction: ({ nativeEvent: { actionName } }: { nativeEvent: { actionName: string } }) => {
      if (disabled) return onDisabled?.();
      if (actionName === 'increment') onChange(Math.min(maximum, now() + accessibilityStep));
      if (actionName === 'decrement') onChange(Math.max(0, now() - accessibilityStep));
    },
  } as const;

  return (
    <GestureDetector gesture={gesture} touchAction="pan-y">
      <View
        {...(ownClock ? undefined : adjustable)}
        accessibilityValue={ownClock ? undefined : { min: 0, max: 100, now: Math.round(fraction * 100), text: valueText }}
        onLayout={({ nativeEvent: { layout } }) => width.set(layout.width)}
        style={styles.touch}
      >
        {AnimatedSliderBar
          ? <NativeBar limit={limit} scrub={scrub} holding={holding} dragging={dragging} stretch={stretch} {...(ownClock ? { ...adjustable, clock, running } : { fraction })}
            tint={colors.accent} trackTint={colors.sliderTrack} />
          : <ViewBar {...bar} />}
      </View>
    </GestureDetector>
  );
}

type BarState = {
  settled: SharedValue<Clock>;
  limit: SharedValue<number>;
  scrub: SharedValue<Scrub | null>;
  holding: SharedValue<number | null>;
  dragging: SharedValue<boolean>;
  stretch: SharedValue<number>;
};

/**
 * The native bar (iOS). It shows `fraction`, React's value, or keeps time with `clock`, unless
 * the UI thread holds it at another (`held`): where a finger has it, or where one let go until
 * React has that value. Keeping the clock, it is also the slider VoiceOver finds (the rest).
 */
function NativeBar({ limit, scrub, holding, dragging, stretch, tint, trackTint, ...rest }: Omit<BarState, 'settled'> & {
  tint: string;
  trackTint: string;
} & ({ fraction: number } | (ViewProps & { clock: Clock; running?: boolean }))) {
  const styles = useStyles();
  const barProps = useAnimatedProps(() => {
    const max = limit.value;
    const at = scrub.value?.current ?? holding.value;
    return {
      held: at === null || max <= 0 ? -1 : Math.min(1, Math.max(0, at / max)),
      active: dragging.value,
      stretch: stretch.value,
    };
  });
  const shown = 'fraction' in rest ? { value: rest.fraction } : rest;
  return AnimatedSliderBar && <AnimatedSliderBar pointerEvents="none" {...shown} animatedProps={barProps}
    tint={tint} trackTint={trackTint} style={styles.native} />;
}

/** The bar drawn with views, where there is no native one: both its fill and its track move on the UI thread. */
function ViewBar({ settled, scrub, holding, dragging, stretch }: BarState) {
  const styles = useStyles();
  const trackStyle = useAnimatedStyle(() => {
    const pulled = stretch.value;
    return dragging.value
      ? { height: 10, borderRadius: 5, marginLeft: Math.min(pulled, 0), marginRight: -Math.max(pulled, 0) }
      : { height: 6, borderRadius: 3, marginLeft: Math.min(pulled, 0), marginRight: -Math.max(pulled, 0) };
  });
  const fillStyle = useAnimatedStyle(() => {
    const max = settled.value.durationMs;
    const at = scrub.value?.current ?? holding.value ?? clockPosition(settled.value, settled.value.at);
    return { width: `${max > 0 ? Math.min(1, Math.max(0, at / max)) * 100 : 0}%` };
  });
  return <Animated.View pointerEvents="none" style={[styles.track, trackStyle]}>
    <Animated.View style={[styles.fill, fillStyle]} />
  </Animated.View>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  // A 44pt touch target around a thin track, without taking 44pt of the layout.
  touch: { height: 44, marginVertical: -8, justifyContent: 'center' },
  native: { height: 44 },
  // No thumb: a thin track at rest, the same 6pt as the system volume slider, and 10pt while dragged.
  track: { height: 6, borderRadius: 3, backgroundColor: colors.sliderTrack, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: colors.accent },
}));
