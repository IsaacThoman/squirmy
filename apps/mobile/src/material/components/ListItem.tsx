import type { Artwork } from '@squirmy/contracts';
import { Children, cloneElement, isValidElement, memo, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text as NativeText, View, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import { Cover, Icon } from '../../ui';
import { haptics } from '../haptics';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { list, listPressDelay, shape, state, type as typeScale } from '../tokens';

export type ListLeading =
  | { icon: string; color?: string }
  | { artwork: Artwork | null | undefined; size?: number; round?: boolean; placeholderIcon?: string }
  | { avatar: string; image?: Artwork | null }
  | { node: ReactNode };

type Segment = { first: boolean; last: boolean };

export type ListItemProps = {
  headline: string;
  /** The headline wraps to this many lines (0: as many as it needs), for settings whose names are sentences. */
  headlineLines?: number;
  supporting?: string | null;
  overline?: string | null;
  leading?: ListLeading;
  /** Trailing text (a duration, a count) or anything else (an `IconButton`, a `Switch`). */
  trailing?: ReactNode;
  onPress?: (event: GestureResponderEvent) => void;
  onLongPress?: (event: GestureResponderEvent) => void;
  /** Supporting text may wrap to two lines (a three-line item), or to as many as it needs with 0 (a setting's description). */
  supportingLines?: number;
  selected?: boolean;
  checked?: boolean;
  disabled?: boolean;
  /** Headline colour override (a gray, unavailable song uses `useColors().fadedTitle`). */
  headlineColor?: string;
  supportingColor?: string;
  accessibilityRole?: 'button' | 'switch' | 'radio';
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Run when TalkBack moves to the row, leaving the native focus action intact. */
  onAccessibilityFocus?: () => void;
  style?: StyleProp<ViewStyle>;
  /** Set by `ListGroup`. */
  segment?: Segment;
  testID?: string;
};

/**
 * A Material list item: one, two or three lines with a leading icon, cover or avatar and
 * trailing text or controls. Built for long virtualised lists: plain native views, Android's
 * native ripple as the state layer, no shared values, no Compose `Host` (a `Host` per row costs
 * far more to mount; see docs/android-design.md), and covers decoded at their display size.
 */
export const ListItem = memo(function ListItem({
  headline, headlineLines = 1, supporting, overline, leading, trailing, onPress, onLongPress, supportingLines = 1, selected = false,
  checked, disabled = false, headlineColor, supportingColor, accessibilityRole = 'button', accessibilityLabel, accessibilityHint, onAccessibilityFocus, style, segment, testID,
}: ListItemProps) {
  const colors = useM3Colors();
  // Wrapping freely (0), it starts at two lines' height and grows with its text.
  const lines = overline || (supporting && supportingLines >= 2) ? 3 : supporting ? 2 : 1;
  const minHeight = lines === 3 ? list.height.three : lines === 2 ? list.height.two : list.height.one;
  const faded = disabled ? state.disabledContent : 1;
  const container = selected ? colors.secondaryContainer : segment ? colors.surfaceContainer : undefined;
  const corners = segment ? {
    borderTopLeftRadius: segment.first ? list.segmentOuter : list.segmentInner,
    borderTopRightRadius: segment.first ? list.segmentOuter : list.segmentInner,
    borderBottomLeftRadius: segment.last ? list.segmentOuter : list.segmentInner,
    borderBottomRightRadius: segment.last ? list.segmentOuter : list.segmentInner,
  } : selected ? { borderRadius: shape.large } : null;
  const body = <>
    {leading ? <Leading leading={leading} /> : null}
    <View style={styles.text}>
      {overline ? <NativeText numberOfLines={1} style={[styles.overline, { color: colors.onSurfaceVariant }]}>{overline}</NativeText> : null}
      <NativeText numberOfLines={headlineLines || undefined} style={[styles.headline, { color: headlineColor ?? (selected ? colors.onSecondaryContainer : colors.onSurface) }]}>{headline}</NativeText>
      {supporting ? <NativeText numberOfLines={supportingLines || undefined} style={[styles.supporting, { color: supportingColor ?? colors.onSurfaceVariant }]}>{supporting}</NativeText> : null}
    </View>
    {typeof trailing === 'string'
      ? <NativeText numberOfLines={1} style={[styles.trailingText, { color: colors.onSurfaceVariant }]}>{trailing}</NativeText>
      : trailing ?? null}
  </>;
  const rowStyle = [styles.row, { minHeight, opacity: faded, alignItems: lines === 3 ? 'flex-start' as const : 'center' as const }];
  return <View style={[styles.container, container ? { backgroundColor: container } : null, corners, style]} testID={testID}>
    {onPress || onLongPress
      ? <Pressable
        onPress={onPress}
        onLongPress={onLongPress && (event => {
          haptics.longPress();
          onLongPress(event);
        })}
        disabled={disabled}
        unstable_pressDelay={listPressDelay}
        android_ripple={{ color: withAlpha(colors.onSurface, state.pressed * 1.6), foreground: true }}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityActions={onAccessibilityFocus ? [{ name: 'accessibilityFocus' }] : undefined}
        onAccessibilityAction={onAccessibilityFocus && (event => {
          if (event.nativeEvent.actionName === 'accessibilityFocus') onAccessibilityFocus();
        })}
        accessibilityState={checked === undefined ? { selected, disabled } : { checked, disabled }}
        style={rowStyle}>
        {body}
      </Pressable>
      : <View accessible accessibilityLabel={accessibilityLabel} style={rowStyle}>{body}</View>}
  </View>;
});

function Leading({ leading }: { leading: ListLeading }) {
  const colors = useM3Colors();
  if ('icon' in leading) return <Icon name={leading.icon} size={list.icon} color={leading.color ?? colors.onSurfaceVariant} />;
  if ('artwork' in leading) {
    const size = leading.size ?? list.image;
    return <Cover artwork={leading.artwork} size={size} radius={leading.round ? size / 2 : shape.small} icon={leading.placeholderIcon} />;
  }
  if ('avatar' in leading) {
    if (leading.image) return <Cover artwork={leading.image} size={list.avatar} radius={list.avatar / 2} icon="person.crop.circle" />;
    return <View style={[styles.avatar, { backgroundColor: colors.primaryContainer }]}>
      <NativeText style={[styles.avatarText, { color: colors.onPrimaryContainer }]}>{leading.avatar.slice(0, 1).toUpperCase()}</NativeText>
    </View>;
  }
  return <>{leading.node}</>;
}

/**
 * Expressive's segmented list: the items of one group as separate tiles 2 dp apart, the group's
 * outer corners 16 and the inner ones 4, on `surfaceContainer` (a settings section, a sheet's
 * options). Children are `ListItem`s.
 */
export function ListGroup({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const items = Children.toArray(children).filter(isValidElement) as ReactElement<ListItemProps>[];
  return <View style={[styles.group, style]}>
    {items.map((item, index) => cloneElement(item, { segment: { first: index === 0, last: index === items.length - 1 } }))}
  </View>;
}

const styles = StyleSheet.create({
  container: { overflow: 'hidden' },
  row: { flexDirection: 'row', paddingHorizontal: list.padding, paddingVertical: list.verticalPadding, gap: list.gap },
  text: { flex: 1, justifyContent: 'center' },
  overline: typeScale.labelSmall,
  headline: typeScale.bodyLarge,
  supporting: typeScale.bodyMedium,
  trailingText: typeScale.labelSmall,
  avatar: { width: list.avatar, height: list.avatar, borderRadius: list.avatar / 2, alignItems: 'center', justifyContent: 'center' },
  avatarText: typeScale.titleMedium,
  group: { gap: list.segmentGap },
});
