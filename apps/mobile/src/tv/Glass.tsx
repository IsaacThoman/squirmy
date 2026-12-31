import { BlurView } from 'expo-blur';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import type { ReactNode } from 'react';
import { StyleSheet } from 'react-native';

/**
 * The system's Liquid Glass where tvOS has it (26 and later): its own material, rim and corner,
 * nothing drawn over or clipped from it. A dark blur with a hairline rim before.
 */
export function Glass({ style, children }: { style: object; children: ReactNode }) {
  if (isLiquidGlassAvailable()) return <GlassView glassEffectStyle="regular" style={style}>{children}</GlassView>;
  return <BlurView intensity={80} tint="dark" style={[style, styles.blurFallback]}>{children}</BlurView>;
}

const styles = StyleSheet.create({
  blurFallback: { overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', backgroundColor: 'rgba(36,36,38,0.55)' },
});
