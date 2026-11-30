import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { backdropColor } from '@squirmy/client-core';
import { backdropImage } from './backdrop';
import { fallbackTint } from './data/color';
import { useAppearance } from './theme';

/** The cover's colours fade from one cover's to the next's over this long, as Now Playing moves on. */
const fadeMs = 600;

/**
 * A cover's backdrop (`backdrop.ts`): its flat colour, the image when the cover has a
 * ThumbHash, and the colours along its top and bottom, for the edges that fade into it.
 */
export function useBackdrop(artwork: Artwork | null | undefined) {
  const appearance = useAppearance();
  const tint = artwork?.color ?? fallbackTint;
  const thumbhash = artwork?.thumbhash;
  return useMemo(() => {
    const color = backdropColor(tint, appearance);
    const image = thumbhash ? backdropImage(thumbhash, appearance) : null;
    return { color, uri: image?.uri ?? null, top: image?.top ?? color, bottom: image?.bottom ?? color };
  }, [appearance, thumbhash, tint]);
}

/**
 * A cover's colours behind a whole screen: an album page, Now Playing. It fills the view it is
 * put in. The flat colour under it shows at once; the image draws over it a moment later.
 */
export const ArtworkBackdrop = memo(function ArtworkBackdrop({ artwork }: { artwork: Artwork | null | undefined }) {
  const { color, uri } = useBackdrop(artwork);
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color }]}>
    {uri && <Image source={{ uri }} contentFit="cover" transition={fadeMs} style={StyleSheet.absoluteFill} accessible={false} />}
  </View>;
});
