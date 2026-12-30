import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref, type RefObject } from 'react';
import {
  Animated, Easing, Pressable, StyleSheet, type PressableProps, type StyleProp, type ViewStyle,
} from 'react-native';
import { liftShadow, tv } from './theme';

export type FocusState = { focused: boolean; pressed: boolean };

/** When the last two focus moves happened, for something that reacts to how focus reached it. */
export const focusClock = { last: 0, previous: 0 };

type FocusTarget = { requestTVFocus?: () => void };

/**
 * The last thing focused on a page (not the sidebar's pill or its tabs, which pass `remember={false}`),
 * for the sidebar to give focus back to when Menu collapses it.
 */
export const focusMemory: { last: FocusTarget | null; restoring: FocusTarget | null } = { last: null, restoring: null };

function forget(target: FocusTarget | null) {
  if (focusMemory.last === target) focusMemory.last = null;
  if (focusMemory.restoring === target) focusMemory.restoring = null;
}

/** The sidebar needs the time and target of a page focus move, including one onto the scrubber. */
export function usePageFocus(node: RefObject<FocusTarget | null>, remember = true) {
  useLayoutEffect(() => {
    // Capture the mounted view. React clears its ref before passive cleanup runs.
    const target = node.current;
    return () => forget(target);
  }, [node]);
  return () => {
    focusClock.previous = focusClock.last;
    if (remember) {
      focusClock.last = Date.now();
      focusMemory.last = node.current;
    }
  };
}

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
  const recordFocus = usePageFocus(node, remember);
  const [focused, setFocused] = useState(false);
  // Preferred focus places the first focus on a screen; held on after that, it pulls focus back
  // from whatever opens later, such as the sidebar or a menu.
  const [placed, setPlaced] = useState(false);
  const [pressed, setPressed] = useState(false);
  const focusable = props.focusable ?? !props.disabled;
  const scales = scale !== 1;
  const growth = useRef<Animated.Value | null>(null);
  if (scales && !growth.current) growth.current = new Animated.Value(1);
  const didMount = useRef(false);
  const target = !scales ? 1 : pressed ? (focused ? 1 + (scale - 1) * 0.35 : 0.97) : focused ? scale : 1;

  useLayoutEffect(() => {
    if (!props.disabled) return;
    setPressed(false);
    setFocused(false);
    forget(node.current);
  }, [props.disabled]);

  useEffect(() => {
    if (!scales || !growth.current) return;
    if (!didMount.current) {
      didMount.current = true;
      if (target === 1) return;
    }
    if (pressed) {
      Animated.timing(growth.current, { toValue: target, duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    } else {
      Animated.spring(growth.current, { toValue: target, speed: 18, bounciness: 4, useNativeDriver: true }).start();
    }
  }, [pressed, scales, target]);
  useEffect(() => () => growth.current?.stopAnimation(), []);

  const state = { focused, pressed };
  const lift = typeof liftStyle === 'function' ? liftStyle(state) : liftStyle;
  return <Pressable
    ref={value => {
      node.current = value as FocusTarget | null;
      if (typeof ref === 'function') ref(value);
      else if (ref) ref.current = value;
    }}
    {...props}
    focusable={focusable}
    // A long press is the context menu's (see `Menu`); without a handler of its own, its release would also press.
    onLongPress={props.onLongPress ?? noop}
    style={style}
    hasTVPreferredFocus={focusable && hasTVPreferredFocus && !placed}
    onFocus={event => {
      recordFocus();
      setFocused(true);
      setPlaced(true);
      onFocusChange?.(true);
      onFocus?.(event);
    }}
    onBlur={event => {
      setFocused(false);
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
    <Animated.View style={[lift, scales && growth.current ? { transform: [{ scale: growth.current }] } : undefined, shadow && focused && styles.shadow]}>
      {typeof children === 'function' ? children(state) : children}
    </Animated.View>
  </Pressable>;
}

const noop = () => undefined;

const styles = StyleSheet.create({ shadow: liftShadow });
