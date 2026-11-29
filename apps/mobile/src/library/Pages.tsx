import type { AlbumDetail, AlbumSummary, ArtistDetail, Artwork, HistoryItem, HomeSection, MixDetail, MixSeed, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { albumNote, ARTIST_BLOCKED_LABEL, audioQualityLabel, artistAvailabilityNote, canFetch, formatReleaseDate, isArtistBlocked, relatedAlbums, releaseSubtitle, songCountLabel } from '@squirmy/client-core';
import { LinearGradient } from 'expo-linear-gradient';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, Share, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, {
  Extrapolation, interpolate, interpolateColor, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useScrollOffset, useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useAccount, useSignedInApi, useWantlistEnabled, type Api } from '../account/AccountProvider';
import { awaitsTrackList, trackListWaitMs } from '../data/albums';
import { fallbackTint } from '../data/color';
import { isNotFound } from '../data/errors';
import { useLibraryActions, useLiked, useLikeFailure, usePlaylistActions, usePlaylistFailure, useWanted, useWantFailure } from '../data/library';
import { appearsOnKey, artistPlaceholder, isArtistSectionKey, releaseGroups } from '../data/artists';
import { useAlbum, useArtist, useArtistReleases, useGenreAlbums, useHistory, useHome, useLikedTracks, useMix, usePlaylist, useSimilarMix } from '../data/queries';
import type { BrowseProps } from '../Library';
import { useRealtime } from '../data/realtime';
import { useShareItem, type ShareLinkTarget } from './shareLink';
import {
  useAvailability, useDownloadActions, useDownloadedAlbum, useDownloadedArtist, useDownloadedLikes, useDownloadedPlaylist,
} from '../downloads/DownloadsProvider';
import { albumCollectionId, artistCollectionId, likedId as likedDownloadId, playlistCollectionId } from '../downloads/model';
import { announce, useBriefFailures } from '../inlineFeedback';
import { usePlaybackActions } from '../playback';
import { ArtworkBackdrop, useBackdrop } from '../ArtworkBackdrop';
import { useClaimEdgeColor } from '../edgeColor';
import { ArtworkSurface, createThemedStyles, radii, useColors } from '../theme';
import { Icon } from '../ui';
import { AlbumNavButton, AlbumPlaybackButtons, BrowseBackButton, type AlbumNavProps, type AlbumPlaybackProps } from './AlbumButtons';
import { AlbumMetadata, type AlbumMetadataProps } from './AlbumMetadata';
import { CollectionGridRow } from './BrowseControls';
import { useDownloadControl } from './DownloadControl';
import { playAllFailure, radioFailure, wantFailureLabel, wantFailure as wantFailureMessage } from './failures';
import { heartButton } from './heart';
import {
  albumCollection, albumTypeLabels, artistCollection, CollectionCover, CollectionRail, EmptyState, FailureLine, gridColumns, gutter, likedCollection, nearEnd, songListInset,
  mixCollection, OfflineBadge, playlistCollection,
  QueryState, recentCollection, SectionTitle, tapFeedback, useCollectionDim, type Collection,
} from './shared';
import { albumPlaylistSheet, useCollectionActions } from './collectionActions';
import { albumActions, albumMixAvailable, playActions } from './albumActions';
import { similarSongsId, similarSongsSeed } from './similarSongs';
import { useVersionPick } from './useVersionPick';
import { versionFailure, versionsButton } from './versions';
import { confirmQueued } from './queued';
import { uniqueTracks } from './loadAll';
import { useStartGuard } from './pending';
import { displayFontScale, isAccessibilitySize, secondaryFontScale } from '../fontScale';
import { albumQuality } from './albumQuality';
import { scrollEdgeFade } from '../edgeFade';
import { ScrollEdge } from '../ScrollEdge';
import { LongSongList, SongList, type SongListProps } from './SongList';
import { besideArtist } from './collectionMenu';
import { chunk } from './rows';
import { usePlayAll } from './usePlayAll';
import { ZoomTarget } from './ZoomLink';

const albumNavSize = 44;
/** Space between Similar songs columns. */
const similarGap = 14;
/** Rows drawn per batch, and screens' worth kept around the visible part, by long song lists. */
const listBatch = 14;
const listWindow = 7;
const gridRowKey = (row: readonly Collection[]) => row[0]!.key;

export type PageProps = BrowseProps & { id: string; onBack: () => void };

/** Tiles in a discography rail before "See all"; the rest open on a page of their own. */
const railLimit = 20;
/** Songs in a page's song section before "See all". */
const songLimit = 5;

type DetailProps = {
  item: Collection;
  tint: string | null;
  title: string;
  artist?: string;
  artistLinks?: AlbumMetadataProps['artistLinks'];
  info: string;
  buttons?: AlbumPlaybackProps['actions'];
  nav: readonly (AlbumNavProps | false)[];
  /** A line under the buttons, such as the download's progress. */
  status?: ReactNode;
  /** A playlist's description, under the header. An album's and an artist's come after their music. */
  description?: string | null;
  onBack: () => void;
  onEndReached?: () => void;
  bottomInset: number;
  /** Shown under the header; with `songs`, above its rows. */
  children?: ReactNode;
  /** A long list of songs (`LongSongList`), drawn as it scrolls into view rather than all at once. */
  songs?: { props: SongListProps; footer?: ReactElement | false };
  /**
   * The cover whose colours fill the page behind everything (`ArtworkBackdrop`), still as it
   * scrolls; the page's text takes the artwork palette. Without it the page is the app's
   * background under the collection's tint. Not with `songs`, a native list it cannot go in.
   */
  backdrop?: Artwork | null;
  /** Lines under the facts, such as the quality and the song count. With them the title block sits beside the cover. */
  details?: ReactNode;
};

/**
 * The page a collection zooms open into: its cover over the collection's tint, the title,
 * the play buttons, and the content below. Scrolling past the cover blurs the status bar;
 * the content scrolls on under the floating buttons, with no bar behind them.
 */
function DetailPage(props: DetailProps) {
  // The backdrop's palette reaches everything on the page, the floating buttons included.
  return props.backdrop !== undefined && !props.songs
    ? <ArtworkSurface><DetailPageContent {...props} /></ArtworkSurface>
    : <DetailPageContent {...props} />;
}

function DetailPageContent({
  item, tint, title, artist, artistLinks, info, buttons, nav, status, description, onBack, onEndReached, bottomInset, children, songs, backdrop, details,
}: DetailProps) {
  const colors = useColors();
  const styles = useStyles();
  const { top } = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  // The backdrop is drawn inside the page's scroll view; a long list of songs is a native list it cannot go in.
  const onArtwork = backdrop !== undefined && !songs;
  const backdropColors = useBackdrop(backdrop);
  // The screen's edges fade into the backdrop at the top and under the tab bar, not into black.
  useClaimEdgeColor(onArtwork ? backdropColors.bottom : null);
  // Beside the cover the title block gets a little under half the width; at accessibility
  // text sizes that is too narrow for a word, so the block goes back under the cover.
  const beside = details !== undefined && !isAccessibilitySize(fontScale);
  const scrollOffset = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler(event => {
    scrollOffset.value = event.contentOffset.y;
    if (onEndReached && nearEnd(event)) scheduleOnRN(onEndReached);
  });
  // Leave the gradient uninterrupted until the artwork approaches the status bar. Only the
  // opacity changes as the page scrolls, on the UI thread; the edge itself is static.
  const edgeStyle = useAnimatedStyle(() => ({
    opacity: interpolate(scrollOffset.value, [albumNavSize, albumNavSize + 20], [0, 1], Extrapolation.CLAMP),
  }));
  // The backdrop moves with the scroll view's content; this moves it back, on the UI thread in the same frame.
  const backdropStyle = useAnimatedStyle(() => ({ transform: [{ translateY: scrollOffset.value }] }));
  // Fill whatever an overscroll shows above the header with its tint.
  const overscrollStyle = useAnimatedStyle(() => {
    const visible = -scrollOffset.value;
    return { transform: [{ translateY: visible > 0 ? visible + 1 : 0 }] };
  });
  const artSize = beside ? Math.min(220, Math.floor((width - gutter * 2) * 0.46)) : Math.min(238, Math.floor(width * 0.60));
  const artRadius = item.round ? artSize / 2 : beside ? radii.largeCover : radii.heroCover;
  const headerColor = tint && !onArtwork ? interpolateColor(colors.albumTint, [0, 1], [colors.background, tint], 'RGB', { gamma: 1 }) : colors.background;
  // The shadow needs the cover's shape and an opaque fill to be drawn efficiently.
  const cover = <ZoomTarget style={StyleSheet.flatten([styles.art, beside && styles.besideArt, { borderRadius: artRadius }])}>
    <CollectionCover item={item} size={artSize} radius={artRadius} />
  </ZoomTarget>;
  const metadata = <AlbumMetadata title={title} artist={artist} artistLinks={artistLinks} info={info} beside={beside}
    details={details && <View style={beside ? styles.besideDetails : styles.centeredDetails}>{details}</View>} />;
  const header = <>
    <View style={[styles.header, { paddingTop: top + albumNavSize + (beside ? 18 : 12) }]}>
      {tint && !onArtwork && <LinearGradient pointerEvents="none" colors={[headerColor, colors.background]}
        locations={[0, 1]} style={StyleSheet.absoluteFill} />}
      {beside ? <View style={styles.besideRow}>{cover}{metadata}</View> : <>{cover}{metadata}</>}
      {buttons && buttons.length > 0 && <AlbumPlaybackButtons title={title} actions={buttons} />}
      {status}
    </View>
    {description ? <ExpandableText text={description} lines={6} /> : null}
    {children}
  </>;

  // Under the backdrop, its colour: should the backdrop trail a fast scroll by a frame, the edge it leaves shows the same colour.
  return <View style={[styles.page, onArtwork && { backgroundColor: backdropColors.color }]}>
    {/* The native stack finds its content scroll view through the first child. */}
    {songs ? (
      <LongSongList songs={songs.props} header={header} footer={songs.footer} onEndReached={onEndReached} scrollOffset={scrollOffset}
        bottomInset={bottomInset} inset={songListInset} />
    ) : (
      <Animated.ScrollView contentInsetAdjustmentBehavior="never" onScroll={onScroll} scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false}>
        {/* Inside the scroll view, which has to stay the first child, and held still against its scrolling. */}
        {onArtwork && <Animated.View pointerEvents="none" style={[styles.backdrop, { height }, backdropStyle]}>
          <ArtworkBackdrop artwork={backdrop} />
        </Animated.View>}
        {header}
      </Animated.ScrollView>
    )}
    {/* Over the backdrop an overscroll shows the backdrop itself. */}
    {!onArtwork && <Animated.View pointerEvents="none" style={[styles.overscrollFill, { backgroundColor: headerColor }, overscrollStyle]} />}
    <Animated.View pointerEvents="none" style={[styles.status, { height: top + scrollEdgeFade }, edgeStyle]}>
      <ScrollEdge solid={top} fade={scrollEdgeFade} color={onArtwork ? backdropColors.top : undefined} />
    </Animated.View>
    {/* No title here: the header's own, an accessibility header, names the page for VoiceOver. */}
    <View pointerEvents="box-none" style={[styles.nav, { top: top + 6 }]}>
      <View pointerEvents="box-none" style={styles.navStart}><BrowseBackButton onPress={onBack} /><OfflineBadge /></View>
      <View style={styles.navActions}>
        {nav.filter((button): button is AlbumNavProps => Boolean(button)).map(button => <AlbumNavButton key={button.label} {...button} />)}
      </View>
    </View>
  </View>;
}

/**
 * A bio or description cut at `lines`; when it is cut, a tap shows all of it and another cuts it again.
 * `link` sits beside More, such as where a biography comes from.
 */
function ExpandableText({ text, lines, flush, link }: { text: string; lines: number; flush?: boolean; link?: ReactNode }) {
  const styles = useStyles();
  const [expanded, setExpanded] = useState(false);
  const [cut, setCut] = useState(false);
  // No `disabled` for an uncut text: VoiceOver would read it as dimmed. `flush`: under a section title, which spaces it already.
  return <Pressable onPress={cut ? () => { tapFeedback(); setExpanded(!expanded); } : undefined} style={[styles.descriptionBlock, flush && styles.flush]}
    accessibilityRole={cut ? 'button' : 'text'} accessibilityHint={cut ? (expanded ? 'Shows less' : 'Shows the whole text') : undefined}>
    <Text style={styles.description} numberOfLines={expanded ? undefined : lines}>{text}</Text>
    {(cut || link) && <View style={styles.moreRow}>
      {cut && <Text style={styles.moreLabel}>{expanded ? 'Less' : 'More'}</Text>}
      {link}
    </View>}
    {/* The whole text, laid out unseen, to tell whether the visible copy is cut. */}
    <Text style={[styles.description, styles.measure]} onTextLayout={event => setCut(event.nativeEvent.lines.length > lines)}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{text}</Text>
  </Pressable>;
}

/** A page whose data has not arrived: the back button, then loading or the failure. */
function PageFallback({ query, what, onBack }: { query: Parameters<typeof QueryState>[0]['query']; what: string; onBack: () => void }) {
  const styles = useStyles();
  const { top } = useSafeAreaInsets();
  return <View style={[styles.page, { paddingTop: top + 8 }]}>
    <View style={[styles.fallbackNav, styles.navStart]}><BrowseBackButton onPress={onBack} /><OfflineBadge /></View>
    {query.isError || query.isPending
      ? <QueryState query={query} what={what} />
      : <EmptyState icon="music.note" title="Not available" description="Go back to browse your library." />}
  </View>;
}

/** A list of songs under the same heading as the page's other sections, closer to its first row. */
function TrackSection({ title, detail, onSeeAll, children }: { title: string; detail?: string; onSeeAll?: () => void; children?: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.section}>
    <SectionTitle title={title} detail={detail} onPress={onSeeAll} style={styles.trackListTitle} />
    {children && <View style={styles.trackList}>{children}</View>}
  </View>;
}

/** `1,234 songs · 3 hr`; `60+ songs` for a list still to load more pages, whose total would undercount. */
function songCount(tracks: readonly TrackSummary[], durationMs = tracks.reduce((sum, track) => sum + track.durationMs, 0), complete = true) {
  return songCountLabel(tracks.length, { durationMs, complete });
}

function share(message: string) {
  tapFeedback();
  void Share.share({ message }).catch(() => Alert.alert('Sharing unavailable'));
}

/** Share for an album or playlist page: a public link where the server allows it, else its name. */
function useShare() {
  const shareItem = useShareItem();
  return (target: ShareLinkTarget, text: string) => {
    tapFeedback();
    shareItem(target, text);
  };
}

/** True once the page has waited `trackListWaitMs` for the songs of the album `id`. As on web. */
function useOverdue(awaiting: boolean, id: string): boolean {
  const [overdue, setOverdue] = useState<string | null>(null);
  useEffect(() => {
    if (!awaiting) return;
    const timer = setTimeout(() => setOverdue(id), trackListWaitMs);
    return () => clearTimeout(timer);
  }, [awaiting, id]);
  return awaiting && overdue === id;
}

export function AlbumScreen({ id, onBack, onOpen, onTrackMenu, link, bottomInset = 155 }: PageProps) {
  const styles = useStyles();
  const colors = useColors();
  const { query: album, checkAgain } = useAlbum(id);
  const kept = useDownloadedAlbum(id);
  const data = album.data ?? kept;
  const wanted = useWanted(id, data?.wanted);
  const actions = usePlaybackActions();
  const { canPlay, offline, viewer } = useAvailability();
  const download = useDownloadActions();
  const liked = useLiked('album', id, data?.liked);
  const likeFailure = useLikeFailure('album', id);
  const wantFailure = useWantFailure(id);
  const { setLiked, setWanted } = useLibraryActions();
  const wantlist = useWantlistEnabled();
  const shareAlbum = useShare();
  const control = useDownloadControl(albumCollectionId(id), data?.title ?? '',
    album.data?.discs.flatMap(disc => disc.tracks), () => download.album(album.data!));
  const [checking, setChecking] = useState(false);
  // The server is still looking up the songs; before its first answer the page has only the tile's summary.
  const lookingUp = !album.isPlaceholderData && awaitsTrackList(album.data);
  const awaiting = album.isPlaceholderData || lookingUp;
  // After a minute of looking the page says the songs are late, and offers to check again.
  const overdue = useOverdue(lookingUp, id);
  // The lead artist's discography, for other versions and "More by" under the songs, as on web; asked once the album is here.
  const leadId = album.data?.artists[0]?.id;
  const lead = useArtist(leadId ?? '', { enabled: Boolean(leadId), poll: false });
  const leadData = lead.isPlaceholderData ? undefined : lead.data;
  const related = useMemo(() => data ? relatedAlbums(data, leadData) : { versions: [], more: [] }, [data, leadData]);
  const pickVersion = useVersionPick();
  const versionPicks = useStartGuard();
  // A pick the server refused says so on the Versions button and under the buttons for a few
  // seconds, as a radio that didn't start does; the menu opens again to try again.
  const versionFailures = useBriefFailures<true>();
  // Songs like the album, under its own: the album's Similar songs mix, made by the server at most once a day.
  const similar = useSimilarMix({ type: 'album', id }, {
    enabled: Boolean(album.data && !album.isPlaceholderData && !offline && albumMixAvailable(album.data, viewer)),
  });
  if (!data) return <PageFallback query={album} what="this album" onBack={onBack} />;
  const tracks = data.discs.flatMap(disc => disc.tracks);
  const context: PlaybackContext = { type: 'album', id: data.id, title: data.title };
  const play = (shuffle?: boolean, start?: number) => {
    tapFeedback();
    actions.playTracks(tracks, { start, shuffle, context });
  };
  const checkNow = async () => {
    tapFeedback();
    setChecking(true);
    try {
      await checkAgain();
    } finally {
      setChecking(false);
    }
  };
  const playable = tracks.some(canPlay);
  // The wantlist is for music this viewer can't play; for someone who may fetch music nothing is.
  const unavailable = !awaiting && !playable;
  // Added and removed alike, worded as on web. A refused change was set back; for a few seconds
  // the button says so, and a tap sends it again.
  const wantButton = offline || !wantlist || !unavailable ? [] : [{
    ...wantFailure === undefined
      ? { label: wanted ? 'Remove from wantlist' : 'Add to wantlist', symbol: wanted ? 'star.fill' : 'star' }
      : { label: wantFailureLabel(wantFailure), symbol: 'exclamationmark.circle', failed: true, spoken: wantFailureMessage(wantFailure, data.title) },
    onPress: () => {
      tapFeedback();
      setWanted('album', data.id, !wanted, data.title);
    } }];
  // No Play or Shuffle: a song plays from its row, and the whole album from the ⋯ menu.
  const buttons: AlbumPlaybackProps['actions'] = wantButton;

  const artistLinks = data.artists.map(artist => ({ name: artist.name, open: () => { tapFeedback(); onOpen(link('artist', artist.id)); } }));
  // The ⋯ menu, as on web: what the buttons do, then the queue, a playlist, the library, the
  // artists, and Share. The placeholder does not know the songs or whether it is saved.
  const menu = albumActions({
    plays: playable, offline, songsKnown: !album.isPlaceholderData && tracks.length > 0, artists: data.artists, share: true,
    saved: album.isPlaceholderData ? undefined : { liked, failed: likeFailure !== undefined },
    want: wantButton.length ? { wanted, failed: wantFailure !== undefined } : undefined,
  }, {
    play: shuffle => play(shuffle),
    enqueue: placement => {
      actions.enqueue(tracks, placement);
      confirmQueued(placement);
    },
    openSimilar: albumMixAvailable(data, viewer) ? () => onOpen(link('songs', similarSongsId('album', data.id))) : undefined,
    addToPlaylist: () => onOpen(albumPlaylistSheet(data.id)),
    setSaved: saved => setLiked('album', data.id, saved, data.title),
    setWanted: want => setWanted('album', data.id, want, data.title),
    goToArtist: index => onOpen(link('artist', data.artists[index]!.id)),
    share: () => shareAlbum({ kind: 'album', id: data.id, title: data.title }, `${data.title} · ${data.artistCredit}`),
  });

  // Which edition plays by default, for every song of the album. The page is read again with the
  // pick, whose edition may list other songs; the songs already loaded to play are loaded again.
  const versionFailed = versionFailures.failures.has('version');
  const chooseVersion = (versionId: string | null) => {
    tapFeedback();
    versionFailures.drop('version');
    versionPicks.run('version', () => pickVersion('album', data.id, versionId).catch(() => {
      versionFailures.fail('version', true);
      announce(versionFailure(data.title));
    }));
  };
  // Only from the server's answer, never from a download kept offline: the versions are the server's.
  const versions = album.data && !album.isPlaceholderData && !offline
    ? versionsButton(album.data, { busy: versionPicks.pending('version'), failed: versionFailed }, chooseVersion) : false;

  const quality = album.isPlaceholderData ? null : albumQuality(data);
  const note = albumNote(data, viewer);
  return <DetailPage item={albumCollection(data, link)} tint={data.artwork?.color ?? fallbackTint} backdrop={data.artwork} title={data.title}
    artist={data.artistCredit} artistLinks={artistLinks}
    // "Album" goes without saying on an album's page; a single, an EP or a live record says what it is.
    info={[data.type !== 'album' && albumTypeLabels[data.type], data.genres[0], data.year].filter(Boolean).join(' · ')}
    details={<>
      {quality && <View style={styles.detailLine} accessible accessibilityLabel={audioQualityLabel(quality)}>
        <Icon name="waveform" size={13} color={colors.muted} />
        <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.detailText}>{audioQualityLabel(quality)}</Text>
      </View>}
      {note && <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.detailText}>{note}</Text>}
      {tracks.length > 0 && <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.songCount}
        accessibilityLabel={songCount(tracks, data.durationMs)}>{songCount(tracks, data.durationMs).toUpperCase()}</Text>}
    </>}
    buttons={buttons} status={<>{control.status}{versionFailed && <FailureLine message={versionFailure(data.title)} />}</>}
    nav={[
      // The heart saves the album to the library. The placeholder does not know whether it is saved.
      !album.isPlaceholderData && { ...heartButton(liked, data.title, likeFailure),
        onPress: () => { tapFeedback(); setLiked('album', data.id, !liked, data.title); } },
      control.nav,
      versions,
      { icon: 'ellipsis', label: `More options for ${data.title}`, menu },
    ]}
    onBack={onBack} bottomInset={bottomInset}>
    {/* The songs first, as on web; then what the record's back says, and any description. The header counts them. */}
    <View style={styles.albumTracks}>
      {tracks.length ? <AlbumDiscs discs={data.discs} album={data} onPlay={start => play(undefined, start)} onTrackMenu={track => onTrackMenu(track)} />
        : awaiting && !overdue ? <View style={styles.lookingUp} accessible accessibilityLabel="Looking up the songs">
          <ActivityIndicator color={colors.muted} />
          <Text style={styles.lookingUpText}>Looking up the songs…</Text>
        </View>
          : overdue ? <EmptyState icon="music.note" title="Still looking for the songs"
            description="This is taking longer than usual. They will show up here when they arrive."
            action={{ title: 'Check again', onPress: () => void checkNow(), busy: checking }} />
            : <EmptyState icon="music.note" title="No songs listed" description="The server doesn’t know this album’s songs yet."
              action={offline ? undefined : { title: 'Check again', onPress: () => void checkNow(), busy: checking }} />}
    </View>
    <AlbumFooter album={data} />
    {data.description ? <ExpandableText text={data.description} lines={6} /> : null}
    {related.versions.length > 0 && <View style={styles.section}>
      <SectionTitle title="Other versions" />
      <CollectionRail items={related.versions.map(other => albumCollection(other, link, releaseSubtitle(other)))} />
    </View>}
    {related.more.length > 0 && leadData && <View style={styles.section}>
      <SectionTitle title={`More by ${leadData.name}`} onPress={() => onOpen(link('artist', leadData.id))} />
      <CollectionRail items={related.more.map(other => albumCollection(other, link, releaseSubtitle(other)))} />
    </View>}
    {similar.data && <SimilarSongs mix={similar.data} albumId={data.id} onOpen={() => onOpen(link('songs', similarSongsId('album', data.id)))}
      onTrackMenu={onTrackMenu} />}
  </DetailPage>;
}

/** Rows of a Similar songs column, and columns shown before See all. */
const similarRows = 4;
const similarColumns = 4;

/**
 * The end of an album page: the first songs of its Similar songs mix in columns of four rows
 * that page sideways, as Apple Music's You Might Also Like, the next column peeking in. A song
 * plays the whole mix from there; See all opens the mix. The mix opens on the album's own
 * best-known song, which the page has just listed, so the columns start after it.
 */
function SimilarSongs({ mix, albumId, onOpen, onTrackMenu }: {
  mix: MixDetail; albumId: string; onOpen: () => void; onTrackMenu: (track: TrackSummary) => void;
}) {
  const styles = useStyles();
  const actions = usePlaybackActions();
  const { width } = useWindowDimensions();
  const shown = useMemo(() => mix.tracks.filter(track => track.album?.id !== albumId).slice(0, similarRows * similarColumns), [albumId, mix.tracks]);
  if (!shown.length) return null;
  const columns = chunk(shown, similarRows);
  // One column fills the page but for a glimpse of the next; a single column takes the whole width.
  const columnWidth = columns.length > 1 ? width - songListInset * 2 - 30 : width - songListInset * 2;
  const play = (track: TrackSummary) => {
    tapFeedback();
    actions.playTracks(mix.tracks, { start: mix.tracks.indexOf(track), context: { type: 'mix', id: mix.id, title: mix.name } });
  };
  return <View style={styles.section}>
    <SectionTitle title="Similar songs" onPress={onOpen} />
    <ScrollView horizontal showsHorizontalScrollIndicator={false} decelerationRate="fast" snapToInterval={columnWidth + similarGap}
      contentContainerStyle={styles.similarColumns}>
      {columns.map((column, index) => <View key={index} style={{ width: columnWidth }}>
        <SongList tracks={column} noSwipes onPlay={start => play(column[start]!)} onTrackMenu={onTrackMenu} />
      </View>)}
    </ScrollView>
  </View>;
}

/**
 * An album's songs, under a heading per disc when there is more than one, as each disc's
 * numbering starts again at 1. `onPlay` takes the index in the whole album.
 */
function AlbumDiscs({ discs, album, onPlay, onTrackMenu }: {
  discs: readonly AlbumDetail['discs'][number][]; album: Pick<AlbumDetail, 'id' | 'artistCredit'>;
  onPlay: (start: number) => void; onTrackMenu: (track: TrackSummary) => void;
}) {
  const styles = useStyles();
  const filled = discs.filter(disc => disc.tracks.length);
  const page = useMemo(() => ({ id: album.id, artistCredit: album.artistCredit }), [album.id, album.artistCredit]);
  if (filled.length <= 1) {
    const tracks = filled[0]?.tracks ?? [];
    return <SongList tracks={tracks} numbered album={page} onPlay={onPlay} onTrackMenu={onTrackMenu} />;
  }
  let offset = 0;
  return <>
    {filled.map(disc => {
      const start = offset;
      offset += disc.tracks.length;
      return <View key={disc.disc}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={styles.discHeader}>
          {disc.title ? `Disc ${disc.disc} · ${disc.title}` : `Disc ${disc.disc}`}
        </Text>
        <SongList tracks={disc.tracks} numbered album={page} onPlay={index => onPlay(start + index)} onTrackMenu={onTrackMenu} />
      </View>;
    })}
  </>;
}

/** Under the tracklist, as on a record's back: when it came out, and who put it out. Shown with no songs listed too, as on web. */
function AlbumFooter({ album }: { album: Pick<AlbumDetail, 'releaseDate' | 'year' | 'label'> }) {
  const styles = useStyles();
  const date = album.releaseDate ? formatReleaseDate(album.releaseDate) : null;
  const year = album.year ?? (album.releaseDate ? Number(album.releaseDate.slice(0, 4)) || null : null);
  const label = album.label ? ['℗', year, album.label].filter(Boolean).join(' ') : null;
  if (!date && !label) return null;
  return <View style={styles.albumFooter}>
    {date && <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.albumFooterText}>{date}</Text>}
    {label && <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.albumFooterText}>{label}</Text>}
  </View>;
}

/** Liked Songs, listening history, or one of the user's playlists. */
export function PlaylistScreen(props: PageProps) {
  if (props.id === 'liked') return <LikedScreen {...props} />;
  if (props.id === 'recent') return <HistoryScreen {...props} />;
  return <UserPlaylistScreen {...props} />;
}

type PlayAll = ReturnType<typeof usePlayAll<unknown>>;
const likedPage = (api: Api, cursor: string, limit: number) => api.userdata.likes('track', { cursor, limit });
const historyPage = (api: Api, cursor: string, limit: number) => api.userdata.history({ cursor, limit });
/** Each song once, at its latest play: the page lists songs, not every play of them. */
const historyTracks = (items: readonly HistoryItem[]) => uniqueTracks(items.map(item => item.track));

function TrackListPage({ item, title, info, tracks, complete = true, playAll, context, empty, loadMore, loadingMore, download, props }: {
  item: Collection;
  title: string;
  info: string;
  tracks: readonly TrackSummary[];
  /** Every page of the list is loaded, so its count and length are the whole list's. */
  complete?: boolean;
  /** Loads the rest of a list shown in part before playing it; without it, `tracks` is played as it is. */
  playAll?: PlayAll;
  context: PlaybackContext;
  empty: { title: string; description: string };
  loadMore: () => void;
  loadingMore: boolean;
  download?: ReturnType<typeof useDownloadControl>;
  props: PageProps;
}) {
  const actions = usePlaybackActions();
  const { canPlay } = useAvailability();
  /** The whole list, loading the rest of it first when it is shown in part. */
  const withAll = (shuffle: boolean, start: number | undefined, run: (all: readonly TrackSummary[]) => void) => {
    if (playAll) playAll.run(start, shuffle, run);
    else run(tracks);
  };
  const play = (shuffle?: boolean, start?: number) => {
    tapFeedback();
    withAll(Boolean(shuffle), start, all => actions.playTracks(all, { start, shuffle, context }));
  };
  const songs: SongListProps = { tracks, artist: context.type === 'artist' ? context.id ?? undefined : undefined,
    onPlay: start => play(undefined, start), onTrackMenu: track => props.onTrackMenu(track) };
  // The ⋯ menu plays the whole list, as an album's does.
  const menu = playActions(tracks.some(canPlay), {
    play: shuffle => play(shuffle),
    enqueue: placement => withAll(false, undefined, all => {
      actions.enqueue(all, placement);
      confirmQueued(placement);
    }),
  });
  // Playing could load only part of the list: it says so under the header, for a few seconds.
  return <DetailPage item={item} tint={null} title={title} info={info}
    nav={[
      download?.nav ?? false,
      menu.length > 0 && { icon: 'ellipsis', label: playAll?.busy ? `Loading ${title}` : `More options for ${title}`, busy: Boolean(playAll?.busy), menu },
    ]} status={<>{playAll?.failed && <FailureLine message={playAllFailure} />}{download?.status}</>}
    onBack={props.onBack} onEndReached={loadMore} bottomInset={props.bottomInset ?? 155}
    songs={tracks.length ? { props: songs, footer: loadingMore && <ActivityIndicator style={{ marginVertical: 20 }} /> } : undefined}>
    {tracks.length ? <TrackSection title="Songs" detail={songCount(tracks, undefined, complete)} />
      : <EmptyState icon={item.special === 'liked' ? 'heart' : 'clock.arrow.circlepath'} {...empty} />}
  </DetailPage>;
}

function LikedScreen(props: PageProps) {
  const liked = useLikedTracks();
  const playAll = usePlayAll({ list: liked, fetchPage: likedPage, tracksOf: items => [...items] });
  const kept = useDownloadedLikes();
  const download = useDownloadActions();
  const tracks = liked.data ? liked.items : kept;
  const control = useDownloadControl(likedDownloadId, 'Liked Songs',
    liked.items, () => download.liked(liked.items));
  // Kept songs stand in when the list can't load; with none, the page says why and offers to try again.
  if (!tracks || (liked.isError && !liked.data && !tracks.length)) return <PageFallback query={liked} what="your liked songs" onBack={props.onBack} />;
  // The songs kept on this device stand in whole; the server's list is whole once its last page is in.
  return <TrackListPage item={likedCollection(props.link)} title="Liked Songs" info="Playlist" tracks={tracks} download={control}
    complete={!liked.data || !liked.hasNextPage}
    playAll={liked.data ? playAll : undefined}
    context={{ type: 'liked', id: null, title: 'Liked Songs' }} loadMore={liked.loadMore} loadingMore={liked.isFetchingNextPage}
    empty={{ title: 'No liked songs yet', description: 'Tap the heart on any song to add it to Liked Songs.' }} props={props} />;
}

function HistoryScreen(props: PageProps) {
  const history = useHistory();
  const playAll = usePlayAll({ list: history, fetchPage: historyPage, tracksOf: historyTracks });
  const tracks = useMemo(() => historyTracks(history.items), [history.items]);
  if (!history.data) return <PageFallback query={history} what="your history" onBack={props.onBack} />;
  return <TrackListPage item={recentCollection(props.link)} title="Recently Played" info="Listening history"
    tracks={tracks} complete={!history.hasNextPage} playAll={playAll} context={{ type: 'history', id: null, title: 'Recently Played' }}
    loadMore={history.loadMore} loadingMore={history.isFetchingNextPage}
    empty={{ title: 'Nothing played yet', description: 'Play a song and it will appear in your history.' }} props={props} />;
}

function UserPlaylistScreen({ id, onBack, onOpen, onTrackMenu, link, bottomInset = 155 }: PageProps) {
  const { state } = useAccount();
  const sharePlaylist = useShare();
  const playlist = usePlaylist(id);
  const kept = useDownloadedPlaylist(id);
  // Deleted on another device: the server's 404 wins over the copy loaded before it and over
  // a downloaded one, so the page says it is gone and offers nothing to edit.
  const data = isNotFound(playlist.error) ? undefined : playlist.data ?? kept;
  const actions = usePlaybackActions();
  const { offline } = useRealtime();
  const { canPlay } = useAvailability();
  const edits = usePlaylistActions();
  // A removal, move or deletion the server refused: put back, and said under the header.
  const failure = usePlaylistFailure(id);
  const download = useDownloadActions();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const control = useDownloadControl(playlistCollectionId(id), data?.name ?? '',
    playlist.data?.items.map(item => item.track), () => download.playlist(playlist.data!));
  const items = data?.items;
  const tracks = useMemo(() => items?.map(item => item.track) ?? [], [items]);
  // The kept copy has no item ids, and edits need the server.
  const mine = Boolean(data) && state.status === 'signedIn' && data!.ownerId === state.user.id && Boolean(playlist.data) && !offline;
  // A smart playlist's songs come from its rules (Edit Rules): none are moved or removed here.
  const smart = Boolean(data?.smart);
  const editsItems = !smart && (mine || (Boolean(playlist.data) && !offline && data?.collaboratorRole === 'edit'));
  const play = (shuffle?: boolean, start?: number) => {
    if (!data) return;
    tapFeedback();
    actions.playTracks(tracks, { start, shuffle, context: { type: 'playlist', id: data.id, title: data.name } });
  };
  const itemIds = useMemo(() => items?.map(item => item.itemId) ?? [], [items]);
  const songListProps: SongListProps = {
    tracks,
    addedByNames: data?.collaborative ? items?.map(item => item.addedByName) : undefined,
    onPlay: start => play(undefined, start),
    onTrackMenu: (track, index) => onTrackMenu(track, editsItems ? { id, itemId: itemIds[index]! } : undefined),
    playlist: editsItems ? {
      id, itemIds, editing,
      onMove: (itemId, toIndex) => {
        const from = itemIds.indexOf(itemId);
        const target = itemIds[toIndex];
        if (from < 0 || !target || target === itemId) return;
        edits.move(id, itemId, toIndex, { itemId: target, side: from < toIndex ? 'after' : 'before' });
      },
      onRemove: itemId => edits.removeItem(id, itemId),
    } : undefined,
  };
  if (!data) return <PageFallback query={playlist} what="this playlist" onBack={onBack} />;
  const rename = () => onOpen({ pathname: '/name-playlist', params: { mode: 'rename', id: data.id, name: data.name } });
  const remove = () => Alert.alert(`Delete “${data.name}”?`, 'This can’t be undone.', [
    { text: 'Cancel', style: 'cancel' },
    // The page waits for the server, so a refusal is told here, on the playlist still there.
    { text: 'Delete Playlist', style: 'destructive', onPress: () => {
      setDeleting(true);
      edits.remove(data.id).then(onBack, () => setDeleting(false));
    } },
  ]);
  // The ⋯ menu, as an album's: play the playlist, queue it, and for its owner rename or delete it.
  const menu = [
    ...playActions(tracks.some(canPlay), {
      play: shuffle => play(shuffle),
      enqueue: placement => {
        actions.enqueue(tracks, placement);
        confirmQueued(placement);
      },
    }),
    ...mine ? [
      // A smart playlist's rules, with its name and visibility, are edited in one sheet.
      ...smart ? [{ title: 'Edit Rules', icon: 'slider.horizontal.3', onPress: () => onOpen({ pathname: '/smart-playlist', params: { id: data.id } }) }] : [],
      { title: 'Rename', icon: 'pencil', onPress: rename },
      { title: 'Delete Playlist', icon: 'trash', destructive: true, onPress: remove },
    ] : [],
  ];

  return <DetailPage item={playlistCollection(data, link)} tint={data.artworks[0]?.color ?? null} title={data.name}
    artist={state.status === 'signedIn' && data.ownerId === state.user.id ? undefined : data.ownerName} info={data.collaborative ? 'Collaborative Playlist' : smart ? 'Smart Playlist' : 'Playlist'}
    description={data.description}
    status={<>{failure && <FailureLine message={failure} />}{control.status}</>}
    nav={[
      control.nav,
      editsItems && Platform.OS === 'ios' && tracks.length > 1 && { icon: editing ? 'checkmark' : 'arrow.up.arrow.down',
        label: editing ? 'Finish reordering' : 'Reorder songs', selected: editing, onPress: () => { tapFeedback(); setEditing(!editing); } },
      // While the playlist is deleted the button waits for the server, with nothing to choose.
      deleting ? { icon: 'ellipsis', label: `Deleting ${data.name}`, busy: true, onPress: () => undefined }
        : menu.length > 0 && { icon: 'ellipsis', label: `More options for ${data.name}`, menu },
      (mine || data.isPublic) && { icon: 'square.and.arrow.up', label: `Share ${data.name}`, onPress: () => sharePlaylist({ kind: 'playlist', id: data.id, title: data.name }, data.name) },
    ]}
    onBack={onBack} bottomInset={bottomInset} songs={tracks.length ? { props: songListProps } : undefined}>
    {tracks.length ? <TrackSection title="Songs" detail={songCount(tracks, data.durationMs)} /> : smart ? <EmptyState icon="music.note.list" title="No songs match yet"
      description="Songs show up here as soon as music that fits its rules arrives." /> : <EmptyState icon="music.note.list" title="No songs yet"
      description="Add songs from any song’s menu with Add to playlist." />}
  </DetailPage>;
}

function BlockedArtistBanner({ name, onUnblock }: { name: string; onUnblock: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return <View style={styles.blockedBanner} accessibilityRole="summary">
    <View style={styles.blockedBannerHeader}>
      <Icon name="nosign" size={18} color={colors.muted} />
      <Text style={styles.blockedBannerTitle}>You’ve blocked this artist</Text>
    </View>
    <Text style={styles.blockedBannerBody}>Songs by {name} won’t play and will be skipped in queues, mixes, and autoplay.</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={`Unblock ${name}`} onPress={() => { tapFeedback(); onUnblock(); }}
      style={({ pressed }) => [styles.blockedBannerButton, pressed && styles.pressed]}>
      <Text style={styles.blockedBannerButtonText}>Unblock artist</Text>
    </Pressable>
  </View>;
}

export function ArtistScreen({ id, onBack, onOpen, onTrackMenu, link, bottomInset = 155 }: PageProps) {
  const styles = useStyles();
  const api = useSignedInApi();
  const artist = useArtist(id);
  const actions = usePlaybackActions();
  const { offline, viewer } = useAvailability();
  const likeFailure = useLikeFailure('artist', id);
  const { setLiked, setArtistBlocked } = useLibraryActions();
  const starts = useStartGuard();
  const kept = useDownloadedArtist(id);
  const download = useDownloadActions();
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const radioFailures = useBriefFailures<true>();
  const saved = kept && (!artist.data || artist.isPlaceholderData || offline);
  const data = saved ? { ...artistPlaceholder(kept.artist), liked: kept.artist.liked ?? false, ...artist.data, topTracks: kept.tracks } : artist.data;
  const title = data?.name ?? '';
  const liked = useLiked('artist', id, data?.liked);
  const placeholder = artist.isPlaceholderData && !saved;
  const blocked = Boolean(data?.blocked) || isArtistBlocked(id, viewer);
  const startDownload = () => {
    setDownloadError(null);
    starts.run('download', () => download.artist(id).then(started => {
      if (!started) {
        const message = 'No songs by this artist are available to download.';
        setDownloadError(message);
        announce(message);
      }
    }, () => {
      const message = 'Couldn’t load songs to download. Try again.';
      setDownloadError(message);
      announce(message);
    }));
  };
  const hasOwnedMusic = Boolean(!placeholder && !blocked && data && (data.inLibrary || data.ownedReleaseCount
    || data.albums.some(album => album.ownedTrackCount > 0)
    || data.appearsOn?.some(album => album.ownedTrackCount > 0) || data.topTracks.some(track => track.availability === 'server')
    || data.sections?.some(section => section.key === appearsOnKey && section.total > section.items.length)));
  const control = useDownloadControl(artistCollectionId(id), title, hasOwnedMusic, startDownload, { removeOnFailure: true });
  const startingDownload = starts.pending('download');
  if (!data) return <PageFallback query={artist} what="this artist" onBack={onBack} />;
  const top = data.topTracks;
  const context: PlaybackContext = { type: 'artist', id: data.id, title: data.name };
  const play = (shuffle?: boolean, start?: number) => {
    if (blocked) return;
    tapFeedback();
    actions.playTracks(top, { start, shuffle, context });
  };
  const radio = () => {
    if (!api || blocked) return;
    tapFeedback();
    radioFailures.drop('radio');
    starts.run('radio', () => api.radio.artist(data.id).then(actions.playRadio, () => {
      radioFailures.fail('radio', true);
      announce(`Couldn’t start a radio for ${data.name}. Try again.`);
    }));
  };
  const startingRadio = starts.pending('radio');
  const radioFailed = radioFailures.failures.has('radio');
  const toggleBlocked = () => { void setArtistBlocked(data.id, !blocked, data.name); };
  const moreMenu = !offline ? [{
    title: blocked ? 'Unblock artist' : 'Block artist',
    icon: 'nosign',
    onPress: toggleBlocked,
  }] : [];

  // The disambiguation ("60s band from the UK") tells same-name artists apart, as on web.
  return <DetailPage item={{ ...artistCollection(data, link), dim: blocked }} tint={data.image?.color ?? null} title={data.name}
    // Someone who may not fetch music is told how much of the discography plays, as on web.
    info={[blocked ? 'Artist · Blocked' : 'Artist', data.disambiguation, ...data.genres.slice(0, 2), !placeholder && artistAvailabilityNote(data, viewer)].filter(Boolean).join('  ·  ')}
    status={<>
      {radioFailed && <FailureLine message={`${radioFailure}.`} />}
      {downloadError && !kept && <FailureLine message={downloadError} />}
      {control.status}
    </>}
    nav={[
      !blocked && (startingDownload ? { icon: 'arrow.down.circle', label: `Finding songs by ${title} to download`, busy: true, onPress: noop } : control.nav),
      // The heart saves (follows) the artist, which puts it in the library. The placeholder
      // does not know whether the artist is saved.
      !placeholder && { ...heartButton(liked, data.name, likeFailure), onPress: () => { tapFeedback(); setLiked('artist', data.id, !liked, data.name); } },
      // Only when the server says a radio starts for this user (for a requester, from what it
      // can fetch too); an older server does not say, and then the library decides.
      !placeholder && !blocked && (data.radio ?? (data.inLibrary || canFetch(viewer))) && !offline && {
        icon: radioFailed ? 'exclamationmark.circle' : 'dot.radiowaves.left.and.right', busy: startingRadio, failed: radioFailed, onPress: radio,
        label: startingRadio ? `Starting a radio for ${data.name}` : radioFailed ? `${radioFailure}, ${data.name}` : `Start a radio for ${data.name}` },
      moreMenu.length > 0 && { icon: 'ellipsis', label: `More options for ${data.name}`, menu: moreMenu },
      { icon: 'square.and.arrow.up', label: `Share ${data.name}`, onPress: () => share(data.name) },
    ]}
    onBack={onBack} bottomInset={bottomInset}>
    {blocked && <BlockedArtistBanner name={data.name} onUnblock={() => void setArtistBlocked(data.id, false, data.name)} />}
    {kept && !saved && kept.tracks.length > 0 && <TrackSection title="Downloaded Songs"
      onSeeAll={kept.tracks.length > songLimit ? () => onOpen(link('songs', `downloaded-artist~${id}`)) : undefined}>
      <SongList tracks={kept.tracks.slice(0, songLimit)} artist={data.id} forceUnavailable={blocked ? ARTIST_BLOCKED_LABEL : undefined} onTrackMenu={track => onTrackMenu(track)}
        onPlay={start => actions.playTracks(kept.tracks, { start, context })} />
    </TrackSection>}
    {placeholder ? <ActivityIndicator style={styles.more} accessibilityLabel="Loading" /> : <ArtistBody artist={data} blocked={blocked} downloadedId={saved ? id : undefined} link={link} onOpen={onOpen}
      onPlay={start => play(undefined, start)} onTrackMenu={onTrackMenu} />}
  </DetailPage>;
}

/**
 * What an artist page shows under its header, as on web: top songs, the discography, similar
 * artists, then About. Each rail stops at `railLimit` tiles, with "See all" for the rest: a
 * long discography (thousands of releases for a composer) mounted in full froze the app.
 */
function ArtistBody({ artist, blocked, downloadedId, link, onOpen, onPlay, onTrackMenu }: {
  downloadedId?: string; artist: ArtistDetail; blocked: boolean; onPlay: (start: number) => void;
} & Pick<PageProps, 'link' | 'onOpen' | 'onTrackMenu'>) {
  const styles = useStyles();
  const top = artist.topTracks;
  const groups = useMemo(() => releaseGroups(artist), [artist]);
  return <>
    {top.length > 0 && <TrackSection title={downloadedId ? 'Downloaded Songs' : 'Top Songs'}
      onSeeAll={top.length > songLimit ? () => onOpen(link('songs', downloadedId ? `downloaded-artist~${downloadedId}` : songsId('top', artist.id))) : undefined}>
      <SongList tracks={top.slice(0, songLimit)} artist={artist.id} forceUnavailable={blocked ? ARTIST_BLOCKED_LABEL : undefined} onPlay={onPlay} onTrackMenu={track => onTrackMenu(track)} />
    </TrackSection>}
    {groups.map(group => <View key={group.key} style={styles.section}>
      <SectionTitle title={group.title}
        onPress={(group.paged ? group.total : group.albums.length) > Math.min(group.albums.length, railLimit)
          ? () => onOpen(link('releases', releasesId(artist.id, group.key))) : undefined} />
      {/* Gray only what does not play for this viewer (`albumPresentation`, applied by the rail), or everything when blocked. */}
      <CollectionRail items={group.albums.slice(0, railLimit).map(album => releaseCollection(album, group.key, link, artist.id, blocked))} />
    </View>)}
    {artist.similar.length > 0 && <View style={styles.section}>
      <SectionTitle title="Similar Artists" />
      <CollectionRail items={artist.similar.map(similar => artistCollection(similar, link))} size={110} />
    </View>}
    {/* Three lines, with More for the rest, and Read more for where the biography comes from. */}
    {artist.bio && <View style={styles.section}>
      <SectionTitle title="About" />
      <ExpandableText text={artist.bio} lines={3} flush link={artist.bioUrl ? <Pressable accessibilityRole="link"
        accessibilityHint="Opens the whole biography in a browser" hitSlop={8} style={({ pressed }) => pressed && styles.pressed}
        onPress={() => { tapFeedback(); void WebBrowser.openBrowserAsync(artist.bioUrl!); }}>
        <Text style={styles.moreLabel}>Read more</Text>
      </Pressable> : undefined} />
    </View>}
  </>;
}

/**
 * A release tile on an artist's pages: its year and type, or for another artist's release its
 * year and who made it (web says both too). The year leads, as in `releaseSubtitle`, so a long
 * credit cut short does not take it.
 */
function releaseCollection(album: AlbumSummary, group: string, link: PageProps['link'], artistId: string, blocked = false) {
  const item = besideArtist(albumCollection(album, link, group === appearsOnKey ? [album.year, album.artistCredit].filter(Boolean).join(' · ') : releaseSubtitle(album)), artistId);
  return blocked ? { ...item, dim: true } : item;
}

/** The id of a page of one discography heading, `<artist>~<heading>`. */
const releasesId = (artistId: string, group: string) => `${artistId}~${group}`;
/** The id of a page of songs, `<source>~<id>`: an artist's top songs, a Home section, or a mix (`mix~<id>`, from `mixCollection`). */
const songsId = (source: 'top' | 'home', id: string) => `${source}~${id}`;
const splitId = (id: string) => {
  const at = id.indexOf('~');
  return at < 0 ? [id, ''] as const : [id.slice(0, at), id.slice(at + 1)] as const;
};

/**
 * Every release under one heading of an artist's discography, from "See all": paged from the
 * server for one of its sections, or the whole list an older server already sent.
 */
export function ReleasesScreen({ id, onBack, link, bottomInset = 155 }: PageProps) {
  const [artistId, key] = splitId(id);
  const artist = useArtist(artistId);
  const { viewer } = useAvailability();
  const { setArtistBlocked } = useLibraryActions();
  const blocked = Boolean(artist.data?.blocked) || isArtistBlocked(artistId, viewer);
  const group = useMemo(() => artist.data && releaseGroups(artist.data).find(item => item.key === key), [artist.data, key]);
  const paged = isArtistSectionKey(key) && Boolean(artist.data?.sections);
  const releases = useArtistReleases(artistId, isArtistSectionKey(key) ? key : 'album', paged);
  const albums = paged ? releases.items : group?.albums ?? [];
  const items = useMemo(() => albums.map(album => releaseCollection(album, key, link, artistId, blocked)), [albums, artistId, blocked, key, link]);
  const loading = !artist.data || artist.isPlaceholderData;
  return <CollectionGridPage title={group?.title ?? 'Releases'} detail={artist.data?.name} items={items} onBack={onBack}
    bottomInset={bottomInset}
    onEndReached={paged ? releases.loadMore : undefined} loadingMore={paged && releases.isFetchingNextPage}
    header={<>
      {blocked && <BlockedArtistBanner name={artist.data?.name ?? 'this artist'} onUnblock={() => void setArtistBlocked(artistId, false, artist.data?.name)} />}
      {loading ? <QueryState query={{ ...artist, isPending: artist.isPending || artist.isPlaceholderData }} what="these releases" />
        : paged && !releases.data ? <QueryState query={releases} what="these releases" />
          : !albums.length && <EmptyState icon="square.stack" title="Nothing here" description="This artist has no releases under this heading." />}
    </>} />;
}

/** Every song of a section that shows only its first few (an artist's top songs, or a Home row), or a mix's. */
export function SongsScreen(props: PageProps) {
  const [source, ref] = splitId(props.id);
  if (source === 'downloaded-artist') return <DownloadedArtistSongs artistId={ref} props={props} />;
  if (source === 'mix') return <SavedMixScreen mixId={ref} props={props} />;
  const seed = similarSongsSeed(source, ref);
  if (seed) return <SimilarMixScreen seed={seed} props={props} />;
  return source === 'home' ? <HomeSongsScreen sectionId={ref} props={props} /> : <TopSongsScreen artistId={ref} props={props} />;
}

function DownloadedArtistSongs({ artistId, props }: { artistId: string; props: PageProps }) {
  const kept = useDownloadedArtist(artistId);
  if (!kept) return <CollectionGridPage title="Downloaded Songs" items={[]} onBack={props.onBack} bottomInset={props.bottomInset ?? 155}
    header={<EmptyState icon="arrow.down.circle" title="No songs downloaded" description="Download the artist again to keep their songs on this device." />} />;
  const { artist, tracks } = kept;
  return <TrackListPage item={artistCollection(artist, props.link)} title="Downloaded Songs" info={artist.name} tracks={tracks}
    context={{ type: 'artist', id: artist.id, title: artist.name }} loadMore={noop} loadingMore={false}
    empty={{ title: 'No songs downloaded', description: 'Songs show up here as they download.' }} props={props} />;
}

function SavedMixScreen({ mixId, props }: { mixId: string; props: PageProps }) {
  return <MixScreen mix={useMix(mixId)} props={props} />;
}

function SimilarMixScreen({ seed, props }: { seed: MixSeed; props: PageProps }) {
  return <MixScreen mix={useSimilarMix(seed)} props={props} />;
}

/** A mix made for the user, read-only: Play and Shuffle, and its songs. */
function MixScreen({ mix, props }: { mix: ReturnType<typeof useMix>; props: PageProps }) {
  if (!mix.data) return <PageFallback query={mix} what="this mix" onBack={props.onBack} />;
  const data = mix.data;
  return <TrackListPage item={mixCollection(data, props.link)} title={data.name} info={data.description} tracks={data.tracks}
    context={{ type: 'mix', id: data.id, title: data.name }} loadMore={noop} loadingMore={false}
    empty={{ title: 'Nothing in this mix plays right now', description: 'Its songs are back once their music is on the server again.' }} props={props} />;
}

function TopSongsScreen({ artistId, props }: { artistId: string; props: PageProps }) {
  const artist = useArtist(artistId);
  if (!artist.data || artist.isPlaceholderData) return <PageFallback query={artist} what="these songs" onBack={props.onBack} />;
  const data = artist.data;
  return <TrackListPage item={artistCollection(data, props.link)} title="Top Songs" info={data.name} tracks={data.topTracks}
    context={{ type: 'artist', id: data.id, title: data.name }} loadMore={noop} loadingMore={false}
    empty={{ title: 'No top songs', description: 'The server has no top songs for this artist yet.' }} props={props} />;
}

function HomeSongsScreen({ sectionId, props }: { sectionId: string; props: PageProps }) {
  const home = useHome();
  const section = home.data?.sections.find((item): item is Extract<HomeSection, { kind: 'tracks' }> => item.kind === 'tracks' && item.id === sectionId);
  if (!section) return <PageFallback query={home} what="these songs" onBack={props.onBack} />;
  const item: Collection = { key: section.id, kind: 'playlist', special: 'playlist', title: section.title, subtitle: 'Home', href: props.link('songs', props.id) };
  return <TrackListPage item={item} title={section.title} info="From Home" tracks={section.tracks}
    context={{ type: 'other', id: section.id, title: section.title }} loadMore={noop} loadingMore={false}
    empty={{ title: 'Nothing here yet', description: 'Play some music and it shows up here.' }} props={props} />;
}

const noop = () => undefined;

/** The albums of one genre, from the genre tiles on Search. */
export function GenreScreen({ id, onBack, link, bottomInset = 155 }: PageProps) {
  const albums = useGenreAlbums(id);
  const items = useMemo(() => albums.items.map(album => albumCollection(album, link)), [albums.items, link]);
  return <CollectionGridPage title={id} items={items} onBack={onBack} bottomInset={bottomInset}
    onEndReached={albums.loadMore} loadingMore={albums.isFetchingNextPage}
    header={!albums.data ? <QueryState query={albums} what={id} />
      : !albums.items.length && <EmptyState icon="square.stack" title="No albums yet" description={`Albums tagged ${id} show up here.`} />} />;
}

/** A titled grid of tiles, drawn as it scrolls into view: a genre's albums, or all of one discography heading. */
function CollectionGridPage({ title, detail, items, header, onBack, onEndReached, loadingMore = false, bottomInset }: {
  title: string;
  /** A line over the title, such as the artist whose releases these are. */
  detail?: string;
  items: readonly Collection[];
  /** Under the title: the loading state, or what to say when there is nothing. */
  header?: ReactNode;
  onBack: () => void;
  onEndReached?: () => void;
  loadingMore?: boolean;
  bottomInset: number;
}) {
  const styles = useStyles();
  const { top } = useSafeAreaInsets();
  const contentGap = 8 + albumNavSize;
  const list = useAnimatedRef<Animated.FlatList<Collection[]>>();
  const scrollOffset = useScrollOffset(list);
  const { width, fontScale } = useWindowDimensions();
  const collectionDim = useCollectionDim();
  const actionsFor = useCollectionActions();
  const columns = gridColumns(width, fontScale);
  const size = Math.floor((width - gutter * 2 - (columns - 1) * 12) / columns);
  const rows = useMemo(() => chunk(items.map(collectionDim), columns), [items, columns, collectionDim]);
  const renderRow = useCallback(({ item: row }: { item: Collection[] }) => <CollectionGridRow items={row.map(item => ({
    id: item.key, title: item.title, subtitle: item.subtitle, size, cover: <CollectionCover item={item} size={size} />, href: item.href, dim: item.dim,
    actions: actionsFor(item),
  }))} />, [actionsFor, size]);
  // The tiles scroll on under the status bar and the floating back button, as on the other pages.
  return <View style={styles.page}>
    <Animated.FlatList ref={list} data={rows} renderItem={renderRow} keyExtractor={gridRowKey}
      initialNumToRender={listBatch} maxToRenderPerBatch={listBatch} windowSize={listWindow}
      contentInsetAdjustmentBehavior="never"
      contentContainerStyle={[styles.genreBody, { paddingTop: top + contentGap, paddingBottom: bottomInset }]}
      showsVerticalScrollIndicator={false}
      onEndReached={onEndReached} onEndReachedThreshold={1.5}
      ListHeaderComponent={<>
        {detail && <Text style={styles.gridDetail} numberOfLines={1}>{detail}</Text>}
        <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={[styles.genreTitle, detail ? styles.gridTitleUnderDetail : null]}>{title}</Text>
        {header}
      </>}
      ListFooterComponent={loadingMore ? <ActivityIndicator style={styles.more} /> : undefined} />
    <ScrollEdge solid={top} fade={scrollEdgeFade} scrollOffset={scrollOffset} contentGap={contentGap} />
    <View pointerEvents="box-none" style={[styles.nav, { top: top + 8 }]}>
      <View pointerEvents="box-none" style={styles.navStart}><BrowseBackButton onPress={onBack} /><OfflineBadge /></View>
    </View>
  </View>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  page: { flex: 1, overflow: 'hidden', backgroundColor: colors.background },
  nav: {
    position: 'absolute', left: 0, right: 0, zIndex: 2, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    gap: 8, paddingHorizontal: gutter,
  },
  navActions: { flexDirection: 'row', gap: 10 },
  // The back button, and beside it the Offline badge when the server cannot be reached, as on the tabs' pages.
  navStart: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fallbackNav: { paddingHorizontal: gutter, alignItems: 'flex-start' },
  overscrollFill: { position: 'absolute', bottom: '100%', height: '100%', left: 0, right: 0 },
  status: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
  header: { alignItems: 'center', paddingHorizontal: gutter },
  // Under the cover, opaque: a shadow over a translucent fill is drawn from the layer's contents, every frame.
  art: { marginTop: 8, marginBottom: 21, backgroundColor: colors.background, shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.42, shadowRadius: 22 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0 },
  besideRow: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'flex-start', gap: 16 },
  besideArt: { marginTop: 0, marginBottom: 0, shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.28, shadowRadius: 14 },
  besideDetails: { alignSelf: 'stretch', gap: 3, marginTop: 4 },
  centeredDetails: { alignItems: 'center', gap: 3, marginTop: 4 },
  detailLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  detailText: { color: colors.muted, fontSize: 15, lineHeight: 20 },
  // Apple Music's count under the facts: small capitals, spaced, a step quieter than the facts.
  songCount: { color: colors.muted, fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: 0.6, marginTop: 2 },
  albumTracks: { marginTop: 22, marginHorizontal: songListInset },
  similarColumns: { paddingHorizontal: songListInset, gap: similarGap },
  descriptionBlock: { marginHorizontal: gutter, marginTop: 18 },
  flush: { marginTop: 0 },
  description: { color: colors.muted, fontSize: 14, lineHeight: 21 },
  moreRow: { flexDirection: 'row', alignItems: 'center', gap: 20, marginTop: 4 },
  moreLabel: { color: colors.accent, fontSize: 14, fontWeight: '600' },
  pressed: { opacity: 0.6 },
  measure: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0 },
  // The rows' own height spaces the first song from the heading.
  trackListTitle: { marginBottom: 2 },
  lookingUp: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: 28, marginHorizontal: gutter },
  lookingUpText: { color: colors.muted, fontSize: 15 },
  trackList: { marginHorizontal: songListInset },
  discHeader: { color: colors.muted, fontSize: 13, fontWeight: '600', marginTop: 14, marginBottom: 4, marginHorizontal: gutter - songListInset },
  albumFooter: { marginHorizontal: gutter, marginTop: 18, gap: 3 },
  albumFooterText: { color: colors.quiet, fontSize: 13 },
  section: { marginTop: 28 },
  genreBody: { paddingHorizontal: gutter },
  genreTitle: { color: colors.text, fontSize: 34, letterSpacing: -1.4, fontWeight: '800', marginTop: 10, marginBottom: 18 },
  gridDetail: { color: colors.muted, fontSize: 15, fontWeight: '600', marginTop: 10 },
  gridTitleUnderDetail: { marginTop: 2 },
  more: { marginVertical: 20 },
  blockedBanner: {
    marginHorizontal: gutter, marginTop: 18, padding: 16, borderRadius: radii.card,
    backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.stroke, gap: 8,
  },
  blockedBannerHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  blockedBannerTitle: { color: colors.text, fontSize: 16, fontWeight: '700', flex: 1 },
  blockedBannerBody: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  blockedBannerButton: {
    alignSelf: 'flex-start', marginTop: 4, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.stroke, backgroundColor: colors.background,
  },
  blockedBannerButtonText: { color: colors.text, fontSize: 14, fontWeight: '600' },
}));
