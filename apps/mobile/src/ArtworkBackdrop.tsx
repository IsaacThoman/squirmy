import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { memo, useMemo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { backdropColor } from '@squirmy/client-core';
import { backdropImage, contrastBackdropColor, pageBackdrop } from './backdrop';
import { fallbackTint } from './data/color';
import { useAccessibilityLook, useAppearance } from './theme';

/** The cover's colours fade from one cover's to the next's over this long, as Now Playing moves on. */
const fadeMs = 600;

/**
 * iOS pages take one hue from the cover, held per appearance (`pageBackdrop`); Android's artwork
 * viewer keeps the cover's blurred colours (`backdropImage`).
 */
const oneHue = Platform.OS === 'ios';

/**
 * A cover's backdrop (`backdrop.ts`): its flat colour, the image when the cover has a
 * ThumbHash, and the colour along its top, for the status bar's edge that fades into it.
 */
export function useBackdrop(artwork: Artwork | null | undefined) {
  const appearance = useAppearance();
  // Increase Contrast holds the backdrop further from its text (`contrastHold`).
  const { contrast } = useAccessibilityLook();
  const tint = artwork?.color ?? fallbackTint;
  const thumbhash = artwork?.thumbhash;
  return useMemo(() => {
    if (oneHue) {
      const page = pageBackdrop({ color: tint, thumbhash }, appearance, contrast);
      return { color: page.color, uri: page.uri || null, top: page.top };
    }
    const flat = backdropColor(tint, appearance);
    const color = contrast ? contrastBackdropColor(flat, appearance) : flat;
    const image = thumbhash ? backdropImage(thumbhash, appearance, contrast) : null;
    return { color, uri: image?.uri ?? null, top: image?.top ?? color };
  }, [appearance, contrast, thumbhash, tint]);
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
