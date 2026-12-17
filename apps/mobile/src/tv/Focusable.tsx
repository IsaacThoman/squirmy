import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import {
  Pressable, StyleSheet, type PressableProps, type StyleProp, type ViewStyle,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useTvAccessibility } from './appearance';
import { liftShadow, springs, tv } from './theme';

export type FocusState = { focused: boolean; pressed: boolean };

/** When the last two focus moves happened, for something that reacts to how focus reached it. */
export const focusClock = { last: 0, previous: 0 };

type FocusTarget = { requestTVFocus?: () => void };

/**
 * The last thing focused on a page (not the sidebar's pill or its tabs, which pass `remember={false}`),
 * for the sidebar to give focus back to when Menu collapses it.
 */
export const focusMemory: { last: FocusTarget | null } = { last: null };

type Props = Omit<PressableProps, 'children' | 'style' | 'ref'> & {
  ref?: Ref<ComponentRef<typeof Pressable>>;
  children: ReactNode | ((state: FocusState) => ReactNode);
  /** The outer box, laid out as usual; it does not scale. */
  style?: StyleProp<ViewStyle>;
  /** The part that lifts when focused: scaled and shadowed. */
  liftStyle?: StyleProp<ViewStyle> | ((state: FocusState) => StyleProp<ViewStyle>);
  /** How far focus grows the lifted part; 1 for none (a cover lifts natively instead). */
  scale?: number;
  /** A shadow under the lifted part while focused. */
  shadow?: boolean;
  onFocusChange?: (focused: boolean) => void;
  /** Whether focus coming here is what the sidebar gives focus back to (`focusMemory`). */
  remember?: boolean;
};

/**
 * Something the remote can focus and select. Focus grows it a little with a spring and lifts it
 * on a shadow, and a click pushes it back down, as the system's controls do. Children may take
 * a function of the focus state, to swap colors.
 */
export function Focusable(
  { ref, children, style, liftStyle, scale = tv.focusScale, shadow = true, onFocus, onBlur, onFocusChange, onPressIn, onPressOut, hasTVPreferredFocus, remember = true, ...props }: Props,
) {
  const node = useRef<FocusTarget | null>(null);
  const [focused, setFocused] = useState(false);
  // Preferred focus places the first focus on a screen; held on after that, it pulls focus back
  // from whatever opens later, such as the sidebar or a menu.
  const [placed, setPlaced] = useState(false);
  const [pressed, setPressed] = useState(false);
  const { reduceMotion } = useTvAccessibility();
  const growth = useSharedValue(1);
  const liftAnimation = useAnimatedStyle(() => ({ transform: [{ scale: growth.value }] }));
  useEffect(() => {
    const target = pressed ? (focused ? 1 + (scale - 1) * 0.35 : 0.97) : focused ? scale : 1;
    growth.set(reduceMotion ? 1 : withSpring(target, pressed ? springs.focusPress : springs.focusLift));
  }, [focused, growth, pressed, reduceMotion, scale]);

  const attach = useCallback((value: ComponentRef<typeof Pressable> | null) => {
    node.current = value as FocusTarget | null;
    if (typeof ref === 'function') ref(value);
    else if (ref) ref.current = value;
  }, [ref]);

  const state = { focused, pressed };
  const lift = typeof liftStyle === 'function' ? liftStyle(state) : liftStyle;
  return <Pressable
    ref={attach}
    {...props}
    // A long press is the context menu's (see `Menu`); without a handler of its own, its release would also press.
    onLongPress={props.onLongPress ?? noop}
    style={style}
    hasTVPreferredFocus={hasTVPreferredFocus && !placed}
    onFocus={event => {
      focusClock.previous = focusClock.last;
      focusClock.last = Date.now();
      if (remember) focusMemory.last = node.current;
      setFocused(true);
      setPlaced(true);
      onFocusChange?.(true);
      onFocus?.(event);
    }}
    onBlur={event => {
      setFocused(false);
      setPressed(false);
      onFocusChange?.(false);
      onBlur?.(event);
    }}
    onPressIn={event => {
      setPressed(true);
      onPressIn?.(event);
    }}
    onPressOut={event => {
      setPressed(false);
      onPressOut?.(event);
    }}
    // The system's parallax would scale the whole box; the lift here scales only `liftStyle`.
    tvParallaxProperties={{ enabled: false }}
  >
    <Animated.View style={[lift, liftAnimation, shadow && focused && styles.shadow]}>
      {typeof children === 'function' ? children(state) : children}
    </Animated.View>
  </Pressable>;
}

const noop = () => undefined;

const styles = StyleSheet.create({ shadow: liftShadow });
