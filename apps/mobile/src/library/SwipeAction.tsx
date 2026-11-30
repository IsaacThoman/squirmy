import { Pressable, StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { Icon } from '../ui';
import { createThemedStyles, useColors } from '../theme';

const swipeActionWidth = 78;

/** The action a swipe from a row's trailing edge reveals, sliding in with the row (`ReanimatedSwipeable`). */
export function SwipeAction({ translation, icon, danger, onPress }: { translation: SharedValue<number>; icon: string; danger?: boolean; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const reveal = useAnimatedStyle(() => ({
    transform: [{ translateX: Math.max(0, Math.min(swipeActionWidth, swipeActionWidth + translation.value)) }],
  }));

  return (
    <Animated.View style={[styles.swipeTray, reveal]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Pressable accessibilityRole="button" style={({ pressed }) => [styles.swipeAction, danger && styles.danger, pressed && styles.pressed]} onPress={onPress}>
        <Icon name={icon} size={19} color={danger ? '#FFE9EE' : colors.onAccent} />
      </Pressable>
    </Animated.View>
  );
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  swipeTray: { width: swipeActionWidth },
  swipeAction: { flex: 1, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', borderTopLeftRadius: 10, borderBottomLeftRadius: 10 },
  danger: { backgroundColor: '#A03757' },
  pressed: { opacity: 0.72 },
}));
