import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { pageBackdrop } from '../backdrop';
import { useBackgroundBlurSetting, useTvAccessibility } from './appearance';
import { colors } from './theme';

/** The single hue of the cover stays put while the collection scrolls. */
export const ArtworkBackdrop = memo(function ArtworkBackdrop({ artwork }: { artwork: Artwork | null | undefined }) {
  const [blur] = useBackgroundBlurSetting();
  const { increaseContrast, reduceMotion, reduceTransparency } = useTvAccessibility();
  if (!blur) return <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.black]} />;
  const { color, uri } = pageBackdrop(artwork ?? {}, 'dark', increaseContrast);
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color }]}>
    {!reduceTransparency && <>
      {uri && <Image source={{ uri }} contentFit="cover" transition={reduceMotion ? 0 : 320} style={StyleSheet.absoluteFill} accessible={false} />}
      {!increaseContrast && <View style={styles.keyLight} />}
      <LinearGradient colors={['transparent', 'rgba(0,0,0,0.08)', 'rgba(0,0,0,0.46)']}
        start={{ x: 0.22, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} />
    </>}
  </View>;
});

const styles = StyleSheet.create({
  black: { backgroundColor: colors.background },
  keyLight: {
    position: 'absolute', left: -120, top: -80, width: 1200, height: 1120,
    experimental_backgroundImage: 'radial-gradient(ellipse closest-side, rgba(255,255,255,0.06), transparent)',
  },
});
