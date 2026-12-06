import type { AlbumDetail, ArtistDetail, Artwork, HistoryItem, HomeSection, MixDetail, MixSeed, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { albumFormat, albumNote, ARTIST_BLOCKED_LABEL, isArtistBlocked, releaseSubtitle, songCountLabel } from '@squirmy/client-core';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import MaskedViewClass from '@react-native-masked-view/masked-view';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ViewProps } from 'react-native';
import Animated, {
  Extrapolation, interpolate, interpolateColor, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useScrollOffset, useSharedValue, type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useAccount, useWantlistEnabled, type Api } from '../account/AccountProvider';
import { awaitsTrackList } from '../data/albums';
import { useArtworkImage } from '../data/artwork';
import { fallbackTint } from '../data/color';
import { isNotFound } from '../data/errors';
import { useLibraryActions, useLiked, useLikeFailure, usePlaylistActions, usePlaylistFailure, useWanted, useWantFailure } from '../data/library';
import { appearsOnKey, artistPlaceholder, isArtistSectionKey, releaseGroups, type ReleaseGroup } from '../data/artists';
import { useAlbum, useArtist, useArtistReleases, useGenreAlbums, useGenreRecommendations, useHistory, useHome, useLikedTracks, useMix, usePagePrefetch, usePlaylist, useSimilarMix } from '../data/queries';
import type { BrowseProps } from '../Library';
import { useRealtime } from '../data/realtime';
import { useShareItem, type ShareLinkTarget } from './shareLink';
import {
  useAnyPlayable, useAvailabilityFlags, useDownloadActions, useDownloadedAlbum, useDownloadedArtist, useDownloadedLikes, useDownloadedPlaylist,
} from '../downloads/DownloadsProvider';
import { albumCollectionId, artistCollectionId, likedId as likedDownloadId, playlistCollectionId } from '../downloads/model';
import { announce, useBriefFailures } from '../inlineFeedback';
import { usePlaybackActions } from '../playback';
import { ArtworkBackdrop, useBackdrop } from '../ArtworkBackdrop';
import { ArtworkSurface, createThemedStyles, radii, unavailableOpacity, useColors } from '../theme';
import { Icon } from '../ui';
import { AlbumNavButton, AlbumNavPill, AlbumPlaybackButtons, BrowseBackButton, type AlbumNavItem, type AlbumNavProps, type AlbumPlaybackProps } from './AlbumButtons';
import { AlbumMetadata, type AlbumMetadataProps, type DetailLine } from './AlbumMetadata';
import { CollectionGridRow } from './BrowseControls';
import { gridLayout } from './gridLayout';
import { useLibraryView } from './libraryView';
import { useDownloadControl } from './DownloadControl';
import { playAllFailure, wantFailureLabel, wantFailure as wantFailureMessage } from './failures';
import { heartButton } from './heart';
import {
  albumCollection, albumTypeLabels, artistCollection, collectionBackdrop, CollectionCover, CollectionRail, EmptyState, FailureLine, gutter, likedCollection, nearEnd, songListInset,
  mixCollection, OfflineBadge, playlistCollection,
  QueryState, recentCollection, SectionTitle, tapFeedback, useCollectionDim, type Collection,
} from './shared';
import { albumPlaylistSheet, useCollectionActions } from './collectionActions';
import { albumActions, albumMixAvailable, playActions } from './albumActions';
import { similarSongsId, similarSongsSeed } from './similarSongs';
import { useVersionPick } from './useVersionPick';
import { versionFailure, versionsButton } from './versions';
import { reportQueued } from './queued';
import { uniqueTracks } from './loadAll';
import { useStartGuard } from './pending';
import { displayFontScale, isAccessibilitySize, secondaryFontScale } from '../fontScale';
import { scrollEdgeFade } from '../edgeFade';
import { ScrollEdge } from '../ScrollEdge';
import { useFloatingNav } from '../tabChrome';
import { artistFacts, releaseSummary } from './artistFacts';
import { releasesId, songsId, splitId } from './pageIds';
import { albumFooter, blockedArtistBody, blockedArtistTitle, discHeading } from './pageText';
import { releaseTile } from './releaseTile';
import { addedByNames, playlistEditsItems, playlistInfoLabel } from './playlistPage';
import { songCount } from './songCount';
import { useOverdue } from './useOverdue';
import { emptyHistory, emptyLiked, emptyHomeSongs, emptyMix, emptyPlaylist, emptyTopSongs } from './listEmpty';
import { SongList, type SongListProps } from './SongList';
import { shortListSeparatorEnd, SongListPage, songListDrawsEdge, type SongPageRail, type SongPageSection } from './SongListPage';
import { chunk, gridSections, type GridEntry, type GridSection } from './rows';
import { usePlayAll } from './usePlayAll';
import { ZoomTarget } from './ZoomLink';
import { SkeletonRows, skeletonRowHeight } from './SkeletonRows';
import { useTransitionSettled, useTransitionStarted } from './useSettled';

/** The package's own types predate this React Native's (they extend `NativeMethods`); its props are these. */
const MaskedView = MaskedViewClass as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;

const albumNavSize = 44;
const navActionGap = 10;
/** Space between Similar songs columns. */
const similarGap = 14;
/** Rows drawn per batch, and screens' worth kept around the visible part, by long song lists. */
const listBatch = 14;
const listWindow = 7;
const gridEntryKey = (entry: GridEntry<Collection>) => entry.key;
const noSections: readonly SongPageSection[] = [];
/** Room between a page's header and its first song: a playlist's, and an album's. */
const songsGap = 18;
const albumSongsGap = 22;

export type PageProps = BrowseProps & { id: string; onBack: () => void };

/** Tiles in a discography rail before "See all"; the rest open on a page of their own. */
const railLimit = 20;
/** Songs in a page's song section before "See all". */
const songLimit = 5;
/** Rows standing in for a playlist's or album's songs when its tile did not say how many. */
const placeholderRows = 8;

/** The least a page's header takes above its first song: the status bar, the buttons and a cover beside the title. */
const shortestHeader = 260;

/**
 * Song rows the first screen of a page can show under the shortest header, and one more, so the
 * rows a push draws reach past the bottom edge.
 */
function useFirstScreenRows(): number {
  return Math.ceil((useWindowDimensions().height - shortestHeader) / skeletonRowHeight) + 1;
}

type DetailProps = {
  item: Collection;
  tint: string | null;
  title: string;
  artist?: string;
  artistLinks?: AlbumMetadataProps['artistLinks'];
  info: string;
  buttons?: AlbumPlaybackProps['actions'];
  nav: readonly (AlbumNavItem | false)[];
  /** Lines under the buttons, such as why something did not work. */
  status?: ReactNode;
  /** The download's status, the last of the lines under the facts. */
  download?: DetailLine | false;
  /** A playlist's description, under the header. An album's and an artist's come after their music. */
  description?: string | null;
  onBack: () => void;
  onOpen?: PageProps['onOpen'];
  onEndReached?: () => void;
  /** Called as soon as the user starts dragging a non-song scroll page (settles deferred sections early). */
  onScrollBegin?: () => void;
  bottomInset: number;
  /** Shown under the header; with `songs`, above its rows. */
  children?: ReactNode;
  /**
   * The page's songs, as one list that scrolls the whole page (`SongListPage`): each section under
   * its heading, then `footer`, `rails` (native cells on iOS) and `after`; `gap` is the room
   * between the header and the first song.
   */
  songs?: {
    sections: readonly SongPageSection[];
    footer?: ReactElement | false;
    rails?: readonly SongPageRail[];
    after?: ReactElement | false;
    gap?: number;
  };
  /**
   * The cover whose colours fill the page behind everything (`ArtworkBackdrop`), still as it
   * scrolls; the page's text takes the artwork palette. Without it the page is the app's
   * background under the collection's tint.
   */
  backdrop?: Artwork | null;
  /** Lines under the facts, such as the format and the song count. With them the title block sits beside the cover. */
  details?: AlbumMetadataProps['details'];
  /**
   * An artist's page: the picture across the whole width, under the status bar and the buttons,
   * with the name large over its foot and the facts under it. With no picture, the name alone,
   * large, where the cover would be.
   */
  hero?: boolean;
};

/**
 * The page a collection zooms open into: its cover over the collection's tint, the title,
 * the play buttons, and the content below. Scrolling past the cover blurs the status bar;
 * the content scrolls on under the floating buttons, with no bar behind them.
 */
function DetailPage(props: DetailProps) {
  // The backdrop's palette reaches everything on the page, the floating buttons included.
  return props.backdrop !== undefined
    ? <ArtworkSurface><DetailPageContent {...props} /></ArtworkSurface>
    : <DetailPageContent {...props} />;
}

function DetailPageContent({
  item, tint, title, artist, artistLinks, info, buttons, nav, status, description, onBack, onOpen, onEndReached, onScrollBegin, bottomInset, children, songs, backdrop, details, download, hero,
}: DetailProps) {
  const colors = useColors();
  const styles = useStyles();
  const floatingNav = useFloatingNav(6);
  const { contentTop: top } = floatingNav;
  const { width, fontScale } = useWindowDimensions();
  // A group of one is a plain round button.
  const navItems = nav.flatMap((item): (AlbumNavProps | { group: AlbumNavProps[] })[] => {
    if (!item) return [];
    if (!('group' in item)) return [item];
    const buttons = item.group.filter((button): button is AlbumNavProps => Boolean(button));
    return buttons.length > 1 ? [{ group: buttons }] : buttons;
  });
  const tablet = Platform.OS === 'ios' && Platform.isPad;
  const [navHeight, setNavHeight] = useState(albumNavSize);
  // The system tabs take the middle of the top row. Move a wide action group below
  // them if its buttons cannot fit entirely on their side.
  const actionsWidth = navItems.reduce((sum, item) => sum + ('group' in item ? item.group.length : 1) * albumNavSize, 0)
    + (navItems.length - 1) * navActionGap;
  const inTabBar = floatingNav.inTabBar && actionsWidth <= floatingNav.side - gutter;
  const navTop = inTabBar === floatingNav.inTabBar ? floatingNav.top : top + 6;
  const banner = hero && Boolean(item.artwork);
  const bannerHeight = heroBannerHeight(width);
  // What the header keeps clear over the cover for the floating buttons; none when they are in the tab bar's row.
  // Over a banner, how far the page scrolls before the banner's foot reaches the buttons.
  const navSpace = banner ? bannerHeight - top - albumNavSize : inTabBar ? 0 : tablet ? navHeight : albumNavSize;
  // The push draws the cover, the titles and the buttons; what is under them follows on the frame
  // after the zoom has started, so it never holds the zoom back.
  const started = useTransitionStarted();
  const onArtwork = backdrop !== undefined;
  const backdropColors = useBackdrop(backdrop);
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
    opacity: interpolate(scrollOffset.value, [navSpace, navSpace + 20], [0, 1], Extrapolation.CLAMP),
  }));
  // Fill whatever an overscroll shows above the header with its tint.
  const overscrollStyle = useAnimatedStyle(() => {
    const visible = -scrollOffset.value;
    return { transform: [{ translateY: visible > 0 ? visible + 1 : 0 }] };
  });
  const artSize = beside ? Math.min(220, Math.floor((width - gutter * 2) * 0.46)) : Math.min(238, Math.floor(width * 0.60));
  const artRadius = item.round ? artSize / 2 : beside ? radii.largeCover : radii.heroCover;
  const headerColor = tint && !onArtwork ? interpolateColor(colors.albumTint, [0, 1], [colors.background, tint], 'RGB', { gamma: 1 }) : colors.background;
  // In a native list of songs the list draws the status bar's edge, and the header fills what an overscroll shows above it.
  const nativeEdge = Boolean(songs) && songListDrawsEdge;
  // The shadow needs the cover's shape and an opaque fill to be drawn efficiently.
  const cover = <ZoomTarget style={StyleSheet.flatten([styles.art, beside && styles.besideArt, { borderRadius: artRadius }])}>
    <CollectionCover item={item} size={artSize} radius={artRadius} />
  </ZoomTarget>;
  // A download's status joins the lines without moving an artist's block, which has none of its own, beside the cover.
  const metadata = <AlbumMetadata title={title} artist={artist} artistLinks={artistLinks} info={info} beside={beside}
    details={download ? [...details ?? [], download] : details} />;
  const header = hero ? <>
    {banner ? <HeroBanner artwork={item.artwork!} dim={Boolean(item.dim)} title={title} width={width} height={bannerHeight} top={top}
      scrim={backdropColors.top} scrollOffset={scrollOffset} />
      : <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={3}
        style={[styles.heroTitle, styles.heroTitleAlone, { marginTop: top + navSpace + 18 }]}>{title}</Text>}
    {/* The facts as an album's beside its cover: left-aligned lines, a download's status last. */}
    <View style={styles.heroFacts}>
      <AlbumMetadata info={info} beside details={download ? [...details ?? [], download] : details} />
    </View>
    {status && <View style={styles.heroStatus}>{status}</View>}
    {started && children}
    {songs && songs.sections.length > 0 && <View style={{ height: songs.gap ?? songsGap }} />}
  </> : <>
    <View style={[styles.header, { paddingTop: top + navSpace + (beside ? 18 : 12) }]}>
      {nativeEdge && !onArtwork && <View pointerEvents="none" style={[styles.headerFill, { backgroundColor: headerColor }]} />}
      {tint && !onArtwork && <LinearGradient pointerEvents="none" colors={[headerColor, colors.background]}
        locations={[0, 1]} style={StyleSheet.absoluteFill} />}
      {beside ? <View style={styles.besideRow}>{cover}{metadata}</View> : <>{cover}{metadata}</>}
      {buttons && buttons.length > 0 && <AlbumPlaybackButtons title={title} actions={buttons} />}
      {status}
    </View>
    {description ? <ExpandableText text={description} lines={6} /> : null}
    {started && children}
    {/* Space before the first song, as an album page leaves above its list. */}
    {songs && songs.sections.length > 0 && <View style={{ height: songs.gap ?? songsGap }} />}
  </>;
  const edge = <ScrollEdge solid={top} fade={scrollEdgeFade} color={onArtwork ? backdropColors.top : undefined} />;

  return <View style={styles.page}>
    {/*
      * Behind the page, still while it scrolls. It comes before the scroll view, which the
      * native stack otherwise finds as the first child: it looks there only to scroll a tab's
      * first page to the top when the tab is tapped again, and a detail page is always pushed
      * (tapping its tab goes back instead).
      */}
    {onArtwork && <ArtworkBackdrop artwork={backdrop} />}
    {songs ? (
      <SongListPage sections={started ? songs.sections : noSections} header={header} footer={started && songs.footer}
        rails={started ? songs.rails : undefined} after={started && songs.after} onOpen={onOpen} onEndReached={onEndReached}
        scrollOffset={scrollOffset} bottomInset={bottomInset} inset={songListInset}
        edge={{ element: <View style={{ height: top + scrollEdgeFade }}>{edge}</View>, reveal: [navSpace, navSpace + 20] }} />
    ) : (
      <Animated.ScrollView contentInsetAdjustmentBehavior="never" onScroll={onScroll} onScrollBeginDrag={onScrollBegin} scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false}>
        {header}
      </Animated.ScrollView>
    )}
    {/* Over the backdrop an overscroll shows the backdrop itself. */}
    {!onArtwork && !nativeEdge && <Animated.View pointerEvents="none" style={[styles.overscrollFill, { backgroundColor: headerColor }, overscrollStyle]} />}
    {!nativeEdge && <Animated.View pointerEvents="none" style={[styles.status, { height: top + scrollEdgeFade }, edgeStyle]}>{edge}</Animated.View>}
    {/* No title here: the header's own, an accessibility header, names the page for VoiceOver. */}
    <View pointerEvents="box-none" style={[styles.nav, tablet && styles.tabletNav, { top: navTop }]}
      onLayout={tablet ? event => setNavHeight(event.nativeEvent.layout.height) : undefined}>
      <View pointerEvents="box-none" style={styles.navStart}><BrowseBackButton onPress={onBack} /><OfflineBadge /></View>
      {navItems.length > 0 && <View style={styles.navActions}>
        {navItems.map((item, index) => 'group' in item
          ? <AlbumNavPill key={`group ${index}`} buttons={item.group} />
          : <AlbumNavButton key={item.label} {...item} />)}
      </View>}
    </View>
  </View>;
}

/** A banner's height: a little taller than wide on a phone, so a portrait is framed from the shoulders up; a wide strip on iPad. */
function heroBannerHeight(width: number): number {
  return Math.round(Math.min(width * 1.12, 480));
}

/** The banner's picture fades out over its lower part, onto the page's blurred colours. */
const bannerFade = { colors: ['#000', '#000', 'rgba(0,0,0,0.55)', 'rgba(0,0,0,0)'], locations: [0, 0.52, 0.8, 1] } as const;

/**
 * An artist's picture across the page, under the status bar and the floating buttons, with the
 * name over its foot. Its top is tinted with `scrim`, the colour along the top of the page's
 * backdrop, so the status bar and the buttons read over any picture. Its foot fades out (a mask,
 * not a colour), so the page's blurred colours (`ArtworkBackdrop`, as an album page's) show
 * through under the name. Pulled down past the top, the picture grows to fill the gap, its foot
 * staying under the name. `dim`: faded as a blocked artist's tiles are.
 */
function HeroBanner({ artwork, dim, title, width, height, top, scrim, scrollOffset }: {
  artwork: Artwork; dim: boolean; title: string; width: number; height: number; top: number; scrim: string; scrollOffset: SharedValue<number>;
}) {
  const styles = useStyles();
  const image = useArtworkImage(artwork, Math.max(width, height));
  const stretch = useAnimatedStyle(() => {
    const pull = Math.max(0, -scrollOffset.value);
    return { transform: [{ translateY: -pull / 2 }, { scale: (height + pull) / height }] };
  });
  return <View style={{ width, height }}>
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, stretch]}>
      <MaskedView style={StyleSheet.absoluteFill}
        maskElement={<LinearGradient colors={bannerFade.colors} locations={bannerFade.locations} style={StyleSheet.absoluteFill} />}>
        {/* The tile's picture zooms into the banner and back. */}
        <ZoomTarget style={StyleSheet.absoluteFill}>
          {image && <Image source={image.source} placeholder={image.placeholder} placeholderContentFit="cover" contentFit="cover"
            // A portrait's face is usually above its middle.
            contentPosition={{ top: '30%', left: '50%' }} cachePolicy="memory-disk" recyclingKey={artwork.id} transition={120}
            accessible={false} style={[StyleSheet.absoluteFill, dim && { opacity: unavailableOpacity }]} />}
        </ZoomTarget>
        <LinearGradient colors={[`${scrim}99`, `${scrim}00`]} style={[styles.heroScrim, { height: top + albumNavSize + 40 }]} />
      </MaskedView>
    </Animated.View>
    <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={2} style={[styles.heroTitle, styles.heroTitleOver]}>{title}</Text>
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
  const floatingNav = useFloatingNav(8);
  const { contentTop: top } = floatingNav;
  const back = <><BrowseBackButton onPress={onBack} /><OfflineBadge /></>;
  // In the tab bar's row on iPad; above the message everywhere else.
  return <View style={[styles.page, { paddingTop: top + 8 }]}>
    {floatingNav.inTabBar
      ? <View pointerEvents="box-none" style={[styles.nav, { top: floatingNav.top }]}><View pointerEvents="box-none" style={styles.navStart}>{back}</View></View>
      : <View style={[styles.fallbackNav, styles.navStart]}>{back}</View>}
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

/** Share for an album or playlist page: a public link where the server allows it, else its name. */
function useShare() {
  const shareItem = useShareItem();
  return (target: ShareLinkTarget, text: string) => {
    tapFeedback();
    shareItem(target, text);
  };
}

export function AlbumScreen({ id, onBack, onOpen, onTrackMenu, link, bottomInset = 155 }: PageProps) {
  const styles = useStyles();
  const colors = useColors();
  const { query: album, checkAgain } = useAlbum(id);
  const kept = useDownloadedAlbum(id);
  // A download kept on the phone has the songs, which the tile's summary does not.
  const data = album.isPlaceholderData ? kept ?? album.data : album.data ?? kept;
  const wanted = useWanted(id, data?.wanted);
  const actions = usePlaybackActions();
  const { offline, viewer } = useAvailabilityFlags();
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
  const firstScreen = useFirstScreenRows();
  const pickVersion = useVersionPick();
  const versionPicks = useStartGuard();
  // A pick the server refused says so on the Versions button and under the buttons for a few
  // seconds, as a radio that didn't start does; the menu opens again to try again.
  const versionFailures = useBriefFailures<true>();
  const discs = data?.discs;
  const tracks = useMemo(() => discs?.flatMap(disc => disc.tracks) ?? [], [discs]);
  // Songs like the album, under its own: the album's Similar songs mix, made by the server at most
  // once a day. Asked for at once (a tile asks as a finger lands), so it is in by the time it shows.
  const similar = useSimilarMix({ type: 'album', id }, {
    enabled: Boolean(album.data && !album.isPlaceholderData && !offline && albumMixAvailable(album.data, viewer)),
  });
  const allVersions = data?.versions;
  const shownId = data?.id;
  const versionsShown = useMemo(() => allVersions?.filter(other => other.id !== shownId) ?? [], [allVersions, shownId]);
  const moreBy = data?.moreBy;
  // Cover rails under the songs: drawn as native UIKit cells on iOS (`SongListPage`), so every
  // album shows them with its songs without waiting for the push to settle.
  const rails = useMemo<SongPageRail[]>(() => {
    const list: SongPageRail[] = [];
    if (versionsShown.length > 0) {
      list.push({
        id: 'versions',
        title: 'Other versions',
        items: versionsShown.map(other => albumCollection(other, link, releaseSubtitle(other))),
      });
    }
    if (moreBy && moreBy.albums.length > 0) {
      list.push({
        id: 'more-by',
        title: `More by ${moreBy.artist.name}`,
        items: moreBy.albums.map(other => albumCollection(other, link, releaseSubtitle(other))),
        onSeeAll: () => { tapFeedback(); onOpen(link('artist', moreBy.artist.id)); },
      });
    }
    return list;
  }, [link, moreBy, onOpen, versionsShown]);
  const playable = useAnyPlayable(tracks);
  if (!data) return <PageFallback query={album} what="this album" onBack={onBack} />;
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
      reportQueued(data.title, placement);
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

  const format = album.isPlaceholderData ? null : albumFormat(data);
  const note = albumNote(data, viewer);
  const footerMeta = albumFooter(data);
  const hasFooter = Boolean(footerMeta.date || footerMeta.label || data.description);
  const sections = albumSections(data.discs, { id: data.id, artistCredit: data.artistCredit }, {
    context,
    onPlay: start => play(undefined, start), onContinue: start => actions.continueFrom(tracks, start, context), onTrackMenu: track => onTrackMenu(track),
  });
  return <DetailPage item={albumCollection(data, link)} tint={data.artwork?.color ?? fallbackTint} backdrop={data.artwork} title={data.title}
    artist={data.artistCredit} artistLinks={artistLinks}
    // "Album" goes without saying on an album's page; a single, an EP or a live record says what it is.
    info={[data.type !== 'album' && albumTypeLabels[data.type], data.genres[0], data.year].filter(Boolean).join(' · ')}
    details={[
      // The format in plain words like the facts above it (the pill is Now Playing's), read by its spoken name.
      format && { text: format.label, spoken: format.accessibilityLabel },
      note ? { text: note } : null,
      tracks.length > 0 && { text: songCount(tracks, data.durationMs) },
    ]}
    buttons={buttons} download={control.line} status={versionFailed && <FailureLine message={versionFailure(data.title)} />}
    nav={[
      // The heart saves the album to the library. The placeholder does not know whether it is saved.
      !album.isPlaceholderData && { ...heartButton(liked, data.title, likeFailure),
        onPress: () => { tapFeedback(); setLiked('album', data.id, !liked, data.title); } },
      control.nav,
      versions,
      { icon: 'ellipsis', label: `More options for ${data.title}`, menu },
    ]}
    onBack={onBack} onOpen={onOpen} bottomInset={bottomInset}
    // The songs first, as on web; then what the record's back says, description, native rails and Similar songs.
    songs={{
      sections,
      gap: albumSongsGap,
      footer: hasFooter ? <>
        <AlbumFooter album={data} />
        {data.description ? <ExpandableText text={data.description} lines={6} /> : null}
      </> : false,
      rails,
      after: similar.data ? <SimilarSongs mix={similar.data} albumId={data.id} onOpen={() => onOpen(link('songs', similarSongsId('album', data.id)))}
        onTrackMenu={onTrackMenu} /> : false,
    }}>
    {!tracks.length && <View style={styles.albumTracks}>
      {/* Opened from a tile, the page knows how many songs are coming: rows stand in for them. */}
      {album.isPlaceholderData ? <SkeletonRows numbered count={Math.min(data.trackCount || placeholderRows, firstScreen)} />
        : awaiting && !overdue ? <View style={styles.lookingUp} accessible accessibilityLabel="Looking up the songs">
          <ActivityIndicator color={colors.muted} />
          <Text style={styles.lookingUpText}>Looking up the songs…</Text>
        </View>
          : overdue ? <EmptyState icon="music.note" title="Still looking for the songs"
            description="This is taking longer than usual. They will show up here when they arrive."
            action={{ title: 'Check again', onPress: () => void checkNow(), busy: checking }} />
            : <EmptyState icon="music.note" title="No songs listed" description="The server doesn’t know this album’s songs yet."
              action={offline ? undefined : { title: 'Check again', onPress: () => void checkNow(), busy: checking }} />}
    </View>}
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
  const context: PlaybackContext = { type: 'mix', id: mix.id, title: mix.name };
  const play = (track: TrackSummary) => {
    tapFeedback();
    actions.playTracks(mix.tracks, { start: mix.tracks.indexOf(track), context });
  };
  return <View style={styles.section}>
    <SectionTitle title="Similar songs" onPress={onOpen} />
    <ScrollView horizontal showsHorizontalScrollIndicator={false} decelerationRate="fast" snapToInterval={columnWidth + similarGap}
      contentContainerStyle={styles.similarColumns}>
      {columns.map((column, index) => <View key={index} style={{ width: columnWidth }}>
        <SongList tracks={column} noSwipes context={context} onPlay={start => play(column[start]!)}
          onContinue={start => actions.continueFrom(mix.tracks, mix.tracks.indexOf(column[start]!), context)} onTrackMenu={onTrackMenu} />
      </View>)}
    </ScrollView>
  </View>;
}

/**
 * An album's songs as a page's sections: one per disc, each under its heading when there is more
 * than one, as each disc's numbering starts again at 1. `onPlay` and `onContinue` take the index
 * in the whole album.
 */
function albumSections(discs: readonly AlbumDetail['discs'][number][], album: { id: string; artistCredit: string }, { context, onPlay, onContinue, onTrackMenu }: {
  context: PlaybackContext;
  onPlay: (start: number) => void; onContinue: (start: number) => void; onTrackMenu: (track: TrackSummary) => void;
}): SongPageSection[] {
  const filled = discs.filter(disc => disc.tracks.length);
  let offset = 0;
  return filled.map(disc => {
    const start = offset;
    offset += disc.tracks.length;
    return {
      id: String(disc.disc),
      heading: filled.length > 1 ? <DiscHeading title={discHeading(disc)} /> : undefined,
      // As the short list an album's songs were: its separators stop short of the row's end.
      separatorTrailing: shortListSeparatorEnd,
      songs: {
        tracks: disc.tracks, numbered: true, album, context, onTrackMenu,
        onPlay: index => onPlay(start + index), onContinue: index => onContinue(start + index),
      },
    };
  });
}

/** A disc's heading over its songs. Drawn where the page is, so it takes the page's palette (the artwork's). */
function DiscHeading({ title }: { title: string }) {
  const styles = useStyles();
  return <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={styles.discHeader}>{title}</Text>;
}

/** Under the tracklist, as on a record's back: when it came out, and who put it out. Shown with no songs listed too, as on web. */
function AlbumFooter({ album }: { album: Pick<AlbumDetail, 'releaseDate' | 'year' | 'label'> }) {
  const styles = useStyles();
  const { date, label } = albumFooter(album);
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

function TrackListPage({ item, title, info, tracks, complete = true, playAll, context, empty, loadMore, loadingMore, download, nav, props }: {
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
  nav?: readonly (AlbumNavProps | false)[];
  props: PageProps;
}) {
  const styles = useStyles();
  const actions = usePlaybackActions();
  const playable = useAnyPlayable(tracks);
  /** The whole list, loading the rest of it first when it is shown in part. */
  const withAll = (shuffle: boolean, start: number | undefined, run: (all: readonly TrackSummary[]) => void) => {
    if (playAll) playAll.run(start, shuffle, run);
    else run(tracks);
  };
  const play = (shuffle?: boolean, start?: number) => {
    tapFeedback();
    withAll(Boolean(shuffle), start, all => actions.playTracks(all, { start, shuffle, context }));
  };
  const songs: SongListProps = { tracks, artist: context.type === 'artist' ? context.id ?? undefined : undefined, context,
    onPlay: start => play(undefined, start), onTrackMenu: track => props.onTrackMenu(track) };
  // The ⋯ menu plays the whole list, as an album's does.
  const menu = playActions(playable, {
    play: shuffle => play(shuffle),
    enqueue: placement => withAll(false, undefined, all => {
      actions.enqueue(all, placement);
      reportQueued(title, placement);
    }),
  });
  // Playing could load only part of the list: it says so under the header, for a few seconds.
  return <DetailPage item={item} tint={null} backdrop={collectionBackdrop(item)} title={title} info={info}
    details={[tracks.length > 0 && { text: songCount(tracks, undefined, complete) }]}
    nav={[
      ...nav ?? [],
      download?.nav ?? false,
      menu.length > 0 && { icon: 'ellipsis', label: playAll?.busy ? `Loading ${title}` : `More options for ${title}`, busy: Boolean(playAll?.busy), menu },
    ]} download={download?.line} status={playAll?.failed && <FailureLine message={playAllFailure} />}
    onBack={props.onBack} onEndReached={loadMore} bottomInset={props.bottomInset ?? 155}
    // The spinner for the next page hangs under the last song, in the room left for the mini-player:
    // the footer keeps its height, so the list never lays its songs out again for it.
    songs={tracks.length ? { sections: [{ id: 'songs', songs }], footer: <View>{loadingMore && <ActivityIndicator style={styles.nextPage} />}</View> } : undefined}>
    {/* The header counts the songs, as an album's does. */}
    {tracks.length ? null
      : <EmptyState icon={item.special === 'liked' ? 'heart' : 'clock.arrow.circlepath'} {...empty} />}
  </DetailPage>;
}

function LikedScreen(props: PageProps) {
  const liked = useLikedTracks();
  // The device's library holds every liked song: the page opens with the first of them and
  // takes the rest once its push has finished, so its list is laid out whole once, out of the
  // zoom's way, and doesn't grow (and lay out every row again) as it is scrolled.
  const settled = useTransitionSettled();
  const { showAll } = liked;
  useEffect(() => {
    if (settled) showAll?.();
  }, [settled, showAll]);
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
    empty={emptyLiked('phone')} props={props} />;
}

function HistoryScreen(props: PageProps) {
  const history = useHistory();
  const playAll = usePlayAll({ list: history, fetchPage: historyPage, tracksOf: historyTracks });
  const tracks = useMemo(() => historyTracks(history.items), [history.items]);
  if (!history.data) return <PageFallback query={history} what="your history" onBack={props.onBack} />;
  return <TrackListPage item={recentCollection(props.link)} title="Recently Played" info="Listening history"
    tracks={tracks} complete={!history.hasNextPage} playAll={playAll} context={{ type: 'history', id: null, title: 'Recently Played' }}
    loadMore={history.loadMore} loadingMore={history.isFetchingNextPage}
    empty={emptyHistory} props={props} />;
}

function UserPlaylistScreen({ id, onBack, onOpen, onTrackMenu, link, bottomInset = 155 }: PageProps) {
  const styles = useStyles();
  const { state } = useAccount();
  const sharePlaylist = useShare();
  const playlist = usePlaylist(id);
  const kept = useDownloadedPlaylist(id);
  // Opened from a tile, the page has the tile's summary until the playlist loads: no songs yet.
  const placeholder = playlist.isPlaceholderData && !kept;
  const loaded = playlist.isPlaceholderData ? undefined : playlist.data;
  // Deleted on another device: the server's 404 wins over the copy loaded before it and over
  // a downloaded one, so the page says it is gone and offers nothing to edit.
  const data = isNotFound(playlist.error) ? undefined : (playlist.isPlaceholderData ? kept ?? playlist.data : playlist.data ?? kept);
  const actions = usePlaybackActions();
  const { offline } = useRealtime();
  const edits = usePlaylistActions();
  // A removal, move or deletion the server refused: put back, and said under the header.
  const failure = usePlaylistFailure(id);
  const download = useDownloadActions();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const control = useDownloadControl(playlistCollectionId(id), data?.name ?? '',
    loaded?.items.map(item => item.track), () => download.playlist(loaded!));
  const items = data?.items;
  const tracks = useMemo(() => items?.map(item => item.track) ?? [], [items]);
  const playable = useAnyPlayable(tracks);
  // The kept copy has no item ids, and edits need the server.
  const viewer = state.status === 'signedIn' ? state.user.id : null;
  const mine = Boolean(data) && data!.ownerId === viewer && Boolean(loaded) && !offline;
  // A smart playlist's songs come from its rules (Edit Rules): none are moved or removed here.
  const smart = Boolean(data?.smart);
  const editsItems = Boolean(data) && playlistEditsItems(data!, { viewer, loaded: Boolean(loaded), offline });
  const firstScreen = useFirstScreenRows();
  const play = (shuffle?: boolean, start?: number) => {
    if (!data) return;
    tapFeedback();
    actions.playTracks(tracks, { start, shuffle, context: { type: 'playlist', id: data.id, title: data.name } });
  };
  const itemIds = useMemo(() => items?.map(item => item.itemId) ?? [], [items]);
  const names = useMemo(() => (data ? addedByNames(data) : undefined), [data]);
  const songListProps: SongListProps = {
    tracks,
    addedByNames: names,
    context: data ? { type: 'playlist', id: data.id, title: data.name } : undefined,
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
    ...playActions(playable, {
      play: shuffle => play(shuffle),
      enqueue: placement => {
        actions.enqueue(tracks, placement);
        reportQueued(data.name, placement);
      },
    }),
    ...mine ? [
      // A smart playlist's rules, with its name and visibility, are edited in one sheet.
      ...smart ? [{ title: 'Edit Rules', icon: 'slider.horizontal.3', onPress: () => onOpen({ pathname: '/smart-playlist', params: { id: data.id } }) }] : [],
      { title: 'Rename', icon: 'pencil', onPress: rename },
      { title: 'Delete Playlist', icon: 'trash', destructive: true, onPress: remove },
    ] : [],
  ];

  const playlistItem = playlistCollection(data, link);
  return <DetailPage item={playlistItem} tint={data.artworks[0]?.color ?? null} backdrop={collectionBackdrop(playlistItem)} title={data.name}
    // The tile's summary counts the songs too, so the header is the same before and after they load.
    details={[tracks.length > 0 ? { text: songCount(tracks, data.durationMs) }
      : placeholder && data.trackCount > 0 && { text: songCountLabel(data.trackCount, { durationMs: data.durationMs, complete: true }) }]}
    artist={state.status === 'signedIn' && data.ownerId === state.user.id ? undefined : data.ownerName} info={playlistInfoLabel(data)}
    description={data.description}
    download={control.line} status={failure && <FailureLine message={failure} />}
    nav={[
      control.nav,
      editsItems && Platform.OS === 'ios' && tracks.length > 1 && { icon: editing ? 'checkmark' : 'arrow.up.arrow.down',
        label: editing ? 'Finish reordering' : 'Reorder songs', selected: editing, onPress: () => { tapFeedback(); setEditing(!editing); } },
      // While the playlist is deleted the button waits for the server, with nothing to choose.
      deleting ? { icon: 'ellipsis', label: `Deleting ${data.name}`, busy: true, onPress: () => undefined }
        : menu.length > 0 && { icon: 'ellipsis', label: `More options for ${data.name}`, menu },
      (mine || data.isPublic) && { icon: 'square.and.arrow.up', label: `Share ${data.name}`, onPress: () => sharePlaylist({ kind: 'playlist', id: data.id, title: data.name }, data.name) },
    ]}
    onBack={onBack} bottomInset={bottomInset} songs={tracks.length ? { sections: [{ id: 'songs', songs: songListProps }] } : undefined}>
    {tracks.length ? null
      : placeholder ? <View style={styles.placeholderRows}><SkeletonRows count={Math.min(data.trackCount || placeholderRows, firstScreen)} /></View>
      : <EmptyState icon="music.note.list" {...emptyPlaylist(smart)} />}
  </DetailPage>;
}

function BlockedArtistBanner({ name, onUnblock }: { name: string; onUnblock: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return <View style={styles.blockedBanner} accessibilityRole="summary">
    <View style={styles.blockedBannerHeader}>
      <Icon name="nosign" size={18} color={colors.muted} />
      <Text style={styles.blockedBannerTitle}>{blockedArtistTitle}</Text>
    </View>
    <Text style={styles.blockedBannerBody}>{blockedArtistBody(name)}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={`Unblock ${name}`} onPress={() => { tapFeedback(); onUnblock(); }}
      style={({ pressed }) => [styles.blockedBannerButton, pressed && styles.pressed]}>
      <Text style={styles.blockedBannerButtonText}>Unblock artist</Text>
    </Pressable>
  </View>;
}

export function ArtistScreen({ id, onBack, onOpen, onTrackMenu, link, bottomInset = 155 }: PageProps) {
  const artist = useArtist(id);
  const [scrolled, setScrolled] = useState(false);
  const settled = useTransitionSettled(scrolled);
  const actions = usePlaybackActions();
  const { offline, viewer } = useAvailabilityFlags();
  const likeFailure = useLikeFailure('artist', id);
  const { setLiked, setArtistBlocked } = useLibraryActions();
  const starts = useStartGuard();
  const kept = useDownloadedArtist(id);
  const download = useDownloadActions();
  const [downloadError, setDownloadError] = useState<string | null>(null);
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
    || data.topTracks.some(track => track.availability === 'server')
    || data.sections.some(section => section.key === appearsOnKey && (section.total > section.items.length || section.items.some(album => album.ownedTrackCount > 0)))));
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
  const toggleBlocked = () => { void setArtistBlocked(data.id, !blocked, data.name); };
  const moreMenu = !offline ? [{
    title: blocked ? 'Unblock artist' : 'Block artist',
    icon: 'nosign',
    onPress: toggleBlocked,
  }] : [];

  const releases = placeholder ? null : releaseSummary(data);
  // The disambiguation ("60s band from the UK") tells same-name artists apart, as on web.
  return <DetailPage item={{ ...artistCollection(data, link), dim: blocked }} tint={null} title={data.name}
    // On the picture's blurred colours, as an album page is on its cover's; the banner's foot fades into them.
    backdrop={data.image ?? null} hero
    details={[releases ? { text: releases } : null]}
    // Someone who may not fetch music is told how much of the discography plays, as on web.
    info={artistFacts(data, { blocked, placeholder, viewer })}
    download={control.line}
    status={downloadError && !kept ? <FailureLine message={downloadError} /> : undefined}
    nav={[
      // Saving and downloading the artist share one pill.
      { group: [
        // The heart saves (follows) the artist, which puts it in the library. The placeholder
        // does not know whether the artist is saved.
        !placeholder && { ...heartButton(liked, data.name, likeFailure), onPress: () => { tapFeedback(); setLiked('artist', data.id, !liked, data.name); } },
        !blocked && (startingDownload ? { icon: 'arrow.down.circle', label: `Finding songs by ${title} to download`, busy: true, onPress: noop } : control.nav),
      ] },
      moreMenu.length > 0 && { icon: 'ellipsis', label: `More options for ${data.name}`, menu: moreMenu },
    ]}
    onBack={onBack} onScrollBegin={scrolled ? undefined : () => setScrolled(true)} bottomInset={bottomInset}>
    {blocked && <BlockedArtistBanner name={data.name} onUnblock={() => void setArtistBlocked(data.id, false, data.name)} />}
    {kept && !saved && kept.tracks.length > 0 && <TrackSection title="Downloaded Songs"
      onSeeAll={kept.tracks.length > songLimit ? () => onOpen(link('songs', `downloaded-artist~${id}`)) : undefined}>
      <SongList tracks={kept.tracks.slice(0, songLimit)} artist={data.id} forceUnavailable={blocked ? ARTIST_BLOCKED_LABEL : undefined} onTrackMenu={track => onTrackMenu(track)}
        context={context} onPlay={start => actions.playTracks(kept.tracks, { start, context })} onContinue={start => actions.continueFrom(kept.tracks, start, context)} />
    </TrackSection>}
    {/* Opened from a tile, the header is the tile's; rows stand in for the top songs until the page loads. */}
    {placeholder ? <TrackSection title="Top Songs"><SkeletonRows count={songLimit} /></TrackSection>
      : <ArtistBody artist={data} blocked={blocked} downloadedId={saved ? id : undefined} settled={settled} link={link} onOpen={onOpen}
        context={context} onPlay={start => play(undefined, start)} onTrackMenu={onTrackMenu} />}
  </DetailPage>;
}

/**
 * What an artist page shows under its header, as on web: top songs, the discography, similar
 * artists, then About. Each rail stops at `railLimit` tiles, with "See all" for the rest: a
 * long discography (thousands of releases for a composer) mounted in full froze the app.
 */
function ArtistBody({ artist, blocked, downloadedId, settled, link, onOpen, context, onPlay, onTrackMenu }: {
  downloadedId?: string; artist: ArtistDetail; blocked: boolean; context: PlaybackContext; onPlay: (start: number) => void;
  /**
   * The push has landed: until then only the top songs and the first rail (the first screen) are
   * drawn, and the other rails, similar artists and About follow.
   */
  settled: boolean;
} & Pick<PageProps, 'link' | 'onOpen' | 'onTrackMenu'>) {
  const styles = useStyles();
  const actions = usePlaybackActions();
  const top = artist.topTracks;
  const groups = useMemo(() => releaseGroups(artist), [artist]);
  const prefetchVisible = useVisiblePrefetch(settled);
  return <>
    {top.length > 0 && <TrackSection title={downloadedId ? 'Downloaded Songs' : 'Top Songs'}
      onSeeAll={top.length > songLimit ? () => onOpen(link('songs', downloadedId ? `downloaded-artist~${downloadedId}` : songsId('top', artist.id))) : undefined}>
      <SongList tracks={top.slice(0, songLimit)} artist={artist.id} forceUnavailable={blocked ? ARTIST_BLOCKED_LABEL : undefined} context={context} onPlay={onPlay}
        onContinue={start => actions.continueFrom(top, start, context)} onTrackMenu={track => onTrackMenu(track)} />
    </TrackSection>}
    {(settled ? groups : groups.slice(0, 1)).map(group => <View key={group.key} style={styles.section}>
      <SectionTitle title={group.title}
        onPress={group.total > Math.min(group.albums.length, railLimit)
          ? () => onOpen(link('releases', releasesId(artist.id, group.key))) : undefined} />
      {/* Gray only what does not play for this viewer (`albumPresentation`, applied by the rail), or everything when blocked. */}
      <ReleaseRail group={group} artistId={artist.id} blocked={blocked} link={link} onVisible={prefetchVisible} />
    </View>)}
    {settled && artist.similar.length > 0 && <View style={styles.section}>
      <SectionTitle title="Similar Artists" />
      <CollectionRail items={artist.similar.map(similar => artistCollection(similar, link))} size={110} />
    </View>}
    {/* Three lines, with More for the rest, and Read more for where the biography comes from. */}
    {settled && artist.bio && <View style={styles.section}>
      <SectionTitle title="About" />
      <ExpandableText text={artist.bio} lines={3} flush link={artist.bioUrl ? <Pressable accessibilityRole="link"
        accessibilityHint="Opens the whole biography in a browser" hitSlop={8} style={({ pressed }) => pressed && styles.pressed}
        onPress={() => { tapFeedback(); void WebBrowser.openBrowserAsync(artist.bioUrl!); }}>
        <Text style={styles.moreLabel}>Read more</Text>
      </Pressable> : undefined} />
    </View>}
  </>;
}

/** One heading of an artist's discography as a rail, the first `railLimit` of it. */
function ReleaseRail({ group, artistId, blocked, link, onVisible }: {
  group: ReleaseGroup; artistId: string; blocked: boolean; link: PageProps['link']; onVisible: (items: readonly Collection[]) => void;
}) {
  const items = useMemo(() => group.albums.slice(0, railLimit).map(album => releaseTile(album, group.key, link, artistId, blocked)),
    [artistId, blocked, group, link]);
  return <CollectionRail items={items} onVisible={onVisible} />;
}

/** Releases on screen at once, at most, whose pages are fetched ahead. */
const prefetchedPerPage = 12;

/**
 * Fetches ahead the album pages of the release tiles on screen (`usePagePrefetch`'s `later`),
 * once the page has `settled`, so a tap on one finds its songs there. At most
 * `prefetchedPerPage` per page: scrolling far along a discography does not fetch all of it.
 */
function useVisiblePrefetch(settled: boolean) {
  const prefetch = usePagePrefetch();
  const seen = useRef(new Set<string>());
  const waiting = useRef<readonly Collection[]>([]);
  const fetchAhead = useCallback((items: readonly Collection[]) => {
    for (const item of items) {
      if (item.kind !== 'album' || item.dim || seen.current.has(item.key) || seen.current.size >= prefetchedPerPage) continue;
      seen.current.add(item.key);
      prefetch('album', item.key, { later: true });
    }
  }, [prefetch]);
  useEffect(() => {
    if (!settled) return;
    fetchAhead(waiting.current);
    waiting.current = [];
  }, [fetchAhead, settled]);
  return useCallback((items: readonly Collection[]) => {
    if (settled) fetchAhead(items);
    else waiting.current = [...waiting.current, ...items];
  }, [fetchAhead, settled]);
}

/**
 * Every release under one heading of an artist's discography, from "See all": paged from the
 * server for one of its sections.
 */
export function ReleasesScreen({ id, onBack, link, bottomInset = 155 }: PageProps) {
  const [artistId, key] = splitId(id);
  const artist = useArtist(artistId);
  const { viewer } = useAvailabilityFlags();
  const { setArtistBlocked } = useLibraryActions();
  const blocked = Boolean(artist.data?.blocked) || isArtistBlocked(artistId, viewer);
  const group = useMemo(() => artist.data && releaseGroups(artist.data).find(item => item.key === key), [artist.data, key]);
  const paged = isArtistSectionKey(key) && Boolean(artist.data);
  const releases = useArtistReleases(artistId, isArtistSectionKey(key) ? key : 'album', paged);
  const albums = paged ? releases.items : group?.albums ?? [];
  const items = useMemo(() => albums.map(album => releaseTile(album, key, link, artistId, blocked)), [albums, artistId, blocked, key, link]);
  const loading = !artist.data || artist.isPlaceholderData;
  return <CollectionGridPage title={group?.title ?? 'Releases'} detail={artist.data?.name} sections={[{ items }]} onBack={onBack}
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
  if (!kept) return <CollectionGridPage title="Downloaded Songs" sections={[]} onBack={props.onBack} bottomInset={props.bottomInset ?? 155}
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

/** A mix made for the user: Play, Shuffle, its songs, and a heart to save it to the library. */
function MixScreen({ mix, props }: { mix: ReturnType<typeof useMix>; props: PageProps }) {
  const data = mix.data;
  const liked = useLiked('mix', data?.id, data?.liked);
  const likeFailure = useLikeFailure('mix', data?.id);
  const { setLiked } = useLibraryActions();
  if (!data) return <PageFallback query={mix} what="this mix" onBack={props.onBack} />;
  return <TrackListPage item={mixCollection(data, props.link)} title={data.name} info={data.description} tracks={data.tracks}
    nav={[{ ...heartButton(liked, data.name, likeFailure), onPress: () => { tapFeedback(); setLiked('mix', data.id, !liked, data.name); } }]}
    context={{ type: 'mix', id: data.id, title: data.name }} loadMore={noop} loadingMore={false}
    empty={emptyMix} props={props} />;
}

function TopSongsScreen({ artistId, props }: { artistId: string; props: PageProps }) {
  const artist = useArtist(artistId);
  if (!artist.data || artist.isPlaceholderData) return <PageFallback query={artist} what="these songs" onBack={props.onBack} />;
  const data = artist.data;
  return <TrackListPage item={artistCollection(data, props.link)} title="Top Songs" info={data.name} tracks={data.topTracks}
    context={{ type: 'artist', id: data.id, title: data.name }} loadMore={noop} loadingMore={false}
    empty={emptyTopSongs} props={props} />;
}

function HomeSongsScreen({ sectionId, props }: { sectionId: string; props: PageProps }) {
  const home = useHome();
  const section = home.data?.sections.find((item): item is Extract<HomeSection, { kind: 'tracks' }> => item.kind === 'tracks' && item.id === sectionId);
  if (!section) return <PageFallback query={home} what="these songs" onBack={props.onBack} />;
  const item: Collection = { key: section.id, kind: 'playlist', special: 'playlist', title: section.title, subtitle: 'Home', href: props.link('songs', props.id) };
  return <TrackListPage item={item} title={section.title} info="From Home" tracks={section.tracks}
    context={{ type: 'other', id: section.id, title: section.title }} loadMore={noop} loadingMore={false}
    empty={emptyHomeSongs} props={props} />;
}

const noop = () => undefined;

/**
 * One genre, from the genre tiles on Search: albums of it recommended for the user (which may
 * be on demand), then the user's own albums of it.
 */
export function GenreScreen({ id, onBack, link, bottomInset = 155 }: PageProps) {
  const albums = useGenreAlbums(id);
  const recommended = useGenreRecommendations(id);
  const items = useMemo(() => albums.items.map(album => albumCollection(album, link)), [albums.items, link]);
  const picks = useMemo(() => (recommended.data ?? []).map(album => albumCollection(album, link)), [recommended.data, link]);
  // Both in one grid of the same tiles; the user's own albums are headed only under picks.
  const sections = useMemo(() => [
    { title: 'Recommended', items: picks },
    { title: picks.length ? 'In your library' : undefined, items },
  ], [items, picks]);
  return <CollectionGridPage title={id} sections={sections} onBack={onBack} bottomInset={bottomInset}
    onEndReached={albums.loadMore} loadingMore={albums.isFetchingNextPage}
    footer={!albums.data ? <QueryState query={albums} what={id} />
      : !albums.items.length && !picks.length && <EmptyState icon="square.stack" title="No albums yet" description={`Albums tagged ${id} show up here.`} />} />;
}

/**
 * A titled grid of tiles, drawn as it scrolls into view: a genre's albums, or all of one
 * discography heading. Its sections follow one another in the same grid, each under its heading.
 */
function CollectionGridPage({ title, detail, sections, header, footer, onBack, onEndReached, loadingMore = false, bottomInset }: {
  title: string;
  /** A line over the title, such as the artist whose releases these are. */
  detail?: string;
  sections: readonly GridSection<Collection>[];
  /** Under the title: the loading state, or what to say when there is nothing. */
  header?: ReactNode;
  /** Under the tiles: the loading state of the last section, under the ones that have loaded. */
  footer?: ReactNode;
  onBack: () => void;
  onEndReached?: () => void;
  loadingMore?: boolean;
  bottomInset: number;
}) {
  const styles = useStyles();
  const floatingNav = useFloatingNav(8);
  const { contentTop: top } = floatingNav;
  const contentGap = floatingNav.inTabBar ? 12 : 8 + albumNavSize;
  const list = useAnimatedRef<Animated.FlatList<GridEntry<Collection>>>();
  const scrollOffset = useScrollOffset(list);
  const { width, fontScale } = useWindowDimensions();
  const collectionDim = useCollectionDim();
  const actionsFor = useCollectionActions();
  // The size chosen in the Library, so its grids and these match.
  const { columns, tileSize: size } = gridLayout(width, fontScale, useLibraryView().size);
  const entries = useMemo(() => gridSections(sections.map(section => ({ ...section, items: section.items.map(collectionDim) })), columns),
    [sections, columns, collectionDim]);
  const renderEntry = useCallback(({ item: entry }: { item: GridEntry<Collection> }) => 'heading' in entry
    ? <SectionTitle title={entry.heading} style={entry.first ? styles.gridHeading : [styles.gridHeading, styles.gridHeadingAfter]} />
    : <CollectionGridRow items={entry.row.map(item => ({
      id: item.key, title: item.title, subtitle: item.subtitle, size, cover: <CollectionCover item={item} size={size} />, href: item.href, preview: item.preview, dim: item.dim,
      actions: actionsFor(item),
    }))} />, [actionsFor, size, styles]);
  // The tiles scroll on under the status bar and the floating back button, as on the other pages.
  return <View style={styles.page}>
    <Animated.FlatList ref={list} data={entries} renderItem={renderEntry} keyExtractor={gridEntryKey}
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
      ListFooterComponent={footer || loadingMore ? <>{footer}{loadingMore && <ActivityIndicator style={styles.more} />}</> : undefined} />
    <ScrollEdge solid={top} fade={scrollEdgeFade} scrollOffset={scrollOffset} contentGap={contentGap} />
    <View pointerEvents="box-none" style={[styles.nav, { top: floatingNav.top }]}>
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
  tabletNav: { flexWrap: 'wrap', alignItems: 'flex-start' },
  navActions: { flexDirection: 'row', gap: navActionGap, marginLeft: 'auto' },
  // The back button, and beside it the Offline badge when the server cannot be reached, as on the tabs' pages.
  navStart: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fallbackNav: { paddingHorizontal: gutter, alignItems: 'flex-start' },
  overscrollFill: { position: 'absolute', bottom: '100%', height: '100%', left: 0, right: 0 },
  // Above the header, inside it: what an overscroll of a native list shows there.
  headerFill: { position: 'absolute', bottom: '100%', height: 2000, left: 0, right: 0 },
  status: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
  header: { alignItems: 'center', paddingHorizontal: gutter },
  // Under the cover, opaque: a shadow over a translucent fill is drawn from the layer's contents, every frame.
  art: { marginTop: 8, marginBottom: 21, backgroundColor: colors.background, shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.42, shadowRadius: 22 },
  besideRow: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'flex-start', gap: 16 },
  besideArt: { marginTop: 0, marginBottom: 0, shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.28, shadowRadius: 14 },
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
  // Where a playlist's first row starts: the long list's inset, under the header's gap.
  placeholderRows: { marginTop: 18, marginHorizontal: songListInset },
  // Across the page (the songs are inset from its edges), on the gutter.
  discHeader: { color: colors.muted, fontSize: 13, fontWeight: '600', marginTop: 14, marginBottom: 4, marginHorizontal: gutter },
  albumFooter: { marginHorizontal: gutter, marginTop: 18, gap: 3 },
  albumFooterText: { color: colors.quiet, fontSize: 13 },
  section: { marginTop: 28 },
  // The name as large as a tab's title, over the banner's foot or, with no picture, where it would be.
  heroTitle: { color: colors.text, fontSize: 40, lineHeight: 44, letterSpacing: -1.2, fontWeight: '800' },
  // On the banner's foot, with the facts close under it: the name and its lines read as one block.
  heroTitleOver: { position: 'absolute', left: gutter, right: gutter, bottom: 0 },
  heroTitleAlone: { marginHorizontal: gutter },
  heroScrim: { position: 'absolute', top: 0, left: 0, right: 0 },
  heroFacts: { flexDirection: 'row', paddingHorizontal: gutter, marginTop: 1 },
  heroStatus: { paddingHorizontal: gutter },
  genreBody: { paddingHorizontal: gutter },
  genreTitle: { color: colors.text, fontSize: 34, letterSpacing: -1.4, fontWeight: '800', marginTop: 10, marginBottom: 18 },
  // On the grid's gutters already. A later section's heading keeps the gap a page's sections
  // have: the row above it leaves 19 of its own, and a little more under its text.
  gridHeading: { marginHorizontal: 0 },
  gridHeadingAfter: { marginTop: 10 },
  gridDetail: { color: colors.muted, fontSize: 15, fontWeight: '600', marginTop: 10 },
  gridTitleUnderDetail: { marginTop: 2 },
  more: { marginVertical: 20 },
  nextPage: { position: 'absolute', top: 20, alignSelf: 'center' },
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
