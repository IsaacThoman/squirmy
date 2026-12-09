import type { AlbumDetail, Artwork, MixDetail, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import MaskedViewClass from '@react-native-masked-view/masked-view';
import { useCallback, useMemo, useRef, useState, type ComponentType, type ReactElement, type ReactNode, type RefObject } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type HostInstance, type ViewProps } from 'react-native';
import Animated, { Extrapolation, interpolate, interpolateColor, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useScrollOffset, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { usePreventZoomTransitionDismissal, type Href } from 'expo-router';
import { useArtworkImage } from '../data/artwork';
import { usePlaybackActions } from '../playback';
import { ArtworkBackdrop, useBackdrop } from '../ArtworkBackdrop';
import { ArtworkSurface, createThemedStyles, radii, unavailableOpacity, useColors } from '../theme';
import { Icon } from '../ui';
import { AlbumNavButton, AlbumPlaybackButtons, BrowseBackButton, type AlbumNavProps, type AlbumPlaybackProps } from './AlbumButtons';
import { AlbumMetadata, titleFitsBeside, type AlbumMetadataProps, type DetailLine } from './AlbumMetadata';
import { planNavGroup } from './headerActions';
import { NavDone, NavGroup, navGroupSlot } from './NavGroup';
import { CollectionGridRow } from './BrowseControls';
import { gridLayout } from './gridLayout';
import { useLibraryView } from './libraryView';
import { CollectionCover, EmptyState, gutter, nearEnd, songListInset, OfflineBadge, QueryState, SectionTitle, tapFeedback, useCollectionDim, type Collection } from './shared';
import { useCollectionActions } from './collectionActions';
import { displayFontScale, isAccessibilitySize, secondaryFontScale } from '../fontScale';
import { scrollEdgeFade } from '../edgeFade';
import { ScrollEdge } from '../ScrollEdge';
import { useFloatingNav } from '../tabChrome';
import { albumFooter, blockedArtistBody, blockedArtistTitle } from './pageText';
import { SongList } from './SongList';
import { SongListPage, songListDrawsEdge, type SongPageRail, type SongPageSection } from './SongListPage';
import { chunk, gridSections, type GridEntry, type GridSection } from './rows';
import { ZoomTarget } from './ZoomLink';
import { ArtworkViewer, viewableArtwork } from './ArtworkViewer';
import { madeCover } from './madeArt';
import type { Rect } from './artworkZoom';
import { useTransitionStarted } from './useSettled';
import { ContentWidth, SpreadSongs, useContentWidth } from './contentWidth';
import { listTopBar, ScrolledTopBar } from './topBar';
import { bandReveal, pushedBarHeight, titleReveal } from './topBarLayout';
import { collectionColumns, heroBannerHeight, heroFocus } from './regularLayout';

/**
 * The look of the collection pages on iOS (and tvOS): the page a collection zooms open into,
 * its pieces, and the grid pages. The pages themselves (`Pages.tsx`) say what they show;
 * Android draws the same in Material (`PageChrome.tsx`).
 */

/** The package's own types predate this React Native's (they extend `NativeMethods`); its props are these. */
const MaskedView = MaskedViewClass as unknown as ComponentType<ViewProps & { maskElement: ReactElement }>;

const albumNavSize = 44;
/** Room kept over an artist's name on the banner's foot, so the bar takes it a little before it reaches it. */
const heroNameRoom = 6;
/** The name's height before it is laid out: one line of `heroTitle`, and the room over it. */
const heroNameHeight = 44 + heroNameRoom;
/** About the width of a Done capsule, which the bar's title keeps clear of. */
const doneWidth = 76;
/** Between the cover and the title block beside it. */
const besideGap = 16;
/** Space between Similar songs columns. */
const similarGap = 14;
/** Rows drawn per batch, and screens' worth kept around the visible part, by long song lists. */
const listBatch = 14;
const listWindow = 7;
const gridEntryKey = (entry: GridEntry<Collection>) => entry.key;
const noSections: readonly SongPageSection[] = [];
const noop = () => undefined;
/** Room between a page's header and its first song (an album's sets its own). */
const songsGap = 18;

export type DetailProps = {
  item: Collection;
  tint: string | null;
  title: string;
  artist?: string;
  artistLinks?: AlbumMetadataProps['artistLinks'];
  info: string;
  buttons?: AlbumPlaybackProps['actions'];
  nav: readonly (AlbumNavProps | false)[];
  /** Lines under the buttons, such as why something did not work. */
  status?: ReactNode;
  /** The download's status, the last of the lines under the facts. */
  download?: DetailLine | false;
  /** A playlist's description, under the header. An album's and an artist's come after their music. */
  description?: string | null;
  onBack: () => void;
  onOpen?: (href: Href) => void;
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
  /** An "E" after the title: an album with an explicit song. */
  explicit?: boolean;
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
export function DetailPage(props: DetailProps) {
  // The backdrop's palette reaches everything on the page, the floating buttons included.
  return props.backdrop !== undefined
    ? <ArtworkSurface><DetailPageContent {...props} /></ArtworkSurface>
    : <DetailPageContent {...props} />;
}

function DetailPageContent({
  item, tint, title, artist, artistLinks, info, buttons, nav, status, description, onBack, onOpen, onEndReached, onScrollBegin, bottomInset, children, songs, backdrop, details, explicit, download, hero,
}: DetailProps) {
  const colors = useColors();
  const styles = useStyles();
  const floatingNav = useFloatingNav(6);
  const { contentTop: top } = floatingNav;
  const { height: windowHeight, fontScale } = useWindowDimensions();
  // The tab's width: the window's, less a docked iPad sidebar.
  const width = useContentWidth();
  // In a wide window an album's, playlist's or mix's cover and title take a column of their own beside the songs.
  const columns = songs && !hero && !Platform.isTV ? collectionColumns(width, fontScale) : null;
  // One glass group in the trailing corner; Done alone while a playlist is reordered.
  const navPlan = planNavGroup(nav);
  const tablet = Platform.OS === 'ios' && Platform.isPad;
  const [navHeight, setNavHeight] = useState(albumNavSize);
  // The system tabs take the middle of the top row. Move a wide action group below
  // them if its buttons cannot fit entirely on their side.
  const actionsWidth = navPlan.done ? albumNavSize : navPlan.group.length * navGroupSlot;
  const inTabBar = floatingNav.inTabBar && actionsWidth <= floatingNav.side - gutter;
  const navTop = inTabBar === floatingNav.inTabBar ? floatingNav.top : top + 6;
  const banner = hero && Boolean(item.artwork);
  const bannerHeight = heroBannerHeight(width, windowHeight);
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
  const beside = !columns && details !== undefined && !isAccessibilitySize(fontScale);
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
  const artSize = columns ? columns.cover : beside ? Math.min(220, Math.floor((width - gutter * 2) * 0.46)) : Math.min(238, Math.floor(width * 0.60));
  // A title too long for the column beside the cover goes under it, across the page, the cover
  // still on the left: eight narrow lines beside it read as a column of fragments.
  // The explicit mark takes about two letters' room after the title.
  const under = Boolean(columns) || beside && !titleFitsBeside(explicit ? `${title} EE` : title, artist, { width: width - gutter * 2, size: artSize, gap: besideGap, fontScale });
  const artRadius = item.round ? artSize / 2 : beside && !columns ? radii.largeCover : radii.heroCover;
  // iPhone and iPad: once the page scrolls, a bar of its own colour covers the top of the screen
  // down to under the buttons, and the page's name shows in it when its own title has gone under
  // (`topBar.tsx`). The TV has no status bar or touch: its edge stays as it was.
  const topBar = !Platform.isTV;
  const barHeight = pushedBarHeight(navTop);
  // The back button, and the Offline badge beside it when there is one.
  const [leadingWidth, setLeadingWidth] = useState(albumNavSize);
  // The page fills the window: starting there, its layout changes nothing and draws the page no second time.
  const [pageHeight, setPageHeight] = useState(() => Math.round(windowHeight));
  // The artist's name over the banner as laid out: two lines, or one at a large text size, are taller.
  const [nameHeight, setNameHeight] = useState(heroNameHeight);
  // The title block beside the cover is centred against it: how far under the row's top it starts.
  const [besideOffset, setBesideOffset] = useState(0);
  const besideTitle = beside && !under;
  // Where the header's first content is at rest, and the top of the page's own title.
  const restTop = hero ? top + navSpace + 18 : top + navSpace + (beside || columns ? 18 : 12 + 8);
  const titleTop = banner ? bannerHeight - nameHeight : hero ? restTop : besideTitle ? restTop + besideOffset : restTop + artSize + 21;
  // A banner is under the bar at rest: the bar comes in as the name, at its foot, reaches it.
  const band = bandReveal(restTop, barHeight, banner ? bannerHeight - nameHeight - barHeight : undefined);
  // Beside a header column (a wide window) the title stays in view; in the iPad's tab row the tabs are in the middle.
  const inlineTitle = !columns && !inTabBar
    ? { title, rowTop: navTop, leading: leadingWidth, trailing: navPlan.done ? doneWidth : actionsWidth, at: titleReveal(titleTop, barHeight, band) }
    : undefined;
  const headerColor = tint && !onArtwork ? interpolateColor(colors.albumTint, [0, 1], [colors.background, tint], 'RGB', { gamma: 1 }) : colors.background;
  // In a native list of songs the list draws the status bar's edge, and the header fills what an overscroll shows above it.
  const nativeEdge = Boolean(songs) && songListDrawsEdge;
  // A tap on the cover, or on an artist's banner, shows the artwork on its own, larger.
  const coverRef = useRef<HostInstance>(null);
  const [viewing, setViewing] = useState<{ origin: Rect; hidden: boolean } | null>(null);
  // A made cover (a mix's, Top Songs') is a name, not artwork to see larger.
  const viewable = !Platform.isTV && viewableArtwork(item).artwork !== null && !madeCover(item);
  const openViewer = () => {
    tapFeedback();
    coverRef.current?.measureInWindow((x, y, width, height) => setViewing({ origin: { x, y, width, height }, hidden: false }));
  };
  const viewerButton = viewable
    ? { accessibilityRole: 'imagebutton', accessibilityLabel: `Artwork for ${title}`, accessibilityHint: 'Shows the artwork larger', onPress: openViewer } as const
    : { accessible: false, disabled: true } as const;
  // The shadow needs the cover's shape and an opaque fill to be drawn efficiently. While the
  // viewer shows the artwork, the cover is hidden: the viewer's copy grew out of it.
  const cover = <ZoomTarget style={StyleSheet.flatten([styles.art, (beside || columns) && styles.besideArt, { borderRadius: artRadius }, viewing?.hidden && styles.hidden])}>
    <Pressable ref={coverRef} {...viewerButton}>
      <CollectionCover item={item} size={artSize} radius={artRadius} name={title} />
    </Pressable>
  </ZoomTarget>;
  const viewer = viewing && <ArtworkViewer item={item} title={title} subtitle={artist} origin={viewing.origin}
    originRadius={banner ? 0 : artRadius} originSize={banner ? Math.max(width, bannerHeight) : artSize}
    onShown={() => setViewing(shown => shown && { ...shown, hidden: true })} onClose={() => setViewing(null)} />;
  // A download's status joins the lines without moving an artist's block, which has none of its own, beside the cover.
  const metadata = <AlbumMetadata title={title} artist={artist} artistLinks={artistLinks} info={info} beside={besideTitle} under={under} explicit={explicit}
    details={download ? [...details ?? [], download] : details}
    onLayout={besideTitle && topBar ? event => setBesideOffset(Math.round(event.nativeEvent.layout.y)) : undefined} />;
  const header = hero ? <>
    {banner ? <HeroBanner artwork={item.artwork!} dim={Boolean(item.dim)} title={title} width={width} height={bannerHeight} top={top}
      scrim={backdropColors.top} scrollOffset={scrollOffset} conceal={topBar ? band : undefined} pictureRef={coverRef} hidden={Boolean(viewing?.hidden)} onPress={viewable ? openViewer : undefined}
      onNameHeight={topBar ? setNameHeight : undefined} />
      : <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={3}
        style={[styles.heroTitle, styles.heroTitleAlone, { marginTop: top + navSpace + 18 }]}>{title}</Text>}
    {/* The facts as an album's beside its cover: left-aligned lines, a download's status last. */}
    <View style={styles.heroFacts}>
      <AlbumMetadata info={info} beside details={download ? [...details ?? [], download] : details} />
    </View>
    {status && <View style={styles.heroStatus}>{status}</View>}
    {started && children}
    {songs && songs.sections.length > 0 && <View style={{ height: songs.gap ?? songsGap }} />}
  </> : columns ? <>
    {/* The header column: the cover at its top, the title block and anything else under it. */}
    <View style={[styles.header, styles.columnHeader, { paddingTop: top + navSpace + 18 }]}>
      {nativeEdge && !onArtwork && <View pointerEvents="none" style={[styles.headerFill, { backgroundColor: headerColor }]} />}
      {tint && !onArtwork && <LinearGradient pointerEvents="none" colors={[headerColor, colors.background]}
        locations={[0, 1]} style={StyleSheet.absoluteFill} />}
      {cover}{metadata}
      {buttons && buttons.length > 0 && <AlbumPlaybackButtons title={title} actions={buttons} />}
      {status}
    </View>
    {description ? <ExpandableText text={description} lines={6} /> : null}
  </> : <>
    <View style={[styles.header, { paddingTop: top + navSpace + (beside ? 18 : 12) }]}>
      {nativeEdge && !onArtwork && <View pointerEvents="none" style={[styles.headerFill, { backgroundColor: headerColor }]} />}
      {tint && !onArtwork && <LinearGradient pointerEvents="none" colors={[headerColor, colors.background]}
        locations={[0, 1]} style={StyleSheet.absoluteFill} />}
      {beside ? <><View style={styles.besideRow}>{cover}{!under && metadata}</View>{under && metadata}</> : <>{cover}{metadata}</>}
      {buttons && buttons.length > 0 && <AlbumPlaybackButtons title={title} actions={buttons} />}
      {status}
    </View>
    {description ? <ExpandableText text={description} lines={6} /> : null}
    {started && children}
    {/* Space before the first song, as an album page leaves above its list. */}
    {songs && songs.sections.length > 0 && <View style={{ height: songs.gap ?? songsGap }} />}
  </>;
  const edge = <ScrollEdge solid={top} fade={scrollEdgeFade} color={onArtwork ? backdropColors.top : undefined} />;
  // In a native list of songs the bar and its title are the list's overlays, which fade in with no JavaScript as it scrolls.
  const listEdge = topBar ? listTopBar({ height: barHeight, band, backdrop, pageHeight, title: inlineTitle })
    : { element: <View style={{ height: top + scrollEdgeFade }}>{edge}</View>, reveal: [navSpace, navSpace + 20] as const };
  // Over a React Native scroll view: the same bar, from the page's scroll offset on the UI thread.
  const scrolledBar = (named: boolean) => topBar
    ? <ScrolledTopBar scrollOffset={scrollOffset} height={barHeight} band={band} backdrop={backdrop} pageHeight={pageHeight} title={named ? inlineTitle : undefined} />
    : <Animated.View pointerEvents="none" style={[styles.status, { height: top + scrollEdgeFade }, edgeStyle]}>{edge}</Animated.View>;

  const songList = songs && (columns ? <View style={[styles.songColumn, { width: columns.list }]}>
    <ContentWidth.Provider value={columns.list}>
      {/* The first song level with the top of the cover beside it. */}
      <SongListPage sections={started ? songs.sections : noSections}
        header={<View style={{ paddingTop: top + navSpace + 18 }}>{started && children}</View>} footer={started && songs.footer}
        rails={started ? songs.rails : undefined} after={started && songs.after} onOpen={onOpen} onEndReached={onEndReached}
        scrollOffset={scrollOffset} bottomInset={bottomInset} inset={songListInset}
        edge={listEdge} />
    </ContentWidth.Provider>
  </View> : (
    <SongListPage sections={started ? songs.sections : noSections} header={header} footer={started && songs.footer}
      rails={started ? songs.rails : undefined} after={started && songs.after} onOpen={onOpen} onEndReached={onEndReached}
      scrollOffset={scrollOffset} bottomInset={bottomInset} inset={songListInset}
      edge={listEdge} />
  ));

  return <View style={styles.page} onLayout={topBar ? event => setPageHeight(Math.round(event.nativeEvent.layout.height)) : undefined}>
    {/*
      * Behind the page, still while it scrolls. It comes before the scroll view, which the
      * native stack otherwise finds as the first child: it looks there only to scroll a tab's
      * first page to the top when the tab is tapped again, and a detail page is always pushed
      * (tapping its tab goes back instead).
      */}
    {onArtwork && <ArtworkBackdrop artwork={backdrop} />}
    {columns ? <View style={styles.columns}>
      {/* The header column scrolls on its own when it is taller than the window, under its own edge. */}
      <View style={{ width: columns.side }}>
        <Animated.ScrollView contentInsetAdjustmentBehavior="never" onScroll={onScroll} scrollEventThrottle={16} alwaysBounceVertical={false}
          contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false}>
          {header}
        </Animated.ScrollView>
        {scrolledBar(false)}
      </View>
      {songList}
    </View> : songs ? songList : (
      <Animated.ScrollView contentInsetAdjustmentBehavior="never" onScroll={onScroll} onScrollBeginDrag={onScrollBegin} scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false}>
        {header}
      </Animated.ScrollView>
    )}
    {/* Over the backdrop an overscroll shows the backdrop itself. */}
    {!onArtwork && !nativeEdge && <Animated.View pointerEvents="none" style={[styles.overscrollFill, { backgroundColor: headerColor }, overscrollStyle]} />}
    {!nativeEdge && scrolledBar(true)}
    {/* No title here: the header's own, an accessibility header, names the page for VoiceOver. */}
    <View pointerEvents="box-none" style={[styles.nav, tablet && styles.tabletNav, { top: navTop }]}
      onLayout={tablet ? event => setNavHeight(event.nativeEvent.layout.height) : undefined}>
      {/* Its width keeps the bar's title clear of it. */}
      <View pointerEvents="box-none" style={styles.navStart} onLayout={topBar ? event => setLeadingWidth(Math.round(event.nativeEvent.layout.width)) : undefined}>{navPlan.done?.cancel
        // Reordering: ✕ leaves it, putting the order back; no Back, which would leave it unclear whether the order is kept.
        ? <AlbumNavButton icon="xmark" label={navPlan.done.cancel.label} onPress={navPlan.done.cancel.onPress} />
        : <><BrowseBackButton onPress={onBack} /><OfflineBadge /></>}</View>
      {navPlan.done ? <View style={styles.navActions}><NavDone label="Done" onPress={navPlan.done.onPress ?? noop} /></View>
        : navPlan.group.length > 0 && <View style={styles.navActions}><NavGroup buttons={navPlan.group} /></View>}
    </View>
    {viewer}
  </View>;
}

/**
 * On an artist's page, a pull down that starts on the picture stretches it and never closes the
 * page: the zoom closes the page only from a pull below the banner (a swipe from the edge still
 * goes back). Rendered beside the page, not inside it: the hook follows the screen's focus and
 * the zoom's setup, and only this re-renders when they change. A page pushed without the zoom
 * knows the banner by its `testID` (the screens patch). Android: nothing.
 */
export function ArtistPullStretches() {
  const { height } = useWindowDimensions();
  const width = useContentWidth();
  usePreventZoomTransitionDismissal({ unstable_dismissalBoundsRect: { minY: heroBannerHeight(width, height) } });
  return null;
}

/** What the screens patch looks for under a pull down that should stretch the banner, not close the page. */
const pullStretches = 'squirmy-pull-stretches';

/** The banner's picture fades out over its lower part, onto the page's blurred colours. */
const bannerFade = { colors: ['#000', '#000', 'rgba(0,0,0,0.55)', 'rgba(0,0,0,0)'], locations: [0, 0.52, 0.8, 1] } as const;
/** A wide window's banner, a strip, keeps more of the picture clear before it fades. */
const wideBannerFade = { colors: bannerFade.colors, locations: [0, 0.64, 0.86, 1] } as const;

/**
 * An artist's picture across the page, under the status bar and the floating buttons, with the
 * name over its foot. Its top is tinted with `scrim`, the colour along the top of the page's
 * backdrop, so the status bar and the buttons read over any picture. Its foot fades out (a mask,
 * not a colour), so the page's blurred colours (`ArtworkBackdrop`, as an album page's) show
 * through under the name. Pulled down past the top, the picture grows to fill the gap, its foot
 * staying under the name. `dim`: faded as a blocked artist's tiles are.
 */
function HeroBanner({ artwork, dim, title, width, height, top, scrim, scrollOffset, conceal, onNameHeight, pictureRef, hidden, onPress }: {
  artwork: Artwork; dim: boolean; title: string; width: number; height: number; top: number; scrim: string; scrollOffset: SharedValue<number>;
  /** The offsets over which the name fades out as the page's bar comes in over it. */
  conceal?: readonly [number, number];
  /** The name's height as laid out, with the room over it (`heroNameRoom`), which `conceal` starts from. */
  onNameHeight?: (height: number) => void;
  /** The picture's frame, which the artwork viewer grows out of. `hidden` while the viewer shows it; `onPress` opens it. */
  pictureRef: RefObject<HostInstance | null>; hidden: boolean; onPress?: () => void;
}) {
  const styles = useStyles();
  const image = useArtworkImage(artwork, Math.max(width, height));
  const fade = height < width ? wideBannerFade : bannerFade;
  const stretch = useAnimatedStyle(() => {
    const pull = Math.max(0, -scrollOffset.value);
    return { transform: [{ translateY: -pull / 2 }, { scale: (height + pull) / height }] };
  });
  // As the page's bar fades in over it (an artist's page scrolls in React Native, which sets `scrollOffset`).
  const nameStyle = useAnimatedStyle(() => ({
    opacity: conceal ? interpolate(scrollOffset.value, conceal, [1, 0], Extrapolation.CLAMP) : 1,
  }));
  return <View testID={pullStretches} collapsable={false} style={{ width, height }}>
    {/* Under the name, which stays the page's header for VoiceOver. */}
    <Pressable ref={pictureRef} onPress={onPress} disabled={!onPress} accessible={Boolean(onPress)}
      accessibilityRole="imagebutton" accessibilityLabel={`Picture of ${title}`} accessibilityHint="Shows the picture larger" style={StyleSheet.absoluteFill} />
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, stretch, hidden && styles.hidden]}>
      <MaskedView style={StyleSheet.absoluteFill}
        maskElement={<LinearGradient colors={fade.colors} locations={fade.locations} style={StyleSheet.absoluteFill} />}>
        {/* The tile's picture zooms into the banner and back. */}
        <ZoomTarget style={StyleSheet.absoluteFill}>
          {image && <Image source={image.source} placeholder={image.placeholder} placeholderContentFit="cover" contentFit="cover"
            // A portrait's face is usually above its middle (`heroFocus`).
            contentPosition={{ top: `${heroFocus(width, height)}%`, left: '50%' }} cachePolicy="memory-disk" recyclingKey={artwork.id} transition={120}
            accessible={false} style={[StyleSheet.absoluteFill, dim && { opacity: unavailableOpacity }]} />}
        </ZoomTarget>
        <LinearGradient colors={[`${scrim}99`, `${scrim}00`]} style={[styles.heroScrim, { height: top + albumNavSize + 40 }]} />
      </MaskedView>
    </Animated.View>
    <Animated.Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={2}
      onLayout={onNameHeight && (event => onNameHeight(Math.ceil(event.nativeEvent.layout.height) + heroNameRoom))}
      style={[styles.heroTitle, styles.heroTitleOver, nameStyle]}>{title}</Animated.Text>
  </View>;
}

/**
 * A bio or description cut at `lines`; when it is cut, a tap shows all of it and another cuts it again.
 * `link` sits beside More, such as where a biography comes from.
 */
export function ExpandableText({ text, lines, flush, link }: { text: string; lines: number; flush?: boolean; link?: ReactNode }) {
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
export function PageFallback({ query, what, onBack }: { query: Parameters<typeof QueryState>[0]['query']; what: string; onBack: () => void }) {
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
export function TrackSection({ title, detail, onSeeAll, children }: { title: string; detail?: string; onSeeAll?: () => void; children?: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.section}>
    <SectionTitle title={title} detail={detail} onPress={onSeeAll} style={styles.trackListTitle} />
    {/* An artist's top songs spread into columns in a wide window. */}
    {children && <View style={styles.trackList}><SpreadSongs.Provider value>{children}</SpreadSongs.Provider></View>}
  </View>;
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
export function SimilarSongs({ mix, albumId, onOpen, onTrackMenu }: {
  mix: MixDetail; albumId: string; onOpen: () => void; onTrackMenu: (track: TrackSummary) => void;
}) {
  const styles = useStyles();
  const actions = usePlaybackActions();
  // Beside a collection's header column, the song column's width.
  const width = useContentWidth();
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
    <SectionTitle title="Similar Songs" onPress={onOpen} />
    <ScrollView horizontal showsHorizontalScrollIndicator={false} decelerationRate="fast" snapToInterval={columnWidth + similarGap}
      contentContainerStyle={styles.similarColumns}>
      {columns.map((column, index) => <View key={index} style={{ width: columnWidth }}>
        <SongList tracks={column} noSwipes context={context} onPlay={start => play(column[start]!)}
          onContinue={start => actions.continueFrom(mix.tracks, mix.tracks.indexOf(column[start]!), context)} onTrackMenu={onTrackMenu} />
      </View>)}
    </ScrollView>
  </View>;
}

/** A disc's heading over its songs. Drawn where the page is, so it takes the page's palette (the artwork's). */
export function DiscHeading({ title }: { title: string }) {
  const styles = useStyles();
  return <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={styles.discHeader}>{title}</Text>;
}

/**
 * Under the tracklist, as on a record's back: when it came out, how many songs and how long
 * (`count`, which the header leaves out), and who put it out. Shown with no songs listed too, as on web.
 */
export function AlbumFooter({ album, count }: { album: Pick<AlbumDetail, 'releaseDate' | 'year' | 'label'>; count?: string | null }) {
  const styles = useStyles();
  const { date, label } = albumFooter(album);
  const lines = [date, count, label].filter((line): line is string => Boolean(line));
  if (!lines.length) return null;
  return <View style={styles.albumFooter} accessible accessibilityLabel={lines.join(', ')}>
    {lines.map(line => <Text key={line} maxFontSizeMultiplier={secondaryFontScale} style={styles.albumFooterText}>{line}</Text>)}
  </View>;
}

export function BlockedArtistBanner({ name, onUnblock }: { name: string; onUnblock: () => void }) {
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
      <Text style={styles.blockedBannerButtonText}>Unblock Artist</Text>
    </Pressable>
  </View>;
}

/**
 * A titled grid of tiles, drawn as it scrolls into view: a genre's albums, or all of one
 * discography heading. Its sections follow one another in the same grid, each under its heading.
 */
export function CollectionGridPage({ title, detail, sections, header, footer, loading = false, expected, onBack, onEndReached, loadingMore = false, bottomInset }: {
  title: string;
  /** A line over the title, such as the artist whose releases these are. */
  detail?: string;
  /** Android's genre page heads with its card grown large; iOS's is a plain titled grid. */
  genre?: Artwork | null;
  sections: readonly GridSection<Collection>[];
  /** Under the title: the loading state, or what to say when there is nothing. */
  header?: ReactNode;
  /** Under the tiles: the loading state of the last section, under the ones that have loaded. */
  footer?: ReactNode;
  /** Nothing has loaded yet: tiles stand in, in the grid's shape, and `footer` waits. */
  loading?: boolean;
  /** How many tiles are likely, when known: as many stand in, up to a screenful. */
  expected?: number;
  onBack: () => void;
  onEndReached?: () => void;
  loadingMore?: boolean;
  bottomInset: number;
}) {
  const styles = useStyles();
  const floatingNav = useFloatingNav(8);
  const { contentTop: top } = floatingNav;
  const contentGap = floatingNav.inTabBar ? 12 : 8 + albumNavSize;
  // The bar (`topBar.tsx`) comes in as the title reaches it, and takes the title as it goes under.
  const topBar = !Platform.isTV;
  const barHeight = pushedBarHeight(floatingNav.top);
  const [leadingWidth, setLeadingWidth] = useState(albumNavSize);
  const titleTop = top + contentGap + (detail ? 10 + 20 + 2 : 10);
  const band = bandReveal(top + contentGap + 10, barHeight);
  const list = useAnimatedRef<Animated.FlatList<GridEntry<Collection>>>();
  const scrollOffset = useScrollOffset(list);
  const { fontScale } = useWindowDimensions();
  const width = useContentWidth();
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
        {loading && <SkeletonGrid columns={columns} size={size} expected={expected} />}
      </>}
      ListFooterComponent={!loading && (footer || loadingMore) ? <>{footer}{loadingMore && <ActivityIndicator style={styles.more} />}</> : undefined} />
    {topBar
      ? <ScrolledTopBar scrollOffset={scrollOffset} height={barHeight} band={band} title={floatingNav.inTabBar ? undefined
        : { title, rowTop: floatingNav.top, leading: leadingWidth, trailing: 0, at: titleReveal(titleTop, barHeight, band) }} />
      : <ScrollEdge solid={top} fade={scrollEdgeFade} scrollOffset={scrollOffset} contentGap={contentGap} />}
    <View pointerEvents="box-none" style={[styles.nav, { top: floatingNav.top }]}>
      <View pointerEvents="box-none" style={styles.navStart} onLayout={topBar ? event => setLeadingWidth(Math.round(event.nativeEvent.layout.width)) : undefined}>
        <BrowseBackButton onPress={onBack} /><OfflineBadge />
      </View>
    </View>
  </View>;
}

/**
 * Tiles standing in for a grid's while its first page loads: the covers' squares and two lines
 * each, as many as are `expected` (a screen of them when that is not known, or more).
 */
function SkeletonGrid({ columns, size, expected }: { columns: number; size: number; expected?: number }) {
  const styles = useStyles();
  const { height } = useWindowDimensions();
  const screenful = Math.max(1, Math.ceil(height / (size + 60))) * columns;
  const count = expected ? Math.max(1, Math.min(expected, screenful)) : screenful;
  const rows = Math.ceil(count / columns);
  return <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading albums">
    {Array.from({ length: rows }, (_, row) => <View key={row} style={styles.skeletonRow}>
      {Array.from({ length: Math.min(columns, count - row * columns) }, (_, column) => <View key={column} style={{ width: size }}>
        <View style={[styles.skeletonCover, { height: size }]} />
        <View style={[styles.skeletonLine, { width: `${[72, 58, 80, 64][(row + column) % 4]}%` }]} />
        <View style={[styles.skeletonLine, styles.skeletonSubtitle]} />
      </View>)}
    </View>)}
  </View>;
}

/** A titled section of a page, such as a rail of an artist's releases. */
export function PageSection({ title, onSeeAll, children }: { title: string; onSeeAll?: () => void; children?: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.section}>
    <SectionTitle title={title} onPress={onSeeAll} />
    {children}
  </View>;
}

/** Beside More under a biography: where the whole of it comes from. */
export function ReadMoreLink({ onPress }: { onPress: () => void }) {
  const styles = useStyles();
  return <Pressable accessibilityRole="link"
    accessibilityHint="Opens the whole biography in a browser" hitSlop={8} style={({ pressed }) => pressed && styles.pressed}
    onPress={onPress}>
    <Text style={styles.moreLabel}>Read more</Text>
  </Pressable>;
}

/**
 * Under a long list's last song: how many songs and how long (`count`, which the header leaves
 * out, as an album's footer says it), then a spinner while its next page loads, in the room left
 * for the mini-player. The footer keeps its height, so the list never lays its songs out again for it.
 */
export function NextPageFooter({ loading, count }: { loading: boolean; count?: string | null }) {
  const styles = useStyles();
  return <View>
    {count ? <Text maxFontSizeMultiplier={secondaryFontScale} style={[styles.albumFooterText, styles.listCount]}>{count}</Text> : null}
    <View>{loading && <ActivityIndicator style={styles.nextPage} />}</View>
  </View>;
}

/** Where an album's songs go while it has none to list: rows standing in, or why there are none. */
export function AlbumTracksBox({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.albumTracks}>{children}</View>;
}

/** The server is still looking up an album's songs. */
export function LookingUp() {
  const colors = useColors();
  const styles = useStyles();
  return <View style={styles.lookingUp} accessible accessibilityLabel="Looking up the songs">
    <ActivityIndicator color={colors.muted} />
    <Text style={styles.lookingUpText}>Looking up the songs…</Text>
  </View>;
}

/** Rows standing in for a playlist's songs, where its first row starts. */
export function PlaceholderRows({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.placeholderRows}>{children}</View>;
}

/** A page with nothing to list, or a step that did not work. */
export const PageEmptyState = EmptyState;

const useStyles = createThemedStyles(colors => StyleSheet.create({
  page: { flex: 1, overflow: 'hidden', backgroundColor: colors.background },
  nav: {
    position: 'absolute', left: 0, right: 0, zIndex: 2, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    gap: 8, paddingHorizontal: gutter,
  },
  tabletNav: { flexWrap: 'wrap', alignItems: 'flex-start' },
  navActions: { flexDirection: 'row', marginLeft: 'auto' },
  // The back button, and beside it the Offline badge when the server cannot be reached, as on the tabs' pages.
  navStart: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fallbackNav: { paddingHorizontal: gutter, alignItems: 'flex-start' },
  overscrollFill: { position: 'absolute', bottom: '100%', height: '100%', left: 0, right: 0 },
  // Above the header, inside it: what an overscroll of a native list shows there.
  headerFill: { position: 'absolute', bottom: '100%', height: 2000, left: 0, right: 0 },
  status: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
  header: { alignItems: 'center', paddingHorizontal: gutter },
  // Beside the songs: the cover and the lines under it on the leading edge.
  columnHeader: { alignItems: 'stretch' },
  columns: { flex: 1, flexDirection: 'row' },
  songColumn: { flex: 0 },
  // Under the cover, opaque: a shadow over a translucent fill is drawn from the layer's contents, every frame.
  hidden: { opacity: 0 },
  art: { marginTop: 8, marginBottom: 21, backgroundColor: colors.background, shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.42, shadowRadius: 22 },
  besideRow: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'flex-start', gap: besideGap },
  besideArt: { marginTop: 0, marginBottom: 0, shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.28, shadowRadius: 14 },
  albumTracks: { marginTop: 22, marginHorizontal: songListInset },
  similarColumns: { paddingHorizontal: songListInset, gap: similarGap },
  descriptionBlock: { marginHorizontal: gutter, marginTop: 18 },
  flush: { marginTop: 0 },
  description: { color: colors.muted, fontSize: 14, lineHeight: 21 },
  moreRow: { flexDirection: 'row', alignItems: 'center', gap: 20, marginTop: 4 },
  moreLabel: { color: colors.muted, fontSize: 14, fontWeight: '600' },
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
  listCount: { marginHorizontal: gutter, marginTop: 18 },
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
  // As `CollectionGridRow`'s tiles: 12 between, 19 under each row.
  skeletonRow: { flexDirection: 'row', gap: 12, marginBottom: 19 },
  skeletonCover: { borderRadius: radii.tile, backgroundColor: colors.surface },
  skeletonLine: { height: 12, borderRadius: 6, marginTop: 9, backgroundColor: colors.surface },
  skeletonSubtitle: { width: '40%', height: 10, marginTop: 7 },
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
