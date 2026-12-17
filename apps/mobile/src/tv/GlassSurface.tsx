import { BlurView } from 'expo-blur';
import { GlassContainer, GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { StyleSheet, View, type ViewProps } from 'react-native';
import { useTvAccessibility } from './appearance';
import { colors, liftShadow, radii } from './theme';

type PillProps = ViewProps & { isInteractive?: boolean; focused?: boolean };

export function GlassPill({ style, isInteractive = false, focused, ...props }: PillProps) {
  const { reduceTransparency } = useTvAccessibility();
  const shape = [styles.pill, style];
  if (focused || reduceTransparency) {
    return <View {...props} style={[shape, focused ? styles.focused : styles.opaque]} />;
  }
  if (isLiquidGlassAvailable()) {
    return <GlassView {...props} glassEffectStyle="regular" colorScheme="dark" isInteractive={isInteractive} style={shape} />;
  }
  return <BlurView {...props} intensity={80} tint="systemChromeMaterialDark" style={[shape, styles.blur]} />;
}

/** Keep the shadow outside the material's clip and the controls above its dark veil. */
export function GlassPanel({ children, style, ...props }: ViewProps) {
  const { reduceTransparency, increaseContrast } = useTvAccessibility();
  const veil = increaseContrast ? 'rgba(0,0,0,0.42)' : 'rgba(0,0,0,0.22)';
  return <View {...props} style={[styles.panel, style]}>
    {reduceTransparency ? <View pointerEvents="none" style={[styles.material, styles.opaque]} />
      : isLiquidGlassAvailable()
        ? <GlassView pointerEvents="none" glassEffectStyle="regular" colorScheme="dark" tintColor={veil} style={styles.material} />
        : <BlurView pointerEvents="none" tint="systemChromeMaterialDark" intensity={85}
          style={[styles.material, { overflow: 'hidden', backgroundColor: veil }]} />}
    {children}
  </View>;
}

/** The native container lets adjacent glass controls merge without another layer of glass. */
export function GlassCapsuleGroup({ style, spacing = 16, ...props }: ViewProps & { spacing?: number }) {
  const { reduceTransparency } = useTvAccessibility();
  if (!reduceTransparency && isLiquidGlassAvailable()) {
    return <GlassContainer {...props} spacing={spacing} style={[styles.group, style]} />;
  }
  return <View {...props} style={[styles.group, styles.pill, reduceTransparency ? styles.opaque : styles.fallbackGroup, style]} />;
}

const styles = StyleSheet.create({
  pill: { borderRadius: radii.pill },
  focused: { backgroundColor: colors.focused },
  opaque: { backgroundColor: colors.surfaceElevated },
  blur: { overflow: 'hidden', backgroundColor: 'rgba(22,22,25,0.48)', borderWidth: 1, borderColor: colors.platterBorder },
  panel: {
    ...liftShadow, shadowRadius: 40, shadowOpacity: 0.6, borderRadius: radii.panel,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)',
  },
  material: { ...StyleSheet.absoluteFill, borderRadius: radii.panel - 1 },
  group: { flexDirection: 'row', alignItems: 'center' },
  fallbackGroup: { backgroundColor: colors.platter },
});
