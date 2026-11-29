import { LinearGradient } from 'expo-linear-gradient';
import { StyleSheet } from 'react-native';
import { useColors } from './theme';

export { edgeStops, scrollEdgeFade } from './edgeStops';

/**
 * The plain version of a scroll edge: the page colour, mostly opaque, fading out. For Reduce
 * Transparency, and platforms without the blur. `color` (`#RRGGBB`) is the page's, where it is not the app's background.
 */
export function EdgeFade({ solid, fade, color }: { solid: number; fade: number; color?: string }) {
  const colors = useColors();
  const base = color ?? colors.background;
  const height = solid + fade;
  return <LinearGradient pointerEvents="none" colors={[`${base}E6`, `${base}E6`, `${base}00`]}
    locations={[0, height > 0 ? solid / height : 0, 1]} style={StyleSheet.absoluteFill} />;
}
