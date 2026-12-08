import type { ReactNode } from 'react';
import { View, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import { useM3Colors } from '../MaterialTheme';
import { elevation, shape } from '../tokens';
import { Touchable } from './Touchable';

export type CardVariant = 'filled' | 'elevated' | 'outlined';

/**
 * A card: `filled` (surfaceContainerHighest) for content grouped on a page, `elevated`
 * (surfaceContainerLow with a level 1 shadow) over imagery or a busy page, `outlined` (an
 * outlineVariant border) where a fill would be too heavy. 12 dp corners. With `onPress` it
 * ripples and squares its corners slightly while pressed.
 */
export function Card({ children, variant = 'filled', onPress, onLongPress, accessibilityLabel, style, contentStyle }: {
  children: ReactNode;
  variant?: CardVariant;
  onPress?: (event: GestureResponderEvent) => void;
  onLongPress?: (event: GestureResponderEvent) => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  const colors = useM3Colors();
  const container = variant === 'filled' ? colors.surfaceContainerHighest : variant === 'elevated' ? colors.surfaceContainerLow : colors.surface;
  const border = variant === 'outlined' ? colors.outlineVariant : undefined;
  const lift = variant === 'elevated' ? elevation.level1 : 0;
  if (!onPress && !onLongPress) {
    return <View style={[{ backgroundColor: container, borderRadius: shape.medium, borderColor: border, borderWidth: border ? 1 : 0, elevation: lift, overflow: 'hidden' }, style]}>
      <View style={contentStyle}>{children}</View>
    </View>;
  }
  return <Touchable onPress={onPress} onLongPress={onLongPress} contentColor={colors.onSurface} containerColor={container}
    borderColor={border} borderWidth={border ? 1 : 0} radius={shape.medium} pressedRadius={shape.small} elevation={lift}
    accessibilityLabel={accessibilityLabel} style={style} contentStyle={contentStyle}>
    {children}
  </Touchable>;
}
