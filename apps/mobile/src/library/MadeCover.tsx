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
export function MadeCover({ made, size, radius, nameless }: {
  made: Made; size: number; radius: number;
  /** Its name drawn by the view around it instead (Android's carousel keeps it on the mask's edge). */
  nameless?: boolean;
}) {
  const layout = madeCoverLayout(size);
  const row = made.covers.length > 0;
  // The name stops short of the row of covers.
  const room = (row ? size - layout.inset - layout.tile - layout.gap : size - layout.inset) - layout.top;
  // Its name is the page's or row's title, which VoiceOver reads there: the cover is skipped.
  return <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.cover, { width: size, height: size, borderRadius: radius, backgroundColor: made.tone }]}>
    {!nameless && <Text numberOfLines={layout.lines} lineBreakStrategyIOS="standard" textBreakStrategy="simple" adjustsFontSizeToFit minimumFontScale={0.7} allowFontScaling={false}
      style={[styles.name, { left: layout.inset, top: layout.top, width: size - layout.inset * 2, maxHeight: room, fontSize: layout.font, lineHeight: Math.round(layout.font * layout.lineHeight) }]}>
      {made.name}
    </Text>}
    {row && <View style={[styles.row, { left: layout.inset, bottom: layout.inset, gap: layout.gap }]}>
      {made.covers.map(artwork => <Cover key={artwork.id} artwork={artwork} size={layout.tile} radius={layout.tileRadius} />)}
    </View>}
  </View>;
}

/** A made cover's name as `MadeCover` sets it, for a view that draws it apart from the cover (`nameless`). */
export const madeNameStyle = { color: '#FFFFFF', fontWeight: '700', includeFontPadding: false } as const;

const styles = StyleSheet.create({
  cover: { overflow: 'hidden' },
  name: { position: 'absolute', ...madeNameStyle },
  row: { position: 'absolute', flexDirection: 'row' },
});
