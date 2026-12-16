import { useEffect, useRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, type AccessibilityRole, type AccessibilityState, type GestureResponderEvent, type Insets, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { haptics } from '../haptics';
import { withAlpha } from '../scheme';
import { motion, state } from '../tokens';

export type TouchableProps = {
  children?: ReactNode;
  onPress?: (event: GestureResponderEvent) => void;
  onLongPress?: (event: GestureResponderEvent) => void;
  disabled?: boolean;
  /** The colour the ripple (the pressed state layer) is drawn in: the content's colour. */
  contentColor: string;
  /** The container: none for a text or standard icon button. */
  containerColor?: string;
  borderColor?: string;
  borderWidth?: number;
  /** Corner radius at rest, and while pressed (Expressive buttons square up as they are pressed). */
  radius: number;
  pressedRadius?: number;
  /** A toggle's radius when selected; changes spring on `motion.spatial.fast`, which bounces. */
  selected?: boolean;
  selectedRadius?: number;
  /** Shadow elevation in dp (FABs, elevated buttons and cards); 0 otherwise. */
  elevation?: number;
  /** Long presses play Android's long-press haptic. */
  hapticOnLongPress?: boolean;
  hitSlop?: Insets | number;
  style?: StyleProp<ViewStyle>;
  /** The inner (pressable) view's style: padding and layout of the content. */
  contentStyle?: StyleProp<ViewStyle>;
  accessibilityRole?: AccessibilityRole;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  testID?: string;
} & Pick<PressableProps, 'onPressIn' | 'onPressOut' | 'delayLongPress' | 'accessibilityActions' | 'onAccessibilityAction' | 'focusable'>;

/**
 * The surface under every Material control here: a container that clips Android's native
 * ripple (drawn on the render thread, in the content colour at the pressed state layer's
 * opacity) and, when `pressedRadius` or `selectedRadius` differ from `radius`, morphs its
 * corners on a spring run by Reanimated on the UI thread. Nothing re-renders as it is pressed.
 *
 * Use the components built on it (`Button`, `IconButton`, `Fab`, `Chip`, `Card`, `ListItem`); reach
 * for this only for a control the set does not have.
 */
export function Touchable({
  children, onPress, onLongPress, disabled = false, contentColor, containerColor, borderColor, borderWidth = 0,
  radius, pressedRadius = radius, selected = false, selectedRadius = radius, elevation = 0, hapticOnLongPress = true,
  hitSlop, style, contentStyle, accessibilityRole = 'button', accessibilityState, onPressIn, onPressOut, ...rest
}: TouchableProps) {
  const morphs = pressedRadius !== radius || selectedRadius !== radius;
  const rest_ = selected ? selectedRadius : radius;
  const corner = useSharedValue(rest_);
  const restRef = useRef(rest_);
  useEffect(() => {
    if (restRef.current === rest_) return;
    restRef.current = rest_;
    corner.value = withSpring(rest_, motion.spatial.fast);
  }, [corner, rest_]);
  const shape = useAnimatedStyle(() => ({ borderRadius: corner.value }));
  // Android decides whether to search a clipped view's children before hit-testing the
  // Pressable. Give the ripple clip the same outer reach as the control inside it.
  return <Animated.View hitSlop={hitSlop} style={[
    styles.container,
    { backgroundColor: containerColor, borderColor, borderWidth, elevation, borderRadius: rest_ },
    morphs && shape,
    style,
  ]}>
    <Pressable
      {...rest}
      hitSlop={hitSlop}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress && (event => {
        if (hapticOnLongPress) haptics.longPress();
        onLongPress(event);
      })}
      onPressIn={event => {
        if (morphs) corner.value = withSpring(pressedRadius, motion.effects.default);
        onPressIn?.(event);
      }}
      onPressOut={event => {
        if (morphs) corner.value = withSpring(restRef.current, motion.effects.default);
        onPressOut?.(event);
      }}
      android_ripple={disabled ? undefined : { color: withAlpha(contentColor, state.pressed * 1.6), foreground: true }}
      accessibilityRole={accessibilityRole}
      accessibilityState={{ disabled, ...accessibilityState }}
      style={contentStyle}>
      {children}
    </Pressable>
  </Animated.View>;
}

const styles = StyleSheet.create({
  container: { overflow: 'hidden' },
});
