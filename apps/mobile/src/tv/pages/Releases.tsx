import { isArtistBlocked } from '@squirmy/client-core';
import { useCallback, useMemo } from 'react';
import { ActivityIndicator, StyleSheet, Text } from 'react-native';
import { appearsOnKey, isArtistSectionKey, releaseGroups } from '../../data/artists';
import { useArtist, useArtistReleases } from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { pageHref } from '../../library/links';
import { songCountSentence } from '../format';
import { InlineFailure } from '../Page';
import { useNavigate } from '../routes';
import { colors, type } from '../theme';
import { GridPage } from './CollectionGrid';
import { splitId } from '../../library/pageIds';
import { releaseTile } from '../../library/releaseTile';

/**
 * Every release under one heading of an artist's discography, from its See all: paged from the
 * server for one of its sections, or the whole list an older server already sent.
 */
export function ReleasesPage({ id }: { id: string }) {
  const [artistId, key] = splitId(id);
  const artist = useArtist(artistId);
  const { viewer } = useAvailability();
  const blocked = Boolean(artist.data?.blocked) || isArtistBlocked(artistId, viewer);
  const { tab } = useNavigate();
  const link = useCallback((page: Parameters<typeof pageHref>[1], to: string) => pageHref(tab, page, to), [tab]);
  const group = useMemo(() => artist.data && releaseGroups(artist.data).find(item => item.key === key), [artist.data, key]);
  const paged = isArtistSectionKey(key) && Boolean(artist.data);
  const releases = useArtistReleases(artistId, isArtistSectionKey(key) ? key : 'album', paged);
  const albums = paged ? releases.items : group?.albums ?? [];
  const items = useMemo(() => albums.map(album => {
    const tile = releaseTile(album, key, link, artistId, blocked);
    // The heading already gives the release type. Appears On needs the other artist's credit.
    if (key === appearsOnKey || !album.trackCount) return tile;
    return { ...tile, subtitle: [album.year, songCountSentence(album.trackCount)].filter(Boolean).join(' · ') };
  }), [albums, artistId, blocked, key, link]);
  const loading = !artist.data || artist.isPlaceholderData || (paged && !releases.data);
  const failed = (artist.isError && !artist.data) ? artist : paged && releases.isError && !releases.data ? releases : null;
  const state = failed
    ? <InlineFailure query={failed} what="these releases" />
    : loading ? <ActivityIndicator style={styles.loading} color={colors.secondary} />
      : !albums.length ? <Text style={styles.note}>This artist has no releases under this heading.</Text> : null;
  return <GridPage title={group?.title ?? 'Releases'} detail={artist.data?.name} items={items} state={state}
    onEndReached={paged ? releases.loadMore : undefined} loadingMore={paged && releases.isFetchingNextPage} />;
}

const styles = StyleSheet.create({
  loading: { marginTop: 80, alignSelf: 'flex-start' },
  note: { ...type.body, color: colors.secondary, marginTop: 24 },
});
