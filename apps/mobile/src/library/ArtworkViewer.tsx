import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { useState } from 'react';
import { Modal, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import {
  GestureDetector, GestureHandlerRootView, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { cancelAnimation, Easing, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { ArtworkBackdrop } from '../ArtworkBackdrop';
import { useArtworkImage } from '../data/artwork';
import { displayFontScale, secondaryFontScale } from '../fontScale';
import { ArtworkSurface, createThemedStyles, radii } from '../theme';
import { AlbumNavButton } from './AlbumButtons';
import { clamp, dismisses, doubleTapZoom, maxZoom, originTransform, panLimit, rubberBand, settleSpring, viewerLayout, zoomOffset, type Rect } from './artworkZoom';
import { mosaicCovers } from './mosaic';
import { CollectionCover, gutter, type Collection } from './shared';

/** Room under the artwork for its title and artist. */
const captionHeight = 64;
const openMotion = { duration: 340, easing: Easing.bezier(0.2, 0.9, 0.25, 1) };
const closeMotion = { duration: 260, easing: Easing.bezier(0.3, 0, 0.2, 1) };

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
 * zoomed picture; unzoomed, a drag away or a tap beside it closes it, as does the close button.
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
  const zoom = useSharedValue(1);
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const pinching = useSharedValue(false);
  const dragging = useSharedValue(false);
  // Locked on pan activation so a gesture never switches mid-drag: 0 idle, 1 zoomed pan, 2 unzoomed dismiss drag.
  const panMode = useSharedValue(0);
  const pinchStartZoom = useSharedValue(1);
  const pinchStartX = useSharedValue(0);
  const pinchStartY = useSharedValue(0);
  const panStartX = useSharedValue(0);
  const panStartY = useSharedValue(0);
  const focalX = useSharedValue(0);
  const focalY = useSharedValue(0);
  const [shown, setShown] = useState(false);

  const close = () => {
    'worklet';
    if (closing.value) return;
    closing.value = true;
    dragging.value = false;
    pinching.value = false;
    panMode.value = 0;
    zoom.set(withTiming(1, closeMotion));
    offsetX.set(withTiming(0, closeMotion));
    offsetY.set(withTiming(0, closeMotion));
    dragX.set(withTiming(0, closeMotion));
    dragY.set(withTiming(0, closeMotion));
    progress.set(withTiming(0, closeMotion, finished => {
      if (finished) scheduleOnRN(onClose);
    }));
  };

  // The square's center on the screen, which the gestures' points are measured from.
  const centerX = layout.left + size / 2;
  const centerY = layout.top + size / 2;
  const settleInside = () => {
    'worklet';
    if (zoom.value <= 1) {
      if (zoom.value !== 1) zoom.set(withSpring(1, settleSpring));
      if (offsetX.value !== 0) offsetX.set(withSpring(0, settleSpring));
      if (offsetY.value !== 0) offsetY.set(withSpring(0, settleSpring));
      return;
    }
    const target = Math.min(zoom.value, maxZoom);
    if (target !== zoom.value) zoom.set(withSpring(target, settleSpring));
    const targetX = clamp(offsetX.value, panLimit(size, target, screen.width));
    const targetY = clamp(offsetY.value, panLimit(size, target, screen.height));
    if (targetX !== offsetX.value) offsetX.set(withSpring(targetX, settleSpring));
    if (targetY !== offsetY.value) offsetY.set(withSpring(targetY, settleSpring));
  };

  const pinch = usePinchGesture({
    onActivate: event => {
      'worklet';
      if (closing.value) return;
      pinching.value = true;
      dragging.value = false;
      panMode.value = 0;
      cancelAnimation(zoom);
      cancelAnimation(offsetX);
      cancelAnimation(offsetY);
      if (dragX.value !== 0) dragX.set(withSpring(0, settleSpring));
      if (dragY.value !== 0) dragY.set(withSpring(0, settleSpring));
      pinchStartZoom.value = zoom.value;
      pinchStartX.value = offsetX.value;
      pinchStartY.value = offsetY.value;
      focalX.value = event.focalX - centerX;
      focalY.value = event.focalY - centerY;
    },
    onUpdate: event => {
      'worklet';
      if (closing.value || !pinching.value) return;
      // Soft resistance past either end, then it settles back without bouncing on release.
      const next = rubberBand(pinchStartZoom.value * event.scale, 1, maxZoom, 0.25, 1);
      zoom.value = next;
      // The fingers moving together pan as well.
      offsetX.value = zoomOffset(focalX.value, pinchStartX.value, pinchStartZoom.value, next) + event.focalX - centerX - focalX.value;
      offsetY.value = zoomOffset(focalY.value, pinchStartY.value, pinchStartZoom.value, next) + event.focalY - centerY - focalY.value;
    },
    onDeactivate: () => {
      'worklet';
      if (!pinching.value) return;
      pinching.value = false;
      if (!closing.value) settleInside();
    },
  });

  const pan = usePanGesture({
    maxPointers: 1,
    onActivate: () => {
      'worklet';
      if (closing.value || pinching.value) return;
      if (zoom.value > 1.01) {
        cancelAnimation(offsetX);
        cancelAnimation(offsetY);
        panMode.value = 1;
        panStartX.value = offsetX.value;
        panStartY.value = offsetY.value;
      } else {
        cancelAnimation(dragX);
        cancelAnimation(dragY);
        panMode.value = 2;
        dragging.value = true;
        panStartX.value = dragX.value;
        panStartY.value = dragY.value;
      }
    },
    onUpdate: event => {
      'worklet';
      if (closing.value || pinching.value) return;
      if (panMode.value === 1) {
        const limitX = panLimit(size, zoom.value, screen.width);
        const limitY = panLimit(size, zoom.value, screen.height);
        offsetX.value = rubberBand(panStartX.value + event.translationX, -limitX, limitX, 72);
        offsetY.value = rubberBand(panStartY.value + event.translationY, -limitY, limitY, 72);
      } else if (panMode.value === 2) {
        dragX.value = panStartX.value + event.translationX;
        dragY.value = panStartY.value + event.translationY;
      }
    },
    onDeactivate: event => {
      'worklet';
      const mode = panMode.value;
      panMode.value = 0;
      dragging.value = false;
      if (closing.value || mode === 0) return;
      if (mode === 1) {
        if (!pinching.value) settleInside();
      } else if (!event.canceled && !pinching.value && dismisses(dragY.value, event.velocityY)) {
        close();
      } else {
        if (dragX.value !== 0) dragX.set(withSpring(0, settleSpring));
        if (dragY.value !== 0) dragY.set(withSpring(0, settleSpring));
      }
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: event => {
      'worklet';
      if (closing.value || pinching.value) return;
      dragging.value = false;
      if (dragX.value !== 0) dragX.set(withSpring(0, settleSpring));
      if (dragY.value !== 0) dragY.set(withSpring(0, settleSpring));
      if (zoom.value > 1.01) {
        zoom.set(withSpring(1, settleSpring));
        offsetX.set(withSpring(0, settleSpring));
        offsetY.set(withSpring(0, settleSpring));
        return;
      }
      // Zoom in on the point tapped, as far as the edges allow.
      zoom.set(withSpring(doubleTapZoom, settleSpring));
      offsetX.set(withSpring(clamp(-(event.x - centerX) * (doubleTapZoom - 1), panLimit(size, doubleTapZoom, screen.width)), settleSpring));
      offsetY.set(withSpring(clamp(-(event.y - centerY) * (doubleTapZoom - 1), panLimit(size, doubleTapZoom, screen.height)), settleSpring));
    },
  });

  // A tap beside the unzoomed artwork closes it; on it, nothing happens.
  const tap = useTapGesture({
    onActivate: event => {
      'worklet';
      if (closing.value || pinching.value || zoom.value > 1.01) return;
      const inside = Math.abs(event.x - centerX) <= size / 2 && Math.abs(event.y - centerY) <= size / 2;
      if (!inside) close();
    },
  });

  const gesture = useSimultaneousGestures(pinch, pan, useExclusiveGestures(doubleTap, tap));

  const backdropStyle = useAnimatedStyle(() => {
    const drag = Math.min(1, Math.hypot(dragX.value, dragY.value) / 400);
    return { opacity: progress.value * (1 - drag * 0.6) };
  });
  const artStyle = useAnimatedStyle(() => {
    const p = progress.value;
    const drag = Math.min(1, Math.hypot(dragX.value, dragY.value) / 600);
    const scale = interpolate(p, [0, 1], [start.scale, 1]) * zoom.value * (1 - drag * 0.25);
    return {
      opacity: reduceMotion ? p : 1,
      borderRadius: interpolate(p, [0, 1], [startRadius, radii.heroCover]) / Math.max(1, zoom.value),
      transform: [
        { translateX: interpolate(p, [0, 1], [start.x, 0]) + offsetX.value + dragX.value },
        { translateY: interpolate(p, [0, 1], [start.y, 0]) + offsetY.value + dragY.value },
        { scale },
      ],
    };
  });
  // The title and the close button come in at the end of the opening, and step aside while the artwork is zoomed or dragged.
  const chromeStyle = useAnimatedStyle(() => ({ opacity: interpolate(progress.value, [0.55, 1], [0, 1], 'clamp') }));
  const asideStyle = useAnimatedStyle(() => {
    const aside = zoom.value > 1.01 || dragging.value || closing.value;
    return { opacity: withTiming(aside ? 0 : 1, { duration: 160 }) };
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
                : image && <Image source={image.source} placeholder={loaded?.source ?? image.placeholder} placeholderContentFit="cover"
                  contentFit="cover" cachePolicy="memory-disk" recyclingKey={artwork?.id} transition={180} accessible={false}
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
  art: { position: 'absolute', overflow: 'hidden', backgroundColor: colors.surface },
  caption: { position: 'absolute', left: gutter, right: gutter },
  captionText: { alignItems: 'center', gap: 3 },
  title: { color: colors.text, fontSize: 18, fontWeight: '700', letterSpacing: -0.3, textAlign: 'center' },
  subtitle: { color: colors.muted, fontSize: 15, fontWeight: '500', textAlign: 'center' },
  close: { position: 'absolute' },
}));
