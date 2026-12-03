import { canFetch, homeSectionTitled } from '@squirmy/client-core';
import type { HomeSection, StationSummary, TrackSummary } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useAccount, useWantlistEnabled } from '../../account/AccountProvider';
import { useHome } from '../../data/queries';
import { useScanProgress } from '../../data/realtime';
import { useViewer } from '../../downloads/DownloadsProvider';
import { homeEmpty } from '../../library/homeEmpty';
import { homeSeeAll } from '../../library/homeSeeAll';
import { stationSubtitle } from '../../library/pageText';
import { useStationPlayback, type StationPlayback } from '../../library/stationPlayback';
import { pageHref } from '../../library/links';
import { albumCollection, artistCollection, homeItemCollection, playlistCollection, useCollectionDim, type Collection } from '../../library/shared';
import { usePlaybackActions } from '../../playback';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { CollectionLockup } from '../CollectionLockup';
import { Lockup } from '../Lockup';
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
    case 'stations': return section.stations.length;
    // A kind from a newer server than this app shows nothing.
    default: return 0;
  }
}

/** Home: what you played, your playlists, what is new on the server, as shelves of covers. */
export function HomeScreen() {
  const home = useHome();
  const stations = useStationPlayback();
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
  const heroIndex = sections.findIndex(section => section.kind === 'albums' || section.kind === 'playlists' || section.kind === 'items' || section.kind === 'stations');
  return <Page onFocusCapture={first.onFocusCapture}>
    {sections.map((section, index) => {
      const hero = index === heroIndex;
      const collections: (Collection | StationSummary)[] | null = section.kind === 'albums' ? section.albums.map(album => dim(albumCollection(album, link)))
        : section.kind === 'artists' ? section.artists.map(artist => artistCollection(artist, link))
          : section.kind === 'playlists' ? section.playlists.map(playlist => playlistCollection(playlist, link))
            : section.kind === 'stations' ? section.stations
              : section.kind === 'items' ? section.items.flatMap<Collection | StationSummary>(item => {
                if (item.kind === 'station') return [item.station];
                const collection = homeItemCollection(item, link);
                return collection ? [dim(collection)] : [];
              }) : null;
      // See all ends the shelf where the phone has one and the TV has its page (not On this server, which is a Library category here).
      const target = homeSeeAll(section);
      const seeAll = target && target !== 'server' ? () => open(target.page, target.id) : undefined;
      if (collections) {
        const size = hero ? heroSize : section.kind === 'artists' ? 220 : tv.tile;
        return <Shelf<Collection | StationSummary | null> key={section.id} title={homeSectionTitled(section) ? section.title : undefined} items={seeAll ? [...collections, null] : collections}
          keyOf={item => item === null ? 'see-all' : 'preset' in item ? item.id : item.key} lift={hero ? 60 : 40}
          render={(item, at) => {
            const preferred = first.preferred && hero && at === 0;
            if (item === null) return <SeeAllTile size={size} onPress={seeAll!} />;
            return 'preset' in item
              ? <StationTile station={item} playback={stations} size={size} preferred={preferred} />
              : <CollectionLockup item={item} menu={menu} size={size} hasTVPreferredFocus={preferred} />;
          }} />;
      }
      if (section.kind === 'tracks') return <SongShelf key={section.id} title={section.title} id={section.id} tracks={section.tracks} onSeeAll={seeAll} />;
      return null;
    })}
    {home.isFetching && !home.isLoading ? null : <View style={styles.end} />}
  </Page>;
}

function StationTile({ station, playback, size, preferred }: { station: StationSummary; playback: StationPlayback; size: number; preferred: boolean }) {
  return <Lockup artwork={station.artwork} title={station.title} subtitle={stationSubtitle(playback, station.id)}
    icon="dot.radiowaves.left.and.right" color="#563A3D" dim={playback.offline} size={size}
    hasTVPreferredFocus={preferred} onPress={() => void playback.play(station)} />;
}

/** Songs as covers: choosing one plays the shelf from it. A long one ends with See all, its page with Play and Shuffle. */
function SongShelf({ title, id, tracks, onSeeAll }: { title: string; id: string; tracks: TrackSummary[]; onSeeAll?: () => void }) {
  const actions = usePlaybackActions();
  return <Shelf<TrackSummary | null> title={title} items={onSeeAll ? [...tracks, null] : tracks} keyOf={track => track?.id ?? 'see-all'}
    render={(track, index) => track
      ? <SongTile track={track} onPlay={() => actions.playTracks(tracks, { start: index, context: { type: 'other', id, title } })} />
      : <SeeAllTile size={tv.tile} onPress={onSeeAll!} />} />;
}

const styles = StyleSheet.create({
  end: { height: 1 },
  findMusic: { alignItems: 'center', marginTop: -100 },
});

