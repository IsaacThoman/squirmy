import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { ColorField } from '../../modules/now-playing';
import { fallbackTint } from '../data/color';
import { useAccessibilityLook, useAppearance } from '../theme';
import { fieldColor, fieldImage, fieldSpots } from './colorField';
import { usePlayerShown } from './visibility';

/** One cover's field fades into the next's over this long, as Now Playing moves on. */
const fadeMs = 600;

/**
 * Now Playing's and its lyrics' and queue's colour field on iOS (`colorField.ts`): soft spots of
 * the cover's colours drifting slowly over a base colour, as Apple Music's backdrop moves, drawn
 * and moved by Core Animation (`ColorField`) so nothing runs per frame on the app's threads. They
 * drift only while Now Playing is open; Reduce Motion keeps them still, and Reduce Transparency
 * leaves the flat colour alone. Without the native view (an older build), the still image of the
 * cover's hash.
 */
export const NowPlayingBackdrop = memo(function NowPlayingBackdrop({ artwork }: { artwork: Artwork | null | undefined }) {
  const appearance = useAppearance();
  const { contrast, reduceTransparency } = useAccessibilityLook();
  const reduceMotion = useReducedMotion();
  const shown = usePlayerShown();
  const tint = artwork?.color ?? fallbackTint;
  const thumbhash = artwork?.thumbhash;
  const color = useMemo(() => fieldColor(tint, appearance, contrast), [appearance, contrast, tint]);
  const spots = useMemo(
    () => (ColorField && thumbhash && !reduceTransparency ? fieldSpots(thumbhash, appearance, contrast) : null),
    [appearance, contrast, reduceTransparency, thumbhash],
  );
  const uri = useMemo(
    () => (!ColorField && thumbhash && !reduceTransparency ? fieldImage(thumbhash, appearance, contrast) : null),
    [appearance, contrast, reduceTransparency, thumbhash],
  );
  if (ColorField && !reduceTransparency) {
    // Without a hash, the cover's one colour as every spot: the field still breathes in its own colour.
    const field = spots ?? { base: color, spots: [color, color, color, color] };
    return <ColorField pointerEvents="none" style={StyleSheet.absoluteFill} base={field.base} spots={field.spots}
      moving={shown && !reduceMotion} fadeMs={reduceMotion ? 0 : fadeMs} accessible={false} />;
  }
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color }]}>
    {uri && <Image source={{ uri }} contentFit="cover" transition={reduceMotion ? 0 : fadeMs} style={StyleSheet.absoluteFill} accessible={false} />}
  </View>;
});
