import { StyleSheet, View } from 'react-native';
import { shape, useM3Colors } from '../material';

/** A song row's height at the usual text sizes, as the real rows have (`songListRows`). */
export const skeletonRowHeight = 64;
const numberedHeight = 56;
/** Title widths, varied so the rows read as a list of songs rather than one bar. */
const widths = ['62%', '48%', '71%', '55%', '40%', '66%'] as const;

/**
 * Rows standing in for songs a page knows are coming while they load (Android): the real rows'
 * height and insets, a number or a 48 dp cover, and a title and credit in
 * `surfaceContainerHighest`. No separators, as the rows have none.
 */
export function SkeletonRows({ count, numbered }: { count: number; numbered?: boolean }) {
  const colors = useM3Colors();
  const fill = { backgroundColor: colors.surfaceContainerHighest };
  return <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading songs">
    {Array.from({ length: count }, (_, index) => <View key={index} style={[styles.row, { height: numbered ? numberedHeight : skeletonRowHeight }]}>
      {numbered ? <View style={styles.numberSlot}><View style={[styles.number, fill]} /></View> : <View style={[styles.cover, fill]} />}
      <View style={styles.text}>
        <View style={[styles.title, fill, { width: widths[index % widths.length] }]} />
        {!numbered && <View style={[styles.credit, fill]} />}
      </View>
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 16, gap: 16 },
  numberSlot: { width: 28, alignItems: 'center' },
  number: { width: 14, height: 12, borderRadius: 4 },
  cover: { width: 48, height: 48, borderRadius: shape.small },
  text: { flex: 1, gap: 8 },
  title: { height: 12, borderRadius: 6 },
  credit: { width: '32%', height: 10, borderRadius: 5 },
});
