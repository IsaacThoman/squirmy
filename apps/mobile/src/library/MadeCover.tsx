import { madeCoverLayout } from '@squirmy/client-core';
import { StyleSheet, Text, View } from 'react-native';
import { Cover } from '../ui';
import type { MadeCover as Made } from './madeArt';

/**
 * A made cover (`madeCover`) as a React view, on Android everywhere and on iOS for a page's
 * header and the sheets: its name in white at the top left on its art's colour, over a row of
 * its covers. iOS's native lists draw the same (`MadeCoverView`, `BrowseCovers.swift`), as do
 * the TV, the web and the watch.
 */
export function MadeCover({ made, size, height, radius, nameless }: {
  made: Made; size: number; height?: number; radius: number;
  /** Its name drawn by the view around it instead (Android's carousel keeps it on the mask's edge). */
  nameless?: boolean;
}) {
  const layout = madeCoverLayout(size);
  const boxHeight = height ?? size;
  const row = made.covers.length > 0;
  // The name stops short of the row of covers.
  const room = Math.max(0, (row ? boxHeight - layout.inset - layout.tile - layout.gap : boxHeight - layout.inset) - layout.top);
  const availableWidth = size - layout.inset * 2;
  const lines = boxHeight > size * 1.15 ? layout.lines + 1 : layout.lines;
  const fittedFont = fitMadeCoverFont(made.name, layout.font, availableWidth, lines);
  const lineHeight = Math.round(fittedFont * layout.lineHeight);
  // Its name is the page's or row's title, which VoiceOver reads there: the cover is skipped.
  return <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.cover, { width: size, height: boxHeight, borderRadius: radius, backgroundColor: made.tone }]}>
    {!nameless && <Text numberOfLines={lines} ellipsizeMode="tail" allowFontScaling={false}
      style={[styles.name, { left: layout.inset, top: layout.top, width: availableWidth, maxHeight: room, fontSize: fittedFont, lineHeight }]}>
      {made.name}
    </Text>}
    {row && <View style={[styles.row, { left: layout.inset, bottom: layout.inset, gap: layout.gap }]}>
      {made.covers.map(artwork => <Cover key={artwork.id} artwork={artwork} size={layout.tile} radius={layout.tileRadius} />)}
    </View>}
  </View>;
}

/**
 * Fits a made cover's title deterministically without `adjustsFontSizeToFit`, which collapses
 * hyphenated titles when paired with a fixed `lineHeight` on tvOS.
 */
function fitMadeCoverFont(name: string, baseFont: number, availableWidth: number, lines: number): number {
  const minFont = Math.round(baseFont * 0.68);
  const maxFont = Math.round(baseFont);
  const trimmed = name.trim();
  if (!trimmed || availableWidth <= 0 || baseFont <= 0) return maxFont;
  const tokens = trimmed.split(/[\s-]+/).filter(Boolean);
  const longestToken = tokens.reduce((max, token) => Math.max(max, [...token].length), 0);
  const tokenScale = longestToken > 0 ? availableWidth / (longestToken * baseFont * 0.62) : 1;
  const totalScale = (lines * availableWidth) / ([...trimmed].length * baseFont * 0.9);
  const scale = Math.min(1, tokenScale, totalScale);
  return Math.max(minFont, Math.min(maxFont, Math.round(baseFont * scale)));
}

/** A made cover's name as `MadeCover` sets it, for a view that draws it apart from the cover (`nameless`). */
export const madeNameStyle = { color: '#FFFFFF', fontWeight: '700', includeFontPadding: false } as const;

const styles = StyleSheet.create({
  cover: { overflow: 'hidden' },
  name: { position: 'absolute', ...madeNameStyle },
  row: { position: 'absolute', flexDirection: 'row' },
});
