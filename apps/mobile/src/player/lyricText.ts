import { PixelRatio, Platform, StyleSheet } from 'react-native';
import { type as typeScale } from '../material';
import { lineSpacing } from './lyrics';

/**
 * How Android draws a line of lyrics, shared by the plain line (`LyricButton`) and the sung one
 * (`SungLyricButton`) so a line keeps its exact wrapping when its turn comes: Material's
 * headline at bold weight, the translation as a title under it, and the credits smaller still.
 * Colours come from the scheme where they are drawn; a dim line is dimmed by its opacity.
 */
export const lyricText = StyleSheet.create({
  row: { paddingHorizontal: 24, paddingBottom: lineSpacing, maxWidth: 578 },
  line: { ...typeScale.headlineLarge, fontWeight: '700' },
  translation: { ...typeScale.titleLarge, fontWeight: '500', marginTop: 2 },
  credits: { ...typeScale.titleSmall, paddingTop: 8 },
});

/** The words still to come in the sung line: the text's colour at this alpha, under the words sung. */
export const comingWordAlpha = 0.45;

/** Lines are blurred with a RenderEffect, which Android has from 12 (API 31); older versions only dim them. */
export const canBlurLyrics = Platform.OS === 'android' && Number(Platform.Version) >= 31;

/** Read once on the JS thread: the UI thread's worklets cannot call `PixelRatio`. */
const density = PixelRatio.get();

/**
 * A line's blur in pixels, the way Android's RenderEffect takes it, from `lineLook`'s blur in
 * points (which SwiftUI takes as the blur's radius), so a line is as soft as on iOS.
 */
export function blurPixels(points: number): number {
  'worklet';
  return points * density;
}

