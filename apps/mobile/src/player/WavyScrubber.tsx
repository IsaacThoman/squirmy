import { useLayoutEffect, useRef, useState } from 'react';
import { I18nManager, StyleSheet, View } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedProps, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { WavyBar } from '../../modules/now-playing';
import { haptics, useM3Colors, withAlpha } from '../material';
import { clockPosition, type Clock } from './clock';

const AnimatedWavyBar = WavyBar && Animated.createAnimatedComponent(WavyBar);

/**
 * Android's Now Playing scrubber: Material's wavy progress (`WavyBar`, native) that keeps time
 * with the playback `clock` by itself, so React draws nothing as the song plays. As Material's
 * sliders do, a touch on the track jumps there and a drag follows the finger; both run on the UI
 * thread, which moves the bar's handle (`held`) without waiting for JavaScript. React hears of a
 * drag as it starts and ends, and of the value once per `previewStep`, for the times beside it.
 */
export function WavyScrubber({ clock, running, playing, label, accessibilityStep, onChange, onPreview, onScrubbing, previewStep = 1000, disabled = false, onDisabled }: {
  clock: Clock;
  /** False while nothing can see the bar (Now Playing closed): it holds still. */
  running: boolean;
  /** The song moves: the part played waves. */
  playing: boolean;
  label: string;
  accessibilityStep: number;
  onChange: (positionMs: number) => void;
  onPreview?: (positionMs: number | null) => void;
  onScrubbing?: (scrubbing: boolean) => void;
  previewStep?: number;
  /** Disables seeking gestures and accessibility adjustments (e.g., for Listen Together members). */
  disabled?: boolean;
  /** Called when the user taps a disabled scrubber. */
  onDisabled?: () => void;
}) {
  const colors = useM3Colors();
  const rtl = I18nManager.isRTL;
  const width = useSharedValue(0);
  const duration = useSharedValue(clock.durationMs);
  /** Where a finger holds the bar, or where it let go until React has that value: 0 to 1, below 0 for none. */
  const held = useSharedValue(-1);
  const dragging = useSharedValue(false);
  const step = useSharedValue(-1);
  const released = useRef(false);
  const [, rerender] = useState(0);

  useLayoutEffect(() => {
    if (duration.get() !== clock.durationMs) duration.set(clock.durationMs);
    // A release re-renders with the value it committed: that render hands the bar back to the clock.
    if (!released.current) return;
    released.current = false;
    held.set(-1);
  });

  const begin = () => {
    haptics.gestureStart();
    onScrubbing?.(true);
  };
  const preview = (positionMs: number) => onPreview?.(positionMs);
  const finish = (committed: number | null) => {
    onScrubbing?.(false);
    if (committed !== null) onChange(committed);
    onPreview?.(null);
    released.current = true;
    rerender(count => count + 1);
  };

  const fractionAt = (x: number) => {
    'worklet';
    const w = width.value;
    if (w <= 0) return 0;
    const f = Math.min(1, Math.max(0, x / w));
    return rtl ? 1 - f : f;
  };
  const report = (fraction: number) => {
    'worklet';
    const ms = fraction * duration.value;
    const next = Math.floor(ms / previewStep);
    if (next === step.value) return;
    step.value = next;
    scheduleOnRN(preview, ms);
  };

  const disabledRef = useRef(onDisabled);
  disabledRef.current = onDisabled;
  const reportDisabled = () => disabledRef.current?.();

  const drag = usePanGesture({
    enabled: !disabled,
    maxPointers: 1,
    activeOffsetX: [-6, 6],
    failOffsetY: [-14, 14],
    onActivate: (event) => {
      'worklet';
      if (duration.value <= 0) return;
      dragging.value = true;
      step.value = -1;
      held.value = fractionAt(event.x);
      scheduleOnRN(begin);
      report(held.value);
    },
    onUpdate: (event) => {
      'worklet';
      if (!dragging.value) return;
      held.value = fractionAt(event.x);
      report(held.value);
    },
    onDeactivate: (event) => {
      'worklet';
      if (!dragging.value) return;
      dragging.value = false;
      const committed = event.canceled ? null : held.value * duration.value;
      if (event.canceled) held.value = -1;
      scheduleOnRN(finish, committed);
    },
  });
  const tap = useTapGesture({
    enabled: !disabled || Boolean(onDisabled),
    maxDistance: 10,
    onActivate: (event) => {
      'worklet';
      if (disabled) {
        scheduleOnRN(reportDisabled);
        return;
      }
      if (duration.value <= 0) return;
      held.value = fractionAt(event.x);
      scheduleOnRN(finish, held.value * duration.value);
    },
  });
  const gesture = useCompetingGestures(drag, tap);

  const barProps = useAnimatedProps(() => ({ held: held.value, active: dragging.value }));
  const now = () => clockPosition(clock, Date.now());

  return <GestureDetector gesture={gesture} touchAction="pan-y">
    <View style={styles.touch} onLayout={({ nativeEvent: { layout } }) => width.set(layout.width)}
      accessible accessibilityRole="adjustable" accessibilityLabel={label}
      accessibilityState={disabled ? { disabled: true } : undefined}
      accessibilityActions={disabled ? [] : [{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (disabled) return onDisabled?.();
        if (actionName === 'increment') onChange(Math.min(clock.durationMs, now() + accessibilityStep));
        if (actionName === 'decrement') onChange(Math.max(0, now() - accessibilityStep));
      }}>
      {AnimatedWavyBar && <AnimatedWavyBar pointerEvents="none" style={styles.bar} clock={clock} running={running} playing={playing}
        tint={colors.primary} trackTint={withAlpha(colors.onSurfaceVariant, 0.32)} animatedProps={barProps} />}
    </View>
  </GestureDetector>;
}

const styles = StyleSheet.create({
  // A 48 dp touch target around the bar, laid out as 32.
  touch: { height: 48, marginVertical: -8, justifyContent: 'center' },
  bar: { height: 32 },
});
