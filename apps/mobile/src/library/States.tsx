import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { loadFailureMessage } from '../data/errors';
import { displayFontScale } from '../fontScale';
import { Button, LoadingIndicator, Text, useM3Colors } from '../material';
import { Icon } from '../ui';

/*
 * Empty, loading and failed states on Android, in Material 3 Expressive (re-exported by
 * `shared.tsx`): the icon in a `secondaryContainer` circle, the title in headlineSmall, the
 * way on as a tonal button, and Expressive's morphing loading indicator for a wait.
 */

type EmptyAction = { title: string; onPress: () => void; busy?: boolean };

/**
 * `action.busy`: it has started and not finished; the loading indicator stands in for it, so one
 * tap asks once. `actions`: more than one way on, one under the other.
 */
export function EmptyState({ icon, title, description, action, actions = action ? [action] : [] }: {
  icon: string; title: string; description: string; action?: EmptyAction; actions?: readonly EmptyAction[];
}) {
  const colors = useM3Colors();
  return <View style={styles.empty}>
    <View style={[styles.emptyIcon, { backgroundColor: colors.secondaryContainer }]}>
      <Icon name={icon} size={32} color={colors.onSecondaryContainer} />
    </View>
    <Text variant="headlineSmallEmphasized" maxFontSizeMultiplier={displayFontScale} style={styles.center}>{title}</Text>
    <Text variant="bodyMedium" color={colors.onSurfaceVariant} style={styles.center}>{description}</Text>
    {actions.length > 0 && <View style={styles.emptyAction}>{actions.map(item => item.busy
      ? <LoadingIndicator key={item.title} size={40} accessibilityLabel={`${item.title}…`} />
      : <Button key={item.title} variant="tonal" label={item.title} onPress={item.onPress} />)}</View>}
  </View>;
}

/** A query's first load, or its failure with a way to try again. Null once there is data to show. */
export function QueryState({ query, what }: {
  query: { isPending: boolean; isError: boolean; error?: unknown; refetch: () => unknown }; what: string;
}) {
  if (query.isPending) return <View style={styles.loading}><LoadingIndicator accessibilityLabel={`Loading ${what}`} /></View>;
  if (query.isError) {
    const failure = loadFailureMessage(query.error, what);
    return <EmptyState icon={failure.connection ? 'wifi.exclamationmark' : 'exclamationmark.circle'} title={failure.title}
      description={failure.description} action={failure.retry ? { title: 'Try again', onPress: () => void query.refetch() } : undefined} />;
  }
  return null;
}

/** A wait in a list (loading more, searching): Expressive's loading indicator. */
export function BusyIndicator({ style, accessibilityLabel }: { style?: StyleProp<ViewStyle>; accessibilityLabel?: string; color?: string }) {
  return <View style={[styles.busy, style]}><LoadingIndicator size={40} accessibilityLabel={accessibilityLabel} /></View>;
}

const styles = StyleSheet.create({
  empty: { alignItems: 'center', gap: 8, paddingHorizontal: 32, paddingVertical: 24, marginTop: 24 },
  emptyIcon: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  center: { textAlign: 'center' },
  emptyAction: { marginTop: 12, alignItems: 'center', gap: 8 },
  loading: { paddingVertical: 60, alignItems: 'center' },
  busy: { alignItems: 'center' },
});
