import { headingTitle } from '@squirmy/client-core';
import type { AlbumDetail, Artwork, MixDetail, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { use, useCallback, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type HostInstance, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { interpolate, useAnimatedReaction, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useScrollOffset, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useArtworkImage } from '../data/artwork';
import { useArtworkPreview } from '../data/artworkPreview';
import { useOverridesBackdrop } from '../backgroundColor';
import { displayFontScale, isAccessibilitySize, secondaryFontScale } from '../fontScale';
import {
  appBar, artworkSeed, Button, cachedPageMesh, Card, ContentScheme, gutter, LoadingIndicator, pageGround, SectionHeader, shape, Text, TopAppBar,
  tileColor, useChromePage, useM3Colors, useM3Scheme, useShowPageScheme, withAlpha, type CachedPageMesh,
} from '../material';
import { ScreenKeyContext, ScreenShownContext } from '../screenVisibility';
import { SystemBack } from '../systemBack';
import { sentenceCase } from '../dialogButtons';
import { usePlaybackActions } from '../playback';
import { Cover, Icon } from '../ui';
import { unavailableOpacity } from '../theme';
import type { AlbumNavProps, AlbumPlaybackProps } from './AlbumButtons';
import type { AlbumMetadataProps, DetailLine } from './AlbumMetadata';
import type { InfoMenu } from './InfoMenuButton';
import { ArtistLine, ChoiceSheet, HeaderBarActions, HeaderButtons } from './HeaderParts';
import { headerTitleLayout, type HeaderTitleLayout } from './headerTitle';
import { planHeaderActions } from './headerActions';
import { CollectionGridRow } from './BrowseControls';
import { useCollectionActions } from './collectionActions';
import { gridLayout } from './gridLayout';
import { useLibraryView } from './libraryView';
import { albumFooter, blockedArtistBody, blockedArtistTitle } from './pageText';
import { chunk, gridSections, type GridEntry, type GridSection } from './rows';
import { OfflineMark } from './MaterialTab';
import { CollectionCover, EmptyState, nearEnd, QueryState, SectionTitle, tapFeedback, useCollectionDim, type Collection } from './shared';
import { SongList } from './SongList';
import { SongListPage, type SongPageRail, type SongPageSection } from './SongListPage';
import { firstScreenRows, firstScreenSections } from './firstScreen';
import { rowHeight } from './songListRows';
import { useTransitionSettled } from './useSettled';
import { ArtworkViewer, viewableArtwork } from './ArtworkViewer';
import { madeCover } from './madeArt';
import type { Rect } from './artworkZoom';
import { ZoomTarget } from './ZoomLink';
import { useHideBottomChrome } from '../material/shell/bottomChrome';
import { clearance } from '../tabChrome';

/**
 * The collection pages on Android, in Material 3 Expressive: the page itself says what it shows
 * (`Pages.tsx`); this draws it. A page whose hero is a cover takes its colours from the cover
 * (`ContentScheme`, once per page): a tonal wash behind the header, the cover large and centred,
 * an emphasized headline, the facts, and the page's actions as a button group. A small top app
 * bar stays over it all: transparent at the top, it fills with the page's `surfaceContainer` and
 * shows the title once the header's own title has scrolled under it (on the UI thread). iOS draws
 * the same pages its own way (`PageChrome.ios.tsx`).
 */

/** Rows drawn per batch, and screens' worth kept around the visible part, by the grid pages. */
const listBatch = 14;
const listWindow = 7;
const gridEntryKey = (entry: GridEntry<Collection>) => entry.key;
/** Room between a page's header and its first song. */
const songsGap = 8;
/** Space between Similar songs columns. */
const similarGap = 12;

export type DetailProps = {
  item: Collection;
  tint: string | null;
  title: string;
  artist?: string;
  artistLinks?: AlbumMetadataProps['artistLinks'];
  info: string;
  infoMenu?: InfoMenu;
  buttons?: AlbumPlaybackProps['actions'];
  nav: readonly (AlbumNavProps | false)[];
  status?: ReactNode;
  download?: DetailLine | false;
  description?: string | null;
  onBack: () => void;
  onOpen?: (href: Href) => void;
  onEndReached?: () => void;
  onScrollBegin?: () => void;
  bottomInset: number;
  children?: ReactNode;
  songs?: {
    sections: readonly SongPageSection[];
    footer?: ReactElement | false;
    rails?: readonly SongPageRail[];
    after?: ReactElement | false;
    gap?: number;
  };
  backdrop?: Artwork | null;
  details?: AlbumMetadataProps['details'];
  /** iOS only: an "E" after the title. Android leaves it to the songs' rows. */
  explicit?: boolean;
  hero?: boolean;
};

/** A collection's page, in its cover's colours where it has one, or the app background when overridden. */
export function DetailPage(props: DetailProps) {
  const overrideBackdrop = useOverridesBackdrop();
  const backdrop = useArtworkPreview(overrideBackdrop ? undefined : props.backdrop);
  if (overrideBackdrop) return <DetailPageContent {...props} backdrop={null} />;
  return <ContentScheme artwork={backdrop}><DetailPageContent {...props} backdrop={backdrop} /></ContentScheme>;
}

/**
 * While the page is on screen (in front of its tab's stack, in the selected tab), the sheets
 * opened from it take its cover's scheme, and the bottom chrome its scheme on the page's own
 * `ground` (what the page shows at its foot), so the rows run into the navigation bar.
 */
function usePageScheme(artwork: Artwork | null | undefined, ground: string | null) {
  useChromePage(use(ScreenKeyContext), artworkSeed(artwork), ground);
  const screen = use(ScreenShownContext);
  const shown = useCallback(() => screen?.shown ?? true, [screen]);
  const follow = useCallback((listener: () => void) => {
    if (!screen) return () => undefined;
    screen.followers.add(listener);
    return () => { screen.followers.delete(listener); };
  }, [screen]);
  useShowPageScheme(artwork, shown, follow);
}

/**
 * The page's backdrop, from its cover's colours (`cachedPageMesh`) in the page's scheme, as a small
 * image: drawn once and scaled up, never shaded again while the page scrolls. Hero pages (artists)
 * are drawn on one even tint (`pageGround`), skipping mesh rasterization and PNG encoding.
 */
function usePageBackdrop(artwork: Artwork | null | undefined, hero: boolean, overrideBackdrop: boolean): { mesh: CachedPageMesh | null; tint: string } {
  const { colors, dark } = useM3Scheme();
  const thumbhash = artwork?.thumbhash ?? null;
  return useMemo(() => {
    if (overrideBackdrop) return { mesh: null, tint: colors.surface };
    if (hero) return { mesh: null, tint: pageGround(thumbhash, colors, dark) };
    const mesh = cachedPageMesh(thumbhash, colors, dark);
    return { mesh, tint: mesh.ground };
  }, [colors, dark, hero, overrideBackdrop, thumbhash]);
}

/**
 * The page's title in its header, emphasized, at the size `headerTitleLayout` picked. Beside the
 * cover it keeps to three lines so a long name never pushes the songs off the screen, and a title
 * cut short anyway (a font wider than the estimate) shows in full when tapped; under the cover
 * (`stacked`) it takes the full width and every line it needs. The small bar and TalkBack always
 * have all of it.
 */
function HeaderTitle({ title, layout }: { title: string; layout: HeaderTitleLayout }) {
  const [full, setFull] = useState(false);
  const text = <Text variant={layout.variant} accessibilityRole="header" numberOfLines={full || layout.stacked ? undefined : 3}
    maxFontSizeMultiplier={displayFontScale} style={styles.pageTitle}>{title}</Text>;
  if (layout.stacked || layout.variant !== 'titleLargeEmphasized') return text;
  return <Pressable onPress={() => setFull(shown => !shown)} accessibilityRole="header" accessibilityLabel={title}
    accessibilityHint={full ? 'Shows the title shorter' : 'Shows the whole title'}>{text}</Pressable>;
}

/** The cover beside the title: about a third of the width, so six or more songs fit under the header on a phone. */
function headerCoverSize(width: number): number {
  return Math.round(Math.min(Math.max(width * 0.36, 124), 172));
}

function DetailPageContent({
  item, title, artist, artistLinks, info, infoMenu, buttons, nav, status, description, onBack, onOpen, onEndReached, onScrollBegin, bottomInset, children, songs,
  details, download, hero, backdrop,
}: DetailProps) {
  const colors = useM3Colors();
  const overrideBackdrop = useOverridesBackdrop();
  const { mesh, tint } = usePageBackdrop(backdrop, Boolean(hero), overrideBackdrop);
  // Its sheets and the bottom chrome take the page's colours while it shows, unless overridden.
  usePageScheme(overrideBackdrop ? null : backdrop, overrideBackdrop ? null : (mesh ? mesh.bottom : tint));
  const { top, bottom: systemBottom } = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const scrollOffset = useSharedValue(0);
  // The push commits the header and the rows its first screen shows; the rest of the rows and what
  // is under them (an album's notes, its rails, Similar songs) follow once the push has landed, or
  // as soon as the page is scrolled. Mounting them is UI-thread work the container transform's
  // first frame would otherwise wait for (`firstScreen.ts`).
  const [scrolled, setScrolled] = useState(false);
  const settled = useTransitionSettled(scrolled);
  useAnimatedReaction(() => scrollOffset.value > 0, (moved, was) => {
    if (moved && !was) scheduleOnRN(setScrolled, true);
  });
  const firstRows = firstScreenRows(height, rowHeight);
  const allSections = songs?.sections;
  const sections = useMemo(() => allSections && (settled ? allSections : firstScreenSections(allSections, firstRows)),
    [allSections, firstRows, settled]);
  // Where the header has gone under the bar: measured, since covers and titles vary.
  const [collapseAt, setCollapseAt] = useState(0);
  const onScroll = useAnimatedScrollHandler(event => {
    scrollOffset.value = event.contentOffset.y;
    if (onEndReached && nearEnd(event)) scheduleOnRN(onEndReached);
  });
  const plan = planHeaderActions(nav);
  const reordering = Boolean(plan.reorder?.selected);
  // Reordering takes the whole screen: no navigation bar or mini-player over the list, which
  // then keeps clear of the system bar itself.
  useHideBottomChrome(reordering);
  const listBottom = reordering ? systemBottom + clearance : bottomInset;
  const banner = hero && Boolean(item.artwork);
  const bannerHeight = Math.round(Math.min(width * 1.05, 460));
  const coverSize = headerCoverSize(width);
  const titleLayout = headerTitleLayout({
    title, artist, column: width - gutter * 2 - coverSize - 16, full: width - gutter * 2,
    titleScale: Math.min(fontScale, displayFontScale), artistScale: Math.min(fontScale, secondaryFontScale),
  });
  const stacked = titleLayout.stacked;
  const coverRadius = item.round ? coverSize / 2 : shape.largeIncreased;
  // A tap on the cover, or on an artist's picture, shows the artwork on its own, larger.
  const coverRef = useRef<HostInstance>(null);
  const [viewing, setViewing] = useState<{ origin: Rect; hidden: boolean } | null>(null);
  const [infoMenuOpen, setInfoMenuOpen] = useState(false);
  // A made cover (a mix's, Top Songs') is not one picture to view larger.
  const viewable = viewableArtwork(item).artwork !== null && !madeCover(item);
  const openViewer = () => {
    tapFeedback();
    coverRef.current?.measureInWindow((x, y, w, h) => setViewing({ origin: { x, y, width: w, height: h }, hidden: false }));
  };
  const viewer = viewing && <ArtworkViewer item={item} title={title} subtitle={artist} origin={viewing.origin}
    originRadius={banner ? 0 : coverRadius} originSize={banner ? Math.max(width, bannerHeight) : coverSize}
    onShown={() => setViewing(shown => shown && { ...shown, hidden: true })} onClose={() => setViewing(null)} />;
  const lines = [...details ?? [], download].filter((line): line is DetailLine => Boolean(line));
  const coveredTop = top + appBar.small;
  // The bar fills, and takes the title, once the header's bottom has gone under it.
  const headerLayout = (bottom: number) => setCollapseAt(Math.max(0, bottom - coveredTop));
  // The identity block drifts up slower than the page and fades as it goes under the bar, Expressive's flexible header.
  // Its height is measured: a stacked title (`headerTitleLayout`) makes it taller than the cover.
  const identityHeight = useSharedValue(coverSize + 8);
  const recede = useAnimatedStyle(() => {
    // Clamped: once the block has gone, its style stops changing, so a long fling does not redraw it.
    const height = identityHeight.value;
    const y = Math.min(Math.max(0, scrollOffset.value), height);
    return {
      opacity: interpolate(y, [0, height * 0.75], [1, 0], 'clamp'),
      transform: [{ translateY: y * 0.3 }, { scale: interpolate(y, [0, height], [1, 0.94], 'clamp') }],
    };
  });

  const barActions = (plan.bar.length > 0 || plan.menu) && <HeaderBarActions plan={plan} title={title} item={item} subtitle={artist ?? info} />;
  // A menu entry the page features (a custom mix's Edit mix) is a button under the header too.
  const featured = (plan.menu?.menu ?? []).filter(action => action.featured)
    .map(action => ({ label: sentenceCase(action.title), symbol: action.icon, onPress: action.onPress }));
  const headerButtons = [...buttons ?? [], ...featured];
  const extras = <>
    {headerButtons.length > 0 && <HeaderButtons buttons={headerButtons} title={title} />}
    {status}
  </>;

  const header = banner ? <>
    <ArtistBanner artwork={item.artwork!} tint={tint} dim={Boolean(item.dim)} title={title} width={width} height={bannerHeight} scrollOffset={scrollOffset}
      pictureRef={coverRef} hidden={Boolean(viewing?.hidden)} onPress={viewable ? openViewer : undefined}
      onTitleLayout={(y, height) => headerLayout(y + height)} />
    <View style={styles.heroBody}>
      {info ? <Text variant="bodyLarge" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale}>{info}</Text> : null}
      <DetailLines lines={lines} />
      {extras}
    </View>
    {children}
  </> : hero ? <>
    {/* An artist without a picture: the name large, under the bar. */}
    <View style={[styles.header, { paddingTop: coveredTop + 24 }]}>
      <Text variant="displaySmallEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={3}
        onLayout={event => headerLayout(event.nativeEvent.layout.y + event.nativeEvent.layout.height)}>{title}</Text>
      {info ? <Text variant="bodyLarge" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale}>{info}</Text> : null}
      <DetailLines lines={lines} />
      {extras}
    </View>
    {children}
  </> : <>
    <View style={[styles.header, { paddingTop: coveredTop + 4 }]}>
      <Animated.View style={[stacked ? styles.identityStacked : styles.identity, recede]} renderToHardwareTextureAndroid
        onLayout={event => {
          identityHeight.value = event.nativeEvent.layout.height + 8;
          headerLayout(event.nativeEvent.layout.y + event.nativeEvent.layout.height);
        }}>
        <ZoomTarget style={[styles.cover, { borderRadius: coverRadius }, stacked && styles.coverStacked, viewing?.hidden && styles.hidden]}>
          <Pressable ref={coverRef} onPress={viewable ? openViewer : undefined} disabled={!viewable} accessible={viewable}
            accessibilityRole="imagebutton" accessibilityLabel={`Artwork for ${title}`} accessibilityHint="Shows the artwork larger">
            <HeaderCover item={item} title={title} size={coverSize} radius={coverRadius} />
          </Pressable>
        </ZoomTarget>
        <View style={stacked ? styles.identityTextStacked : [styles.identityText, { minHeight: coverSize }]}>
          <HeaderTitle title={title} layout={titleLayout} />
          {artist ? <ArtistLine artist={artist} artistLinks={artistLinks} small={titleLayout.variant === 'titleLargeEmphasized' && !stacked}
            oneLine={stacked} size={titleLayout.artistSize} /> : null}
          <View style={styles.facts}>
            {info ? <Text variant="bodyMedium" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale} numberOfLines={2}
              style={isAccessibilitySize(fontScale) && styles.accessibleFacts}>{info}</Text> : null}
            {infoMenu ? <Pressable accessibilityRole="button" accessibilityLabel={infoMenu.label} hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
              onPress={() => setInfoMenuOpen(true)} style={({ pressed }) => [styles.infoMenuRow, pressed && styles.pressed]}>
              <Text variant="bodyMedium" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale} numberOfLines={1}
                style={isAccessibilitySize(fontScale) && styles.accessibleFacts}>
                {infoMenu.prefix ? `${infoMenu.prefix}\u00a0· ${infoMenu.value}` : infoMenu.value}
              </Text>
              <Icon name="chevron.down" size={14} color={colors.onSurfaceVariant} />
            </Pressable> : null}
            <DetailLines lines={lines} />
          </View>
        </View>
      </Animated.View>
      {description ? <ExpandableText text={description} lines={2} style={styles.inHeader} /> : null}
      {extras}
    </View>
    {children}
    {songs && songs.sections.length > 0 && <View style={{ height: songs.gap ?? songsGap }} />}
  </>;

  // While reordering, the contextual bar heads the rows alone: the header stays mounted (the page
  // comes back as it was) but takes no room, and the rows start under the bar.
  const listHeader = <>
    {reordering && <View style={{ height: coveredTop + 8 }} />}
    <View style={reordering && styles.gone}>{header}</View>
  </>;

  // The page's colour is its first layer, not one more full-screen fill over the surface: an
  // artist's tint, the app background when overridden, or the opaque backdrop.
  return <View style={[styles.page, (hero || overrideBackdrop) && { backgroundColor: tint }]}>
    {mesh ? <PageBackdrop mesh={mesh} /> : null}
    {songs ? (
      // The first screen of rows comes with the header, in the push's first frame: the page grows out of
      // its tile whole (the container transform), never as a header over an empty list that fills a moment later.
      <SongListPage sections={sections!} header={listHeader} footer={settled && songs.footer}
        rails={settled ? songs.rails : undefined} after={settled && songs.after} onOpen={onOpen} onEndReached={settled ? onEndReached : undefined}
        scrollOffset={scrollOffset} bottomInset={listBottom} inset={0} />
    ) : (
      <Animated.ScrollView onScroll={onScroll} onScrollBeginDrag={onScrollBegin} scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false}>
        {header}
      </Animated.ScrollView>
    )}
    {reordering && plan.reorder
      ? <ReorderBar reorder={plan.reorder} title={title} />
      : <TopAppBar title={title} scrollY={scrollOffset} collapseAt={collapseAt} fillColor={scrolledFill(mesh ? mesh.top : tint, colors.onSurface)} fillAt={banner || hero ? undefined : 8} overArt={banner}
        navigation={{ accessibilityLabel: 'Back', onPress: onBack }}
        trailing={<><OfflineMark labelled last={!barActions} />{barActions}</>} />}
    {viewer}
    {infoMenu && infoMenuOpen && <ChoiceSheet title={infoMenu.label} heading={infoMenu.heading} icon={infoMenu.icon}
      groups={[{ options: infoMenu.choices }]} onClose={() => setInfoMenuOpen(false)} />}
  </View>;
}

/**
 * The cover's colours behind the whole page, fixed while it scrolls (`pageMesh`): its dominant
 * colour along the top, where the bar fills with it, its others glowing lower down, and still
 * coloured at the bottom, as iOS's artwork backdrop is. It is opaque and is the page's background.
 *
 * A view that stays put is still redrawn on every frame of a scroll over it, so it is a small
 * still image scaled up, drawn once into a hardware layer: each frame of a fling only copies that
 * texture (a gradient shaded again each frame cost about a quarter more raster work per frame).
 */
function PageBackdrop({ mesh }: { mesh: CachedPageMesh }) {
  return <View pointerEvents="none" renderToHardwareTextureAndroid style={[StyleSheet.absoluteFill, { backgroundColor: mesh.top }]}>
    <Image source={{ uri: mesh.uri }} contentFit="fill" transition={0} accessible={false} style={StyleSheet.absoluteFill} />
  </View>;
}

/**
 * The bar's colour once the page has scrolled under it: the page's own colour a step towards
 * onSurface (darker in light, lighter in dark), as Material's scrolled container colour
 * (`surfaceContainer` over `surface`) is a step from the page, so filling reads as a state and
 * not as the page's colour cut off.
 */
function scrolledFill(page: string, onSurface: string): string {
  return mix(page, onSurface, 0.07);
}

/** `b` over `a` at `amount`, as an opaque #rrggbb. */
function mix(a: string, b: string, amount: number): string {
  const channel = (color: string, index: number) => parseInt(color.slice(1 + index * 2, 3 + index * 2), 16);
  return `#${[0, 1, 2].map(index => Math.round(channel(a, index) + (channel(b, index) - channel(a, index)) * amount)
    .toString(16).padStart(2, '0')).join('')}`;
}

/**
 * While a playlist's songs are reordered, a contextual top app bar replaces the page's: close
 * and Done both finish (each move is saved as it is made), and back does too.
 */
function ReorderBar({ reorder, title }: { reorder: AlbumNavProps; title: string }) {
  const finish = () => reorder.onPress?.();
  return <>
    <TopAppBar title="Reorder songs" subtitle={title} filled navigation={{ icon: 'xmark', accessibilityLabel: reorder.label, onPress: finish }}
      trailing={<Button variant="filled" size="s" label="Done" accessibilityLabel={reorder.label} onPress={finish} style={styles.done} />} />
    <SystemBack enabled onBack={finish} />
  </>;
}

/**
 * The cover in the header, as its tile draws it (`CollectionCover`): Liked Songs' heart on its
 * flat tone, a mix's or an empty list's made cover, or its covers.
 */
/**
 * The name a made cover in the header wears: a list made from songs (Top Songs, a Home section)
 * its page's title as iOS writes it, so the picture is the same on both; a mix or a playlist its own.
 */
const madeName = (item: Collection, title: string) => item.made ? headingTitle(title) : undefined;

function HeaderCover({ item, title, size, radius }: { item: Collection; title: string; size: number; radius: number }) {
  return <View style={[styles.coverShadow, { borderRadius: radius }]}><CollectionCover item={item} size={size} radius={radius} name={madeName(item, title)} /></View>;
}

/** The lines under the facts (the format, the song count, a download's status), with their actions. */
function DetailLines({ lines }: { lines: readonly DetailLine[] }) {
  const colors = useM3Colors();
  const stacked = isAccessibilitySize(useWindowDimensions().fontScale);
  if (!lines.length) return null;
  // Plain lines share one line, as Material's supporting text does; one with an action keeps its own.
  const plain = lines.filter(line => !line.action);
  const acting = lines.filter(line => line.action);
  return <>
    {plain.length > 0 && <Text variant="bodyMedium" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale}
      textBreakStrategy="balanced" style={stacked && styles.accessibleFacts}
      accessibilityLabel={plain.map(line => line.spoken ?? line.text).join(', ')}>{plain.map(line => line.text).join(' · ')}</Text>}
    {acting.map((line, index) => <Pressable key={index} accessibilityRole="button" accessibilityLabel={line.spoken}
      onPress={line.action!.onPress} style={{ minHeight: 32, justifyContent: 'center' }} hitSlop={8}>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale}
        textBreakStrategy="balanced" style={stacked && styles.accessibleFacts}>
        {line.text}{stacked ? '\n' : ' ·\u00a0'}<Text variant="labelLarge" color={colors.primary}>{line.action!.label.replaceAll(' ', '\u00a0')}</Text>
      </Text>
    </Pressable>)}
  </>;
}

/**
 * An artist's picture across the page, under the app bar, its foot fading into the page's
 * surface (the picture's own colours) with the name large over it. Pulled down past the top,
 * the picture grows to fill the gap.
 */
function ArtistBanner({ artwork, tint, dim, title, width, height, scrollOffset, pictureRef, hidden, onPress, onTitleLayout }: {
  artwork: Artwork; tint: string; dim: boolean; title: string; width: number; height: number; scrollOffset: SharedValue<number>;
  pictureRef: React.RefObject<HostInstance | null>; hidden: boolean; onPress?: () => void;
  onTitleLayout: (y: number, height: number) => void;
}) {
  const { top } = useSafeAreaInsets();
  const image = useArtworkImage(artwork, Math.max(width, height));
  const stretch = useAnimatedStyle(() => {
    const pull = Math.max(0, -scrollOffset.value);
    return { transform: [{ translateY: -pull / 2 }, { scale: (height + pull) / height }] };
  });
  return <View style={{ width, height }}>
    <Pressable ref={pictureRef} onPress={onPress} disabled={!onPress} accessible={Boolean(onPress)}
      accessibilityRole="imagebutton" accessibilityLabel={`Picture of ${title}`} accessibilityHint="Shows the picture larger" style={StyleSheet.absoluteFill} />
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, stretch, hidden && styles.hidden]}>
      <ZoomTarget style={StyleSheet.absoluteFill}>
        {image && <Image source={image.source} placeholder={image.placeholder} placeholderContentFit="cover" contentFit="cover"
          contentPosition={{ top: '30%', left: '50%' }} cachePolicy="memory-disk" recyclingKey={artwork.id} transition={120}
          accessible={false} style={[StyleSheet.absoluteFill, dim && { opacity: unavailableOpacity }]} />}
      </ZoomTarget>
      {/* The status bar and the bar's buttons read over any picture; its foot becomes the page. */}
      <LinearGradient colors={[withAlpha(tint, 0.7), withAlpha(tint, 0)]} style={[styles.bannerTop, { height: top + appBar.small + 24 }]} />
      <LinearGradient colors={[withAlpha(tint, 0), withAlpha(tint, 0.6), tint]} locations={[0, 0.55, 1]}
        style={styles.bannerFoot} />
    </Animated.View>
    <Text variant="displayMediumEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={2}
      style={styles.bannerTitle} onLayout={event => onTitleLayout(event.nativeEvent.layout.y, event.nativeEvent.layout.height)}>{title}</Text>
  </View>;
}

/** A bio or description cut at `lines`; a tap shows all of it, and another cuts it again. `link` sits beside More. */
export function ExpandableText({ text, lines, flush, link, style }: { text: string; lines: number; flush?: boolean; link?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const colors = useM3Colors();
  const [expanded, setExpanded] = useState(false);
  const [cut, setCut] = useState(false);
  return <Pressable onPress={cut ? () => setExpanded(!expanded) : undefined} style={[styles.description, flush && styles.flush, style]}
    android_ripple={cut ? { color: withAlpha(colors.onSurface, 0.1), foreground: true } : undefined}
    accessibilityRole={cut ? 'button' : 'text'} accessibilityHint={cut ? (expanded ? 'Shows less' : 'Shows the whole text') : undefined}>
    <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={expanded ? undefined : lines}>{text}</Text>
    {(cut || link) && <View style={styles.moreRow}>
      {cut && <Text variant="labelLarge" color={colors.primary}>{expanded ? 'Less' : 'More'}</Text>}
      {link}
    </View>}
    <Text variant="bodyMedium" style={styles.measure} onTextLayout={event => setCut(event.nativeEvent.lines.length > lines)}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{text}</Text>
  </Pressable>;
}

/** A page whose data has not arrived: the app bar, then the loading indicator or the failure. */
export function PageFallback({ query, what, onBack }: { query: Parameters<typeof QueryState>[0]['query']; what: string; onBack: () => void }) {
  const colors = useM3Colors();
  const { top } = useSafeAreaInsets();
  return <View style={[styles.page, { backgroundColor: colors.surface, paddingTop: top + appBar.small }]}>
    {query.isPending ? <View style={styles.loading}><LoadingIndicator accessibilityLabel={`Loading ${what}`} /></View>
      : query.isError ? <QueryState query={query} what={what} />
        : <EmptyState icon="music.note" title="Not available" description="Go back to browse your library." />}
    <TopAppBar title="" navigation={{ accessibilityLabel: 'Back', onPress: onBack }} trailing={<OfflineMark labelled last />} />
  </View>;
}

/** A titled section of a page (an artist's releases, its similar artists), "See all" at the end where there is more. */
export function PageSection({ title, onSeeAll, children }: { title: string; onSeeAll?: () => void; children?: ReactNode }) {
  return <View style={styles.section}>
    <SectionHeader title={title} actionLabel={onSeeAll ? 'See all' : undefined} onAction={onSeeAll} style={styles.sectionHeader} />
    {children}
  </View>;
}

/** A list of songs under a section heading (an artist's Top Songs). */
export function TrackSection({ title, control, detail, onSeeAll, children }: { title: string; control?: ReactNode; detail?: string; onSeeAll?: () => void; children?: ReactNode }) {
  return <View style={styles.section}>
    {control ? <SectionTitle title={title} control={control} onPress={onSeeAll} />
      : <SectionHeader title={title} subtitle={detail} actionLabel={onSeeAll ? 'See all' : undefined} onAction={onSeeAll} style={styles.sectionHeader} />}
    {children}
  </View>;
}

/** Rows of a Similar songs column, and columns shown before See all. */
const similarRows = 4;
const similarColumns = 4;

/**
 * The end of an album page: the first songs of its Similar songs mix, in columns of four rows
 * that page sideways, the next column peeking in. A song plays the whole mix from there.
 */
export function SimilarSongs({ mix, albumId, onOpen, onTrackMenu }: {
  mix: MixDetail; albumId: string; onOpen: () => void; onTrackMenu: (track: TrackSummary) => void;
}) {
  const actions = usePlaybackActions();
  const { width } = useWindowDimensions();
  const shown = useMemo(() => mix.tracks.filter(track => track.album?.id !== albumId).slice(0, similarRows * similarColumns), [albumId, mix.tracks]);
  if (!shown.length) return null;
  const columns = chunk(shown, similarRows);
  const columnWidth = columns.length > 1 ? width - 40 : width;
  const context: PlaybackContext = { type: 'mix', id: mix.id, title: mix.name };
  const play = (track: TrackSummary) => {
    tapFeedback();
    actions.playTracks(mix.tracks, { start: mix.tracks.indexOf(track), context });
  };
  return <View style={styles.section}>
    <SectionHeader title="Similar songs" actionLabel="See all" onAction={onOpen} style={styles.sectionHeader} />
    <ScrollView horizontal showsHorizontalScrollIndicator={false} decelerationRate="fast" snapToInterval={columnWidth + similarGap}
      contentContainerStyle={styles.similarColumns}>
      {columns.map((column, index) => <View key={index} style={{ width: columnWidth }}>
        <SongList tracks={column} noSwipes context={context} onPlay={start => play(column[start]!)}
          onContinue={start => actions.continueFrom(mix.tracks, mix.tracks.indexOf(column[start]!), context)} onTrackMenu={onTrackMenu} />
      </View>)}
    </ScrollView>
  </View>;
}

/** A disc's heading over its songs, as a list subheader. */
export function DiscHeading({ title }: { title: string }) {
  const colors = useM3Colors();
  return <View style={styles.disc}>
    <Text variant="titleSmallEmphasized" color={colors.onSurfaceVariant} accessibilityRole="header" maxFontSizeMultiplier={displayFontScale}>{title}</Text>
  </View>;
}

/**
 * Under the tracklist, as on a record's back: when it came out, how many songs and how long,
 * and who put it out, as one small block of facts (bodyMedium, `onSurfaceVariant`) rather than
 * a date on its own. `count` is iOS's too, which leaves it out.
 */
export function AlbumFooter({ album, count }: { album: Pick<AlbumDetail, 'releaseDate' | 'year' | 'label'>; count?: string | null }) {
  const colors = useM3Colors();
  const { date, label } = albumFooter(album);
  const lines = [date, count, label].filter((line): line is string => Boolean(line));
  if (!lines.length) return null;
  return <View style={styles.albumFooter} accessible accessibilityLabel={lines.join(', ')}>
    {lines.map(line => <Text key={line} variant="bodyMedium" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale}>{line}</Text>)}
  </View>;
}

/** An artist the user blocked: why the page is gray, and the way back. */
export function BlockedArtistBanner({ name, onUnblock }: { name: string; onUnblock: () => void }) {
  const colors = useM3Colors();
  return <Card style={styles.blocked} contentStyle={styles.blockedBody}>
    <View style={styles.blockedHeader} accessibilityRole="summary">
      <Icon name="nosign" size={20} color={colors.onSurfaceVariant} />
      <Text variant="titleMediumEmphasized" style={styles.flex}>{blockedArtistTitle}</Text>
    </View>
    <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{blockedArtistBody(name)}</Text>
    <Button variant="tonal" label="Unblock artist" accessibilityLabel={`Unblock ${name}`} onPress={onUnblock} style={styles.blockedButton} />
  </Card>;
}

/**
 * A titled grid of tiles (a genre's albums, one heading of a discography) under a medium
 * flexible app bar whose big title scrolls away into the bar.
 */
export function CollectionGridPage(props: CollectionGridProps) {
  const overrideBackdrop = useOverridesBackdrop();
  return props.genre === undefined || overrideBackdrop ? <GridPage {...props} />
    : <ContentScheme artwork={props.genre}><GenreScheme artwork={props.genre} /><GridPage {...props} /></ContentScheme>;
}

/** While a genre's page is on screen, its sheets and the chrome take its cover's scheme, on the scheme's own surfaces (the page is drawn on them). */
function GenreScheme({ artwork }: { artwork: Artwork | null }) {
  usePageScheme(artwork, null);
  return null;
}

type CollectionGridProps = {
  title: string;
  detail?: string;
  /**
   * A genre's page: its cover (null while there is none), whose scheme the page takes, headed
   * by the genre's card from Search grown large (`GenreHero`), which the card zooms into.
   */
  genre?: Artwork | null;
  sections: readonly GridSection<Collection>[];
  header?: ReactNode;
  footer?: ReactNode;
  /** Nothing has loaded yet. iOS stands tiles in; Android's `footer` says it. */
  loading?: boolean;
  /** iOS: how many tiles are likely, when known, so as many stand in (at most a screenful). */
  expected?: number;
  onBack: () => void;
  onEndReached?: () => void;
  loadingMore?: boolean;
  bottomInset: number;
};

function GridPage({ title, detail, genre, sections, header, footer, onBack, onEndReached, loadingMore = false, bottomInset }: CollectionGridProps) {
  const colors = useM3Colors();
  const { top } = useSafeAreaInsets();
  const list = useAnimatedRef<Animated.FlatList<GridEntry<Collection>>>();
  const scrollOffset = useScrollOffset(list);
  const { width, fontScale } = useWindowDimensions();
  const collectionDim = useCollectionDim();
  const actionsFor = useCollectionActions();
  const { columns, tileSize: size } = gridLayout(width, fontScale, useLibraryView().size);
  const entries = useMemo(() => gridSections(sections.map(section => ({ ...section, items: section.items.map(collectionDim) })), columns),
    [sections, columns, collectionDim]);
  const renderEntry = useCallback(({ item: entry }: { item: GridEntry<Collection> }) => 'heading' in entry
    ? <SectionHeader title={entry.heading} style={entry.first ? styles.gridHeading : [styles.gridHeading, styles.gridHeadingAfter]} />
    : <CollectionGridRow items={entry.row.map(item => ({
      id: item.key, title: item.title, subtitle: item.subtitle, size, cover: <CollectionCover item={item} size={size} />, href: item.href, preview: item.preview, dim: item.dim,
      actions: actionsFor(item),
    }))} />, [actionsFor, size]);
  // The big title is the first thing in the list, so it scrolls into the bar at no cost.
  const titleHeight = (detail ? 136 : 112) - appBar.small;
  const listHeader = useMemo(() => <>
    {genre !== undefined ? <GenreHero title={title} artwork={genre} width={width - gutter * 2} />
      : <View style={[styles.gridTitle, { minHeight: titleHeight }]}>
        {detail && <Text variant="titleMedium" color={colors.onSurfaceVariant} numberOfLines={1}>{detail}</Text>}
        <Text variant="displaySmallEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={3}>{title}</Text>
      </View>}
    {header}
  </>, [colors.onSurfaceVariant, detail, genre, header, title, titleHeight, width]);
  const listFooter = useMemo(() => (footer || loadingMore
    ? <>{footer}{loadingMore && <View style={styles.more}><LoadingIndicator size={40} /></View>}</>
    : undefined), [footer, loadingMore]);
  return <View style={[styles.page, { backgroundColor: colors.surface }]}>
    <Animated.FlatList ref={list} data={entries} renderItem={renderEntry} keyExtractor={gridEntryKey} strictMode
      initialNumToRender={listBatch} maxToRenderPerBatch={listBatch} windowSize={listWindow}
      contentContainerStyle={[styles.gridBody, { paddingTop: top + appBar.small, paddingBottom: bottomInset }]}
      showsVerticalScrollIndicator={false}
      onEndReached={onEndReached} onEndReachedThreshold={1.5}
      ListHeaderComponent={listHeader}
      ListFooterComponent={listFooter} />
    {/* Under a genre's card, the bar's title shows once the card's has gone under it. */}
    <TopAppBar title={title} variant={genre !== undefined ? 'small' : 'medium'} collapseAt={genre !== undefined ? genreHeroHeight - 40 : undefined}
      scrollY={scrollOffset} navigation={{ accessibilityLabel: 'Back', onPress: onBack }} trailing={<OfflineMark labelled last />} />
  </View>;
}

const genreHeroHeight = 184;

/**
 * The head of a genre's page: its card from Search grown large, in the same colour (`tileColor`,
 * the cover's dominant colour at full chroma, deep enough for white text in light and dark),
 * with the genre's name in white and its cover tucked into the corner. The card zooms into it
 * (`ZoomTarget`), so the colour carries from Search into the page and back.
 */
function GenreHero({ title, artwork: original, width }: { title: string; artwork: Artwork | null; width: number }) {
  const artwork = useArtworkPreview(original);
  const { dark } = useM3Scheme();
  const { fontScale } = useWindowDimensions();
  const cover = Math.round(Math.min(width * 0.42, 160));
  return <ZoomTarget style={[styles.genreHero, {
    minHeight: genreHeroHeight + 40 * (Math.min(fontScale, 2) - 1), backgroundColor: tileColor(artwork?.thumbhash, artwork?.color, dark),
  }]}>
    <View pointerEvents="none" style={[styles.genreHeroCover, { bottom: -cover * 0.22, right: -cover * 0.08 }]}>
      <Cover artwork={artwork} size={cover} radius={shape.medium} />
    </View>
    <Text variant="displaySmallEmphasized" color="#FFFFFF" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={3}
      style={{ maxWidth: width - cover * 0.8 - 40 }}>{title}</Text>
  </ZoomTarget>;
}

/** Beside More under a biography: where the whole of it comes from. */
export function ReadMoreLink({ onPress }: { onPress: () => void }) {
  const colors = useM3Colors();
  return <Pressable accessibilityRole="link" accessibilityHint="Opens the whole biography in a browser" hitSlop={8} onPress={onPress}>
    <Text variant="labelLarge" color={colors.primary}>Read more</Text>
  </Pressable>;
}

/**
 * Under a long list's last song: Material's loading indicator while its next page loads, in room kept for it.
 * `count`: iOS says the list's length under it; Android's header says it.
 */
export function NextPageFooter({ loading }: { loading: boolean; count?: string | null }) {
  return <View style={styles.nextPage}>{loading && <LoadingIndicator size={40} accessibilityLabel="Loading more songs" />}</View>;
}

/** Where an album's songs go while it has none to list. */
export function AlbumTracksBox({ children }: { children: ReactNode }) {
  return <View style={styles.albumTracks}>{children}</View>;
}

/** The server is still looking up an album's songs. */
export function LookingUp() {
  const colors = useM3Colors();
  return <View style={styles.lookingUp} accessible accessibilityLabel="Looking up the songs">
    <LoadingIndicator size={40} accessibilityLabel="Looking up the songs" />
    <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Looking up the songs…</Text>
  </View>;
}

/** Rows standing in for a playlist's songs, where its first row starts. */
export function PlaceholderRows({ children }: { children: ReactNode }) {
  return <View style={styles.placeholderRows}>{children}</View>;
}

/** A page with nothing to list, or a step that did not work. */
export const PageEmptyState = EmptyState;

const styles = StyleSheet.create({
  page: { flex: 1, overflow: 'hidden' },
  flex: { flex: 1 },
  hidden: { opacity: 0 },
  gone: { display: 'none' },
  header: { paddingHorizontal: gutter, gap: 12 },
  identity: { flexDirection: 'row', alignItems: 'flex-start', gap: 16 },
  identityText: { flex: 1, gap: 4, paddingTop: 2 },
  // A title too long to sit beside the cover goes under it, across the full width.
  identityStacked: { gap: 16 },
  identityTextStacked: { gap: 4 },
  cover: { overflow: 'hidden' },
  coverStacked: { alignSelf: 'flex-start' },
  coverShadow: { elevation: 3, overflow: 'hidden' },
  facts: { gap: 2, marginTop: 2 },
  infoMenuRow: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' },
  pressed: { opacity: 0.6 },
  // Android's explicit line height keeps scaling after the font has stopped growing.
  accessibleFacts: { lineHeight: undefined },
  done: { marginHorizontal: 8 },
  heroBody: { paddingHorizontal: gutter, gap: 4 },
  // Every length of title is the page's title: extra bold, as the display roles' emphasized forms are.
  pageTitle: { fontWeight: '800' },
  bannerTop: { position: 'absolute', top: 0, left: 0, right: 0 },
  bannerFoot: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '45%' },
  bannerTitle: { position: 'absolute', left: gutter, right: gutter, bottom: 4 },
  description: { marginHorizontal: gutter, marginTop: 16, gap: 4 },
  flush: { marginTop: 0 },
  inHeader: { marginTop: 0, marginHorizontal: 0 },
  moreRow: { flexDirection: 'row', alignItems: 'center', gap: 20 },
  measure: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0 },
  loading: { alignItems: 'center', paddingVertical: 48 },
  section: { marginTop: 24 },
  sectionHeader: { paddingHorizontal: gutter },
  similarColumns: { gap: similarGap },
  disc: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: gutter, paddingTop: 20, paddingBottom: 8 },
  albumFooter: { marginHorizontal: gutter, marginTop: 24, gap: 2 },
  blocked: { marginHorizontal: gutter, marginTop: 16, borderRadius: shape.large },
  blockedBody: { padding: 16, gap: 8 },
  blockedHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  blockedButton: { alignSelf: 'flex-start', marginTop: 4 },
  gridBody: { paddingHorizontal: gutter },
  gridTitle: { justifyContent: 'flex-end', paddingBottom: 16, gap: 2 },
  // 24 dp under the card: the grid starts as a block of its own rather than crashing into it.
  genreHero: { justifyContent: 'flex-end', padding: 20, marginTop: 8, marginBottom: 24, borderRadius: shape.extraLarge, overflow: 'hidden' },
  genreHeroCover: { position: 'absolute', transform: [{ rotate: '19deg' }] },
  gridHeading: { paddingHorizontal: 0 },
  gridHeadingAfter: { marginTop: 10 },
  more: { alignItems: 'center', marginVertical: 20 },
  nextPage: { height: 72, alignItems: 'center', justifyContent: 'center' },
  albumTracks: { marginTop: 16 },
  lookingUp: { alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 28, marginHorizontal: gutter },
  placeholderRows: { marginTop: 8 },
});
