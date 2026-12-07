import { ActivityIndicator, StyleSheet, Text, View, type ActivityIndicatorProps } from 'react-native';
import { loadFailureMessage } from '../data/errors';
import { createThemedStyles, useColors } from '../theme';
import { Icon } from '../ui';
import { BrowseButton } from './BrowseControls';

/*
 * Empty, loading and failed states for iOS and tvOS (re-exported by `shared.tsx`). Android's are
 * Material's (`States.tsx`).
 */

type EmptyAction = { title: string; onPress: () => void; busy?: boolean };

/**
 * `action.busy`: it has started and not finished; a spinner stands in for it, so one tap asks
 * once. `actions`: more than one way on, one under the other.
 */
export function EmptyState({ icon, title, description, action, actions = action ? [action] : [] }: {
  icon: string; title: string; description: string; action?: EmptyAction; actions?: readonly EmptyAction[];
}) {
  const colors = useColors();
  const styles = useStyles();
  return <View style={styles.empty}>
    <Icon name={icon} size={30} color={colors.accent} />
    <Text style={styles.emptyTitle}>{title}</Text>
    <Text style={styles.emptyDescription}>{description}</Text>
    {actions.length > 0 && <View style={styles.emptyAction}>{actions.map(item => item.busy
      ? <ActivityIndicator key={item.title} accessibilityLabel={`${item.title}…`} color={colors.muted} style={styles.emptyBusy} />
      : <BrowseButton key={item.title} label={item.title} title={item.title} onPress={item.onPress} />)}</View>}
  </View>;
}

/** A query's first load, or its failure with a way to try again. Null once there is data to show. */
export function QueryState({ query, what }: {
  query: { isPending: boolean; isError: boolean; error?: unknown; refetch: () => unknown }; what: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  if (query.isPending) return <View style={styles.loading}><ActivityIndicator color={colors.muted} /></View>;
  if (query.isError) {
    const failure = loadFailureMessage(query.error, what);
    return <EmptyState icon={failure.connection ? 'wifi.exclamationmark' : 'exclamationmark.circle'} title={failure.title}
      description={failure.description} action={failure.retry ? { title: 'Try again', onPress: () => void query.refetch() } : undefined} />;
  }
  return null;
}

/** A spinner for a wait in a list (loading more, searching). */
export function BusyIndicator(props: ActivityIndicatorProps) {
  return <ActivityIndicator {...props} />;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  empty: { alignItems: 'center', gap: 7, padding: 28, marginTop: 22 },
  emptyTitle: { color: colors.text, fontSize: 19, fontWeight: '700', textAlign: 'center', marginTop: 6 },
  emptyDescription: { color: colors.muted, fontSize: 14, textAlign: 'center', lineHeight: 21 },
  emptyAction: { marginTop: 4, alignItems: 'center' },
  emptyBusy: { width: 44, height: 44 },
  loading: { paddingVertical: 60, alignItems: 'center' },
}));
