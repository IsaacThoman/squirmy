import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { fallbackTint } from '../data/color';
import { useAppearance } from '../theme';
import { useIncreaseContrast, useReduceTransparency } from './contrast';
import { fieldColor, fieldImage } from './colorField';

/** One cover's field fades into the next's over this long, as Now Playing moves on. */
const fadeMs = 600;

/**
 * Now Playing's and its lyrics' colour field on iOS (`colorField.ts`): one still image,
 * scaled up, so nothing is drawn per frame. Reduce Transparency leaves the flat colour alone;
 * Reduce Motion swaps one cover's field for the next without the cross-fade.
 */
export const NowPlayingBackdrop = memo(function NowPlayingBackdrop({ artwork }: { artwork: Artwork | null | undefined }) {
  const appearance = useAppearance();
  const contrast = useIncreaseContrast();
  const reduceTransparency = useReduceTransparency();
  const reduceMotion = useReducedMotion();
  const tint = artwork?.color ?? fallbackTint;
  const thumbhash = artwork?.thumbhash;
  const color = useMemo(() => fieldColor(tint, appearance, contrast), [appearance, contrast, tint]);
  const uri = useMemo(
    () => (thumbhash && !reduceTransparency ? fieldImage(thumbhash, appearance, contrast) : null),
    [appearance, contrast, reduceTransparency, thumbhash],
  );
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color }]}>
    {uri && <Image source={{ uri }} contentFit="cover" transition={reduceMotion ? 0 : fadeMs} style={StyleSheet.absoluteFill} accessible={false} />}
  </View>;
});
