import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { displayFontScale } from '../fontScale';
import { Button, IconButton, LoadingIndicator, Text, gutter, useM3Colors } from '../material';

/**
 * The custom mix editor's Material header on Android, the top app bar of a full-screen dialog:
 * close (or back, from the editor to the starting points), the title, and its one main action at
 * the end (Save or Create), opaque so the form scrolls under it. Android only: `CustomMixSheet`
 * requires it behind a platform check.
 */
export function CustomMixHeader({ title, onClose, action, icon = 'xmark', iconLabel = 'Close' }: {
  title: string; onClose: () => void; action?: ReactNode; icon?: string; iconLabel?: string;
}) {
  const colors = useM3Colors();
  const { top } = useSafeAreaInsets();
  return <View style={[styles.header, { paddingTop: top, minHeight: top + 64, backgroundColor: colors.surface }]}>
    <IconButton icon={icon} accessibilityLabel={iconLabel} onPress={onClose} />
    <Text variant="titleLarge" accessibilityRole="header" numberOfLines={2} maxFontSizeMultiplier={displayFontScale} style={styles.title}>{title}</Text>
    {action}
  </View>;
}

/** The dialog while the mix being edited loads, or why it could not. */
export function CustomMixPlaceholder({ title, error, onClose, onRetry }: {
  title: string; error?: string; onClose: () => void; onRetry?: () => void;
}) {
  const colors = useM3Colors();
  return <View style={[styles.page, { backgroundColor: colors.surface }]}>
    <CustomMixHeader title={title} onClose={onClose} />
    <View style={styles.body}>
      {error
        ? <>
          <Text variant="bodyMedium" color={colors.error} accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>
          <View style={styles.actions}>
            {onRetry ? <Button label="Try again" onPress={onRetry} /> : null}
            <Button variant={onRetry ? 'text' : 'filled'} label="Close" onPress={onClose} />
          </View>
        </>
        : <LoadingIndicator />}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 4, paddingRight: gutter, zIndex: 1 },
  title: { flex: 1 },
  body: { flex: 1, alignItems: 'center', gap: 16, paddingTop: 48, paddingHorizontal: gutter * 1.5 },
  error: { textAlign: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
});
