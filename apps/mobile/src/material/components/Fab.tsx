import { StyleSheet, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { FadeIn, FadeOut, LayoutAnimationConfig, LinearTransition } from 'react-native-reanimated';
import { Icon } from '../../ui';
import { useM3Colors } from '../MaterialTheme';
import type { M3Colors } from '../scheme';
import { elevation, fabSizes, motion } from '../tokens';
import { Text } from './Text';
import { Touchable } from './Touchable';

export type FabColor = 'primary' | 'secondary' | 'tertiary' | 'primaryContainer' | 'secondaryContainer' | 'tertiaryContainer';

function fabTone(colors: M3Colors, color: FabColor) {
  switch (color) {
    case 'primary': return { container: colors.primary, content: colors.onPrimary };
    case 'secondary': return { container: colors.secondary, content: colors.onSecondary };
    case 'tertiary': return { container: colors.tertiary, content: colors.onTertiary };
    case 'primaryContainer': return { container: colors.primaryContainer, content: colors.onPrimaryContainer };
    case 'secondaryContainer': return { container: colors.secondaryContainer, content: colors.onSecondaryContainer };
    case 'tertiaryContainer': return { container: colors.tertiaryContainer, content: colors.onTertiaryContainer };
  }
}

const resize = LinearTransition.springify().damping(motion.spatial.fast.damping).stiffness(motion.spatial.fast.stiffness).mass(1);

/**
 * A floating action button: the one most important action of a screen, floating over its
 * content (bottom end, 16 dp from the edges and clear of the mini-player). With a `label` it
 * is an extended FAB; `expanded={false}` folds the label away (as a list scrolls down) on the
 * spatial spring, run as a layout animation on the UI thread.
 */
export function Fab({ icon, label, accessibilityLabel, onPress, size = 'fab', color = 'primaryContainer', expanded = true, style }: {
  icon: string;
  label?: string;
  accessibilityLabel?: string;
  onPress?: (event: GestureResponderEvent) => void;
  size?: keyof typeof fabSizes;
  color?: FabColor;
  expanded?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useM3Colors();
  const spec = fabSizes[size];
  const tone = fabTone(colors, color);
  const extended = label !== undefined && expanded;
  return <Animated.View layout={resize} style={style}>
    <Touchable
      onPress={onPress}
      contentColor={tone.content}
      containerColor={tone.container}
      radius={spec.radius}
      elevation={elevation.level3}
      accessibilityLabel={accessibilityLabel ?? label}
      style={styles.fab}
      contentStyle={[styles.content, { height: spec.size, minWidth: spec.size, paddingHorizontal: extended ? spec.padding : 0, gap: spec.gap }]}>
      <Icon name={icon} size={spec.icon} color={tone.content} />
      {/* The label fades only as it folds and unfolds: run as the FAB itself came and went, its
          fade left the bare container (an empty pill with a shadow) on screen for a few frames. */}
      <LayoutAnimationConfig skipEntering skipExiting>
        {extended ? <Animated.View entering={FadeIn.duration(motion.duration.short4)} exiting={FadeOut.duration(motion.duration.short2)}>
          <Text variant={spec.label} color={tone.content} numberOfLines={1}>{label}</Text>
        </Animated.View> : null}
      </LayoutAnimationConfig>
    </Touchable>
  </Animated.View>;
}

const styles = StyleSheet.create({
  fab: { alignSelf: 'flex-start' },
  content: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
});
