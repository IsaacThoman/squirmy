import { useCallback, useMemo } from 'react';
import { ActivityIndicator, StyleSheet, Text } from 'react-native';
import { useGenreAlbums, useGenreRecommendations } from '../../data/queries';
import { pageHref } from '../../library/links';
import { albumCollection, useCollectionDim, type Collection } from '../../library/shared';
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
  const dim = useCollectionDim();
  const link = useCallback((page: Parameters<typeof pageHref>[1], to: string) => pageHref(tab, page, to), [tab]);
  const items = useMemo(() => albums.items.map(album => albumCollection(album, link)), [albums.items, link]);
  const picks = useMemo(() => (recommended.data ?? []).map(album => dim(albumCollection(album, link))), [recommended.data, dim, link]);
  const state = !albums.data
    ? albums.isError
      ? <InlineFailure query={albums} what={id} />
      : <ActivityIndicator style={styles.loading} color={colors.secondary} />
    : !items.length && !picks.length ? <Text style={styles.note}>{`Albums tagged ${id} show up here.`}</Text>
    : picks.length && items.length ? <Text accessibilityRole="header" style={type.section}>In your library</Text> : null;
  const lead = picks.length ? (preferred: boolean) => <Recommended items={picks} preferred={preferred} /> : undefined;
  return <GridPage title={id} lead={lead} items={items} state={state} onEndReached={albums.loadMore} loadingMore={albums.isFetchingNextPage} />;
}

const collectionKey = (item: Collection) => item.key;

function Recommended({ items, preferred }: { items: Collection[]; preferred: boolean }) {
  const menu = useCollectionMenu();
  const render = useCallback((item: Collection, index: number) => (
    <CollectionLockup item={item} menu={menu} hasTVPreferredFocus={preferred && index === 0} />
  ), [menu, preferred]);
  return <Shelf title="Recommended" items={items} keyOf={collectionKey} render={render} />;
}

const styles = StyleSheet.create({
  loading: { marginTop: 80, alignSelf: 'flex-start' },
  note: { ...type.body, color: colors.secondary, marginTop: 24 },
});
