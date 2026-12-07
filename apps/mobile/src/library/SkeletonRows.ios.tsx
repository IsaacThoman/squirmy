import { StyleSheet, View } from 'react-native';
import { createThemedStyles, radii } from '../theme';
import { numberedRowLead, songRowLead } from './shared';

/** A song row's height at the usual text sizes, as the real rows have (`SongList`). */
export const skeletonRowHeight = 56;
/** Title widths, varied so the rows read as a list of songs rather than one bar. */
const widths = ['62%', '48%', '71%', '55%', '40%', '66%'] as const;

/**
 * Rows standing in for songs a page knows are coming (its tile said how many) while they load:
 * the real rows' height and insets, a number or a cover, and a title. No spinner: the songs of a
 * page opened from a tile arrive within moments, and the rows take their places.
 */
export function SkeletonRows({ count, numbered }: { count: number; numbered?: boolean }) {
  const styles = useStyles();
  return <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading songs">
    {Array.from({ length: count }, (_, index) => <View key={index} style={[styles.row, { paddingLeft: numbered ? numberedRowLead : songRowLead }]}>
      {numbered ? <View style={styles.number} /> : <View style={styles.cover} />}
      <View style={[styles.text, index < count - 1 && styles.separator]}>
        <View style={[styles.title, { width: widths[index % widths.length] }]} />
        {!numbered && <View style={styles.subtitle} />}
      </View>
    </View>)}
  </View>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  row: { height: skeletonRowHeight, flexDirection: 'row', alignItems: 'center' },
  number: { width: 14, height: 12, marginHorizontal: 12, borderRadius: 4, backgroundColor: colors.surface },
  cover: { width: 44, height: 44, marginRight: 12, borderRadius: radii.rowCover, backgroundColor: colors.surface },
  text: { flex: 1, alignSelf: 'stretch', justifyContent: 'center', gap: 7 },
  separator: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.stroke },
  title: { height: 12, borderRadius: 6, backgroundColor: colors.surface },
  subtitle: { width: '32%', height: 10, borderRadius: 5, backgroundColor: colors.surface },
}));
