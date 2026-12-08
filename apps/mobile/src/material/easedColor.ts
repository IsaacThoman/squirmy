import { useLayoutEffect, useState } from 'react';
import { Easing, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { motion } from './tokens';

const [x1, y1, x2, y2] = motion.easing.emphasized;

/**
 * How the bottom chrome changes scheme: over a page transition's length on its curve (the
 * container transform and the shared axis run 400 to 450 ms on the emphasized curve), started in
 * the commit that starts the transition, so the chrome changes with the page rather than after it.
 */
export const recolour = { duration: motion.duration.medium4, easing: Easing.bezier(x1, y1, x2, y2) };

/**
 * A colour that eases into a new one on the UI thread (`recolour`). Only the shared value is
 * drawn, so the commit that brings a new colour never shows it for a frame before the ease starts.
 */
export function useEasedColorValue(color: string): SharedValue<string> {
  const value = useSharedValue(color);
  useLayoutEffect(() => {
    value.set(withTiming(color, recolour));
  }, [color, value]);
  return value;
}

/** `useEasedColorValue` as a background colour. */
export function useEasedBackground(color: string) {
  const value = useEasedColorValue(color);
  return useAnimatedStyle(() => ({ backgroundColor: value.get() }));
}

/**
 * Two layers that cross-fade when `color` changes: for what cannot ease its own colour on the UI
 * thread (a gradient). The new colour always goes to the layer not showing, so the commit that
 * brings it changes nothing on screen; then the top layer fades in or out to show it. Once the
 * top layer has fully come in, the one under it hides: a see-through gradient would otherwise
 * show the old colour through its translucent part.
 */
export function useCrossFade(color: string): { under: string; over: string; underOpacity: ReturnType<typeof useAnimatedStyle>; overOpacity: ReturnType<typeof useAnimatedStyle> } {
  const [layers, setLayers] = useState({ under: color, over: color, showing: 'over' as 'over' | 'under' });
  const opacity = useSharedValue(1);
  if (layers[layers.showing] !== color) {
    setLayers(layers.showing === 'over'
      ? { under: color, over: layers.over, showing: 'under' }
      : { under: layers.under, over: color, showing: 'over' });
  }
  useLayoutEffect(() => {
    opacity.set(withTiming(layers.showing === 'over' ? 1 : 0, recolour));
  }, [layers.showing, opacity]);
  const overOpacity = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  const underOpacity = useAnimatedStyle(() => ({ opacity: opacity.get() >= 0.999 ? 0 : 1 }));
  return { under: layers.under, over: layers.over, underOpacity, overOpacity };
}
