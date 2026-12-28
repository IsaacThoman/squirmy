import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { backdropColor } from '@squirmy/client-core';
import { backdropImage } from '../backdrop';
import { useArtworkPreview } from '../data/artworkPreview';
import { fallbackTint } from '../data/color';

/**
 * A cover's colours behind a whole collection page, as the phone's album pages have them
 * (`src/ArtworkBackdrop.tsx`): the cover's ThumbHash, twice as saturated and kept dark enough
 * for white text (`backdrop.ts`), scaled to fill the screen. It stays put while the page
 * scrolls over it. The TV is always dark, so it always takes the dark band. The flat colour
 * shows at once; the image draws over it a moment later.
 */
export const ArtworkBackdrop = memo(function ArtworkBackdrop({ artwork }: { artwork: Artwork | null | undefined }) {
  const preview = useArtworkPreview(artwork);
  const tint = preview?.color ?? fallbackTint;
  const thumbhash = preview?.thumbhash;
  const color = useMemo(() => backdropColor(tint, 'dark'), [tint]);
  const uri = useMemo(() => (thumbhash ? backdropImage(thumbhash, 'dark')?.uri ?? null : null), [thumbhash]);
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color }]}>
    {uri && <Image source={{ uri }} contentFit="cover" transition={300} style={StyleSheet.absoluteFill} accessible={false} />}
  </View>;
});
