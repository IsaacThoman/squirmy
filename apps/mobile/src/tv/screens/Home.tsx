import { canFetch, JUMP_BACK_IN } from '@squirmy/client-core';
import type { HomeSection } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useAccount, useWantlistEnabled } from '../../account/AccountProvider';
import { useHome } from '../../data/queries';
import { useScanProgress } from '../../data/realtime';
import { useViewer } from '../../downloads/DownloadsProvider';
import { homeEmpty } from '../../library/homeEmpty';
import { homeRailHeading, recentlyAddedSection, serverPageTitle } from '../../library/homeHeading';
import { homeRailItems } from '../../library/homeRails';
import { homeSeeAll } from '../../library/homeSeeAll';
import { pageHref, type Page as BrowsePage } from '../../library/links';
import { useCollectionDim, type Collection } from '../../library/shared';
import { Icon } from '../../ui';
import { Button } from '../Button';
import { CollectionLockup } from '../CollectionLockup';
import { useCollectionMenu } from '../menus';
import { EmptyMessage, Page, QueryPageState } from '../Page';
import { SeeAllTile } from '../pages/SeeAllTile';
import { useNavigate } from '../routes';
import { Shelf } from '../Shelf';
import { TabRoot } from '../Sidebar';
import { colors } from '../theme';
import { HomeHero } from './HomeHero';
import { JumpBackInGrid } from './JumpBackInGrid';
import { SongShelfGrid } from './SongShelfGrid';
import { useFirstFocus } from './useFirstFocus';

const link = (page: BrowsePage, id: string) => pageHref('home', page, id);

export function HomeScreen() {
  const home = useHome();
  const wantlist = useWantlistEnabled();
  const { state } = useAccount();
  const viewer = useViewer();
  const scan = useScanProgress();
  const menu = useCollectionMenu();
  const dim = useCollectionDim();
  const first = useFirstFocus();
  const router = useRouter();
  const { open } = useNavigate();
  const [focusedKey, setFocusedKey] = useState<string>();
  const [focusedShelfId, setFocusedShelfId] = useState<string>();
  const onFocusItem = useCallback((item: Collection) => setFocusedKey(item.key), []);

  // Resolve focus against the latest response so a refresh can replace artwork or remove a card.
  const sections = useMemo(() => (home.data?.sections ?? [])
    .filter(section => wantlist || section.id !== 'wantlist')
    .map(section => {
      // On This Server is a Library category on TV, with no standalone destination.
      const target = homeSeeAll(section);
      const onSeeAll = target && target !== 'server' ? () => open(target.page, target.id) : undefined;
      return { section, items: homeRailItems(section, link).map(dim), onSeeAll };
    })
    .filter(({ section, items }) => section.kind === 'tracks' ? section.tracks.length : items.length), [home.data, wantlist, dim, open]);

  // A tab's first screen, so Menu opens the sidebar over its loading and its error too.
  if (!home.data) {
    return <TabRoot><QueryPageState query={home} what="your music" /></TabRoot>;
  }
  if (!sections.length) {
    const empty = homeEmpty({ canFindMusic: canFetch(viewer), isAdmin: state.status === 'signedIn' && state.user.role === 'admin', scan });
    return <Page>
      <EmptyMessage icon={<Icon name={empty.icon} size={96} color={colors.secondary} />} title={empty.title} description={empty.description} />
      {empty.findMusic && <View style={styles.findMusic}>
        <Button label="Find Music" icon="magnifyingglass" hasTVPreferredFocus onPress={() => router.navigate('/(tabs)/(search)')} />
      </View>}
    </Page>;
  }

  const jump = sections.find(({ section, items }) => section.id === JUMP_BACK_IN && items.length)
    ?? sections.find(({ section, items }) => section.id === 'recently-played' && items.length);
  const lead = jump ?? sections[0]!;
  const recent = jump?.items.slice(0, 8);
  const hero = recent?.find(item => item.key === focusedKey)
    ?? (lead.section.kind === 'tracks' ? lead.section.tracks[0]! : lead.items[0]!);
  const heroArtwork = 'kind' in hero ? hero.artwork ?? hero.artworks?.[0] ?? null : hero.album?.artwork ?? null;

  return <Page artwork={heroArtwork} onFocusCapture={first.onFocusCapture}>
    <HomeHero item={hero} jumpBackIn={!!jump} />
    {recent && <JumpBackInGrid items={recent} menu={menu} preferred={first.preferred} onFocusItem={onFocusItem} onSeeAll={jump?.onSeeAll} />}
    {sections.map(rail => rail === jump ? null :
      <HomeShelf key={rail.section.id} {...rail} menu={menu}
        active={focusedShelfId === rail.section.id} preferred={first.preferred && rail === lead}
        onFocusShelf={setFocusedShelfId} />)}
  </Page>;
}

/** Moving around Jump Back In changes the hero without rebuilding the shelves below it. */
const HomeShelf = memo(function HomeShelf({ section, items, menu, active, preferred, onFocusShelf, onSeeAll }: {
  section: HomeSection;
  items: Collection[];
  menu: ReturnType<typeof useCollectionMenu>;
  active: boolean;
  preferred: boolean;
  onFocusShelf: (id: string | undefined) => void;
  onSeeAll?: () => void;
}) {
  const title = section.id === recentlyAddedSection ? serverPageTitle : homeRailHeading(section).title;
  const posters = section.id === 'mixes' || section.id === 'made-for-you' || items.every(item => item.kind === 'mix');
  const size = posters ? 300 : items.every(item => item.kind === 'artist') ? 236 : 268;
  const height = posters ? 380 : size;
  // Capture focus on the whole shelf, including its See All tile.
  return <View onFocusCapture={() => onFocusShelf(section.id)} onBlurCapture={() => onFocusShelf(undefined)}>
    {section.kind === 'tracks'
      ? <SongShelfGrid section={section} title={title} active={active} preferred={preferred} onSeeAll={onSeeAll} />
      : <Shelf<Collection | null> title={title} active={active} items={onSeeAll ? [...items, null] : items}
        keyOf={item => item?.key ?? 'see-all'} lift={posters ? 52 : 40}
        render={(item, index) => item
          ? <CollectionLockup item={item} menu={menu} size={size} height={height} hasTVPreferredFocus={preferred && index === 0} />
          : <SeeAllTile size={size} height={height} label="See All" onPress={onSeeAll!} />} />}
  </View>;
});

const styles = StyleSheet.create({
  findMusic: { alignItems: 'center', marginTop: -100 },
});
