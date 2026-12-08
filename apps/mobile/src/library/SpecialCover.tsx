import { StyleSheet, View } from 'react-native';
import { MaterialShape, useM3Colors } from '../material';
import { Icon } from '../ui';
import { specialCovers, type Collection } from './collections';

/**
 * A built-in list's cover on Android (Liked Songs, history): its symbol on one of Expressive's
 * cookie shapes, in `primary` on `primaryContainer`, the same everywhere it shows (a tile, a
 * row, the page's own header), so Liked Songs is one shape across the app.
 */
export function SpecialCover({ special, size, radius }: { special: NonNullable<Collection['special']>; size: number; radius: number }) {
  const colors = useM3Colors();
  return <View style={[styles.cover, { width: size, height: size, borderRadius: radius, backgroundColor: colors.primaryContainer }]}>
    <MaterialShape name="Cookie9Sided" size={size * 0.78} color={colors.primary} style={styles.shape}>
      <Icon name={specialCovers[special].icon} size={Math.max(16, Math.round(size * 0.3))} color={colors.onPrimary} filled />
    </MaterialShape>
  </View>;
}

const styles = StyleSheet.create({
  cover: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  shape: { alignItems: 'center', justifyContent: 'center' },
});
