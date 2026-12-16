import { memo } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { displayFontScale } from '../../fontScale';
import { useM3Scheme } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { gutter, motion, shape, state, type as typeScale } from '../tokens';
import { Icon } from '../../ui';
import { Text } from './Text';

export type QuickAction = {
  key: string; title: string; icon: string; onPress: () => void;
  /** Kept in its slot but unavailable (the song playing can't be played next): Material's disabled button. */
  disabled?: boolean;
};

/**
 * The few actions a sheet is mostly opened for (Play, Shuffle, Play next, Add to queue), as an
 * Expressive connected button group across its top: the buttons share the row's width 2 dp
 * apart, the group's outer corners large and its inner ones small, each a 24 dp icon over a
 * labelMedium (12 sp) label, 56 dp tall. A pressed button squares its inner corners up on the
 * fast spring, as a connected group's do. Tonal, `secondaryContainer` at 55 % over the sheet
 * with `onSecondaryContainer`, light and dark: a quiet fill that stays off the sheet by its hue,
 * where a disabled slot is the grey of `onSurface` at 10 %. The stronger tone 80 fill made the row the
 * heaviest thing in the app (salmon tiles on a salmon sheet). The rest of the sheet's actions
 * stay list items.
 *
 * Keep the verb for Add to queue, beside Play next. On a narrow screen or with larger
 * type, reserve two lines for every label. A bottom sheet measures its
 * content at its natural width first, and a label in the flow gave each button its own width.
 */
export function QuickActions({ actions }: { actions: readonly QuickAction[] }) {
  const { width, fontScale } = useWindowDimensions();
  const scale = Math.min(fontScale, displayFontScale);
  const labelWidth = (width - 2 * gutter - (actions.length - 1) * 2) / actions.length - 2 * buttonInset;
  const twoLines = scale > twoLineScale || (labelWidth < 80 * scale && actions.some(action => action.title === 'Add to queue'));
  // Android applies maxFontSizeMultiplier to the glyphs, but still scales lineHeight in sp
  // at the system setting. Rounding each line up keeps the last descender inside the slot.
  const height = Math.ceil(typeScale.labelMedium.lineHeight * fontScale) * (twoLines ? 2 : 1);
  return <View style={styles.row} accessibilityRole="toolbar">
    {actions.map((action, index) => <QuickButton key={action.key} action={action}
      first={index === 0} last={index === actions.length - 1} height={height} twoLines={twoLines} />)}
  </View>;
}

const QuickButton = memo(function QuickButton({ action, first, last, height, twoLines }: {
  action: QuickAction; first: boolean; last: boolean; height: number; twoLines: boolean;
}) {
  const { colors } = useM3Scheme();
  const label = shortLabels[action.title] ?? action.title;
  const disabled = Boolean(action.disabled);
  const container = disabled ? withAlpha(colors.onSurface, state.disabledContainer) : withAlpha(colors.secondaryContainer, quietFill);
  const content = disabled ? withAlpha(colors.onSurface, state.disabledContent) : colors.onSecondaryContainer;
  const start = first ? outer : inner;
  const end = last ? outer : inner;
  const startCorner = useSharedValue<number>(start);
  const endCorner = useSharedValue<number>(end);
  const corners = useAnimatedStyle(() => ({
    borderTopLeftRadius: startCorner.value, borderBottomLeftRadius: startCorner.value,
    borderTopRightRadius: endCorner.value, borderBottomRightRadius: endCorner.value,
  }));
  const press = (pressed: boolean) => {
    startCorner.value = withSpring(pressed && !first ? pressedInner : start, motion.spatial.fast);
    endCorner.value = withSpring(pressed && !last ? pressedInner : end, motion.spatial.fast);
  };
  return <Animated.View style={[styles.button, { backgroundColor: container }, corners]}>
    <Pressable onPress={action.onPress} onPressIn={() => press(true)} onPressOut={() => press(false)} disabled={disabled}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      android_ripple={{ color: withAlpha(content, state.pressed * 1.6), foreground: true }} style={styles.content}>
      <Icon name={action.icon} size={24} color={content} />
      <View style={[styles.slot, { height }]}>
        <Text variant="labelMedium" color={content} numberOfLines={twoLines ? 2 : 1} maxFontSizeMultiplier={displayFontScale} style={styles.label}>
          {label}
        </Text>
      </View>
    </Pressable>
  </Animated.View>;
});

/** How much of `secondaryContainer` the buttons take over the sheet: a tint of it, not the full tonal fill. */
const quietFill = 0.55;
/** Past this font scale a label may need two lines: every button then has a two-line slot. */
const twoLineScale = 1.15;
/** The names too long for a quarter of the row, in their short form. */
const shortLabels: Record<string, string> = { 'Add to playlist': 'Playlist', 'Similar songs': 'Similar' };
const buttonInset = 4;
const outer = shape.large;
const inner = shape.small;
const pressedInner = shape.extraSmall;

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 2, paddingHorizontal: gutter, paddingTop: 4, paddingBottom: 12 },
  button: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, overflow: 'hidden' },
  content: { flexGrow: 1, minHeight: 56, alignItems: 'center', justifyContent: 'center', gap: 2, paddingHorizontal: buttonInset, paddingTop: 7, paddingBottom: 6 },
  slot: { alignSelf: 'stretch' },
  label: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, textAlign: 'center', textAlignVertical: 'center' },
});
