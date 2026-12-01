import * as Haptics from 'expo-haptics';
import { useLayoutEffect, useRef, useState } from 'react';
import { I18nManager, StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedProps, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { SliderBar } from '../../modules/now-playing';
import { moveScrub, releaseScrub, scrubStep, startScrub, type Scrub } from './scrub';
import { createThemedStyles, useColors } from '../theme';

type TransportSliderProps = {
  label: string;
  value: number;
  maximum: number;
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
 * as it moves (as often as `previewStep` lets), for what it draws around the bar.
 */
export default function TransportSlider({
  label, value, maximum, accessibilityStep, valueText, onChange, onPreview, previewStep, onScrubbing,
}: TransportSliderProps) {
  const styles = useStyles();
  const colors = useColors();
  const fraction = maximum > 0 ? Math.min(1, Math.max(0, value / maximum)) : 0;
  const rtl = I18nManager.isRTL;
  const width = useSharedValue(0);
  /** The value React has, which the bar shows while no finger holds it. */
  const settled = useSharedValue({ value, maximum });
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
    settled.set({ value, maximum });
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

  // Only a sideways drag scrubs: one that moves up or down first is someone scrolling, or
  // swiping Now Playing away, and is left to them.
  const drag = usePanGesture({
    maxPointers: 1,
    activeOffsetX: [-8, 8],
    failOffsetY: [-12, 12],
    onActivate: ({ translationX }) => {
      'worklet';
      const from = holding.value ?? settled.value.value;
      scrub.value = startScrub(from, width.value, settled.value.maximum, rtl);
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

  /** Where the bar is drawn, from 0 to 1. */
  const shown = () => {
    'worklet';
    const max = settled.value.maximum;
    if (max <= 0) return 0;
    const at = scrub.value?.current ?? holding.value ?? settled.value.value;
    return Math.min(1, Math.max(0, at / max));
  };
  const barProps = useAnimatedProps(() => ({ value: shown(), active: dragging.value, stretch: stretch.value }));
  const trackStyle = useAnimatedStyle(() => {
    const pulled = stretch.value;
    return dragging.value
      ? { height: 10, borderRadius: 5, marginLeft: Math.min(pulled, 0), marginRight: -Math.max(pulled, 0) }
      : { height: 6, borderRadius: 3, marginLeft: Math.min(pulled, 0), marginRight: -Math.max(pulled, 0) };
  });
  const fillStyle = useAnimatedStyle(() => ({ width: `${shown() * 100}%` }));

  return (
    <GestureDetector gesture={drag} touchAction="pan-y">
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100), text: valueText }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (actionName === 'increment') onChange(Math.min(maximum, value + accessibilityStep));
          if (actionName === 'decrement') onChange(Math.max(0, value - accessibilityStep));
        }}
        onLayout={({ nativeEvent: { layout } }) => width.set(layout.width)}
        style={styles.touch}
      >
        {AnimatedSliderBar
          ? <AnimatedSliderBar pointerEvents="none" animatedProps={barProps}
            tint={colors.accent} trackTint={colors.sliderTrack} style={styles.native} />
          : <Animated.View pointerEvents="none" style={[styles.track, trackStyle]}>
            <Animated.View style={[styles.fill, fillStyle]} />
          </Animated.View>}
      </View>
    </GestureDetector>
  );
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  // A 44pt touch target around a thin track, without taking 44pt of the layout.
  touch: { height: 44, marginVertical: -8, justifyContent: 'center' },
  native: { height: 44 },
  // No thumb: a thin track at rest, the same 6pt as the system volume slider, and 10pt while dragged.
  track: { height: 6, borderRadius: 3, backgroundColor: colors.sliderTrack, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: colors.accent },
}));
