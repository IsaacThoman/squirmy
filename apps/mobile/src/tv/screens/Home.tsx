import { canFetch, homeSectionTitled } from '@squirmy/client-core';
import type { HomeSection, TrackSummary } from '@squirmy/contracts';
import { useIsFocused, useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, type ComponentRef, type Ref } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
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
import { Shelf, type ShelfHandle } from '../Shelf';
import { SongTile } from '../SongTile';
import { TabRoot, useSidebarChrome } from '../Sidebar';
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
  const firstShelf = useRef<ShelfHandle>(null);
  const heroShelf = useRef<ShelfHandle>(null);
  const onScreen = useIsFocused();
  const sidebar = useSidebarChrome();
  const preferred = first.preferred && onScreen && !sidebar?.isOpen;
  const requested = useRef(false);
  // UIKit can focus the pill before the horizontal list has mounted. Give preferred focus
  // a frame to land, then ask the shelf once if no content has taken focus.
  useEffect(() => {
    if (!preferred || !sections.length || requested.current) return;
    const frame = requestAnimationFrame(() => {
      const shelf = heroShelf.current ?? firstShelf.current;
      if (!shelf) return;
      requested.current = true;
      shelf.focusFirst(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [preferred, sections.length]);
  const focusTop = useCallback(() => firstShelf.current?.focusFirst(), []);
  const { open } = useNavigate();

  const renderSection = useCallback(({ item: section, index }: { item: HomeSection; index: number }) => (
    <View onFocusCapture={first.onFocusCapture}>
      <HomeShelf ref={index === 0 ? firstShelf : index === heroIndex ? heroShelf : undefined}
        section={section} hero={index === heroIndex} preferredFirst={preferred && index === heroIndex}
        dim={dim} link={link} menu={menu} open={open} />
    </View>
  ), [dim, first.onFocusCapture, heroIndex, link, menu, open, preferred]);

  // A tab's first screen, so Menu opens the sidebar over its loading and its error too.
  if (!home.data) {
    return <TabRoot pill={!home.isLoading}><QueryPageState query={home} what="your music" /></TabRoot>;
  }
  if (!sections.length) {
    return <HomeEmptyState />;
  }
  return <ListPage
    focusTop={focusTop}
    data={sections}
    keyExtractor={sectionKey}
    renderItem={renderSection}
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
  const empty = homeEmpty({
    canFindMusic: canFetch(viewer), isAdmin: state.status === 'signedIn' && state.user.role === 'admin', scan,
    external: state.status === 'signedIn' && Boolean(state.server.external),
  });
  return <Page>
    <EmptyMessage icon={<Icon name={empty.icon} size={96} color={colors.secondary} />} title={empty.title} description={empty.description} />
    {/* Someone the server fetches music for is sent to Search, as on the phone. */}
    {empty.findMusic && <View style={styles.findMusic}>
      <Button label="Find music" icon="magnifyingglass" hasTVPreferredFocus onPress={() => router.navigate('/(tabs)/(search)')} />
    </View>}
  </Page>;
}

const HomeShelf = memo(function HomeShelf({ ref, section, hero, preferredFirst, dim, link, menu, open }: {
  ref?: Ref<ShelfHandle>;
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

  const firstTile = useRef<ComponentRef<typeof Pressable>>(null);
  const size = hero ? heroSize : section.kind === 'artists' ? 220 : tv.tile;
  const renderCollection = useCallback((item: Collection | null, at: number) => {
    if (item === null) return <SeeAllTile size={size} onPress={seeAll!} />;
    return <CollectionLockup focusRef={at === 0 ? firstTile : undefined} item={item} menu={menu} size={size} hasTVPreferredFocus={preferredFirst && at === 0} />;
  }, [menu, preferredFirst, seeAll, size]);

  if (items) {
    return <Shelf<Collection | null>
      ref={ref}
      firstRef={firstTile}
      title={homeSectionTitled(section) ? section.title : undefined}
      items={items}
      keyOf={collectionKey}
      lift={hero ? 60 : 40}
      render={renderCollection}
    />;
  }
  if (section.kind === 'tracks') {
    return <SongShelf ref={ref} title={section.title} id={section.id} tracks={section.tracks} mix={section.mix} onSeeAll={seeAll} />;
  }
  return null;
});

/** Songs as covers: choosing one plays the shelf from it. A long one ends with See all, its page with Play and Shuffle. */
const SongShelf = memo(function SongShelf({ ref, title, id, tracks, mix, onSeeAll }: {
  ref?: Ref<ShelfHandle>;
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
  return <Shelf<TrackSummary | null> ref={ref} title={title} items={items} keyOf={trackKey} render={render} />;
});

const styles = StyleSheet.create({
  end: { height: 1 },
  findMusic: { alignItems: 'center', marginTop: -100 },
});

