import { useCallback, useMemo } from 'react';
import { ActivityIndicator, StyleSheet, Text } from 'react-native';
import { useGenreAlbums, useGenreRecommendations } from '../../data/queries';
import { pageHref } from '../../library/links';
import { albumCollection, useCollectionDim } from '../../library/shared';
import { CollectionLockup } from '../CollectionLockup';
import { useCollectionMenu } from '../menus';
import { InlineFailure } from '../Page';
import { useNavigate } from '../routes';
import { Shelf } from '../Shelf';
import { colors, type } from '../theme';
import { GridPage } from './CollectionGrid';

/**
 * One genre, from the genre tiles in Search and the Library: a shelf of albums of it
 * recommended for the user (which may be on demand), then the user's own albums of it.
 */
export function GenrePage({ id }: { id: string }) {
  const albums = useGenreAlbums(id);
  const recommended = useGenreRecommendations(id);
  const { tab } = useNavigate();
  const menu = useCollectionMenu();
  const dim = useCollectionDim();
  const link = useCallback((page: Parameters<typeof pageHref>[1], to: string) => pageHref(tab, page, to), [tab]);
  const items = useMemo(() => albums.items.map(album => albumCollection(album, link)), [albums.items, link]);
  const picks = useMemo(() => (recommended.data ?? []).map(album => dim(albumCollection(album, link))), [recommended.data, dim, link]);
  const state = !albums.data
    ? albums.isError
      ? <InlineFailure query={albums} what={id} />
      : <ActivityIndicator style={styles.loading} color={colors.secondary} />
    : !items.length && !picks.length ? <Text style={styles.note}>{`Albums tagged ${id} show up here.`}</Text>
    : picks.length && items.length ? <Text accessibilityRole="header" style={styles.library}>In your library</Text> : null;
  const lead = picks.length ? <Shelf title="Recommended" items={picks} keyOf={item => item.key}
    render={item => <CollectionLockup item={item} menu={menu} />} /> : null;
  return <GridPage title={id} lead={lead} items={items} state={state} onEndReached={albums.loadMore} loadingMore={albums.isFetchingNextPage} />;
}

const styles = StyleSheet.create({
  loading: { marginTop: 80, alignSelf: 'flex-start' },
  note: { ...type.body, color: colors.secondary, marginTop: 24 },
  library: { ...type.section, marginBottom: 22 },
});
