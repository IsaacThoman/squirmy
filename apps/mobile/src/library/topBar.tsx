import type { Artwork } from '@squirmy/contracts';
import type { ReactElement } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { Extrapolation, interpolate, useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { ListSlot } from '../../modules/lists';
import { ArtworkBackdrop } from '../ArtworkBackdrop';
import { createThemedStyles, useAccessibilityLook } from '../theme';
import { useContentWidth } from './contentWidth';
import { gutter } from './shared';
import { barRowHeight, estimateTitleWidth, titleSides } from './topBarLayout';

/*
 * An iOS page's top bar (`topBarLayout.ts` says where and when): an opaque band of the page's
 * colour over the top of the page, and the page's name in it once its own title has scrolled
 * away. The floating buttons stay over it. Pages in a native list put these in the list's overlay
 * slots, which fade them in as it scrolls with no JavaScript; React Native scroll views use
 * `ScrolledTopBar`.
 */

/**
 * The band from the top of the screen to `height`. Over a cover's backdrop it is the backdrop
 * itself, cut at its foot. With Increase Contrast or Reduce Transparency a hairline marks the
 * foot, as an opaque navigation bar's shadow line does; otherwise the page's colour runs on.
 */
export function TopBarBand({ height, backdrop, pageHeight }: {
  height: number;
  /** The page's backdrop (`ArtworkBackdrop`): the band draws the same, still and in the same place, so it matches what is under it. */
  backdrop?: Artwork | null;
  /** The height of the page the backdrop fills, when it is not the window's. */
  pageHeight?: number;
}) {
  const styles = useStyles();
  const window = useWindowDimensions();
  const { contrast, reduceTransparency } = useAccessibilityLook();
  return <View pointerEvents="none" style={[styles.band, { height }, (contrast || reduceTransparency) && styles.edge]}>
    {backdrop !== undefined && <View style={[styles.backdrop, { height: pageHeight ?? window.height }]}><ArtworkBackdrop artwork={backdrop} /></View>}
  </View>;
}

/**
 * The page's name in the bar's row of buttons, whose top is `rowTop`, clear of the buttons at
 * either end (`leading` and `trailing` wide, 0 for none).
 */
export type TopBarTitleProps = { title: string; rowTop: number; leading: number; trailing: number };
export function TopBarTitle({ title, rowTop, leading, trailing }: TopBarTitleProps) {
  const styles = useStyles();
  const width = useContentWidth();
  const { fontScale } = useWindowDimensions();
  const sides = titleSides(width, gutter, leading, trailing, estimateTitleWidth(title, Math.min(fontScale, titleFontScale)));
  // The page's own title is its header for VoiceOver; this copy is only for the eye.
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={[styles.titleRow, { top: rowTop, ...sides }]}>
    <Text numberOfLines={1} maxFontSizeMultiplier={titleFontScale} style={styles.title}>{title}</Text>
  </View>;
}

/**
 * The bar over a React Native scroll view: the band fades in over `band` and the title over its
 * `at` (scroll offsets), on the UI thread.
 */
export function ScrolledTopBar({ scrollOffset, height, band, backdrop, pageHeight, title }: {
  scrollOffset: SharedValue<number>;
  height: number;
  band: readonly [number, number];
  backdrop?: Artwork | null;
  pageHeight?: number;
  title?: TopBarTitleProps & { at: readonly [number, number] };
}) {
  const [bandFrom, bandTo] = band;
  const [titleFrom, titleTo] = title?.at ?? band;
  const bandStyle = useAnimatedStyle(() => ({ opacity: interpolate(scrollOffset.value, [bandFrom, bandTo], [0, 1], Extrapolation.CLAMP) }));
  const titleStyle = useAnimatedStyle(() => ({ opacity: interpolate(scrollOffset.value, [titleFrom, titleTo], [0, 1], Extrapolation.CLAMP) }));
  return <>
    <Animated.View pointerEvents="none" style={[fixed.layer, { height }, bandStyle]}>
      <TopBarBand height={height} backdrop={backdrop} pageHeight={pageHeight} />
    </Animated.View>
    {title && <Animated.View pointerEvents="none" style={[fixed.layer, { height }, titleStyle]}>
      <TopBarTitle title={title.title} rowTop={title.rowTop} leading={title.leading} trailing={title.trailing} />
    </Animated.View>}
  </>;
}

/** The bar as a native list's overlay slots: the band, and the title over offsets of its own. */
export type ListTopBar = { element: ReactElement; reveal: readonly [number, number]; title?: { element: ReactElement; reveal: readonly [number, number] } };

/** The bar for a native list (`ListSlot` overlays, which the list fades in as it scrolls, with no JavaScript). */
export function listTopBar({ height, band, backdrop, pageHeight, title }: {
  height: number;
  band: readonly [number, number];
  backdrop?: Artwork | null;
  pageHeight?: number;
  title?: TopBarTitleProps & { at: readonly [number, number] };
}): ListTopBar {
  return {
    element: <View style={{ height }}><TopBarBand height={height} backdrop={backdrop} pageHeight={pageHeight} /></View>,
    reveal: band,
    title: title && { element: <View style={{ height }}><TopBarTitle {...title} /></View>, reveal: title.at },
  };
}

/** A native list's top bar (`ListTopBar`): its children, overlays over the list that fade in as it scrolls. */
export function TopBarSlots({ bar }: { bar: ListTopBar }) {
  if (!ListSlot) return null;
  return <>
    <ListSlot name="edge" overlay reveal={bar.reveal} pointerEvents="none" style={fixed.slot}>{bar.element}</ListSlot>
    {bar.title && <ListSlot name="edgeTitle" overlay reveal={bar.title.reveal} pointerEvents="none" style={fixed.slot}>{bar.title.element}</ListSlot>}
  </>;
}

/** An inline title grows with Dynamic Type only a little, as a navigation bar's does. */
const titleFontScale = 1.25;

const fixed = StyleSheet.create({
  layer: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
  // Laid out by React Native at the list's width, from its top.
  slot: { position: 'absolute', top: 0, left: 0, right: 0 },
});

const useStyles = createThemedStyles(colors => StyleSheet.create({
  band: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden', backgroundColor: colors.background },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0 },
  edge: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.stroke },
  titleRow: { position: 'absolute', height: barRowHeight, justifyContent: 'center' },
  // Headline: the system's inline navigation title.
  title: { color: colors.text, fontSize: 17, fontWeight: '600', textAlign: 'center' },
}));
