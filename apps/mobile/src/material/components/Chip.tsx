import { memo } from 'react';
import { StyleSheet, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import { Icon } from '../../ui';
import { haptics } from '../haptics';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { shape, state } from '../tokens';
import { Text } from './Text';
import { Touchable } from './Touchable';

export type ChipKind = 'filter' | 'assist' | 'input' | 'suggestion';

/**
 * A chip, at least 32 dp tall. `filter` narrows what a page shows (Library's Playlists, Albums, Artists):
 * selected, it fills with `secondaryContainer`, shows a check and rounds into a pill on the
 * spatial spring. `assist` is a smart shortcut with a leading icon (`primary`); `input` is a
 * value the user entered, with a trailing remove button; `suggestion` offers a query.
 */
export const Chip = memo(function Chip({
  label, kind = 'filter', selected = false, icon, onPress, onRemove, disabled = false, elevated = false, style, accessibilityLabel,
  menu = false, compact = false, maxFontSizeMultiplier,
}: {
  label: string;
  kind?: ChipKind;
  selected?: boolean;
  /** Leading SF Symbol name; a selected filter chip shows a check instead unless it has one. */
  icon?: string;
  onPress?: (event: GestureResponderEvent) => void;
  /** Input chips: the trailing remove button. */
  onRemove?: () => void;
  disabled?: boolean;
  /** Over imagery: surfaceContainerLow with a shadow instead of a border. */
  elevated?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  /** Opens a menu of choices (Material's filter chip with a menu): a trailing ▾, and no check when selected. */
  menu?: boolean;
  /** Keep every category in sight on common phone widths, without scaling text down. */
  compact?: boolean;
  /** Only for chips in fixed-height chrome. */
  maxFontSizeMultiplier?: number;
}) {
  const colors = useM3Colors();
  const on = (kind === 'filter' || kind === 'input') && selected;
  const content = disabled ? withAlpha(colors.onSurface, state.disabledContent) : on ? colors.onSecondaryContainer : kind === 'assist' ? colors.onSurface : colors.onSurfaceVariant;
  const iconColor = disabled ? content : on ? colors.onSecondaryContainer : kind === 'assist' ? colors.primary : colors.onSurfaceVariant;
  const container = on ? colors.secondaryContainer : elevated ? colors.surfaceContainerLow : undefined;
  const border = on || elevated ? undefined : disabled ? withAlpha(colors.onSurface, state.disabledContainer) : colors.outlineVariant;
  const leading = icon ?? (kind === 'filter' && selected && !menu ? 'checkmark' : undefined);
  const morphs = kind === 'filter' || kind === 'input';
  const inset = compact ? 8 : 16;
  return <Touchable
    onPress={event => {
      if (kind === 'filter' && !menu) haptics.segmentTick();
      onPress?.(event);
    }}
    disabled={disabled}
    contentColor={content}
    containerColor={container}
    // Always a 1 dp border (transparent when there is none), so selecting a chip does not change its height.
    borderColor={border ?? 'transparent'}
    borderWidth={1}
    radius={shape.small}
    selected={selected}
    selectedRadius={morphs ? 16 : shape.small}
    elevation={elevated ? 1 : 0}
    accessibilityRole={kind === 'filter' && !menu ? 'togglebutton' : 'button'}
    accessibilityLabel={accessibilityLabel ?? label}
    accessibilityState={kind === 'filter' && !menu ? { checked: selected } : undefined}
    hitSlop={{ top: 8, bottom: 8 }}
    style={[styles.chip, style]}
    contentStyle={[styles.content, { paddingLeft: leading ? 8 : inset, paddingRight: onRemove || menu ? 8 : inset }, compact && styles.compact]}>
    {leading ? <Icon name={leading} size={18} color={iconColor} filled={on} /> : null}
    <Text variant="labelLarge" color={content} numberOfLines={1} maxFontSizeMultiplier={maxFontSizeMultiplier}
      style={maxFontSizeMultiplier ? styles.cappedLabel : undefined}>{label}</Text>
    {onRemove ? <Touchable onPress={onRemove} contentColor={content} radius={9} accessibilityLabel={`Remove ${label}`} hitSlop={12} contentStyle={styles.remove}>
      <Icon name="xmark" size={18} color={content} />
    </Touchable> : null}
    {menu ? <Icon name="chevron.down" size={18} color={iconColor} /> : null}
  </Touchable>;
});

const styles = StyleSheet.create({
  chip: { alignSelf: 'flex-start' },
  content: { minHeight: 32, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 8 },
  // Android caps the glyphs but still scales an explicit line height at the full system setting.
  cappedLabel: { lineHeight: undefined, includeFontPadding: false },
  compact: { minWidth: 48, justifyContent: 'center', gap: 4 },
  remove: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center' },
});
