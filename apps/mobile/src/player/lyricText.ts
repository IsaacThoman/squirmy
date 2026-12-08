import { PixelRatio, Platform, StyleSheet } from 'react-native';
import { type as typeScale } from '../material';
import { lineSpacing } from './lyrics';

/**
 * How Android draws a line of lyrics, shared by the plain line (`LyricButton`) and the sung one
 * (`SungLyricButton`) so a line keeps its exact wrapping when its turn comes: Material's
 * large headline a little larger and extra bold (as iOS's heavy lines), the translation or romanization a clear step down (a medium title,
 * in `onSurfaceVariant` where it is drawn), and the credits smaller still. Both break lines
 * balanced, and join Japanese and other unspaced phrases (`keepTogether`), so a line never
 * leaves a phrase's last character alone on the next.
 * Colours come from the scheme where they are drawn; a dim line is dimmed by its opacity.
 */
export const lyricText = StyleSheet.create({
  row: { paddingHorizontal: 24, paddingBottom: lineSpacing, maxWidth: 578 },
  // About iOS's sung line (34 pt heavy): the others are drawn smaller (`followedScale`), so the
  // sung one is the biggest and boldest thing on the page.
  line: { ...typeScale.headlineLarge, fontSize: 34, lineHeight: 42, fontWeight: '800' },
  translation: { ...typeScale.titleMedium, marginTop: 4 },
  credits: { ...typeScale.titleSmall, paddingTop: 8 },
});

/** How both lyric texts break their lines: evenly, rather than filling each line and leaving a stub. */
export const lyricBreakStrategy = 'balanced' as const;

/**
 * How long a press on a line waits before the page shows it pressed, as Android's lists wait,
 * so a scroll that starts on a line does not flash it. A quicker tap still shows it, briefly.
 */
export const lyricPressDelay = 100;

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

