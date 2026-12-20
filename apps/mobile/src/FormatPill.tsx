import { formatPillAlpha, type AudioFormat } from '@squirmy/client-core';
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { secondaryFontScale } from './fontScale';
import { selectionFeedback } from './player/design';
import { createThemedStyles } from './theme';

/**
 * The format in a small pill, as Apple Music badges what it plays but in words alone: "FLAC",
 * "AAC 256kbps" (client-core's `streamFormat` and `albumFormat`). A translucent fill of the
 * text's colour, so over a cover's backdrop it is white on white in dark appearance and black
 * on black in light. With `onPress` it is a button, which Now Playing's opens Track info with.
 */
export function FormatPill({ format, onPress, style }: { format: AudioFormat | null; onPress?: () => void; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  if (!format) return null;
  const label = <Text maxFontSizeMultiplier={secondaryFontScale} numberOfLines={1} style={styles.label}>{format.label}</Text>;
  if (!onPress) return <View accessible accessibilityLabel={format.accessibilityLabel} style={[styles.pill, style]}>{label}</View>;
  const ios = Platform.OS === 'ios' && !Platform.isTV;
  return <Pressable accessibilityRole="button" accessibilityLabel={format.accessibilityLabel} accessibilityHint="Shows track info" hitSlop={ios ? undefined : 10}
    onPress={() => { selectionFeedback(); onPress(); }}
    style={({ pressed }) => [ios ? styles.target : [styles.pill, style], pressed && styles.pressed]}>
    {ios ? <View style={[styles.pill, style]}>{label}</View> : label}
  </Pressable>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  target: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  pill: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: `${colors.text}${formatPillAlpha.fill}` },
  pressed: { opacity: 0.6 },
  label: { color: `${colors.text}${formatPillAlpha.label}`, fontSize: 11, lineHeight: 14, fontWeight: '600', letterSpacing: 0.2 },
}));
