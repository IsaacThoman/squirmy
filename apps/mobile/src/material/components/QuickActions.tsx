import { memo } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { displayFontScale } from '../../fontScale';
import { useM3Colors } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { gutter, motion, shape, state, type as typeScale } from '../tokens';
import { Icon } from '../../ui';
import { Text } from './Text';

export type QuickAction = { key: string; title: string; icon: string; onPress: () => void; accessibilityLabel?: string };

/**
 * The few actions a sheet is mostly opened for (Play, Shuffle, Play next, Add to queue), as an
 * Expressive connected button group across its top: the buttons share the row's width 2 dp
 * apart, the group's outer corners large and its inner ones small, each a 24 dp icon over a
 * labelMedium label of up to two lines ("Add to / queue"), so a long label has room at large
 * font sizes rather than shrinking. A pressed button squares its inner corners up on the fast
 * spring, as a connected group's do. Tonal, in `secondaryContainer`: the group is the sheet's
 * one coloured block, and secondary stays quiet enough on a cover-coloured sheet. The rest of
 * the sheet's actions stay list items.
 *
 * The label sits in a slot two lines tall rather than in the flow: a bottom sheet measures its
 * content at its natural width first, and a label in the flow gave each button its own width;
 * the fixed slot also keeps every button's icon on one line whether its label wraps or not.
 */
export function QuickActions({ actions }: { actions: readonly QuickAction[] }) {
  return <View style={styles.row} accessibilityRole="toolbar">
    {actions.map((action, index) => <QuickButton key={action.key} action={action}
      first={index === 0} last={index === actions.length - 1} />)}
  </View>;
}

const QuickButton = memo(function QuickButton({ action, first, last }: { action: QuickAction; first: boolean; last: boolean }) {
  const colors = useM3Colors();
  const { fontScale } = useWindowDimensions();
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
  return <Animated.View style={[styles.button, { backgroundColor: colors.secondaryContainer }, corners]}>
    <Pressable onPress={action.onPress} onPressIn={() => press(true)} onPressOut={() => press(false)}
      accessibilityRole="button" accessibilityLabel={action.accessibilityLabel ?? action.title}
      android_ripple={{ color: withAlpha(colors.onSecondaryContainer, state.pressed * 1.6), foreground: true }} style={styles.content}>
      <Icon name={action.icon} size={24} color={colors.onSecondaryContainer} />
      <View style={[styles.slot, { height: Math.ceil(labelLines * typeScale.labelMedium.lineHeight * Math.min(fontScale, displayFontScale)) }]}>
        <Text variant="labelMedium" color={colors.onSecondaryContainer} numberOfLines={labelLines} adjustsFontSizeToFit minimumFontScale={0.85}
          maxFontSizeMultiplier={displayFontScale} style={styles.label}>
          {action.title}
        </Text>
      </View>
    </Pressable>
  </Animated.View>;
});

const labelLines = 2;
const outer = shape.large;
const inner = shape.small;
const pressedInner = shape.extraSmall;

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 2, paddingHorizontal: gutter, paddingTop: 4, paddingBottom: 12 },
  button: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, overflow: 'hidden' },
  content: { flexGrow: 1, minHeight: 80, alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 6, paddingTop: 14, paddingBottom: 10 },
  slot: { alignSelf: 'stretch' },
  label: { position: 'absolute', left: 0, right: 0, top: 0, textAlign: 'center' },
});
