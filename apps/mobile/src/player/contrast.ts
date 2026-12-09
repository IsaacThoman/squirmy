import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useAppearance } from '../theme';
import { likedColor } from './liked';

/** Increase Contrast (iOS's Darker System Colors), kept current as it is turned on and off. */
export function useIncreaseContrast(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isDarkerSystemColorsEnabled().then(value => { if (live) setEnabled(value); });
    const subscription = AccessibilityInfo.addEventListener('darkerSystemColorsChanged', setEnabled);
    return () => { live = false; subscription.remove(); };
  }, []);
  return enabled;
}

/** The liked heart's colour here, in this appearance and contrast. */
export function useLikedColor(): string {
  return likedColor(useAppearance(), useIncreaseContrast());
}

/** Reduce Transparency, kept current as it is turned on and off. */
export function useReduceTransparency(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceTransparencyEnabled().then(value => { if (live) setReduce(value); });
    const subscription = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setReduce);
    return () => { live = false; subscription.remove(); };
  }, []);
  return reduce;
}
