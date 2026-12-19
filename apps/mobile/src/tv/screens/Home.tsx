import { canFetch, homeSectionTitled } from '@squirmy/client-core';
import type { HomeSection, TrackSummary } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useAccount, useWantlistEnabled } from '../../account/AccountProvider';
import { useHome } from '../../data/queries';
import { useScanProgress } from '../../data/realtime';
import { useViewer } from '../../downloads/DownloadsProvider';
import { homeEmpty } from '../../library/homeEmpty';
import { homeSeeAll } from '../../library/homeSeeAll';
import { pageHref, type Page as LinkPage } from '../../library/links';
import { albumCollection, artistCollection, homeItemCollection, playlistCollection, useCollectionDim, type Collection } from '../../library/shared';
import { usePlaybackActions } from '../../playback';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { CollectionLockup } from '../CollectionLockup';
import { useCollectionMenu } from '../menus';
import { EmptyMessage, ListPage, Page, QueryPageState } from '../Page';
import { SeeAllTile } from '../pages/SeeAllTile';
import { useNavigate } from '../routes';
import { Shelf } from '../Shelf';
import { SongTile } from '../SongTile';
import { TabRoot } from '../Sidebar';
import { colors, tv } from '../theme';
import { useFirstFocus } from './useFirstFocus';

/** The first shelf is larger, as the system's music app leads with its top picks. */
const heroSize = 400;

function sectionSize(section: HomeSection) {
  switch (section.kind) {
    case 'albums': return section.albums.length;
    case 'artists': return section.artists.length;
    case 'tracks': return section.tracks.length;
    case 'playlists': return section.playlists.length;
    case 'items': return section.items.length;
    // A kind from a newer server than this app shows nothing.
    default: return 0;
  }
}

const sectionKey = (section: HomeSection) => section.id;
const collectionKey = (item: Collection | null) => (item === null ? 'see-all' : item.key);
const trackKey = (track: TrackSummary | null, index: number) => (track ? `${track.id}:${index}` : 'see-all');

/** Home: what you played, your playlists, what is new on the server, as shelves of covers. */
export function HomeScreen() {
  const home = useHome();
  const wantlist = useWantlistEnabled();
  const menu = useCollectionMenu();
  const dim = useCollectionDim();
  const link = useCallback((page: LinkPage, id: string) => pageHref('home', page, id), []);
  const sections = useMemo(() => (home.data?.sections ?? []).filter(section => sectionSize(section) > 0 && (wantlist || section.id !== 'wantlist')), [home.data, wantlist]);
  const heroIndex = useMemo(() => sections.findIndex(section => section.kind === 'albums' || section.kind === 'playlists' || section.kind === 'items'), [sections]);
  const first = useFirstFocus();
  const { open } = useNavigate();

  const renderSection = useCallback(({ item: section, index }: { item: HomeSection; index: number }) => (
    <HomeShelf section={section} hero={index === heroIndex} preferredFirst={first.preferred && index === heroIndex}
      dim={dim} link={link} menu={menu} open={open} />
  ), [dim, first.preferred, heroIndex, link, menu, open]);

  // A tab's first screen, so Menu opens the sidebar over its loading and its error too.
  if (!home.data) {
    return <TabRoot><QueryPageState query={home} what="your music" /></TabRoot>;
  }
  if (!sections.length) {
    return <HomeEmptyState />;
  }
  return <ListPage
    data={sections}
    keyExtractor={sectionKey}
    renderItem={renderSection}
    onFocusCapture={first.onFocusCapture}
    initialNumToRender={3}
    maxToRenderPerBatch={2}
    windowSize={5}
    ListFooterComponent={home.isFetching && !home.isLoading ? undefined : <View style={styles.end} />}
  />;
}

/** Isolated so scan progress ticks only re-render the empty state, never Home's shelves. */
function HomeEmptyState() {
  const { state } = useAccount();
  const viewer = useViewer();
  const scan = useScanProgress();
  const router = useRouter();
  const empty = homeEmpty({ canFindMusic: canFetch(viewer), isAdmin: state.status === 'signedIn' && state.user.role === 'admin', scan });
  return <Page>
    <EmptyMessage icon={<Icon name={empty.icon} size={96} color={colors.secondary} />} title={empty.title} description={empty.description} />
    {/* Someone the server fetches music for is sent to Search, as on the phone. */}
    {empty.findMusic && <View style={styles.findMusic}>
      <Button label="Find music" icon="magnifyingglass" hasTVPreferredFocus onPress={() => router.navigate('/(tabs)/(search)')} />
    </View>}
  </Page>;
}

const HomeShelf = memo(function HomeShelf({ section, hero, preferredFirst, dim, link, menu, open }: {
  section: HomeSection;
  hero: boolean;
  preferredFirst: boolean;
  dim: ReturnType<typeof useCollectionDim>;
  link: (page: LinkPage, id: string) => ReturnType<typeof pageHref>;
  menu: ReturnType<typeof useCollectionMenu>;
  open: (page: LinkPage, id: string) => void;
}) {
  // See all ends the shelf where the phone has one and the TV has its page (not On this server, which is a Library category here).
  const target = homeSeeAll(section);
  const seeAll = useMemo(
    () => (target && target !== 'server' ? () => open(target.page, target.id) : undefined),
    [open, target],
  );

  const items = useMemo<readonly (Collection | null)[] | null>(() => {
    let collections: Collection[] | null = null;
    if (section.kind === 'albums') collections = section.albums.map(album => dim(albumCollection(album, link)));
    else if (section.kind === 'artists') collections = section.artists.map(artist => artistCollection(artist, link));
    else if (section.kind === 'playlists') collections = section.playlists.map(playlist => playlistCollection(playlist, link));
    else if (section.kind === 'items') {
      collections = section.items.flatMap(item => {
        const collection = homeItemCollection(item, link);
        return collection ? [dim(collection)] : [];
      });
    }
    if (!collections) return null;
    return seeAll ? [...collections, null] : collections;
  }, [dim, link, section, seeAll]);

  const size = hero ? heroSize : section.kind === 'artists' ? 220 : tv.tile;
  const renderCollection = useCallback((item: Collection | null, at: number) => {
    if (item === null) return <SeeAllTile size={size} onPress={seeAll!} />;
    return <CollectionLockup item={item} menu={menu} size={size} hasTVPreferredFocus={preferredFirst && at === 0} />;
  }, [menu, preferredFirst, seeAll, size]);

  if (items) {
    return <Shelf<Collection | null>
      title={homeSectionTitled(section) ? section.title : undefined}
      items={items}
      keyOf={collectionKey}
      lift={hero ? 60 : 40}
      render={renderCollection}
    />;
  }
  if (section.kind === 'tracks') {
    return <SongShelf title={section.title} id={section.id} tracks={section.tracks} mix={section.mix} onSeeAll={seeAll} />;
  }
  return null;
});

/** Songs as covers: choosing one plays the shelf from it. A long one ends with See all, its page with Play and Shuffle. */
const SongShelf = memo(function SongShelf({ title, id, tracks, mix, onSeeAll }: {
  title: string; id: string; tracks: TrackSummary[]; mix?: Extract<HomeSection, { kind: 'tracks' }>['mix']; onSeeAll?: () => void;
}) {
  const actions = usePlaybackActions();
  const context = useMemo(
    () => (mix ? { type: 'mix' as const, id: mix.id, title: mix.name } : { type: 'other' as const, id, title }),
    [id, mix, title],
  );
  const items = useMemo<readonly (TrackSummary | null)[]>(() => (onSeeAll ? [...tracks, null] : tracks), [onSeeAll, tracks]);
  const render = useCallback((track: TrackSummary | null, index: number) => (
    track
      ? <SongTile track={track} onPlay={() => actions.playTracks(tracks, { start: index, context })} />
      : <SeeAllTile size={tv.tile} onPress={onSeeAll!} />
  ), [actions, context, onSeeAll, tracks]);
  return <Shelf<TrackSummary | null> title={title} items={items} keyOf={trackKey} render={render} />;
});

const styles = StyleSheet.create({
  end: { height: 1 },
  findMusic: { alignItems: 'center', marginTop: -100 },
});

