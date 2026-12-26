import { Image } from 'expo-image';
import type { ComponentProps, ReactNode } from 'react';
import { Platform, StyleSheet } from 'react-native';
import Animated from 'react-native-reanimated';
import type { Artwork } from '@squirmy/contracts';
import { useArtworkImage } from '../data/artwork';
import { useTrack } from '../data/library';
import { useSessionSelection } from '../playback';
import { artworkAfterNext } from './artwork';
import { tabletArtworkLimit } from './layout';
import { StripPage, useSkipEntries, useSwipePage, type SkipSwipe } from './SwipeStrip';

const deviceImageSize = Platform.OS === 'ios' && Platform.isPad ? tabletArtworkLimit : 440;
// The mini-player already showed this cover. Fade subsequent changes, never a cached first frame.
const transition = Platform.OS === 'ios' ? { duration: 160, skipOnCacheHit: 'all' as const } : { duration: 280, effect: 'cross-dissolve' as const };

/**
 * The neighbouring pages double as the decoded artwork cache. Move the strip, leaving each
 * image laid out at full size. A page keeps its native image when it becomes current.
 */
export function SwipeArtwork({ swipe, currentId, artwork, width, size, docked = false, coverStyle, clipStyle, imageSize = deviceImageSize, fallback }: {
  swipe: SkipSwipe;
  currentId: string | null;
  artwork: Artwork | null | undefined;
  width: number;
  size: number;
  /** Lyrics and the queue open in a pane beside the artwork. */
  docked?: boolean;
  coverStyle: ComponentProps<typeof Animated.View>['style'];
  clipStyle?: ComponentProps<typeof Animated.View>['style'];
  /** The size the covers are fetched at, in points: larger than a phone's in a wide Android window. */
  imageSize?: number;
  fallback: ReactNode;
}) {
  const { previous, next } = useSkipEntries();
  const before = useTrack(previous?.trackId, previous?.albumId);
  const after = useTrack(next?.trackId, next?.albumId);
  const { page, slide } = useSwipePage(swipe, currentId, width, previous !== null, next !== null);

  const cover = (index: number, art: Artwork | null | undefined) => {
    const image = <Animated.View key={index} style={[coverStyle, { left: index * width, width: size, height: size }]}>
      <CoverImage artwork={art} size={imageSize} fallback={fallback} />
    </Animated.View>;
    // The artwork's column can be wider than a page while the side pane slides in or out.
    return docked || (Platform.OS === 'ios' && Platform.isPad)
      ? <StripPage key={index} index={index} swipe={index === page ? undefined : swipe} style={StyleSheet.absoluteFill}>{image}</StripPage>
      : image;
  };

  return <Animated.View style={[styles.clip, clipStyle]} pointerEvents="none"
    accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Animated.View style={[StyleSheet.absoluteFill, slide]}>
      {previous && cover(page - 1, before?.album?.artwork)}
      {cover(page, artwork)}
      {next && cover(page + 1, after?.album?.artwork)}
    </Animated.View>
  </Animated.View>;
}

function CoverImage({ artwork, size, fallback }: { artwork: Artwork | null | undefined; size: number; fallback: ReactNode }) {
  const image = useArtworkImage(artwork, size);
  return image
    ? <Image source={image.source} placeholder={image.placeholder} placeholderContentFit="cover"
      contentFit="cover" cachePolicy="memory-disk" allowDownscaling={false} transition={transition} style={StyleSheet.absoluteFill} />
    : fallback;
}

/** Keep one more ready for successive skips without mounting the rest of the queue. */
export function PrefetchAhead({ size, imageSize = deviceImageSize }: { size: number; imageSize?: number }) {
  const entry = useSessionSelection(({ queue }) => artworkAfterNext(queue), Object.is);
  const track = useTrack(entry?.trackId, entry?.albumId);
  const image = useArtworkImage(track?.album?.artwork, imageSize);
  return image ? <Image pointerEvents="none" accessible={false} source={image.source} cachePolicy="memory-disk" allowDownscaling={false}
    style={[styles.hidden, { width: size, height: size }]} /> : null;
}

const styles = StyleSheet.create({
  clip: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  hidden: { position: 'absolute', top: 0, left: 0, opacity: 0 },
});
