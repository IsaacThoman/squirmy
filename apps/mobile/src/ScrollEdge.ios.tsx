import { requireNativeView } from 'expo';
import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, StyleSheet, type ViewProps } from 'react-native';
import Animated, { Extrapolation, interpolate, useAnimatedStyle } from 'react-native-reanimated';
import { EdgeFade, edgeStops } from './edgeFade';
import { scrollEdgeBlur, scrollEdgeFadeKind, scrollEdgeReveal } from './edgeStops';
import type { ScrollEdgeProps } from './ScrollEdge';
import { useAppearance } from './theme';

type ExpoGlobal = { expo?: { getViewConfig?: (moduleName: string) => { validAttributes: Record<string, unknown> } | null } };
type BlurProps = ViewProps & { tint: 'dark' | 'light'; intensity: number; gradientMask: string[] };

const ScrollBlur = (globalThis as ExpoGlobal).expo?.getViewConfig?.('ExpoBlur')?.validAttributes.gradientMask
  ? requireNativeView<BlurProps>('ExpoBlur') : null;

function useReduceTransparency() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceTransparencyEnabled().then(value => { if (live) setReduce(value); });
    const subscription = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setReduce);
    return () => { live = false; subscription.remove(); };
  }, []);
  return reduce;
}

/**
 * Soften artwork behind the status text and taper the material off within the safe area.
 * Below a pinned header, a shorter fade blends the clipped rows into the page colour.
 * Under the status bar it is the blur alone on every page, a cover's backdrop included: no
 * colour over it, so each page's top edge looks the same. `color` reaches only the fades.
 */
export function ScrollEdge({ solid, fade, scrollOffset, contentGap = 0, color, textRow }: ScrollEdgeProps) {
  const appearance = useAppearance();
  const reduce = useReduceTransparency();
  const fadeKind = scrollEdgeFadeKind(solid > 0, reduce);
  const fadeStart = solid * 0.44;
  const blurHeight = scrollEdgeBlur(solid, fade);
  const [from, to] = scrollEdgeReveal(solid, fade, contentGap);
  const mask = useMemo(() => edgeStops(fadeStart, blurHeight - fadeStart), [fadeStart, blurHeight]);
  const reveal = useAnimatedStyle(() => ({
    opacity: scrollOffset && !reduce ? interpolate(scrollOffset.value, [from, to], [0, 1], Extrapolation.CLAMP) : 1,
  }));
  // Under a pinned row of text the page's colour reaches past the blur, which keeps its own height.
  const height = textRow !== undefined ? solid + fade : reduce ? solid + fade : blurHeight;
  return <Animated.View pointerEvents="none" style={[styles.edge, { height }, reveal]}>
    {!reduce && ScrollBlur && <ScrollBlur tint={appearance} intensity={16} gradientMask={mask} style={[styles.blur, { height: blurHeight }]} />}
    {textRow !== undefined ? <EdgeFade solid={Math.min(textRow, solid)} fade={solid + fade - Math.min(textRow, solid)} color={color} />
      : fadeKind === 'plain' ? <EdgeFade solid={solid} fade={fade} color={color} />
      : fadeKind === 'underHeader' && <EdgeFade solid={0} fade={blurHeight} color={color} />}
  </Animated.View>;
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
  blur: { position: 'absolute', top: 0, left: 0, right: 0 },
});
