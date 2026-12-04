import { homeSectionTitled } from '@squirmy/client-core';
import type { HomeSection } from '@squirmy/contracts';
import { memo, useImperativeHandle, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedRef, useScrollOffset } from 'react-native-reanimated';
import { scrollEdgeFade } from '../edgeFade';
import { usePlaybackActions } from '../playback';
import { ScrollEdge } from '../ScrollEdge';
import { homeRailItems, homeRailSize, homeSeeAllPress, type HomeListProps } from './homeRails';
import { homeSongLimit } from './homeSeeAll';
import { CollectionRail, SectionTitle, songListInset, tapFeedback } from './shared';
import { SongList } from './SongList';
import type { StationPlayback } from './stationPlayback';

/**
 * One section of Home. Drawn again only when its section, or the stations it starts, change:
 * a Home answer that leaves a section as it was leaves its rail alone. `stations` only for a
 * section that can hold stations.
 */
const HomeRail = memo(function HomeRail({ section, link, onOpen, onTrackMenu, stations }: { section: HomeSection; stations?: StationPlayback } & Pick<HomeListProps, 'link' | 'onOpen' | 'onTrackMenu'>) {
  const actions = usePlaybackActions();
  const items = useMemo(() => homeRailItems(section, link), [link, section]);
  const tracks = useMemo(() => section.kind === 'tracks' ? section.tracks.slice(0, homeSongLimit) : [], [section]);
  const context = { type: 'other' as const, id: section.id, title: section.title };
  return <View style={styles.homeSection}>
    {homeSectionTitled(section) && <SectionTitle title={section.title} onPress={homeSeeAllPress(section, { link, onOpen }, tapFeedback)} />}
    {section.kind !== 'tracks' && <CollectionRail items={items} size={homeRailSize(section)} stations={stations} />}
    {section.kind === 'tracks' && <View style={styles.trackList}>
      <SongList tracks={tracks} onTrackMenu={track => onTrackMenu(track)} context={context}
        onPlay={start => actions.playTracks(section.tracks, { start, context })}
        onContinue={start => actions.continueFrom(section.tracks, start, context)} />
    </View>}
  </View>;
});

export type { HomeListProps } from './homeRails';

/** Home's sections, each a rail of tiles or a few songs, in a React Native scroll view. On iOS a native list draws them (`HomeList.ios.tsx`). */
export function HomeList({ handle, header, sections, link, onOpen, onTrackMenu, stations, top, contentGap, bottomInset }: HomeListProps) {
  const list = useAnimatedRef<Animated.ScrollView>();
  const scrollOffset = useScrollOffset(list);
  useImperativeHandle(handle, () => ({ scrollToTop: animated => list.current?.scrollTo({ y: 0, animated }) }), [list]);
  return <>
    <Animated.ScrollView ref={list} contentInsetAdjustmentBehavior="never"
      contentContainerStyle={{ paddingTop: top + contentGap, paddingBottom: bottomInset }} showsVerticalScrollIndicator={false}>
      {header}
      {sections.map(section => <HomeRail key={section.id} section={section} link={link} onOpen={onOpen} onTrackMenu={onTrackMenu}
        stations={section.kind === 'stations' || section.kind === 'items' ? stations : undefined} />)}
    </Animated.ScrollView>
    <ScrollEdge solid={top} fade={scrollEdgeFade} scrollOffset={scrollOffset} contentGap={contentGap} />
  </>;
}

const styles = StyleSheet.create({
  homeSection: { marginTop: 26 },
  trackList: { marginHorizontal: songListInset },
});
