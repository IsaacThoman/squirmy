import { useRouter } from 'expo-router';
import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { handOff } from '../../data/handoff';
import { chunk } from '../../library/rows';
import type { Collection } from '../../library/shared';
import { useCollectionFocusPlay } from '../CollectionLockup';
import { Focusable } from '../Focusable';
import { Menu } from '../Menu';
import type { useCollectionMenu } from '../menus';
import { SeeAllTile } from '../pages/SeeAllTile';
import { colors, radii, tv } from '../theme';
import { HomeCover, homeTitle } from './HomeHero';

const cardHeight = 98;
const columns = 4;
const gap = 20;

type CardProps = {
  item: Collection;
  menu: ReturnType<typeof useCollectionMenu>;
  preferred: boolean;
  onFocusItem: (item: Collection) => void;
};

type GridProps = Omit<CardProps, 'item'> & { items: Collection[]; onSeeAll?: () => void };

/** Short histories fill a single row. A partial second row lines up with the first. */
export function JumpBackInGrid({ items, menu, preferred, onFocusItem, onSeeAll }: GridProps) {
  const rows = chunk(items, columns);
  return <View style={styles.grid}>
    <View style={styles.rows}>
      {rows.map((row, index) => <View key={index} style={styles.row}>
        {row.map((item, at) => <View key={item.key} style={styles.cell}>
          <JumpCard item={item} menu={menu} preferred={preferred && index === 0 && at === 0} onFocusItem={onFocusItem} />
        </View>)}
        {index > 0 && Array.from({ length: columns - row.length }, (_, at) => <View key={at} style={styles.cell} />)}
      </View>)}
    </View>
    {onSeeAll && <SeeAllTile size={150} height={rows.length === 1 ? 48 : 160} label="See All" onPress={onSeeAll} />}
  </View>;
}

const JumpCard = memo(function JumpCard({ item, menu, preferred, onFocusItem }: CardProps) {
  const router = useRouter();
  const focusPlay = useCollectionFocusPlay(item);
  const title = homeTitle(item);
  const { actions, onAction } = menu(item);
  return <Menu actions={actions} onAction={onAction} title={title}>
    <Focusable accessibilityRole="button" accessibilityLabel={[title, item.subtitle, item.dim && 'Not available'].filter(Boolean).join(', ')}
      hasTVPreferredFocus={preferred} scale={1.045} liftStyle={styles.lift}
      onFocusChange={focused => {
        focusPlay(focused);
        if (focused) onFocusItem(item);
      }}
      onPress={() => {
        if (item.preview) handOff(item.preview);
        router.push(item.href);
      }}>
      {({ focused }) => <View style={[styles.card, focused && styles.focused]}>
        <View style={[styles.cover, item.dim && styles.dim]}>
          <HomeCover item={item} size={item.round ? 74 : cardHeight} radius={0} />
        </View>
        <View style={styles.words}>
          <Text numberOfLines={2} style={[styles.title, item.dim && !focused && styles.dim, focused && styles.dark]}>{title}</Text>
          <Text numberOfLines={1} style={[styles.subtitle, focused && styles.darkSecondary]}>{item.subtitle}</Text>
        </View>
        <View style={styles.rim} pointerEvents="none" />
      </View>}
    </Focusable>
  </Menu>;
});

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', marginHorizontal: tv.gutter, gap, marginBottom: 48 },
  rows: { flex: 1, gap },
  row: { flexDirection: 'row', gap },
  cell: { flex: 1 },
  lift: { borderRadius: radii.card },
  card: {
    height: cardHeight, flexDirection: 'row', alignItems: 'center', gap: 18, overflow: 'hidden',
    borderRadius: radii.card, backgroundColor: 'rgba(255,255,255,0.09)',
  },
  rim: { ...StyleSheet.absoluteFill, borderRadius: radii.card, borderWidth: 1, borderColor: 'rgba(255,255,255,0.10)' },
  focused: { backgroundColor: colors.focused },
  cover: { width: cardHeight, alignItems: 'center' },
  words: { flex: 1, paddingRight: 18, gap: 3 },
  title: { fontSize: 23, lineHeight: 27, fontWeight: '600', color: colors.text },
  subtitle: { fontSize: 18, lineHeight: 22, color: colors.secondary },
  dark: { color: colors.onFocused },
  darkSecondary: { color: colors.onFocusedSecondary },
  dim: { opacity: 0.45 },
});
