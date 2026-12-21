import { albumTypeLabel, canFetch, isArtistBlocked, plural } from '@squirmy/client-core';
import type { AlbumSummary, ArtistDetail, Artwork as ArtworkInfo, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useMemo, useRef } from 'react';
import { ActivityIndicator, Alert, Animated, FlatList, StyleSheet, Text, TVFocusGuideView, View } from 'react-native';
import { releaseGroups } from '../../data/artists';
import { useArtworkImage } from '../../data/artwork';
import { useLibraryActions, useLiked, useLikeFailure } from '../../data/library';
import { useArtist } from '../../data/queries';
import { useAvailability } from '../../downloads/DownloadsProvider';
import { playActions } from '../../library/albumActions';
import { besideArtist } from '../../library/collectionMenu';
import { useCapabilities } from '../../library/capabilities';
import { reportQueued } from '../../library/queued';
import { artistFacts } from '../../library/artistFacts';
import { heartButton } from '../../library/heart';
import { blockedArtistBody, blockedArtistTitle } from '../../library/pageText';
import { pageHref } from '../../library/links';
import { albumCollection, artistCollection, useCollectionDim, type Collection } from '../../library/shared';
import { usePlaybackActions } from '../../playback';
import { Artwork } from '../Artwork';
import { SystemButton } from '../Button';
import { CollectionLockup } from '../CollectionLockup';
import { Focusable } from '../Focusable';
import { Menu } from '../Menu';
import { rowsMenu, useCollectionMenu, useOwnPlaylists } from '../menus';
import { Backdrop, QueryPageState } from '../Page';
import { useNavigate } from '../routes';
import { compactCardHeight, SongCard } from '../screens/ResultCard';
import { OfflineMark } from '../OfflineMark';
import { Shelf } from '../Shelf';
import { TextCard } from '../TextCard';
import { colors, tv, type } from '../theme';
import { latestRelease, shelfLimit, topRow, type TopRowItem } from './artistShelves';
import { releasesId, songsId } from '../../library/pageIds';
import { releaseTile } from '../../library/releaseTile';
import { similarSongsId } from '../../library/similarSongs';
import { SeeAllTile } from './SeeAllTile';

/** Where the name sits over the artist's picture, as the system's music app sets it. */
const heroHeight = 730;
const plainHeroHeight = 420;
const cardWidth = 560;
const rowGap = 40;
const topRowHeight = compactCardHeight * 2 + rowGap;

/**
 * An artist, as the system's music app lays one out: their picture across the screen with the
 * name over it, Play (their top songs), Shuffle and the heart; then their newest
 * release beside their top songs, their discography a shelf per heading, similar artists, and
 * About. The picture blurs behind the shelves as the page scrolls. An artist the server is
 * still filling in is asked for again until it is done, as on the phone.
 */
export function ArtistPage({ id }: { id: string }) {
  const artist = useArtist(id);
  if (!artist.data) return <QueryPageState query={artist} what="this artist" />;
  return <ArtistBody artist={artist.data} placeholder={artist.isPlaceholderData} />;
}

function ArtistBody({ artist, placeholder }: { artist: ArtistDetail; placeholder: boolean }) {
  const actions = usePlaybackActions();
  const capabilities = useCapabilities();
  const { canPlay, offline, viewer } = useAvailability();
  const liked = useLiked('artist', artist.id, artist.liked);
  const likeFailure = useLikeFailure('artist', artist.id);
  const { setLiked, setArtistBlocked } = useLibraryActions();
  const { tab, open } = useNavigate();
  const menu = useCollectionMenu();
  const dim = useCollectionDim();
  const link = useCallback((page: Parameters<typeof pageHref>[1], to: string) => pageHref(tab, page, to), [tab]);
  const scroll = useRef(new Animated.Value(0)).current;
  const blocked = Boolean(artist.blocked) || isArtistBlocked(artist.id, viewer);
  const top = artist.topTracks;
  const groups = useMemo(() => releaseGroups(artist), [artist]);
  const latest = useMemo(() => latestRelease(groups), [groups]);
  const context = useMemo((): PlaybackContext => ({ type: 'artist', id: artist.id, title: artist.name }), [artist.id, artist.name]);
  const play = useCallback((shuffle: boolean, start?: number) => {
    if (blocked) return;
    actions.playTracks(top, { start, shuffle, context });
  }, [actions, blocked, context, top]);
  const playable = !blocked && top.some(canPlay);
  const block = () => Alert.alert(`Block ${artist.name}?`, blockedArtistBody(artist.name), [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Block artist', style: 'destructive', onPress: () => void setArtistBlocked(artist.id, true, artist.name) },
  ]);
  const more = playActions(playable, {
    play,
    enqueue: placement => {
      if (actions.enqueue(top, placement)) reportQueued(artist.name, placement);
    },
  }).slice(2);
  if (capabilities.blocks) more.push({ title: `Block ${artist.name}`, icon: 'nosign', destructive: true, onPress: block });
  const heart = heartButton(liked, artist.name, likeFailure);
  const facts = artistFacts(artist, { blocked, placeholder, viewer });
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
          {!placeholder && <SystemButton icon={heart.icon} tint={heart.failed ? colors.danger : heart.selected ? colors.accent : undefined}
            accessibilityLabel={heart.label} onPress={() => setLiked('artist', artist.id, !liked, artist.name)} />}
          {!placeholder && !offline && !blocked && capabilities.similarArtist && (playable || artist.ownedReleaseCount > 0 || (canFetch(viewer) && artist.releaseCount > 0)) && (
            <SystemButton icon="waveform" accessibilityLabel="Similar songs" onPress={() => open('songs', similarSongsId('artist', artist.id))} />
          )}
          {!placeholder && !offline && !blocked && more.length > 0 && (
            <SystemButton icon="ellipsis" accessibilityLabel={`More options for ${artist.name}`} menu={rowsMenu(more)} />
          )}
        </View>
      </View>
      {blocked && (
        <TVFocusGuideView autoFocus hasTVPreferredFocus={!offline} style={styles.blockedBanner}>
          <View style={styles.blockedText}>
            <Text style={styles.blockedTitle}>{blockedArtistTitle}</Text>
            <Text style={styles.blockedBody}>{blockedArtistBody(artist.name)}</Text>
          </View>
          <SystemButton label="Unblock artist" icon="nosign" prominent disabled={offline} onPress={() => void setArtistBlocked(artist.id, false, artist.name)} />
        </TVFocusGuideView>
      )}
      {placeholder ? <ActivityIndicator style={styles.loading} color={colors.secondary} /> : <>
        {(latest || top.length > 0) && <View style={styles.topRow}>
          {latest && <View>
            <Text accessibilityRole="header" style={styles.rowTitle}>Latest Release</Text>
            <LatestCard album={latest} collection={dim(besideArtist(blocked ? { ...albumCollection(latest, link), dim: true } : albumCollection(latest, link), artist.id))}
              onPress={() => open('album', latest.id)} />
          </View>}
          {top.length > 0 && <TopSongs artistId={artist.id} top={top} blocked={blocked} onPlay={start => play(false, start)}
            onSeeAll={() => open('songs', songsId('top', artist.id))} onOpenAlbum={albumId => open('album', albumId)} />}
        </View>}
        {groups.map(group => {
          const items = group.albums.slice(0, shelfLimit).map(album => dim(releaseTile(album, group.key, link, artist.id, blocked)));
          const more = group.total > items.length;
          return <Shelf<Collection | null> key={group.key} title={group.title} items={more ? [...items, null] : items}
            keyOf={item => item?.key ?? 'see-all'}
            render={item => item ? <CollectionLockup item={item} menu={menu} />
              : <SeeAllTile size={tv.tile} onPress={() => open('releases', releasesId(artist.id, group.key))} />} />;
        })}
        {artist.similar.length > 0 && <Shelf title="Similar Artists" items={artist.similar.map(similar => artistCollection(similar, link))}
          keyOf={item => item.key} render={item => <CollectionLockup item={item} menu={menu} size={220} />} />}
        {artist.bio ? <TextCard title="About" label={`About ${artist.name}`} text={artist.bio} /> : null}
        {!top.length && !groups.length && !artist.similar.length && <Text style={styles.note}>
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
    <LinearGradient colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.25)', 'rgba(14,14,16,0.92)']} locations={[0.3, 0.55, 1]} style={StyleSheet.absoluteFill} />
    <LinearGradient colors={['rgba(0,0,0,0.55)', 'rgba(0,0,0,0)']} start={{ x: 0, y: 0 }} end={{ x: 0.6, y: 0 }} style={StyleSheet.absoluteFill} />
  </View>;
}

/** Keep the heading and latest release in place as focus moves through the song columns. */
function TopSongs({ artistId, top, blocked, onPlay, onSeeAll, onOpenAlbum }: {
  artistId: string; top: readonly TrackSummary[]; blocked: boolean; onPlay: (start: number) => void; onSeeAll: () => void;
  onOpenAlbum: (id: string) => void;
}) {
  const items = useMemo(() => topRow(top), [top]);
  const { restartIfCurrent } = usePlaybackActions();
  const { canPlay } = useAvailability();
  // On the artist's own page their songs' menus offer neither Go to artist nor Block artist for them.
  const menuOptions = useMemo(() => ({ artist: artistId }), [artistId]);
  const render = useCallback(({ item }: { item: TopRowItem }) => {
    if (item.kind === 'all') return <SeeAllTile size={200} height={topRowHeight} onPress={onSeeAll} label={`All ${plural(top.length, 'song')}`} />;
    return <View style={styles.songColumn}>
      {item.tracks.map((track, index) => <SongCard key={`${track.id}:${item.start + index}`} track={track} compact width={cardWidth} forceDim={blocked} menuOptions={menuOptions}
        subtitle={track.album ? track.album.title : track.artistCredit}
        // The song playing (or paused) restarts from the beginning; an unplayable one opens its album.
        onPress={() => {
          if (blocked) return;
          if (!canPlay(track)) {
            if (track.album) onOpenAlbum(track.album.id);
            return;
          }
          if (!restartIfCurrent(track.id)) onPlay(item.start + index);
        }} />)}
    </View>;
  }, [blocked, canPlay, menuOptions, onOpenAlbum, onPlay, onSeeAll, restartIfCurrent, top.length]);
  return <View style={styles.topSongs}>
    <Text accessibilityRole="header" style={styles.rowTitle}>Top Songs</Text>
    <TVFocusGuideView autoFocus>
      <FlatList horizontal data={items} renderItem={render} keyExtractor={item => item.key} showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.topRowContent} style={styles.visible} removeClippedSubviews={false} />
    </TVFocusGuideView>
  </View>;
}

/** The newest release as a wide card: its cover, when it came out, its title and how many songs. */
function LatestCard({ album, collection, onPress }: { album: AlbumSummary; collection: Collection; onPress: () => void }) {
  const playlists = useOwnPlaylists();
  const menu = useCollectionMenu()(collection, playlists);
  return <Menu actions={menu.actions} onAction={menu.onAction} title={album.title}>
    <Focusable accessibilityLabel={`Latest release, ${album.title}`} onPress={onPress} scale={1.04} liftStyle={styles.latestLift}>
      {({ focused }) => <View style={[styles.latest, focused && styles.latestFocused]}>
        <Artwork artwork={album.artwork} size={topRowHeight} radius={0} focusEffect={false} dim={collection.dim} />
        <View style={styles.latestWords}>
          {album.year ? <Text style={styles.latestYear}>{album.year}</Text> : null}
          <Text style={styles.latestTitle} numberOfLines={2}>{album.title}</Text>
          <Text style={styles.latestFacts} numberOfLines={1}>{[albumTypeLabel(album.type), album.trackCount ? plural(album.trackCount, 'song') : null].filter(Boolean).join(' · ')}</Text>
        </View>
      </View>}
    </Focusable>
  </Menu>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1, overflow: 'visible' },
  content: { paddingBottom: 120 },
  visible: { overflow: 'visible' },
  hero: { justifyContent: 'flex-end', paddingHorizontal: tv.gutter, paddingBottom: 30 },
  name: { ...type.largeTitle, fontWeight: '800', letterSpacing: -1, textShadowColor: 'rgba(0,0,0,0.35)', textShadowRadius: 18 },
  facts: { ...type.callout, color: 'rgba(255,255,255,0.78)', marginTop: 6 },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 24, marginTop: 28 },
  loading: { marginTop: 40 },
  note: { ...type.body, color: colors.secondary, marginHorizontal: tv.gutter, marginTop: 20 },
  dimmer: { backgroundColor: 'rgba(14,14,16,0.45)' },
  topRow: { flexDirection: 'row', paddingLeft: tv.gutter, gap: rowGap, marginBottom: tv.shelfGap },
  // Half the gap for the leftmost song's focus lift, then clip before the latest release.
  topSongs: { flex: 1, overflow: 'hidden', marginLeft: -rowGap / 2, paddingLeft: rowGap / 2, paddingBottom: 20 },
  topRowContent: { paddingRight: tv.gutter, gap: rowGap },
  rowTitle: { ...type.section, marginBottom: 32 },
  songColumn: { gap: rowGap },
  latestLift: { borderRadius: 18 },
  latest: { width: cardWidth, height: topRowHeight, flexDirection: 'row', borderRadius: 18, overflow: 'hidden', backgroundColor: colors.platter },
  latestFocused: { backgroundColor: 'rgba(255,255,255,0.26)' },
  latestWords: { flex: 1, justifyContent: 'center', paddingHorizontal: 24, gap: 6 },
  latestYear: { ...type.caption },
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
