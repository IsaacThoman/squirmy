import { useCallback, useMemo } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useGenreAlbums, useGenreRecommendations } from '../../data/queries';
import { pageHref } from '../../library/links';
import { albumCollection, useCollectionDim } from '../../library/shared';
import { ArtworkBackdrop } from '../ArtworkBackdrop';
import { CollectionLockup } from '../CollectionLockup';
import { genreTitle } from '../format';
import { ArtworkSurface } from '../ink';
import { useCollectionMenu } from '../menus';
import { OfflineMark } from '../OfflineMark';
import { InlineFailure } from '../Page';
import { useNavigate } from '../routes';
import { Shelf } from '../Shelf';
import { colors, tv, type } from '../theme';
import { CollectionGrid, MoreSpinner } from './CollectionGrid';

const columns = 6;
const tile = Math.floor((1920 - tv.gutter * 2 - tv.tileGap * (columns - 1)) / columns);

/**
 * One genre, from the genre tiles in Search and the Library: a shelf of albums of it
 * recommended for the user (which may be on demand), then the user's own albums of it.
 */
export function GenrePage({ id }: { id: string }) {
  const albums = useGenreAlbums(id);
  const recommended = useGenreRecommendations(id);
  const title = genreTitle(id);
  const leadArtwork = albums.items[0]?.artwork ?? recommended.data?.[0]?.artwork;
  const { tab } = useNavigate();
  const menu = useCollectionMenu();
  const dim = useCollectionDim();
  const link = useCallback((page: Parameters<typeof pageHref>[1], to: string) => pageHref(tab, page, to), [tab]);
  const items = useMemo(() => albums.items.map(album => albumCollection(album, link)), [albums.items, link]);
  const picks = useMemo(() => (recommended.data ?? []).map(album => dim(albumCollection(album, link))), [recommended.data, dim, link]);
  const state = !albums.data
    ? albums.isError
      ? <InlineFailure query={albums} what={title} />
      : <ActivityIndicator style={styles.loading} color={colors.secondary} />
    : !items.length && !picks.length ? <Text style={styles.note}>{`Albums tagged ${title} show up here.`}</Text>
    : picks.length && items.length ? <Text accessibilityRole="header" style={styles.library}>In Your Library</Text> : null;
  return <View style={styles.page}>
    <ArtworkBackdrop artwork={leadArtwork} />
    <ArtworkSurface>
      <CollectionGrid items={items} columns={columns} size={tile} focusFirst onEndReached={albums.loadMore}
        contentStyle={styles.content}
        header={<View style={styles.header}>
          <Text accessibilityRole="header" style={type.title1} numberOfLines={1}>{title}</Text>
          {picks.length > 0 && <View style={styles.lead}>
            <Shelf title="Recommended" items={picks} keyOf={item => item.key} render={item => <CollectionLockup item={item} menu={menu} />} />
          </View>}
          {state}
        </View>}
        footer={<MoreSpinner loading={albums.isFetchingNextPage} />} />
      <OfflineMark />
    </ArtworkSurface>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: tv.gutter, paddingTop: tv.pushedTop, paddingBottom: 120 },
  header: { marginBottom: 44 },
  lead: { marginHorizontal: -tv.gutter, marginTop: 44 },
  loading: { marginTop: 80, alignSelf: 'flex-start' },
  note: { ...type.body, color: colors.secondary, marginTop: 24 },
  library: { ...type.section, marginBottom: 22 },
});
