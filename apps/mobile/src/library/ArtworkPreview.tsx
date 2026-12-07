import type { Artwork } from '@squirmy/contracts';
import { BlurView } from 'expo-blur';
import { Image } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, PixelRatio, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import {
  GestureDetector, GestureHandlerRootView, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture,
} from 'react-native-gesture-handler';
import Animated, {
  Easing, Extrapolation, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming,
} from 'react-native-reanimated';
import { initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useArtworkImage } from '../data/artwork';
import { displayFontScale, secondaryFontScale } from '../fontScale';
import { radii } from '../theme';
import { Icon } from '../ui';
import { clampPan, clampZoom, DOUBLE_TAP_ZOOM, previewFrame, rubberBandZoom, shouldDismissPreview } from './previewArtwork';
import { gutter, tapFeedback } from './shared';

/** On-screen position and corner radius of the tapped cover so the preview grows out of it. */
export type ArtworkOrigin = { x: number; y: number; width: number; height: number; radius: number };

export type ArtworkPreviewProps = {
  visible: boolean;
  artworks: readonly Artwork[];
  /** Width of the cover on the source page; its already-cached copy draws immediately beneath the full rendition. */
  sourceSize: number;
  origin: ArtworkOrigin | null;
  title: string;
  subtitle?: string;
  onClose: () => void;
};

const previewRadius = radii.heroCover;
const closeSize = 44;
const openSpring = { damping: 28, stiffness: 320, mass: 0.85 } as const;
const settleSpring = { damping: 26, stiffness: 280, mass: 0.9 } as const;
const closeTiming = { duration: 220, easing: Easing.out(Easing.cubic) } as const;
const reducedTiming = { duration: 180, easing: Easing.out(Easing.cubic) } as const;
const clamp = Extrapolation.CLAMP;

/**
 * Full-screen preview of an album, playlist, mix or artist's artwork. Grows smoothly out of the
 * cover when `origin` is given, loads the sharpest rendition (1200 px, or four 600 px tiles for a
 * mosaic), and supports pinch-to-zoom, double-tap zoom, swipe-to-dismiss, and backdrop tap.
 */
export function ArtworkPreview({ visible, artworks, sourceSize, origin, title, subtitle, onClose }: ArtworkPreviewProps) {
  const [mounted, setMounted] = useState(false);
  const wasVisible = useRef(false);
  const reduceMotion = useReducedMotion();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const top = insets.top || initialWindowMetrics?.insets.top || 0;
  const bottom = insets.bottom || initialWindowMetrics?.insets.bottom || 0;
  const left = insets.left || initialWindowMetrics?.insets.left || 0;
  const right = insets.right || initialWindowMetrics?.insets.right || 0;
  const frame = previewFrame(window, { top, bottom, left, right });
  const hasOrigin = Boolean(origin && origin.width > 0 && origin.height > 0 && !reduceMotion);

  // Origin transform relative to the centered target frame.
  const fromX = hasOrigin && origin ? origin.x + origin.width / 2 - (frame.x + frame.size / 2) : 0;
  const fromY = hasOrigin && origin ? origin.y + origin.height / 2 - (frame.y + frame.size / 2) : 0;
  const fromScale = hasOrigin && origin ? origin.width / frame.size : 0.92;
  const fromRadius = hasOrigin && origin && fromScale > 0 ? origin.radius / fromScale : previewRadius;

  const progress = useSharedValue(0);
  const zoom = useSharedValue(1);
  const panX = useSharedValue(0);
  const panY = useSharedValue(0);
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const closing = useSharedValue(false);

  const pinchStart = useSharedValue(1);
  const panStartX = useSharedValue(0);
  const panStartY = useSharedValue(0);
  const draggingToDismiss = useSharedValue(false);

  const finishClose = useCallback(() => {
    wasVisible.current = false;
    setMounted(false);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (visible && !wasVisible.current && artworks.length > 0) {
      wasVisible.current = true;
      setMounted(true);
      closing.value = false;
      zoom.value = 1;
      panX.value = 0;
      panY.value = 0;
      dragX.value = 0;
      dragY.value = 0;
      progress.value = 0;
      progress.value = reduceMotion ? withTiming(1, reducedTiming) : withSpring(1, openSpring);
    } else if (!visible) {
      wasVisible.current = false;
      setMounted(false);
    }
  }, [artworks.length, closing, dragX, dragY, panX, panY, progress, reduceMotion, visible, zoom]);

  const dismiss = useCallback(() => {
    'worklet';
    if (closing.value) return;
    closing.value = true;
    zoom.value = withTiming(1, closeTiming);
    panX.value = withTiming(0, closeTiming);
    panY.value = withTiming(0, closeTiming);
    if (hasOrigin) {
      dragX.value = withTiming(0, closeTiming);
      dragY.value = withTiming(0, closeTiming);
    }
    progress.value = withTiming(0, reduceMotion ? reducedTiming : closeTiming, finished => {
      if (finished) scheduleOnRN(finishClose);
    });
  }, [closing, dragX, dragY, finishClose, hasOrigin, panX, panY, progress, reduceMotion, zoom]);

  const onCloseButton = useCallback(() => {
    tapFeedback();
    dismiss();
  }, [dismiss]);

  const pinch = usePinchGesture({
    onActivate: () => {
      'worklet';
      pinchStart.value = zoom.value;
    },
    onUpdate: event => {
      'worklet';
      if (closing.value) return;
      zoom.value = rubberBandZoom(pinchStart.value * event.scale);
    },
    onDeactivate: () => {
      'worklet';
      const target = clampZoom(zoom.value);
      zoom.value = withSpring(target, settleSpring);
      panX.value = withSpring(clampPan(panX.value, frame.size, target), settleSpring);
      panY.value = withSpring(clampPan(panY.value, frame.size, target), settleSpring);
    },
  });

  const pan = usePanGesture({
    maxPointers: 1,
    onActivate: () => {
      'worklet';
      panStartX.value = panX.value;
      panStartY.value = panY.value;
      draggingToDismiss.value = zoom.value <= 1.02;
    },
    onUpdate: event => {
      'worklet';
      if (closing.value) return;
      if (draggingToDismiss.value) {
        dragX.value = event.translationX * 0.35;
        dragY.value = event.translationY;
      } else {
        panX.value = clampPan(panStartX.value + event.translationX, frame.size, zoom.value);
        panY.value = clampPan(panStartY.value + event.translationY, frame.size, zoom.value);
      }
    },
    onDeactivate: event => {
      'worklet';
      if (!draggingToDismiss.value) return;
      if (!event.canceled && shouldDismissPreview(event.translationY, event.velocityY)) {
        if (!hasOrigin) {
          const direction = event.translationY < 0 ? -1 : 1;
          dragY.value = withTiming(event.translationY + direction * 120, closeTiming);
        }
        dismiss();
      } else {
        dragX.value = withSpring(0, settleSpring);
        dragY.value = withSpring(0, settleSpring);
      }
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onDeactivate: event => {
      'worklet';
      if (event.canceled || closing.value) return;
      if (zoom.value > 1.05) {
        zoom.value = withSpring(1, settleSpring);
        panX.value = withSpring(0, settleSpring);
        panY.value = withSpring(0, settleSpring);
      } else {
        const dx = event.x - frame.size / 2;
        const dy = event.y - frame.size / 2;
        const target = DOUBLE_TAP_ZOOM;
        zoom.value = withSpring(target, settleSpring);
        panX.value = withSpring(clampPan(-dx * (target - 1), frame.size, target), settleSpring);
        panY.value = withSpring(clampPan(-dy * (target - 1), frame.size, target), settleSpring);
      }
    },
  });

  const artworkGesture = useSimultaneousGestures(pinch, pan, doubleTap);

  const backdropStyle = useAnimatedStyle(() => {
    const dragFade = interpolate(Math.abs(dragY.value), [0, 260], [1, 0.15], clamp);
    return { opacity: progress.value * dragFade };
  });

  const chromeStyle = useAnimatedStyle(() => {
    const dragHide = interpolate(Math.abs(dragY.value), [0, 70], [1, 0], clamp);
    const zoomHide = interpolate(zoom.value, [1.02, 1.2], [1, 0], clamp);
    return { opacity: progress.value * dragHide * zoomHide };
  });

  const artworkContainerStyle = useAnimatedStyle(() => {
    const dragScale = interpolate(Math.abs(dragY.value), [0, 280], [1, 0.86], clamp);
    if (reduceMotion) {
      return {
        opacity: progress.value,
        borderRadius: previewRadius,
        transform: [
          { translateX: dragX.value + panX.value },
          { translateY: dragY.value + panY.value },
          { scale: zoom.value * dragScale },
        ],
      };
    }
    const tx = hasOrigin ? interpolate(progress.value, [0, 1], [fromX, 0]) : 0;
    const ty = hasOrigin ? interpolate(progress.value, [0, 1], [fromY, 0]) : 0;
    const openScale = interpolate(progress.value, [0, 1], [fromScale, 1]);
    const radius = hasOrigin ? interpolate(progress.value, [0, 1], [fromRadius, previewRadius]) : previewRadius;
    const opacity = hasOrigin ? interpolate(progress.value, [0, 0.06], [0.2, 1], clamp) : interpolate(progress.value, [0, 0.35], [0, 1], clamp);
    return {
      opacity,
      borderRadius: radius,
      transform: [
        { translateX: tx + dragX.value + panX.value },
        { translateY: ty + dragY.value + panY.value },
        { scale: openScale * zoom.value * dragScale },
      ],
    };
  });

  // Separate inner clip style so iOS draws the outer drop shadow without clipping it.
  const artworkClipStyle = useAnimatedStyle(() => {
    const radius = !reduceMotion && hasOrigin ? interpolate(progress.value, [0, 1], [fromRadius, previewRadius]) : previewRadius;
    return { borderRadius: radius };
  });

  if (!mounted || artworks.length === 0) return null;

  const isMosaic = artworks.length >= 4;
  // Request the largest rendition the server serves (1200 px for a single cover, 600 px per tile in a 2x2 mosaic).
  const pixelRatio = PixelRatio.get();
  const fullPointSize = isMosaic ? Math.floor(600 / pixelRatio) : Math.ceil(1200 / pixelRatio);

  return <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={dismiss}>
    <StatusBar style="light" />
    <GestureHandlerRootView style={styles.root}>
      <View style={styles.root} accessibilityViewIsModal>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, backdropStyle]}>
          {Platform.OS === 'ios' && <BlurView tint="dark" intensity={72} style={StyleSheet.absoluteFill} />}
          <View style={[StyleSheet.absoluteFill, Platform.OS === 'ios' ? styles.iosScrim : styles.solidScrim]} />
        </Animated.View>

        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss artwork preview" style={StyleSheet.absoluteFill} onPress={dismiss} />

        <GestureDetector gesture={artworkGesture}>
          <Animated.View accessible accessibilityRole="image" accessibilityLabel={`${title} artwork`}
            style={[styles.artShadow, { left: frame.x, top: frame.y, width: frame.size, height: frame.size }, artworkContainerStyle]}>
            <Animated.View style={[StyleSheet.absoluteFill, styles.artClip, artworkClipStyle]}>
              {isMosaic ? (
                <View style={[styles.mosaic, { width: frame.size, height: frame.size }]}>
                  {artworks.slice(0, 4).map(artwork => (
                    <PreviewTile key={artwork.id} artwork={artwork} size={frame.size / 2} sourceSize={sourceSize / 2} fullSize={fullPointSize} />
                  ))}
                </View>
              ) : (
                <PreviewTile artwork={artworks[0]!} size={frame.size} sourceSize={sourceSize} fullSize={fullPointSize} />
              )}
            </Animated.View>
          </Animated.View>
        </GestureDetector>

        <Animated.View pointerEvents="none" style={[styles.caption, { top: frame.y + frame.size + 20, paddingHorizontal: Math.max(left, right) + gutter }, chromeStyle]}>
          <Text maxFontSizeMultiplier={displayFontScale} numberOfLines={2} style={styles.title}>{title}</Text>
          {subtitle ? <Text maxFontSizeMultiplier={secondaryFontScale} numberOfLines={1} style={styles.subtitle}>{subtitle}</Text> : null}
        </Animated.View>

        <Animated.View pointerEvents="box-none" style={[styles.closeWrap, { top: top + 8, right: Math.max(right, gutter) }, chromeStyle]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close artwork preview" onPress={onCloseButton}
            style={({ pressed }) => [styles.closeButton, pressed && styles.closePressed]}>
            <Icon name="xmark" size={18} color="#FFFFFF" />
          </Pressable>
        </Animated.View>
      </View>
    </GestureHandlerRootView>
  </Modal>;
}

/**
 * Renders the already-cached page-sized copy immediately beneath the 1200 px rendition so opening
 * the preview never flashes a blank frame or low-res ThumbHash while the sharp image arrives.
 */
function PreviewTile({ artwork, size, sourceSize, fullSize }: { artwork: Artwork; size: number; sourceSize: number; fullSize: number }) {
  const base = useArtworkImage(artwork, sourceSize);
  const full = useArtworkImage(artwork, fullSize);
  const [fullFailed, setFullFailed] = useState<string | null>(null);
  const frame = { width: size, height: size };
  const sameUri = Boolean(base && full && base.source.uri === full.source.uri);
  const showFull = Boolean(full && !sameUri && fullFailed !== full.source.uri);

  return <View style={[frame, styles.tile]}>
    {base && <Image source={base.source} placeholder={base.placeholder} placeholderContentFit="cover" contentFit="cover"
      cachePolicy="memory-disk" recyclingKey={`${artwork.id}:base`} style={StyleSheet.absoluteFill} />}
    {showFull && full && <Image source={full.source} contentFit="cover" cachePolicy="memory-disk"
      recyclingKey={`${artwork.id}:full`} transition={150} onError={() => setFullFailed(full.source.uri ?? null)}
      style={StyleSheet.absoluteFill} />}
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  iosScrim: { backgroundColor: 'rgba(0, 0, 0, 0.56)' },
  solidScrim: { backgroundColor: 'rgba(0, 0, 0, 0.88)' },
  artShadow: {
    position: 'absolute',
    backgroundColor: '#141218',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 18 },
    shadowOpacity: 0.55,
    shadowRadius: 32,
  },
  artClip: { overflow: 'hidden', backgroundColor: '#141218' },
  mosaic: { flexDirection: 'row', flexWrap: 'wrap' },
  tile: { backgroundColor: '#141218' },
  caption: { position: 'absolute', left: 0, right: 0, alignItems: 'center', gap: 4 },
  title: { color: '#FFFFFF', fontSize: 18, lineHeight: 23, fontWeight: '700', textAlign: 'center' },
  subtitle: { color: 'rgba(255, 255, 255, 0.72)', fontSize: 14, lineHeight: 19, textAlign: 'center' },
  closeWrap: { position: 'absolute', zIndex: 2 },
  closeButton: {
    width: closeSize,
    height: closeSize,
    borderRadius: closeSize / 2,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closePressed: { opacity: 0.65 },
});
