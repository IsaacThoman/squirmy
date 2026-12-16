import { useEffect } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from 'react-native-reanimated';
import { useEasedColorValue } from '../material/easedColor';
import { motion, state, useM3Colors, withAlpha } from '../material';
import { Icon } from '../ui';

/**
 * Android's play/pause: Material 3 Expressive's shape morph on a toggle. Paused, it is round
 * and holds a play glyph; playing, it widens into a rounded square holding a pause glyph, on
 * the fast spatial spring (which overshoots a little). Pressing squares it further. The glyphs
 * cross-fade and turn on the effects spring. Everything moves on the UI thread.
 *
 * `size` "large" is Now Playing's (96 dp tall, in a 128 dp slot); "medium" its compact transport's
 * while the queue shows (56 dp, in a 72 dp slot); "small" the mini-player's (40 dp tall in its 56 dp
 * card, touched over 48 dp).
 */
export function PlayPauseButton({ playing, busy, label, onPress, size = 'large', dimmed = false, easeColor = false }: {
  playing: boolean;
  /** The song is loading: the glyph gives way to a spinner. The button still works. */
  busy: boolean;
  label: string;
  onPress?: () => void;
  size?: 'large' | 'medium' | 'small';
  /** Shown but not ours to press (a listening session's host plays and pauses). */
  dimmed?: boolean;
  /** Its fill eases into a new scheme (the mini-player's, as the bottom chrome follows the page) rather than changing at once. */
  easeColor?: boolean;
}) {
  const colors = useM3Colors();
  const reduceMotion = useReducedMotion();
  const spec = sizes[size];
  const on = useSharedValue(playing ? 1 : 0);
  const pressed = useSharedValue(0);
  useEffect(() => {
    on.value = reduceMotion ? (playing ? 1 : 0) : withSpring(playing ? 1 : 0, motion.spatial.fast);
  }, [on, playing, reduceMotion]);

  // Filled in both sizes and both themes: the one primary action wherever it is.
  const container = colors.primary;
  const content = colors.onPrimary;
  const eased = useEasedColorValue(container);

  const shape = useAnimatedStyle(() => {
    const t = on.value;
    const radius = spec.round + (spec.square - spec.round) * t;
    return {
      ...(easeColor ? { backgroundColor: eased.get() } : null),
      width: spec.height + (spec.wide - spec.height) * t,
      borderRadius: Math.max(spec.pressed, radius - (radius - spec.pressed) * pressed.value),
    };
  });
  const playGlyph = useAnimatedStyle(() => ({
    opacity: 1 - Math.min(1, Math.max(0, on.value)),
    transform: [{ rotate: `${on.value * 90}deg` }, { scale: 1 - 0.3 * Math.min(1, Math.max(0, on.value)) }],
  }));
  const pauseGlyph = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, on.value)),
    transform: [{ rotate: `${(on.value - 1) * 90}deg` }, { scale: 0.7 + 0.3 * Math.min(1, Math.max(0, on.value)) }],
  }));

  const hitSlop = size === 'small' ? 4 : undefined;
  return <View hitSlop={hitSlop} style={[styles.slot, { width: spec.wide, height: spec.height }, dimmed && styles.dimmed]}>
    <Animated.View hitSlop={hitSlop} style={[styles.container, { height: spec.height, backgroundColor: container }, shape]}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy }}
        onPress={onPress}
        hitSlop={hitSlop}
        onPressIn={() => { pressed.value = withSpring(1, motion.effects.default); }}
        onPressOut={() => { pressed.value = withSpring(0, motion.effects.default); }}
        android_ripple={{ color: withAlpha(content, state.pressed * 1.6), foreground: true }}
        style={styles.fill}>
        {busy
          ? <ActivityIndicator color={content} size={size === 'large' ? 'large' : 'small'} />
          : <>
            <Animated.View style={[styles.glyph, playGlyph]}><Icon name="play.fill" size={spec.icon} color={content} filled /></Animated.View>
            <Animated.View style={[styles.glyph, pauseGlyph]}><Icon name="pause.fill" size={spec.icon} color={content} filled /></Animated.View>
          </>}
      </Pressable>
    </Animated.View>
  </View>;
}

const sizes = {
  large: { height: 96, wide: 128, round: 48, square: 28, pressed: 16, icon: 40 },
  medium: { height: 56, wide: 72, round: 28, square: 16, pressed: 12, icon: 28 },
  small: { height: 40, wide: 52, round: 20, square: 12, pressed: 8, icon: 24 },
} as const;

const styles = StyleSheet.create({
  slot: { alignItems: 'center', justifyContent: 'center' },
  container: { overflow: 'hidden' },
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  glyph: { position: 'absolute' },
  dimmed: { opacity: 0.4 },
});
