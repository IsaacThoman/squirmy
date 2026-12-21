import { useEffect, useRef } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { Icon } from '../../ui';
import { Focusable } from '../Focusable';
import { useInk } from '../ink';
import { colors, tv, type } from '../theme';

/** The end of a shelf that shows only part of a list: it opens the rest on a page of its own. */
export function SeeAllTile({ size, height = size, onPress, label = 'See all' }: { size: number; height?: number; onPress: () => void; label?: string }) {
  const ink = useInk();
  const shift = useRef(new Animated.Value(0)).current;
  useEffect(() => () => shift.stopAnimation(), [shift]);
  return <View style={{ width: size }}>
    <Focusable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} scale={1.06}
      onFocusChange={focused => Animated.spring(shift, {
        toValue: focused ? Math.round(height * 0.03) : 0, speed: 18, bounciness: 2, useNativeDriver: true,
      }).start()}
      liftStyle={({ focused }) => [styles.tile, { height }, focused && styles.focused]}>
      {({ focused }) => <Icon name="chevron.right" size={Math.round(Math.min(size, height) * 0.22)} color={focused ? colors.onFocused : ink.text} />}
    </Focusable>
    <Animated.Text accessible={false} numberOfLines={1} style={[styles.label, { color: ink.text, transform: [{ translateY: shift }] }]}>{label}</Animated.Text>
  </View>;
}

const styles = StyleSheet.create({
  tile: { borderRadius: tv.radius, backgroundColor: colors.platter, alignItems: 'center', justifyContent: 'center' },
  focused: { backgroundColor: colors.focused },
  label: { ...type.body, fontSize: 26, marginTop: 14 },
});
