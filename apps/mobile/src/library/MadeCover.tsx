import { StyleSheet, Text, View } from 'react-native';
import { Cover } from '../ui';
import { madeCoverLayout, type MadeCover as Made } from './madeArt';

/**
 * A made cover (`madeCover`) as a React view, for a page's header and the sheets: its name in
 * white at the top left on its art's colour, over a row of its covers. The native lists draw the
 * same (`MadeCoverView`, `BrowseCovers.swift`). iOS only: Android keeps its own covers.
 */
export function MadeCover({ made, size, radius }: { made: Made; size: number; radius: number }) {
  const layout = madeCoverLayout(size);
  const row = made.covers.length > 0;
  // The name stops short of the row of covers.
  const room = (row ? size - layout.inset - layout.tile - layout.gap : size - layout.inset) - layout.top;
  // Its name is the page's or row's title, which VoiceOver reads there: the cover is skipped.
  return <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.cover, { width: size, height: size, borderRadius: radius, backgroundColor: made.tone }]}>
    <Text numberOfLines={3} adjustsFontSizeToFit minimumFontScale={0.7} allowFontScaling={false}
      style={[styles.name, { left: layout.inset, top: layout.top, width: size - layout.inset * 2, maxHeight: room, fontSize: layout.font, lineHeight: Math.round(layout.font * 1.08) }]}>
      {made.name}
    </Text>
    {row && <View style={[styles.row, { left: layout.inset, bottom: layout.inset, gap: layout.gap }]}>
      {made.covers.map(artwork => <Cover key={artwork.id} artwork={artwork} size={layout.tile} radius={layout.tileRadius} />)}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  cover: { overflow: 'hidden' },
  name: { position: 'absolute', color: '#FFFFFF', fontWeight: '700' },
  row: { position: 'absolute', flexDirection: 'row' },
});
