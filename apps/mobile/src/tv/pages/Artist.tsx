import { albumTypeLabel, artistSongEmpty, artistSongKinds, artistSongTitles, canFetch, headingTitle, isArtistBlocked, type ArtistSongKind } from '@squirmy/client-core';
import type { AlbumSummary, ArtistDetail, Artwork as ArtworkInfo, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Animated, FlatList, StyleSheet, Text, View } from 'react-native';
import { releaseGroups } from '../../data/artists';
import { useArtworkImage } from '../../data/artwork';
import { useLibraryActions, useLiked, useLikeFailure } from '../../data/library';
import { useArtist, useArtistSongs } from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { artistFacts } from '../../library/artistFacts';
import { playActions } from '../../library/albumActions';
import { useCapabilities } from '../../library/capabilities';
import { reportQueued } from '../../library/queued';
import { blockedArtistBody, blockedArtistTitle } from '../../library/pageText';
import { pageHref } from '../../library/links';
import { artistCollection, useCollectionDim, type Collection } from '../../library/shared';
import { usePlaybackActions } from '../../playback';
import { Artwork } from '../Artwork';
import { SystemButton } from '../Button';
import { CollectionLockup } from '../CollectionLockup';
import { Focusable } from '../Focusable';
import { Menu } from '../Menu';
import { rowsMenu, useCollectionMenu } from '../menus';
import { Backdrop, InlineFailure, QueryPageState } from '../Page';
import { useNavigate } from '../routes';
import { compactCardHeight, SongCard } from '../screens/ResultCard';
import { OfflineMark } from '../OfflineMark';
import { genreTitle, songCountSentence } from '../format';
import { DetailShelf } from './CollectionGrid';
import { SaveButton } from './TrackListPage';
import { TextCard } from '../TextCard';
import { colors, tv, type } from '../theme';
import { latestRelease, shelfLimit, topRow, type TopRowItem } from './artistShelves';
import { releasesId, songsId } from '../../library/pageIds';
import { releaseTile } from '../../library/releaseTile';
import { similarSongsId } from '../../library/similarSongs';
import { SeeAllTile } from './SeeAllTile';

/** Where the name sits over the artist's picture, as the system's music app sets it. */
const heroHeight = 690;
const plainHeroHeight = 420;
const cardWidth = 560;
const latestWidth = 700;
const rowGap = tv.tileGap;
const topRowHeight = compactCardHeight * 2 + rowGap;

/** Play, Shuffle and queue actions follow the song mode shown beside the latest release. */
export function ArtistPage({ id }: { id: string }) {
  const artist = useArtist(id);
  if (!artist.data) return <QueryPageState query={artist} what="this artist" />;
  return <ArtistBody key={artist.data.id} artist={artist.data} placeholder={artist.isPlaceholderData} />;
}

function ArtistBody({ artist, placeholder }: { artist: ArtistDetail; placeholder: boolean }) {
  const actions = usePlaybackActions();
  const { canPlay, offline, viewer } = useAvailability();
  const liked = useLiked('artist', artist.id, artist.liked);
  const likeFailure = useLikeFailure('artist', artist.id);
  const { setLiked, setArtistBlocked } = useLibraryActions();
  const { tab, open } = useNavigate();
  const menu = useCollectionMenu();
  const dim = useCollectionDim();
  const link = useCallback((page: Parameters<typeof pageHref>[1], to: string) => pageHref(tab, page, to), [tab]);
  const scroll = useRef(new Animated.Value(0)).current;
  const capabilities = useCapabilities();
  const blocked = capabilities.blocks && (Boolean(artist.blocked) || isArtistBlocked(artist.id, viewer));
  const [kind, setKind] = useState<ArtistSongKind>('top');
  const personal = useArtistSongs(artist.id, kind, kind !== 'top' && !placeholder && !capabilities.external);
  const songs = kind === 'top' ? artist.topTracks : personal.data?.tracks;
  const showModes = !capabilities.external && (artist.topTracks.length > 0 || artist.releaseCount > 0 || kind !== 'top');
  const groups = useMemo(() => releaseGroups(artist), [artist]);
  const latest = useMemo(() => latestRelease(groups), [groups]);
  const context = useMemo((): PlaybackContext => ({ type: 'artist', id: artist.id, title: artist.name }), [artist.id, artist.name]);
  const play = useCallback((shuffle: boolean, start?: number) => {
    if (blocked || !songs?.length) return;
    actions.playTracks(songs, { start, shuffle, context });
  }, [actions, blocked, context, songs]);
  const playable = !blocked && Boolean(songs?.some(canPlay));
  const radio = capabilities.similarArtist && !placeholder && !offline && !blocked &&
    (artist.topTracks.some(canPlay) || artist.ownedReleaseCount > 0 || (canFetch(viewer) && artist.releaseCount > 0));
  const queue = rowsMenu(playActions(playable, {
    play, enqueue: placement => {
      if (songs && actions.enqueue(songs, placement)) reportQueued(artist.name, placement);
    },
  }).slice(2));
  const blockLabel = blocked ? 'Unblock Artist' : 'Block Artist';
  const confirmBlock = () => Alert.alert(`${blocked ? 'Unblock' : 'Block'} ${artist.name}?`,
    blocked ? 'Songs by this artist can play again.' : blockedArtistBody(artist.name), [
      { text: 'Cancel', style: 'cancel' },
      { text: blockLabel, style: blocked ? 'default' : 'destructive', onPress: () => void setArtistBlocked(artist.id, !blocked, artist.name) },
    ]);
  const more = {
    actions: [...queue.actions],
    onAction: (id: string) => id === 'block' ? confirmBlock() : queue.onAction(id),
  };
  if (!placeholder && !offline && capabilities.blocks) more.actions.push({
    id: 'group:block', title: '', inline: true,
    children: [{ id: 'block', title: blockLabel, image: blocked ? 'checkmark.circle' : 'person.slash', destructive: !blocked }],
  });
  const songState = songs ? <Text style={styles.empty}>{artistSongEmpty[kind]}</Text>
    : personal.isError ? <InlineFailure query={personal} what="these songs" /> : <ActivityIndicator color={colors.secondary} />;
  const facts = artistFacts({ ...artist, genres: artist.genres.map(genreTitle) }, { blocked, placeholder, viewer });
  const hasImage = Boolean(artist.image);

  return <View style={styles.page}>
    {hasImage ? <ArtistBackdrop image={artist.image!} scroll={scroll} /> : <Backdrop />}
    <Animated.ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={16}
      onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scroll } } }], { useNativeDriver: true })}
    >
      <View style={[styles.hero, { height: hasImage ? heroHeight : plainHeroHeight }]}>
        <Text accessibilityRole="header" style={styles.name} numberOfLines={2}>{artist.name}</Text>
        {facts ? <Text style={styles.facts} numberOfLines={1}>{facts}</Text> : null}
        <View style={styles.buttons}>
          {playable && <SystemButton label="Play" icon="play.fill" prominent onPress={() => play(false)} />}
          {playable && <SystemButton icon="shuffle" accessibilityLabel="Shuffle" onPress={() => play(true)} />}
          {radio && <SystemButton icon="dot.radiowaves.left.and.right" accessibilityLabel="Start Radio"
            onPress={() => open('songs', similarSongsId('artist', artist.id))} />}
          {!placeholder && <SaveButton liked={liked} name={artist.name} failure={likeFailure}
            onPress={() => setLiked('artist', artist.id, !liked, artist.name)} />}
          {more.actions.length > 0 && <SystemButton icon="ellipsis" accessibilityLabel={`More options for ${artist.name}`} menu={more} />}
        </View>
      </View>
      {blocked && (
        <View style={styles.blockedBanner}>
          <View style={styles.blockedText}>
            <Text style={styles.blockedTitle}>{blockedArtistTitle}</Text>
            <Text style={styles.blockedBody}>{blockedArtistBody(artist.name)}</Text>
          </View>
          {!offline && <SystemButton label={blockLabel} icon="checkmark.circle" prominent onPress={confirmBlock} />}
        </View>
      )}
      {placeholder ? <ActivityIndicator style={styles.loading} color={colors.secondary} /> : <>
        {(latest || showModes || songs?.length) ? <View style={styles.topRow}>
          {latest && <LatestCard album={latest} collection={dim(releaseTile(latest, 'album', link, artist.id, blocked))}
            onPress={() => open('album', latest.id)} />}
          {(showModes || songs?.length) ? <View style={styles.songs}>
            <View style={styles.modes}>
              {showModes ? artistSongKinds.map(mode => <SystemButton key={mode} label={headingTitle(artistSongTitles[mode])}
                selected={mode === kind} width={mode === 'most-listened' ? 272 : 228} onPress={() => setKind(mode)} />)
                : <Text accessibilityRole="header" style={type.section}>Top Songs</Text>}
            </View>
            <SongColumns key={kind} artistId={artist.id} songs={songs} blocked={blocked} onPlay={start => play(false, start)}
              onSeeAll={() => open('songs', songsId(kind, artist.id))}
              state={songState} />
          </View> : null}
        </View> : null}
        {groups.map(group => {
          const items = group.albums.slice(0, shelfLimit).map(album => dim(releaseTile(album, group.key, link, artist.id, blocked)));
          const more = group.total > items.length;
          return <DetailShelf<Collection | null> key={group.key} title={headingTitle(group.title)} items={more ? [...items, null] : items}
            keyOf={item => item?.key ?? 'see-all'}
            render={item => item ? <CollectionLockup item={item} menu={menu} />
              : <SeeAllTile size={tv.tile} onPress={() => open('releases', releasesId(artist.id, group.key))} />} />;
        })}
        {artist.similar.length > 0 && <DetailShelf title="Similar Artists" items={artist.similar.map(similar => artistCollection(similar, link))}
          keyOf={item => item.key} render={item => <CollectionLockup item={item} menu={menu} size={220} />} />}
        {artist.bio ? <TextCard title="About" label={`About ${artist.name}`} text={artist.bio} /> : null}
        {!artist.topTracks.length && !groups.length && !artist.similar.length && <Text style={styles.note}>
          {artist.detailPending ? 'Still gathering this artist’s music…' : 'The server has no music by this artist yet.'}
        </Text>}
      </>}
    </Animated.ScrollView>
    <OfflineMark />
  </View>;
}

/**
 * The artist's picture across the screen, darkened toward the page so the name and shelves
 * over it stay legible; as the page scrolls it blurs, as the system's artist pages do.
 */
function ArtistBackdrop({ image, scroll }: { image: ArtworkInfo; scroll: Animated.Value }) {
  const sharp = useArtworkImage(image, 1920);
  const blurred = useArtworkImage(image, 480);
  const blur = scroll.interpolate({ inputRange: [0, 420], outputRange: [0, 1], extrapolate: 'clamp' });
  return <View style={StyleSheet.absoluteFill} pointerEvents="none">
    <View style={[StyleSheet.absoluteFill, { backgroundColor: image.color ?? colors.background }]} />
    {sharp && <Image source={sharp.source} placeholder={sharp.placeholder} contentFit="cover" contentPosition="top" transition={200}
      cachePolicy="memory-disk" style={StyleSheet.absoluteFill} />}
    {blurred && <Animated.View style={[StyleSheet.absoluteFill, { opacity: blur }]}>
      <Image source={blurred.source} contentFit="cover" contentPosition="top" blurRadius={40} cachePolicy="memory-disk" style={StyleSheet.absoluteFill} />
      <View style={[StyleSheet.absoluteFill, styles.dimmer]} />
    </Animated.View>}
    <LinearGradient colors={['transparent', 'rgba(0,0,0,0.24)', 'rgba(0,0,0,0.58)', 'rgba(8,8,12,0.8)', 'rgba(8,8,12,0.97)']}
      locations={[0.16, 0.34, 0.5, 0.67, 1]} style={StyleSheet.absoluteFill} />
    <LinearGradient colors={['rgba(0,0,0,0.55)', 'rgba(0,0,0,0)']} start={{ x: 0, y: 0 }} end={{ x: 0.6, y: 0 }} style={StyleSheet.absoluteFill} />
  </View>;
}

/** Only the song columns scroll sideways, keeping the mode controls and newest release in place. */
function SongColumns({ artistId, songs, blocked, onPlay, onSeeAll, state }: {
  artistId: string; songs?: readonly TrackSummary[]; blocked: boolean; onPlay: (start: number) => void; onSeeAll: () => void; state: ReactNode;
}) {
  const { restartIfCurrent } = usePlaybackActions();
  const menuOptions = useMemo(() => ({ artist: artistId }), [artistId]);
  const items = useMemo(() => topRow(null, songs ?? []), [songs]);
  const render = useCallback(({ item }: { item: TopRowItem }) => {
    if (item.kind === 'all') return <SeeAllTile size={200} height={topRowHeight} onPress={onSeeAll}
      label={`All ${songCountSentence(songs?.length ?? 0)}`} />;
    if (item.kind !== 'songs') return null;
    return <View style={styles.songColumn}>
      {item.tracks.map((track, index) => <SongCard key={track.id} track={track} compact width={cardWidth} forceDim={blocked} menuOptions={menuOptions}
        subtitle={track.album ? track.album.title : track.artistCredit}
        onPress={() => { if (!blocked && !restartIfCurrent(track.id)) onPlay(item.start + index); }} />)}
    </View>;
  }, [blocked, menuOptions, onPlay, onSeeAll, restartIfCurrent, songs?.length]);
  if (!items.length) return <View style={styles.songState}>{state}</View>;
  return <FlatList horizontal data={items} renderItem={render} keyExtractor={item => item.key} showsHorizontalScrollIndicator={false}
    contentContainerStyle={styles.songContent} removeClippedSubviews={false} />;
}

/** The newest release as a wide card: its cover, when it came out, its title and how many songs. */
function LatestCard({ album, collection, onPress }: { album: AlbumSummary; collection: Collection; onPress: () => void }) {
  const menu = useCollectionMenu()(collection);
  const [active, setActive] = useState(false);
  return <View>
    <Text accessibilityRole="header" style={[styles.rowTitle, active && styles.awake]}>Latest Release</Text>
    <Menu actions={menu.actions} onAction={menu.onAction} title={album.title}>
      <Focusable accessibilityLabel={`Latest release, ${album.title}`} onFocusChange={setActive} onPress={onPress} scale={1.04} liftStyle={styles.latestLift}>
        {({ focused }) => <View style={[styles.latest, focused && styles.latestFocused]}>
          <Artwork artwork={album.artwork} size={topRowHeight} radius={0} focusEffect={false} dim={collection.dim} />
          <View style={styles.latestWords}>
            <Text style={styles.latestType}>{albumTypeLabel(album.type)}</Text>
            <Text style={styles.latestTitle} numberOfLines={2}>{album.title}</Text>
            <Text style={styles.latestFacts} numberOfLines={2}>{[album.trackCount ? songCountSentence(album.trackCount) : null, album.year].filter(Boolean).join(' · ')}</Text>
          </View>
        </View>}
      </Focusable>
    </Menu>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1, overflow: 'visible' },
  content: { paddingBottom: 120 },
  hero: { justifyContent: 'flex-end', paddingHorizontal: tv.gutter, paddingBottom: 30 },
  name: { ...type.largeTitle, fontWeight: '800', letterSpacing: -1, textShadowColor: 'rgba(0,0,0,0.35)', textShadowRadius: 18 },
  facts: { ...type.callout, color: 'rgba(255,255,255,0.78)', marginTop: 6 },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 24, marginTop: 28 },
  loading: { marginTop: 40 },
  note: { ...type.body, color: colors.secondary, marginHorizontal: tv.gutter, marginTop: 20 },
  dimmer: { backgroundColor: 'rgba(14,14,16,0.45)' },
  topRow: { flexDirection: 'row', paddingLeft: tv.gutter, gap: rowGap, marginBottom: tv.shelfGap - 20 },
  songs: { flex: 1, marginLeft: -20 },
  modes: { height: 72, paddingLeft: 20, flexDirection: 'row', alignItems: 'center', gap: 20 },
  songContent: { paddingLeft: 20, paddingRight: tv.gutter, gap: rowGap, paddingVertical: 20 },
  songState: { minHeight: topRowHeight, paddingHorizontal: 20, justifyContent: 'center' },
  empty: { ...type.body, color: colors.secondary },
  rowTitle: { ...type.section, height: 72, lineHeight: 72, marginBottom: 20 },
  awake: { color: colors.text },
  songColumn: { gap: rowGap },
  latestLift: { borderRadius: 18 },
  latest: { width: latestWidth, height: topRowHeight, flexDirection: 'row', borderRadius: 18, overflow: 'hidden', backgroundColor: colors.platter },
  latestFocused: { backgroundColor: 'rgba(255,255,255,0.26)' },
  latestWords: { flex: 1, justifyContent: 'center', paddingHorizontal: 24, gap: 6 },
  latestType: { ...type.caption },
  latestTitle: { ...type.headline, fontSize: 34 },
  latestFacts: { ...type.subhead },
  blockedBanner: {
    marginHorizontal: tv.gutter, marginBottom: tv.shelfGap, padding: 32, borderRadius: 20,
    backgroundColor: colors.platter, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 32,
  },
  blockedText: { flex: 1, gap: 6 },
  blockedTitle: { ...type.headline, color: colors.text },
  blockedBody: { ...type.body, color: colors.secondary },
});
