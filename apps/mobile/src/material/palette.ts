import { artworkText } from '@squirmy/client-core';
import { fadedColors } from '../backgroundShades';
import { fadedText } from '../faded';
import type { Palette } from '../theme';
import { withAlpha, type M3Colors } from './scheme';

/**
 * The app's palette keys (`useColors()`, shared with iOS) in Material 3 roles, so a screen not
 * yet drawn with the Material components still sits in the scheme: the wallpaper's, the brand's
 * or a cover's. New Android code reads the roles themselves (`useM3Colors()`).
 */
export function appPalette(m3: M3Colors, dark: boolean): Palette {
  const faded = dark ? fadedText.dark : fadedText.light;
  return {
    background: m3.surface,
    surface: m3.surfaceContainerHigh,
    sheet: m3.surfaceContainerLow,
    text: m3.onSurface,
    muted: m3.onSurfaceVariant,
    quiet: m3.onSurfaceVariant,
    accent: m3.primary,
    liked: m3.primary,
    prominent: m3.primary,
    danger: m3.error,
    onAccent: m3.onPrimary,
    stroke: m3.outlineVariant,
    sliderTrack: m3.secondaryContainer,
    overlay: withAlpha(m3.onSurface, 0.08),
    chip: withAlpha(m3.onSurface, 0.12),
    selection: m3.secondaryContainer,
    grabber: withAlpha(m3.onSurfaceVariant, 0.4),
    draggedRow: m3.surfaceContainerHighest,
    floating: m3.surfaceContainer,
    albumTint: dark ? 0.38 : 0.13,
    ...fadedColors(faded.title, faded.credit, m3.onSurface, [m3.surface, m3.surfaceContainerHigh, m3.secondaryContainer]),
    // White glyphs sit on the swipe actions in both appearances: the containers keep their tone.
    swipeNext: dark ? m3.onPrimaryFixedVariant : m3.primary,
    swipeQueue: dark ? m3.onTertiaryFixedVariant : m3.tertiary,
    nowPlaying: m3.primary,
  };
}

/** The same over a cover's backdrop: the artwork text colours on top, as on iOS. */
export function artworkPalette(m3: M3Colors, dark: boolean): Palette {
  return { ...appPalette(m3, dark), ...(dark ? artworkText.dark : artworkText.light) };
}
