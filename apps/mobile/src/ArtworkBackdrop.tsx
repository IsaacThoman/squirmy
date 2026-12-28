import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { memo, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { backdropColor } from '@squirmy/client-core';
import { backdropImage, contrastBackdropColor, pageBackdrop } from './backdrop';
import { backdropStyleAvailable, useBackdropStyle } from './backdropStyle';
import { fallbackTint } from './data/color';
import { useArtworkPreview } from './data/artworkPreview';
import { useAccessibilityLook, useAppearance } from './theme';

/** The cover's colours fade from one cover's to the next's over this long, as Now Playing moves on. */
const fadeMs = 600;

/**
 * iOS pages show the cover's blurred colours (`backdropImage`), or with Background Blur off take
 * one hue from it, held per appearance (`pageBackdrop`); Vibrant draws the blurred colours
 * brighter (`backdropStyle.ts`). Android's artwork viewer keeps the blurred colours.
 */
const followsStyle = backdropStyleAvailable();

/**
 * A cover's backdrop (`backdrop.ts`): its flat colour, the image when the cover has a
 * ThumbHash, and the colour along its top, for the status bar's edge that fades into it.
 * `dark`: drawn as in Dark whatever the system's appearance (Now Playing's stage, as
 * `ArtworkSurface dark` draws what is over it). Reduce Transparency leaves the flat colour alone.
 */
export function useBackdrop(artwork: Artwork | null | undefined, dark = false) {
  const systemAppearance = useAppearance();
  const appearance = dark ? 'dark' : systemAppearance;
  // Increase Contrast holds the backdrop further from its text (`contrastHold`).
  const { contrast, reduceTransparency } = useAccessibilityLook();
  const style = useBackdropStyle();
  const oneHue = followsStyle && !style.blur;
  const vibrant = followsStyle && style.blur && style.vibrant;
  const preview = useArtworkPreview(artwork);
  const tint = preview?.color ?? fallbackTint;
  const thumbhash = preview?.thumbhash;
  return useMemo(() => {
    if (oneHue) {
      const page = pageBackdrop({ color: tint, thumbhash }, appearance, contrast);
      if (reduceTransparency) return { color: page.color, uri: null, top: page.color };
      return { color: page.color, uri: page.uri || null, top: page.top };
    }
    const flat = backdropColor(tint, appearance, { vibrant });
    const color = contrast ? contrastBackdropColor(flat, appearance) : flat;
    const image = thumbhash && !reduceTransparency ? backdropImage(thumbhash, appearance, contrast, vibrant) : null;
    return { color, uri: image?.uri ?? null, top: image?.top ?? color };
  }, [appearance, contrast, oneHue, reduceTransparency, thumbhash, tint, vibrant]);
}

/**
 * A cover's colours behind a whole screen: an album, artist, playlist or mix page, Now Playing
 * (`dark`, its stage in either appearance). It fills the view it is put in. The flat colour under
 * it shows at once; the image fades in over it a moment later, at once under Reduce Motion.
 */
export const ArtworkBackdrop = memo(function ArtworkBackdrop({ artwork, dark = false }: { artwork: Artwork | null | undefined; dark?: boolean }) {
  const { color, uri } = useBackdrop(artwork, dark);
  const { reduceTransparency } = useAccessibilityLook();
  const reduceMotion = useReducedMotion();
  // Hold the previous cover's image while a track's preview is still being generated,
  // avoiding a hard snap to the flat fallback colour between tracks.
  const heldUri = useRef<string | null>(null);
  if (uri) heldUri.current = uri;
  else if (!artwork || reduceTransparency) heldUri.current = null;
  const shownUri = uri ?? (artwork && !reduceTransparency ? heldUri.current : null);
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color }]}>
    {shownUri && <Image source={{ uri: shownUri }} contentFit="cover" transition={reduceMotion ? 0 : fadeMs} style={StyleSheet.absoluteFill}
      accessible={false} />}
  </View>;
});
