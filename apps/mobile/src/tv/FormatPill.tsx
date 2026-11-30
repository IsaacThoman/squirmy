import type { AudioFormat } from '@squirmy/client-core';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { pillFill, pillLabel } from '../artworkText';
import { ink } from './player/ink';
import { type } from './theme';

/**
 * The format in a small pill, as on the phone: "FLAC", "AAC 256kbps" (client-core's
 * `streamFormat` for what plays, `albumFormat` for an album's header). White text on a
 * translucent white fill, for the dark backdrops it sits on. It takes no focus.
 */
export function FormatPill({ format, style }: { format: AudioFormat | null; style?: StyleProp<ViewStyle> }) {
  if (!format) return null;
  return <View accessible accessibilityLabel={format.accessibilityLabel} style={[styles.pill, style]}>
    <Text numberOfLines={1} style={styles.label}>{format.label}</Text>
  </View>;
}

const styles = StyleSheet.create({
  pill: { alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 4, borderRadius: 10, backgroundColor: `${ink.text}${pillFill}` },
  label: { ...type.footnote, fontWeight: '600', letterSpacing: 0.3, color: `${ink.text}${pillLabel}` },
});
