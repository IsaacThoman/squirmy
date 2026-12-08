import { memo, useEffect } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { materialSymbol } from '../../ui';
import { useEasedBackground, useEasedColorValue } from '../easedColor';
import { useM3Colors } from '../MaterialTheme';
import { EasedSymbol } from '../Symbol';
import { motion, navigationBar, state } from '../tokens';
import { typeStyle } from './Text';

export type NavigationItem = { key: string; label: string; icon: string; badge?: boolean };

const Item = memo(function Item({ item, selected, onPress, onLongPress }: {
  item: NavigationItem; selected: boolean; onPress: () => void; onLongPress?: () => void;
}) {
  const colors = useM3Colors();
  const shown = useSharedValue(selected ? 1 : 0);
  const pillColor = useEasedColorValue(colors.secondaryContainer);
  // The icon and label ease with the pill and the bar (a new scheme with the page in front).
  const labelColor = useEasedColorValue(selected ? colors.secondary : colors.onSurfaceVariant);
  const label = useAnimatedStyle(() => ({ color: labelColor.get() }));
  const pressed = useSharedValue(0);
  useEffect(() => {
    shown.value = withSpring(selected ? 1 : 0, motion.spatial.default);
  }, [selected, shown]);
  // The pill grows out from its centre as the destination is chosen, and fades as it is left.
  const pill = useAnimatedStyle(() => ({
    backgroundColor: pillColor.get(),
    opacity: Math.min(1, shown.value * 1.5),
    transform: [{ scaleX: 0.4 + 0.6 * Math.min(1.1, shown.value) }],
  }));
  // The pressed state layer sits on the pill's area, as Compose's indication does.
  const layer = useAnimatedStyle(() => ({ opacity: pressed.value }));
  return <Pressable
    onPress={onPress}
    onLongPress={onLongPress}
    onPressIn={() => { pressed.value = withSpring(state.pressed, motion.effects.fast); }}
    onPressOut={() => { pressed.value = withSpring(0, motion.effects.default); }}
    accessibilityRole="tab"
    accessibilityLabel={item.label}
    accessibilityState={{ selected }}
    style={styles.item}>
    <View style={styles.indicatorSlot}>
      <Animated.View style={[styles.pill, pill]} />
      <Animated.View style={[styles.pill, { backgroundColor: colors.onSurface }, layer]} pointerEvents="none" />
      <EasedSymbol name={materialSymbol(item.icon)} size={navigationBar.icon} filled={selected}
        color={selected ? colors.onSecondaryContainer : colors.onSurfaceVariant} />
      {item.badge ? <View style={[styles.badge, { backgroundColor: colors.error }]} /> : null}
    </View>
    <Animated.Text style={[typeStyle(selected ? 'labelMediumEmphasized' : 'labelMedium'), label]}
      numberOfLines={1} maxFontSizeMultiplier={1.3}>{item.label}</Animated.Text>
  </Pressable>;
});

/**
 * Material 3 Expressive's navigation bar (the short bar): 64 dp plus the gesture area, on
 * `surfaceContainer`, each destination an icon over its label. The selected one fills its icon
 * and sits in a `secondaryContainer` pill that springs open on the UI thread. Labels always
 * show. The bar and the pill ease into a new scheme (the bottom chrome follows the page in front).
 */
export function NavigationBar({ items, selected, onSelect, onReselect, style }: {
  items: readonly NavigationItem[];
  selected: string;
  onSelect: (key: string) => void;
  /** The selected destination pressed again: scroll its page to the top or pop its stack. */
  onReselect?: (key: string) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useM3Colors();
  const { bottom } = useSafeAreaInsets();
  const fill = useEasedBackground(colors.surfaceContainer);
  return <Animated.View accessibilityRole="tablist" style={[styles.bar, { paddingBottom: bottom }, fill, style]}>
    {items.map(item => <Item key={item.key} item={item} selected={item.key === selected}
      onPress={() => (item.key === selected ? onReselect?.(item.key) : onSelect(item.key))} />)}
  </Animated.View>;
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row' },
  item: { flex: 1, height: navigationBar.height, alignItems: 'center', justifyContent: 'center', gap: navigationBar.indicatorToLabel },
  indicatorSlot: { width: navigationBar.indicatorWidth, height: navigationBar.indicatorHeight, alignItems: 'center', justifyContent: 'center' },
  pill: { ...StyleSheet.absoluteFill, borderRadius: navigationBar.indicatorHeight / 2 },
  badge: { position: 'absolute', top: 4, right: 14, width: 6, height: 6, borderRadius: 3 },
});
