import { canFetch, homeSectionTitled } from '@squirmy/client-core';
import type { HomeSection, TrackSummary } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useAccount, useWantlistEnabled } from '../../account/AccountProvider';
import { useHome } from '../../data/queries';
import { useScanProgress } from '../../data/realtime';
import { useViewer } from '../../downloads/DownloadsProvider';
import { homeEmpty } from '../../library/homeEmpty';
import { homeSeeAll } from '../../library/homeSeeAll';
import { pageHref } from '../../library/links';
import { albumCollection, artistCollection, homeItemCollection, playlistCollection, useCollectionDim, type Collection } from '../../library/shared';
import { usePlaybackActions } from '../../playback';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { CollectionLockup } from '../CollectionLockup';
import { useCollectionMenu } from '../menus';
import { EmptyMessage, Page, QueryPageState } from '../Page';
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

/** Home: what you played, your playlists, what is new on the server, as shelves of covers. */
export function HomeScreen() {
  const home = useHome();
  const wantlist = useWantlistEnabled();
  const { state } = useAccount();
  const viewer = useViewer();
  const scan = useScanProgress();
  const menu = useCollectionMenu();
  const dim = useCollectionDim();
  const link = useCallback((page: Parameters<typeof pageHref>[1], id: string) => pageHref('home', page, id), []);
  const sections = useMemo(() => (home.data?.sections ?? []).filter(section => sectionSize(section) > 0 && (wantlist || section.id !== 'wantlist')), [home.data, wantlist]);
  const first = useFirstFocus();
  const router = useRouter();
  const { open } = useNavigate();

  // A tab's first screen, so Menu opens the sidebar over its loading and its error too.
  if (!home.data) {
    return <TabRoot><QueryPageState query={home} what="your music" /></TabRoot>;
  }
  if (!sections.length) {
    const empty = homeEmpty({ canFindMusic: canFetch(viewer), isAdmin: state.status === 'signedIn' && state.user.role === 'admin', scan });
    return <Page>
      <EmptyMessage icon={<Icon name={empty.icon} size={96} color={colors.secondary} />} title={empty.title} description={empty.description} />
      {/* Someone the server fetches music for is sent to Search, as on the phone. */}
      {empty.findMusic && <View style={styles.findMusic}>
        <Button label="Find music" icon="magnifyingglass" hasTVPreferredFocus onPress={() => router.navigate('/(tabs)/(search)')} />
      </View>}
    </Page>;
  }
  const heroIndex = sections.findIndex(section => section.kind === 'albums' || section.kind === 'playlists' || section.kind === 'items');
  return <Page onFocusCapture={first.onFocusCapture}>
    {sections.map((section, index) => {
      const hero = index === heroIndex;
      const collections: Collection[] | null = section.kind === 'albums' ? section.albums.map(album => dim(albumCollection(album, link)))
        : section.kind === 'artists' ? section.artists.map(artist => artistCollection(artist, link))
          : section.kind === 'playlists' ? section.playlists.map(playlist => playlistCollection(playlist, link))
            : section.kind === 'items' ? section.items.flatMap(item => {
              const collection = homeItemCollection(item, link);
              return collection ? [dim(collection)] : [];
            }) : null;
      // See all ends the shelf where the phone has one and the TV has its page (not On this server, which is a Library category here).
      const target = homeSeeAll(section);
      const seeAll = target && target !== 'server' ? () => open(target.page, target.id) : undefined;
      if (collections) {
        const size = hero ? heroSize : section.kind === 'artists' ? 220 : tv.tile;
        return <Shelf<Collection | null> key={section.id} title={homeSectionTitled(section) ? section.title : undefined} items={seeAll ? [...collections, null] : collections}
          keyOf={item => item === null ? 'see-all' : item.key} lift={hero ? 60 : 40}
          render={(item, at) => {
            const preferred = first.preferred && hero && at === 0;
            if (item === null) return <SeeAllTile size={size} onPress={seeAll!} />;
            return <CollectionLockup item={item} menu={menu} size={size} hasTVPreferredFocus={preferred} />;
          }} />;
      }
      if (section.kind === 'tracks') return <SongShelf key={section.id} title={section.title} id={section.id} tracks={section.tracks} mix={section.mix} onSeeAll={seeAll} />;
      return null;
    })}
    {home.isFetching && !home.isLoading ? null : <View style={styles.end} />}
  </Page>;
}

/** Songs as covers: choosing one plays the shelf from it. A long one ends with See all, its page with Play and Shuffle. */
function SongShelf({ title, id, tracks, mix, onSeeAll }: { title: string; id: string; tracks: TrackSummary[]; mix?: Extract<HomeSection, { kind: 'tracks' }>['mix']; onSeeAll?: () => void }) {
  const actions = usePlaybackActions();
  const context = mix ? { type: 'mix' as const, id: mix.id, title: mix.name } : { type: 'other' as const, id, title };
  return <Shelf<TrackSummary | null> title={title} items={onSeeAll ? [...tracks, null] : tracks} keyOf={(track, index) => track ? `${track.id}:${index}` : 'see-all'}
    render={(track, index) => track
      ? <SongTile track={track} onPlay={() => actions.playTracks(tracks, { start: index, context })} />
      : <SeeAllTile size={tv.tile} onPress={onSeeAll!} />} />;
}

const styles = StyleSheet.create({
  end: { height: 1 },
  findMusic: { alignItems: 'center', marginTop: -100 },
});

