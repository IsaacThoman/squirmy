import { I18nManager, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedProps, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { WavyBar } from '../../modules/now-playing';
import { haptics, Slider, useM3Colors } from '../material';

const AnimatedWavyBar = WavyBar && Animated.createAnimatedComponent(WavyBar);

/**
 * Now Playing's volume on Android: the scrubber's flat line and handle (`WavyBar`, which never
 * waves here), thinner than it and in the page's quieter `onSurfaceVariant`, so the song's
 * progress stays the line to look at, as on iOS. A touch on the line sets the volume there and a
 * drag follows the finger, both on the UI thread; React hears each percent. Where the native
 * bar is missing, Expressive's slider stands in.
 */
export function VolumeSlider({ value, onValueChange, accessibilityLabel, style }: {
  value: number;
  onValueChange: (value: number) => void;
  accessibilityLabel: string;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useM3Colors();
  const rtl = I18nManager.isRTL;
  const width = useSharedValue(0);
  const held = useSharedValue(-1);
  const dragging = useSharedValue(false);
  const step = useSharedValue(-1);

  const fractionAt = (x: number) => {
    'worklet';
    const w = width.value;
    if (w <= 0) return 0;
    const f = Math.min(1, Math.max(0, x / w));
    return rtl ? 1 - f : f;
  };
  const report = (fraction: number) => {
    'worklet';
    const percent = Math.round(fraction * 100);
    if (percent === step.value) return;
    step.value = percent;
    scheduleOnRN(onValueChange, percent / 100);
  };
  const drag = usePanGesture({
    maxPointers: 1,
    activeOffsetX: [-6, 6],
    failOffsetY: [-14, 14],
    onActivate: (event) => {
      'worklet';
      dragging.value = true;
      step.value = -1;
      held.value = fractionAt(event.x);
      scheduleOnRN(haptics.gestureStart);
      report(held.value);
    },
    onUpdate: (event) => {
      'worklet';
      if (!dragging.value) return;
      held.value = fractionAt(event.x);
      report(held.value);
    },
    onDeactivate: () => {
      'worklet';
      dragging.value = false;
      held.value = -1;
    },
  });
  const tap = useTapGesture({
    maxDistance: 10,
    onActivate: (event) => {
      'worklet';
      step.value = -1;
      report(fractionAt(event.x));
    },
  });
  const gesture = useCompetingGestures(drag, tap);
  const barProps = useAnimatedProps(() => ({ held: held.value, active: dragging.value }));

  if (!AnimatedWavyBar) {
    return <Slider style={style} value={value} accessibilityLabel={accessibilityLabel} onValueChange={onValueChange} />;
  }
  const percent = Math.round(value * 100);
  return <GestureDetector gesture={gesture} touchAction="pan-y">
    <View style={[styles.touch, style]} onLayout={({ nativeEvent: { layout } }) => width.set(layout.width)}
      accessible accessibilityRole="adjustable" accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent}%` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (actionName === 'increment') onValueChange(Math.min(1, value + 0.1));
        if (actionName === 'decrement') onValueChange(Math.max(0, value - 0.1));
      }}>
      <AnimatedWavyBar pointerEvents="none" style={styles.bar} value={value} playing={false} thickness={4}
        tint={colors.onSurfaceVariant} trackTint={colors.outlineVariant} animatedProps={barProps} />
    </View>
  </GestureDetector>;
}

const styles = StyleSheet.create({
  // A 48 dp touch target around a bar laid out as 24.
  touch: { height: 48, justifyContent: 'center' },
  bar: { height: 24 },
});
