import { memo } from 'react';
import { StyleSheet, Text as NativeText, type TextProps } from 'react-native';
import { useM3Colors } from '../MaterialTheme';
import { type as typeScale, type TypeRole } from '../tokens';

const styles = StyleSheet.create(typeScale);

/**
 * Text in a role of the type scale (Google Sans Flex), in `onSurface` unless `color` says
 * otherwise. It grows with the system font size; pass `maxFontSizeMultiplier` where a display
 * line would push into the layout around it (see src/fontScale.ts).
 */
export const Text = memo(function Text({ variant = 'bodyLarge', color, style, ...props }: TextProps & { variant?: TypeRole; color?: string }) {
  const colors = useM3Colors();
  return <NativeText {...props} style={[styles[variant], { color: color ?? colors.onSurface }, style]} />;
});

/** The style of a role, for a React Native `Text` or `TextInput` that needs more than `Text` takes. */
export function typeStyle(variant: TypeRole) {
  return styles[variant];
}
