import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useM3Colors } from '../MaterialTheme';
import { gutter } from '../tokens';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { Text } from './Text';

/**
 * A section's heading. `rail` (the default) heads a shelf of covers or a block of a page:
 * titleLarge, emphasized, with an optional overline above it and a "See all" text button or a
 * chevron at the end. `list` is the small subheader inside a list or a settings group:
 * titleSmall in `primary`.
 */
export const SectionHeader = memo(function SectionHeader({ title, overline, actionLabel, onAction, onPress, variant = 'rail', style }: {
  title: string;
  overline?: string;
  /** A text button at the end ("See all"). */
  actionLabel?: string;
  onAction?: () => void;
  /** The whole heading opens something: a chevron button at the end. */
  onPress?: () => void;
  variant?: 'rail' | 'list';
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useM3Colors();
  if (variant === 'list') {
    return <View style={[styles.list, style]}>
      <Text variant="titleSmall" color={colors.primary} accessibilityRole="header">{title}</Text>
    </View>;
  }
  return <View style={[styles.rail, style]}>
    <View style={styles.titles}>
      {overline ? <Text variant="labelMedium" color={colors.onSurfaceVariant} numberOfLines={1}>{overline}</Text> : null}
      <Text variant="titleLargeEmphasized" accessibilityRole="header" numberOfLines={2}>{title}</Text>
    </View>
    {actionLabel && onAction ? <Button variant="text" label={actionLabel} onPress={onAction} style={styles.action} /> : null}
    {!actionLabel && onPress ? <IconButton icon="chevron.right" accessibilityLabel={title} onPress={onPress} /> : null}
  </View>;
});

const styles = StyleSheet.create({
  rail: { flexDirection: 'row', alignItems: 'flex-end', paddingLeft: gutter, paddingRight: 8, minHeight: 48, gap: 8 },
  titles: { flex: 1, paddingBottom: 8 },
  // On the row's foot, its label on the title's baseline (a button otherwise hugs the top).
  action: { alignSelf: 'flex-end' },
  list: { paddingHorizontal: gutter, paddingTop: 16, paddingBottom: 8 },
});
