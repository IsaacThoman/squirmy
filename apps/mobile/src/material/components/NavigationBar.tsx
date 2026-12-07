import { memo, useEffect } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../../ui';
import { useM3Colors } from '../MaterialTheme';
import { motion, navigationBar, state } from '../tokens';
import { Text } from './Text';

export type NavigationItem = { key: string; label: string; icon: string; badge?: boolean };

const Item = memo(function Item({ item, selected, onPress, onLongPress }: {
  item: NavigationItem; selected: boolean; onPress: () => void; onLongPress?: () => void;
}) {
  const colors = useM3Colors();
  const shown = useSharedValue(selected ? 1 : 0);
  const pressed = useSharedValue(0);
  useEffect(() => {
    shown.value = withSpring(selected ? 1 : 0, motion.spatial.default);
  }, [selected, shown]);
  // The pill grows out from its centre as the destination is chosen, and fades as it is left.
  const pill = useAnimatedStyle(() => ({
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
      <Animated.View style={[styles.pill, { backgroundColor: colors.secondaryContainer }, pill]} />
      <Animated.View style={[styles.pill, { backgroundColor: colors.onSurface }, layer]} pointerEvents="none" />
      <Icon name={item.icon} size={navigationBar.icon} filled={selected}
        color={selected ? colors.onSecondaryContainer : colors.onSurfaceVariant} />
      {item.badge ? <View style={[styles.badge, { backgroundColor: colors.error }]} /> : null}
    </View>
    <Text variant={selected ? 'labelMediumEmphasized' : 'labelMedium'} color={selected ? colors.secondary : colors.onSurfaceVariant}
      numberOfLines={1} maxFontSizeMultiplier={1.3}>{item.label}</Text>
  </Pressable>;
});

/**
 * Material 3 Expressive's navigation bar (the short bar): 64 dp plus the gesture area, on
 * `surfaceContainer`, each destination an icon over its label. The selected one fills its icon
 * and sits in a `secondaryContainer` pill that springs open on the UI thread. Labels always
 * show. Use `MaterialTabBar` for expo-router's tabs.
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
  return <View accessibilityRole="tablist" style={[styles.bar, { backgroundColor: colors.surfaceContainer, paddingBottom: bottom }, style]}>
    {items.map(item => <Item key={item.key} item={item} selected={item.key === selected}
      onPress={() => (item.key === selected ? onReselect?.(item.key) : onSelect(item.key))} />)}
  </View>;
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row' },
  item: { flex: 1, height: navigationBar.height, alignItems: 'center', justifyContent: 'center', gap: navigationBar.indicatorToLabel },
  indicatorSlot: { width: navigationBar.indicatorWidth, height: navigationBar.indicatorHeight, alignItems: 'center', justifyContent: 'center' },
  pill: { ...StyleSheet.absoluteFill, borderRadius: navigationBar.indicatorHeight / 2 },
  badge: { position: 'absolute', top: 4, right: 14, width: 6, height: 6, borderRadius: 3 },
});
