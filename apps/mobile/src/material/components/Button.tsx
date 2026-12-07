import { ActivityIndicator, StyleSheet, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import { Icon } from '../../ui';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha, type M3Colors } from '../scheme';
import { buttonSizes, state, type ButtonSize } from '../tokens';
import { Text } from './Text';
import { Touchable } from './Touchable';

export type ButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text' | 'elevated';

type Tone = { container?: string; content: string; border?: string };

/** The container, content and border colours of a button variant, at rest, as a toggle that is off, and selected. */
export function buttonColors(colors: M3Colors, variant: ButtonVariant, toggle: 'none' | 'off' | 'on'): Tone {
  if (toggle === 'on') {
    switch (variant) {
      case 'filled': case 'elevated': return { container: colors.primary, content: colors.onPrimary };
      case 'tonal': return { container: colors.secondary, content: colors.onSecondary };
      case 'outlined': return { container: colors.inverseSurface, content: colors.inverseOnSurface };
      case 'text': return { content: colors.primary };
    }
  }
  if (toggle === 'off' && variant === 'filled') return { container: colors.surfaceContainer, content: colors.onSurfaceVariant };
  switch (variant) {
    case 'filled': return { container: colors.primary, content: colors.onPrimary };
    case 'tonal': return { container: colors.secondaryContainer, content: colors.onSecondaryContainer };
    case 'outlined': return { content: colors.onSurfaceVariant, border: colors.outlineVariant };
    case 'elevated': return { container: colors.surfaceContainerLow, content: colors.primary };
    case 'text': return { content: colors.primary };
  }
}

export type ButtonProps = {
  label: string;
  onPress?: (event: GestureResponderEvent) => void;
  onLongPress?: (event: GestureResponderEvent) => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** `round` (a pill) is the default; `square` keeps the size's rounded-square corners. */
  shape?: 'round' | 'square';
  /** An SF Symbol name (drawn as its Material Symbol), before the label. */
  icon?: string;
  disabled?: boolean;
  /** Makes it a toggle button: round ones square up when selected, square ones round off. */
  selected?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  /** Stretch to the width of its parent. */
  fill?: boolean;
  /** Working: a spinner takes the icon's place and presses are ignored, keeping the colours (not the disabled look). */
  busy?: boolean;
  /** Deletes or signs out: `error` where the variant uses `primary` (filled: `error` / `onError`). */
  destructive?: boolean;
  testID?: string;
};

/**
 * A Material 3 Expressive button: filled (the one main action of a screen), tonal (important
 * but not the main one), outlined, text (low emphasis, in dialogs and inline), or elevated (on
 * imagery). Its corners square up while pressed; as a toggle (`selected`), it changes shape and
 * colour on a bouncy spring.
 */
export function Button({
  label, onPress, onLongPress, variant = 'filled', size = 's', shape: form = 'round', icon, selected,
  accessibilityLabel, accessibilityHint, style, fill = false, testID, busy = false, destructive = false, disabled: off = false,
}: ButtonProps) {
  const colors = useM3Colors();
  const spec = buttonSizes[size];
  const toggle = selected === undefined ? 'none' : selected ? 'on' : 'off';
  const base = buttonColors(colors, variant, toggle);
  const tone = !destructive ? base
    : variant === 'filled' ? { container: colors.error, content: colors.onError }
      : variant === 'tonal' ? { container: colors.errorContainer, content: colors.onErrorContainer }
        : { ...base, content: colors.error };
  // Busy keeps its colours: greying out while it works would read as refused.
  const disabled = off && !busy;
  const round = spec.height / 2;
  const radius = form === 'round' ? round : spec.square;
  const selectedRadius = toggle === 'none' ? radius : form === 'round' ? spec.square : round;
  const content = disabled ? withAlpha(colors.onSurface, state.disabledContent) : tone.content;
  const container = disabled
    ? (tone.container ? withAlpha(colors.onSurface, state.disabledContainer) : undefined)
    : tone.container;
  const border = variant === 'outlined' && toggle !== 'on'
    ? (disabled ? withAlpha(colors.onSurface, state.disabledContainer) : tone.border)
    : undefined;
  const padding = variant === 'text' && size === 's' ? 12 : spec.padding;
  return <Touchable
    testID={testID}
    onPress={onPress}
    onLongPress={onLongPress}
    disabled={disabled || busy}
    contentColor={tone.content}
    containerColor={container}
    borderColor={border}
    borderWidth={border ? spec.outline : 0}
    radius={radius}
    pressedRadius={spec.pressed}
    selected={selected}
    selectedRadius={selectedRadius}
    elevation={variant === 'elevated' && !disabled ? 1 : 0}
    accessibilityLabel={accessibilityLabel ?? label}
    accessibilityHint={accessibilityHint}
    accessibilityState={selected === undefined && !busy ? undefined : { selected, busy }}
    hitSlop={spec.height < 48 ? { top: (48 - spec.height) / 2, bottom: (48 - spec.height) / 2 } : undefined}
    style={[fill ? styles.fill : styles.hug, style]}
    contentStyle={[styles.content, { minHeight: spec.height, paddingHorizontal: padding, gap: spec.gap }]}>
    {busy ? <ActivityIndicator size={spec.icon} color={content} /> : icon ? <Icon name={icon} size={spec.icon} color={content} /> : null}
    <Text variant={spec.label} color={content} numberOfLines={1} style={styles.label}>{label}</Text>
  </Touchable>;
}

const styles = StyleSheet.create({
  hug: { alignSelf: 'flex-start' },
  fill: { alignSelf: 'stretch' },
  content: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  label: { flexShrink: 1, textAlign: 'center' },
});
