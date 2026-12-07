import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { displayFontScale } from '../fontScale';
import { IconButton, LoadingIndicator, Text, gutter, useM3Colors } from '../material';

/**
 * The smart playlist sheet's Material header on Android: close, the title, and the sheet's
 * one main action at the end (Save or Create), so it stays in reach while the rules scroll.
 * Android only: `SmartPlaylistSheet` requires it behind a platform check.
 */
export function SmartPlaylistHeader({ title, onClose, action }: { title: string; onClose: () => void; action?: ReactNode }) {
  return <View style={styles.header}>
    <IconButton icon="xmark" accessibilityLabel="Close" onPress={onClose} />
    <Text variant="titleLarge" accessibilityRole="header" numberOfLines={2} maxFontSizeMultiplier={displayFontScale} style={styles.title}>{title}</Text>
    {action}
  </View>;
}

/** The sheet while the playlist being edited loads, or why it could not. */
export function SmartPlaylistPlaceholder({ title, error, onClose }: { title: string; error?: string; onClose: () => void }) {
  const colors = useM3Colors();
  return <View style={styles.page}>
    <SmartPlaylistHeader title={title} onClose={onClose} />
    <View style={styles.body}>
      {error
        ? <Text variant="bodyMedium" color={colors.error} accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>
        : <LoadingIndicator />}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingTop: 16, paddingBottom: 8, paddingLeft: 4, paddingRight: gutter, minHeight: 72 },
  title: { flex: 1 },
  body: { flex: 1, alignItems: 'center', paddingTop: 48, paddingHorizontal: gutter * 1.5 },
  error: { textAlign: 'center' },
});
