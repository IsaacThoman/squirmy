import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { displayFontScale } from '../fontScale';
import { IconButton, LoadingIndicator, Text, gutter, useM3Colors } from '../material';

/**
 * The smart playlist editor's Material header on Android, the top app bar of a full-screen
 * dialog: close, the title, and its one main action at the end (Save or Create), opaque so the
 * rules scroll under it, and in reach whichever rule is on screen. Android only:
 * `SmartPlaylistSheet` requires it behind a platform check.
 */
export function SmartPlaylistHeader({ title, onClose, action }: { title: string; onClose: () => void; action?: ReactNode }) {
  const colors = useM3Colors();
  const { top } = useSafeAreaInsets();
  return <View style={[styles.header, { paddingTop: top, minHeight: top + 64, backgroundColor: colors.surface }]}>
    <IconButton icon="xmark" accessibilityLabel="Close" onPress={onClose} />
    <Text variant="titleLarge" accessibilityRole="header" numberOfLines={2} maxFontSizeMultiplier={displayFontScale} style={styles.title}>{title}</Text>
    {action}
  </View>;
}

/** The sheet while the playlist being edited loads, or why it could not. */
export function SmartPlaylistPlaceholder({ title, error, onClose }: { title: string; error?: string; onClose: () => void }) {
  const colors = useM3Colors();
  return <View style={[styles.page, { backgroundColor: colors.surface }]}>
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
  header: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 4, paddingRight: gutter, zIndex: 1 },
  title: { flex: 1 },
  body: { flex: 1, alignItems: 'center', paddingTop: 48, paddingHorizontal: gutter * 1.5 },
  error: { textAlign: 'center' },
});
