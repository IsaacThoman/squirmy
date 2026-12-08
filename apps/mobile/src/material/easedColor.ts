import { createContext, use, useLayoutEffect, useState } from 'react';
import { Easing, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { motion } from './tokens';

const [x1, y1, x2, y2] = motion.easing.emphasized;
const emphasized = Easing.bezierFn(x1, y1, x2, y2);

/** A colour change's timing: how long, and how far along it is at each moment of that time. */
export type Recolour = { duration: number; easing: (t: number) => number };

/** A colour easing into a new scheme on its own: over a page transition's length, on the emphasized curve. */
export const recolour: Recolour = { duration: motion.duration.medium4, easing: emphasized };

/**
 * What brought the bottom chrome a new scheme, so its colours follow that transition's visual
 * progress rather than leading it (`chromeRecolour`): a page opening (its container transform
 * from a tile or its shared axis), a page going back (the one beneath it coming in), or a tab
 * switch (the fade through).
 */
export type ChromeChange = 'enter' | 'return' | 'tab';

/**
 * The chrome's colour change by what brought it. Each starts in the commit that starts the
 * transition, a frame or two before its first frame is drawn, and keeps pace with what the eye
 * sees of the page in front:
 * - `enter`: the page grows over the one beneath from a tile (or slides in) on the emphasized
 *   curve over 450 ms (`ScreenStackZoom.OPEN_MS`). What shows of it grows as its area, the square
 *   of the way it has grown, so the chrome's colour goes as that square: nothing on the frames
 *   before the page shows, a quarter when it is half grown, all of it as it fills the screen.
 * - `return`: the page shrinks back into its tile over 400 ms (`CLOSE_MS`) on the emphasized
 *   curve, its area falling fastest at first: the colour goes on the curve itself.
 * - `tab`: the fade through (300 ms on the emphasized curve), the two pages swapping about a
 *   fifth of the way in: the colour on the same curve and clock.
 */
export const chromeRecolour: Record<ChromeChange, Recolour> = {
  enter: {
    duration: 450,
    easing: (t: number) => {
      'worklet';
      const grown = emphasized(t);
      return grown * grown;
    },
  },
  return: { duration: motion.duration.medium4, easing: emphasized },
  tab: { duration: motion.duration.medium2, easing: emphasized },
};

/**
 * How the colours under it change scheme: the bottom chrome provides its current change's
 * (`chromeRecolour`), and everything else eases on `recolour`.
 */
export const RecolourContext = createContext<Recolour>(recolour);

/** How far into a colour change (ms) it is half done, for what can only switch rather than ease. */
export function halfway({ duration, easing }: Recolour): number {
  for (let step = 1; step <= 64; step++) {
    if (easing(step / 64) >= 0.5) return Math.round(duration * step / 64);
  }
  return duration;
}

/**
 * A colour that eases into a new one on the UI thread (`RecolourContext`). Only the shared value
 * is drawn, so the commit that brings a new colour never shows it for a frame before the ease starts.
 */
export function useEasedColorValue(color: string): SharedValue<string> {
  const timing = use(RecolourContext);
  const value = useSharedValue(color);
  useLayoutEffect(() => {
    value.set(withTiming(color, timing));
  // A change's timing is the one in effect when its colour arrives: a new timing alone starts nothing.
  }, [color, value]);
  return value;
}

/**
 * `color` switched rather than eased, for what cannot ease its own colour on the UI thread (a
 * native view's tint): the colour before it until the change in effect (`RecolourContext`) is
 * half done, so it switches with the colours easing around it rather than on their first frame.
 */
export function useHalfwayColor(color: string): string {
  const timing = use(RecolourContext);
  const [shown, setShown] = useState(color);
  useLayoutEffect(() => {
    if (shown === color) return;
    const timer = setTimeout(() => setShown(color), halfway(timing));
    return () => clearTimeout(timer);
  }, [color, shown]);
  return shown;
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
  const timing = use(RecolourContext);
  const [layers, setLayers] = useState({ under: color, over: color, showing: 'over' as 'over' | 'under' });
  const opacity = useSharedValue(1);
  if (layers[layers.showing] !== color) {
    setLayers(layers.showing === 'over'
      ? { under: color, over: layers.over, showing: 'under' }
      : { under: layers.under, over: color, showing: 'over' });
  }
  useLayoutEffect(() => {
    opacity.set(withTiming(layers.showing === 'over' ? 1 : 0, timing));
  }, [layers.showing, opacity]);
  const overOpacity = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  const underOpacity = useAnimatedStyle(() => ({ opacity: opacity.get() >= 0.999 ? 0 : 1 }));
  return { under: layers.under, over: layers.over, underOpacity, overOpacity };
}
