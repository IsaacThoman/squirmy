import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { useState } from 'react';
import { Modal, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import {
  GestureDetector, GestureHandlerRootView, GestureStateManager, useCompetingGestures, useExclusiveGestures, useManualGesture, useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { cancelAnimation, Easing, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { ArtworkBackdrop } from '../ArtworkBackdrop';
import { useArtworkImage } from '../data/artwork';
import { displayFontScale, secondaryFontScale } from '../fontScale';
import { ArtworkSurface, createThemedStyles, radii } from '../theme';
import { AlbumNavButton } from './AlbumButtons';
import {
  artworkTapDistance, contact, dismissesArtwork, doubleTapZoom, fit, moveArtwork, originTransform, remainingTouches, restingArtwork, startsDismissal, viewerLayout,
  type Contact, type Rect,
} from './artworkZoom';
import { mosaicCovers } from './mosaic';
import { CollectionCover, gutter, type Collection } from './shared';

/** Room under the artwork for its title and artist. */
const captionHeight = 64;
const openMotion = { duration: 340, easing: Easing.bezier(0.2, 0.9, 0.25, 1) };
const closeMotion = { duration: 260, easing: Easing.bezier(0.3, 0, 0.2, 1) };
const zoomMotion = { duration: 240, easing: Easing.bezier(0.2, 0.9, 0.25, 1) };

export type ArtworkViewerProps = {
  item: Pick<Collection, 'artwork' | 'artworks' | 'special' | 'round' | 'dim'>;
  title: string;
  subtitle?: string;
  /** Where the cover it opens from is on screen, and the corner radius it is drawn with there. */
  origin: Rect;
  originRadius: number;
  /** The size the page draws the cover at, whose rendition is loaded already: shown until the larger one arrives. */
  originSize: number;
  /** Called once the viewer covers the cover it grew out of, so the page can hide it. */
  onShown: () => void;
  /** Called when the viewer has shrunk back into the cover. */
  onClose: () => void;
};

/** The artwork a viewer shows on its own: the single cover behind a mosaic of fewer than four, or the item's. */
export function viewableArtwork(item: Pick<Collection, 'artwork' | 'artworks'>): { mosaic: boolean; artwork: Artwork | null } {
  const covers = mosaicCovers(item.artworks ?? []);
  return { mosaic: covers.length >= 4, artwork: covers[0] ?? item.artwork ?? null };
}

/**
 * A collection's artwork across the screen, over its colours. It grows out of the page's cover
 * and shrinks back into it. A pinch or a double tap zooms in, and a drag then moves around the
 * zoomed picture freely. At full view, swipe down or tap beside it to close.
 */
export function ArtworkViewer({ item, title, subtitle, origin, originRadius, originSize, onShown, onClose }: ArtworkViewerProps) {
  const styles = useStyles();
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const layout = viewerLayout(screen, insets, captionHeight);
  const { size } = layout;
  const { mosaic, artwork } = viewableArtwork(item);
  // Twice the drawn size, so a zoom stays sharp up to the largest rendition.
  const image = useArtworkImage(mosaic ? null : artwork, size * 2);
  const loaded = useArtworkImage(mosaic ? null : artwork, originSize);
  const start = reduceMotion ? { x: 0, y: 0, scale: 1 } : originTransform(origin, layout);
  const startRadius = reduceMotion ? radii.heroCover : originRadius / start.scale;

  const progress = useSharedValue(0);
  const closing = useSharedValue(false);
  const transform = useSharedValue(fit);
  const previous = useSharedValue<Contact | null>(null);
  const dragging = useSharedValue(false);
  const pull = useSharedValue(0);
  const dismissStart = useSharedValue<{ y: number; time: number } | null>(null);
  const [shown, setShown] = useState(false);

  const close = () => {
    'worklet';
    if (closing.value) return;
    closing.value = true;
    pull.set(withTiming(0, closeMotion));
    transform.set(withTiming(fit, closeMotion));
    progress.set(withTiming(0, closeMotion, finished => {
      if (finished) scheduleOnRN(onClose);
    }));
  };

  const centerX = layout.left + size / 2;
  const centerY = layout.top + size / 2;

  const beginDrag = (tag: number) => {
    'worklet';
    dragging.value = true;
    cancelAnimation(transform);
    GestureStateManager.activate(tag);
  };

  // A pinch and the drag before or after it are one gesture. Adding or lifting a finger
  // changes the reference point without moving the picture or handing it to a tap recognizer.
  const drag = useManualGesture({
    onTouchesDown: event => {
      'worklet';
      previous.value = contact(event.allTouches);
      if (event.allTouches.length < 2 || closing.value) return;
      // Once another finger joins, even the last finger left on screen belongs to the pinch.
      if (dismissStart.value) {
        dismissStart.value = null;
        pull.value = withTiming(0, zoomMotion);
      }
      if (!dragging.value) beginDrag(event.handlerTag);
    },
    onTouchesMove: event => {
      'worklet';
      const from = previous.value;
      const to = contact(event.allTouches);
      if (closing.value || !from || !to) return;
      if (!dragging.value) {
        if (Math.hypot(to.x - from.x, to.y - from.y) < 6) return;
        if (startsDismissal(transform.value.scale, from, to)) {
          dismissStart.value = { y: from.y - pull.value, time: performance.now() };
        }
        beginDrag(event.handlerTag);
      }
      if (dismissStart.value) pull.value = Math.max(0, to.y - dismissStart.value.y);
      else transform.value = moveArtwork(transform.value, from, to, layout);
      previous.value = to;
    },
    onTouchesUp: event => {
      'worklet';
      const remaining = remainingTouches(event.allTouches, event.changedTouches);
      previous.value = contact(remaining);
      if (remaining.length) return;
      const start = dismissStart.value;
      if (start && dismissesArtwork(pull.value, performance.now() - start.time)) close();
      if (dragging.value) GestureStateManager.deactivate(event.handlerTag);
      else GestureStateManager.fail(event.handlerTag);
    },
    onFinalize: () => {
      'worklet';
      previous.value = null;
      if (dismissStart.value && !closing.value) pull.value = withTiming(0, zoomMotion);
      dismissStart.value = null;
      // Keep the detail under the fingers throughout the drag, even if it moves past the center.
      if (dragging.value && !closing.value) {
        const current = transform.value;
        const target = restingArtwork(current, size);
        if (target !== current) transform.value = withTiming(target, zoomMotion);
      }
      dragging.value = false;
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    maxDistance: artworkTapDistance,
    onActivate: event => {
      'worklet';
      if (closing.value) return;
      // A double tap is a pinch at a fixed midpoint, from 1× to the target scale.
      const point = { x: event.x, y: event.y, span: 1 };
      const target = transform.value.scale > 1.01 ? fit
        : moveArtwork(fit, point, { ...point, span: doubleTapZoom }, layout);
      transform.set(withTiming(target, zoomMotion));
    },
  });

  // A tap beside the unzoomed artwork closes it; on it, nothing happens.
  const tap = useTapGesture({
    maxDistance: artworkTapDistance,
    onActivate: event => {
      'worklet';
      if (closing.value || transform.value.scale > 1.01) return;
      const inside = Math.abs(event.x - centerX) <= size / 2 && Math.abs(event.y - centerY) <= size / 2;
      if (!inside) close();
    },
  });

  const gesture = useCompetingGestures(drag, useExclusiveGestures(doubleTap, tap));

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: progress.value * interpolate(pull.value, [0, 320], [1, 0.35], 'clamp'),
  }));
  const artStyle = useAnimatedStyle(() => {
    const p = progress.value;
    const { x, y, scale } = transform.value;
    return {
      opacity: reduceMotion ? p : 1,
      borderRadius: interpolate(p, [0, 1], [startRadius, radii.heroCover]) / scale,
      transform: [
        { translateX: interpolate(p, [0, 1], [start.x, 0]) + x },
        { translateY: interpolate(p, [0, 1], [start.y, 0]) + y + pull.value },
        { scale: interpolate(p, [0, 1], [start.scale, 1]) * scale },
      ],
    };
  });
  // The title and the close button come in at the end of the opening, and step aside while the artwork is zoomed.
  const chromeStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0.55, 1], [0, 1], 'clamp') * interpolate(pull.value, [0, 36], [1, 0], 'clamp'),
  }));
  const asideStyle = useAnimatedStyle(() => {
    if (closing.value) return { opacity: withTiming(0, { duration: 160 }) };
    // At 1× the picture may still be on its way back to the caption.
    const { scale, x, y } = transform.value;
    return { opacity: Math.min(
      interpolate(scale, [1, 1.1], [1, 0], 'clamp'),
      interpolate(Math.hypot(x, y), [0, 36], [1, 0], 'clamp'),
    ) };
  });

  const label = `Artwork for ${title}`;
  return <Modal transparent visible animationType="none" onRequestClose={() => close()} statusBarTranslucent navigationBarTranslucent
    supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
    onShow={() => {
      if (shown) return;
      setShown(true);
      // Grows from the cover once the window is up, so no frame of the motion is lost.
      progress.set(withTiming(1, openMotion));
      onShown();
    }}>
    <ArtworkSurface>
      <GestureHandlerRootView style={styles.root}>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, backdropStyle]}>
          <ArtworkBackdrop artwork={artwork} />
        </Animated.View>
        <GestureDetector gesture={gesture}>
          <View collapsable={false} style={StyleSheet.absoluteFill} accessibilityViewIsModal onAccessibilityEscape={() => close()}>
            <Animated.View accessible accessibilityRole="image" accessibilityLabel={label}
              style={[styles.art, { left: layout.left, top: layout.top, width: size, height: size }, artStyle]}>
              {mosaic
                ? <CollectionCover item={item} size={size} radius={0} />
                : image && <Image source={!shown && loaded ? loaded.source : image.source} placeholder={image.placeholder} placeholderContentFit="cover"
                  contentFit="cover" cachePolicy="memory-disk" recyclingKey={artwork?.id} transition={shown ? 180 : 0} accessible={false}
                  style={StyleSheet.absoluteFill} />}
            </Animated.View>
            <Animated.View pointerEvents="none" style={[styles.caption, { top: layout.top + size + 18 }, chromeStyle]}>
              <Animated.View style={[styles.captionText, asideStyle]}>
                <Text numberOfLines={1} maxFontSizeMultiplier={displayFontScale} style={styles.title}>{title}</Text>
                {subtitle ? <Text numberOfLines={1} maxFontSizeMultiplier={secondaryFontScale} style={styles.subtitle}>{subtitle}</Text> : null}
              </Animated.View>
            </Animated.View>
          </View>
        </GestureDetector>
        {/* Outside the gestures' view, so the button's own touch is not taken for a tap beside the artwork. */}
        <Animated.View pointerEvents="box-none" style={[styles.close, { top: insets.top + 6, right: Math.max(gutter, insets.right + 12) }, chromeStyle]}>
          <Animated.View style={asideStyle}>
            <AlbumNavButton icon="xmark" label="Close" onPress={() => close()} />
          </Animated.View>
        </Animated.View>
      </GestureHandlerRootView>
    </ArtworkSurface>
  </Modal>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  root: { flex: 1 },
  // Until the viewer draws its first image, leave the page's cover visible underneath.
  art: { position: 'absolute', overflow: 'hidden' },
  caption: { position: 'absolute', left: gutter, right: gutter },
  captionText: { alignItems: 'center', gap: 3 },
  title: { color: colors.text, fontSize: 18, fontWeight: '700', letterSpacing: -0.3, textAlign: 'center' },
  subtitle: { color: colors.muted, fontSize: 15, fontWeight: '500', textAlign: 'center' },
  close: { position: 'absolute' },
}));
