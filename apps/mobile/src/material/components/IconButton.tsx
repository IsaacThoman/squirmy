import { memo } from 'react';
import { StyleSheet, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import { Icon } from '../../ui';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha, type M3Colors } from '../scheme';
import { iconButtonSizes, minTouchTarget, state, type ButtonSize, type IconButtonWidth } from '../tokens';
import { Touchable } from './Touchable';

export type IconButtonVariant = 'standard' | 'filled' | 'tonal' | 'outlined';

function tone(colors: M3Colors, variant: IconButtonVariant, toggle: 'none' | 'off' | 'on'): { container?: string; content: string; border?: string } {
  switch (variant) {
    case 'standard': return { content: toggle === 'on' ? colors.primary : colors.onSurfaceVariant };
    case 'filled':
      if (toggle === 'off') return { container: colors.surfaceContainer, content: colors.onSurfaceVariant };
      return { container: colors.primary, content: colors.onPrimary };
    case 'tonal':
      if (toggle === 'on') return { container: colors.secondary, content: colors.onSecondary };
      return { container: colors.secondaryContainer, content: colors.onSecondaryContainer };
    case 'outlined':
      if (toggle === 'on') return { container: colors.inverseSurface, content: colors.inverseOnSurface };
      return { content: colors.onSurfaceVariant, border: colors.outlineVariant };
  }
}

export type IconButtonProps = {
  /** An SF Symbol name, drawn as its Material Symbol (see the map in src/ui.tsx). */
  icon: string;
  /** What it does, for TalkBack: every icon button needs one. */
  accessibilityLabel: string;
  onPress?: (event: GestureResponderEvent) => void;
  onLongPress?: (event: GestureResponderEvent) => void;
  variant?: IconButtonVariant;
  size?: ButtonSize;
  width?: IconButtonWidth;
  shape?: 'round' | 'square';
  /** Makes it a toggle: the glyph fills, the colours change, and the shape morphs. */
  selected?: boolean;
  disabled?: boolean;
  /** Overrides the content colour, for an icon button over artwork or a coloured surface. */
  color?: string;
  accessibilityHint?: string;
  accessibilityRole?: 'button' | 'togglebutton';
  /**
   * False keeps it from taking Android's input focus: a text field that finishes editing hands
   * focus to the view before it, and a focused button draws its focus state layer until touched.
   */
  focusable?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/**
 * A Material 3 Expressive icon button. `standard` (no container) for toolbars and rows;
 * filled, tonal and outlined to give one action more weight. Its touch area is never under
 * 48 dp. As a toggle (`selected`), the icon fills and the shape springs between round and square.
 */
export const IconButton = memo(function IconButton({
  icon, accessibilityLabel, onPress, onLongPress, variant = 'standard', size = 's', width = 'default', shape: form = 'round',
  selected, disabled = false, color, accessibilityHint, accessibilityRole = 'button', focusable, style, testID,
}: IconButtonProps) {
  const colors = useM3Colors();
  const spec = iconButtonSizes[size];
  const toggle = selected === undefined ? 'none' : selected ? 'on' : 'off';
  const t = tone(colors, variant, toggle);
  const w = spec.widths[width];
  const round = spec.height / 2;
  const radius = form === 'round' ? round : spec.square;
  const selectedRadius = toggle === 'none' ? radius : form === 'round' ? spec.square : round;
  const content = disabled ? withAlpha(colors.onSurface, state.disabledContent) : color ?? t.content;
  const container = disabled && t.container ? withAlpha(colors.onSurface, state.disabledContainer) : t.container;
  const slopX = Math.max(0, (minTouchTarget - w) / 2);
  const slopY = Math.max(0, (minTouchTarget - spec.height) / 2);
  return <Touchable
    testID={testID}
    onPress={onPress}
    onLongPress={onLongPress}
    disabled={disabled}
    contentColor={content}
    containerColor={container}
    borderColor={t.border}
    borderWidth={t.border ? spec.outline : 0}
    radius={radius}
    pressedRadius={spec.pressed}
    selected={selected}
    selectedRadius={selectedRadius}
    accessibilityLabel={accessibilityLabel}
    accessibilityHint={accessibilityHint}
    focusable={focusable}
    accessibilityRole={accessibilityRole}
    accessibilityState={accessibilityRole === 'togglebutton' ? { checked: selected } : selected === undefined ? undefined : { selected }}
    hitSlop={slopX || slopY ? { left: slopX, right: slopX, top: slopY, bottom: slopY } : undefined}
    style={[{ width: w, height: spec.height }, style]}
    contentStyle={styles.center}>
    <Icon name={icon} size={spec.icon} color={content} filled={selected === true} />
  </Touchable>;
});

const styles = StyleSheet.create({ center: { flex: 1, alignItems: 'center', justifyContent: 'center' } });
