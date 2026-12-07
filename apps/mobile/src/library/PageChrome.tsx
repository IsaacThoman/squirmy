import type { AlbumDetail, Artwork, MixDetail, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type HostInstance } from 'react-native';
import Animated, { useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useScrollOffset, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useArtworkImage } from '../data/artwork';
import { displayFontScale, secondaryFontScale } from '../fontScale';
import {
  appBar, Button, Card, ContentScheme, Dialog, gutter, LoadingIndicator, SectionHeader, shape, Text, TopAppBar, useM3Colors, withAlpha,
} from '../material';
import { usePlaybackActions } from '../playback';
import { Icon } from '../ui';
import { unavailableOpacity } from '../theme';
import type { AlbumNavProps, AlbumPlaybackProps } from './AlbumButtons';
import type { AlbumMetadataProps, DetailLine } from './AlbumMetadata';
import { ArtistLine, CollectionHeaderActions } from './HeaderParts';
import { CollectionGridRow } from './BrowseControls';
import { useCollectionActions } from './collectionActions';
import { gridLayout } from './gridLayout';
import { useLibraryView } from './libraryView';
import { albumFooter, blockedArtistBody, blockedArtistTitle } from './pageText';
import { chunk, gridSections, type GridEntry, type GridSection } from './rows';
import { CollectionCover, EmptyState, nearEnd, OfflineBadge, QueryState, tapFeedback, useCollectionDim, type Collection } from './shared';
import { SongList } from './SongList';
import { SongListPage, type SongPageRail, type SongPageSection } from './SongListPage';
import { ArtworkViewer, viewableArtwork } from './ArtworkViewer';
import type { Rect } from './artworkZoom';
import { useTransitionStarted } from './useSettled';
import { ZoomTarget } from './ZoomLink';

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
const noSections: readonly SongPageSection[] = [];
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
  hero?: boolean;
};

/** A collection's page, in its cover's colours where it has one. */
export function DetailPage(props: DetailProps) {
  return <ContentScheme artwork={props.backdrop}><DetailPageContent {...props} /></ContentScheme>;
}

function DetailPageContent({
  item, title, artist, artistLinks, info, buttons, nav, status, description, onBack, onOpen, onEndReached, onScrollBegin, bottomInset, children, songs,
  details, download, hero,
}: DetailProps) {
  const colors = useM3Colors();
  const { top } = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const started = useTransitionStarted();
  const scrollOffset = useSharedValue(0);
  // Where the header's title goes under the bar: measured, since covers and titles vary.
  const [titleBottom, setTitleBottom] = useState(0);
  const onScroll = useAnimatedScrollHandler(event => {
    scrollOffset.value = event.contentOffset.y;
    if (onEndReached && nearEnd(event)) scheduleOnRN(onEndReached);
  });
  const navButtons = nav.filter((button): button is AlbumNavProps => Boolean(button));
  const menu = navButtons.find(button => button.icon === 'ellipsis');
  const actions = navButtons.filter(button => button !== menu);
  const banner = hero && Boolean(item.artwork);
  const bannerHeight = Math.round(Math.min(width * 1.05, 460));
  const coverSize = Math.min(Math.round(width * 0.64), 300);
  const coverRadius = item.round ? coverSize / 2 : shape.extraLarge;
  // A tap on the cover, or on an artist's picture, shows the artwork on its own, larger.
  const coverRef = useRef<HostInstance>(null);
  const [viewing, setViewing] = useState<{ origin: Rect; hidden: boolean } | null>(null);
  const viewable = viewableArtwork(item).artwork !== null;
  const openViewer = () => {
    tapFeedback();
    coverRef.current?.measureInWindow((x, y, w, h) => setViewing({ origin: { x, y, width: w, height: h }, hidden: false }));
  };
  const viewer = viewing && <ArtworkViewer item={item} title={title} subtitle={artist} origin={viewing.origin}
    originRadius={banner ? 0 : coverRadius} originSize={banner ? Math.max(width, bannerHeight) : coverSize}
    onShown={() => setViewing(shown => shown && { ...shown, hidden: true })} onClose={() => setViewing(null)} />;
  const lines = [...details ?? [], download].filter((line): line is DetailLine => Boolean(line));
  const titleLayout = (y: number, height: number) => setTitleBottom(Math.max(0, y + height - top - appBar.small));

  const facts = <View style={styles.facts}>
    {artist ? <ArtistLine artist={artist} artistLinks={artistLinks} /> : null}
    {info ? <Text variant="bodyMedium" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale} style={styles.centered}>{info}</Text> : null}
    <DetailLines lines={lines} />
  </View>;
  const actionRow = (actions.length > 0 || menu || (buttons && buttons.length > 0)) && <View style={styles.actionRow}>
    <CollectionHeaderActions actions={actions} buttons={buttons} title={title} menu={menu} item={item} subtitle={artist ?? info} />
  </View>;

  const header = banner ? <>
    <ArtistBanner artwork={item.artwork!} dim={Boolean(item.dim)} title={title} width={width} height={bannerHeight} scrollOffset={scrollOffset}
      pictureRef={coverRef} hidden={Boolean(viewing?.hidden)} onPress={viewable ? openViewer : undefined}
      onTitleLayout={titleLayout} />
    <View style={styles.heroBody}>
      {info ? <Text variant="bodyLarge" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale}>{info}</Text> : null}
      <DetailLines lines={lines} start />
      {actionRow}
      {status}
    </View>
    {started && children}
  </> : <>
    <View style={[styles.header, { paddingTop: top + appBar.small + (hero ? 24 : 8) }]}>
      {/* A wash of the cover's colour behind the header, fading into the page. */}
      <LinearGradient pointerEvents="none" colors={[withAlpha(colors.primaryContainer, 0.75), withAlpha(colors.surface, 0)]}
        style={[styles.wash, { height: top + appBar.small + coverSize + 120 }]} />
      {hero ? null : <ZoomTarget style={[styles.cover, { borderRadius: coverRadius }, viewing?.hidden && styles.hidden]}>
        <Pressable ref={coverRef} onPress={viewable ? openViewer : undefined} disabled={!viewable} accessible={viewable}
          accessibilityRole="imagebutton" accessibilityLabel={`Artwork for ${title}`} accessibilityHint="Shows the artwork larger">
          <CollectionCover item={item} size={coverSize} radius={coverRadius} />
        </Pressable>
      </ZoomTarget>}
      <Text variant={hero ? 'displaySmallEmphasized' : 'headlineMediumEmphasized'} accessibilityRole="header" maxFontSizeMultiplier={displayFontScale}
        numberOfLines={3} style={[styles.title, hero && styles.heroTitleAlone]}
        onLayout={event => titleLayout(event.nativeEvent.layout.y, event.nativeEvent.layout.height)}>{title}</Text>
      {facts}
      {actionRow}
      {status}
    </View>
    {description ? <ExpandableText text={description} lines={4} /> : null}
    {started && children}
    {songs && songs.sections.length > 0 && <View style={{ height: songs.gap ?? songsGap }} />}
  </>;

  return <View style={[styles.page, { backgroundColor: colors.surface }]}>
    {songs ? (
      <SongListPage sections={started ? songs.sections : noSections} header={header} footer={started && songs.footer}
        rails={started ? songs.rails : undefined} after={started && songs.after} onOpen={onOpen} onEndReached={onEndReached}
        scrollOffset={scrollOffset} bottomInset={bottomInset} inset={0} />
    ) : (
      <Animated.ScrollView onScroll={onScroll} onScrollBeginDrag={onScrollBegin} scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: bottomInset }} showsVerticalScrollIndicator={false}>
        {header}
      </Animated.ScrollView>
    )}
    <TopAppBar title={title} scrollY={scrollOffset} collapseAt={titleBottom}
      navigation={{ accessibilityLabel: 'Back', onPress: onBack }}
      trailing={<OfflineBadge iconOnly style={styles.offline} />} />
    {viewer}
  </View>;
}

/** The lines under the facts (the format, the song count, a download's status), with their actions. */
function DetailLines({ lines, start = false }: { lines: readonly DetailLine[]; start?: boolean }) {
  const colors = useM3Colors();
  if (!lines.length) return null;
  // Plain lines share one line, as Material's supporting text does; one with an action keeps its own.
  const plain = lines.filter(line => !line.action);
  const acting = lines.filter(line => line.action);
  const align = start ? null : styles.centered;
  return <>
    {plain.length > 0 && <Text variant="bodyMedium" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale} style={align}
      accessibilityLabel={plain.map(line => line.spoken ?? line.text).join(', ')}>{plain.map(line => line.text).join(' · ')}</Text>}
    {acting.map(line => <Pressable key={line.text} accessibilityRole="button" onPress={line.action!.onPress} hitSlop={8}>
      <Text variant="bodyMedium" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale} style={align}>
        {line.text} · <Text variant="labelLarge" color={colors.primary}>{line.action!.label}</Text>
      </Text>
    </Pressable>)}
  </>;
}

/**
 * An artist's picture across the page, under the app bar, its foot fading into the page's
 * surface (the picture's own colours) with the name large over it. Pulled down past the top,
 * the picture grows to fill the gap.
 */
function ArtistBanner({ artwork, dim, title, width, height, scrollOffset, pictureRef, hidden, onPress, onTitleLayout }: {
  artwork: Artwork; dim: boolean; title: string; width: number; height: number; scrollOffset: SharedValue<number>;
  pictureRef: React.RefObject<HostInstance | null>; hidden: boolean; onPress?: () => void;
  onTitleLayout: (y: number, height: number) => void;
}) {
  const colors = useM3Colors();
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
      <LinearGradient colors={[withAlpha(colors.surface, 0.7), withAlpha(colors.surface, 0)]} style={[styles.bannerTop, { height: top + appBar.small + 24 }]} />
      <LinearGradient colors={[withAlpha(colors.surface, 0), withAlpha(colors.surface, 0.6), colors.surface]} locations={[0, 0.55, 1]}
        style={styles.bannerFoot} />
    </Animated.View>
    <Text variant="displayMediumEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={2}
      style={styles.bannerTitle} onLayout={event => onTitleLayout(event.nativeEvent.layout.y, event.nativeEvent.layout.height)}>{title}</Text>
  </View>;
}

/** A bio or description cut at `lines`; a tap shows all of it, and another cuts it again. `link` sits beside More. */
export function ExpandableText({ text, lines, flush, link }: { text: string; lines: number; flush?: boolean; link?: ReactNode }) {
  const colors = useM3Colors();
  const [expanded, setExpanded] = useState(false);
  const [cut, setCut] = useState(false);
  return <Pressable onPress={cut ? () => setExpanded(!expanded) : undefined} style={[styles.description, flush && styles.flush]}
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
    <TopAppBar title="" navigation={{ accessibilityLabel: 'Back', onPress: onBack }} trailing={<OfflineBadge iconOnly style={styles.offline} />} />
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
export function TrackSection({ title, detail, onSeeAll, children }: { title: string; detail?: string; onSeeAll?: () => void; children?: ReactNode }) {
  return <View style={styles.section}>
    <SectionHeader title={title} overline={detail} actionLabel={onSeeAll ? 'See all' : undefined} onAction={onSeeAll} style={styles.sectionHeader} />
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
    <Icon name="opticaldisc" size={18} color={colors.primary} />
    <Text variant="titleSmallEmphasized" color={colors.primary} accessibilityRole="header" maxFontSizeMultiplier={displayFontScale}>{title}</Text>
  </View>;
}

/** Under the tracklist, as on a record's back: when it came out, and who put it out. */
export function AlbumFooter({ album }: { album: Pick<AlbumDetail, 'releaseDate' | 'year' | 'label'> }) {
  const colors = useM3Colors();
  const { date, label } = albumFooter(album);
  if (!date && !label) return null;
  return <View style={styles.albumFooter}>
    {date && <Text variant="bodySmall" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale}>{date}</Text>}
    {label && <Text variant="bodySmall" color={colors.onSurfaceVariant} maxFontSizeMultiplier={secondaryFontScale}>{label}</Text>}
  </View>;
}

/** An artist the user blocked: why the page is gray, and the way back. */
export function BlockedArtistBanner({ name, onUnblock }: { name: string; onUnblock: () => void }) {
  const colors = useM3Colors();
  return <Card style={styles.blocked} contentStyle={styles.blockedBody}>
    <View style={styles.blockedHeader} accessibilityRole="summary">
      <Icon name="nosign" size={20} color={colors.onSurfaceVariant} />
      <Text variant="titleMedium" style={styles.flex}>{blockedArtistTitle}</Text>
    </View>
    <Text variant="bodyMedium" color={colors.onSurfaceVariant}>{blockedArtistBody(name)}</Text>
    <Button variant="tonal" label="Unblock artist" accessibilityLabel={`Unblock ${name}`} onPress={onUnblock} style={styles.blockedButton} />
  </Card>;
}

/**
 * A titled grid of tiles (a genre's albums, one heading of a discography) under a medium
 * flexible app bar whose big title scrolls away into the bar.
 */
export function CollectionGridPage({ title, detail, sections, header, footer, onBack, onEndReached, loadingMore = false, bottomInset }: {
  title: string;
  detail?: string;
  sections: readonly GridSection<Collection>[];
  header?: ReactNode;
  footer?: ReactNode;
  onBack: () => void;
  onEndReached?: () => void;
  loadingMore?: boolean;
  bottomInset: number;
}) {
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
  return <View style={[styles.page, { backgroundColor: colors.surface }]}>
    <Animated.FlatList ref={list} data={entries} renderItem={renderEntry} keyExtractor={gridEntryKey}
      initialNumToRender={listBatch} maxToRenderPerBatch={listBatch} windowSize={listWindow}
      contentContainerStyle={[styles.gridBody, { paddingTop: top + appBar.small, paddingBottom: bottomInset }]}
      showsVerticalScrollIndicator={false}
      onEndReached={onEndReached} onEndReachedThreshold={1.5}
      ListHeaderComponent={<>
        <View style={[styles.gridTitle, { minHeight: titleHeight }]}>
          {detail && <Text variant="titleMedium" color={colors.onSurfaceVariant} numberOfLines={1}>{detail}</Text>}
          <Text variant="headlineMediumEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} numberOfLines={3}>{title}</Text>
        </View>
        {header}
      </>}
      ListFooterComponent={footer || loadingMore ? <>{footer}{loadingMore && <View style={styles.more}><LoadingIndicator size={40} /></View>}</> : undefined} />
    <TopAppBar title={title} variant="medium" scrollY={scrollOffset} navigation={{ accessibilityLabel: 'Back', onPress: onBack }}
      trailing={<OfflineBadge iconOnly style={styles.offline} />} />
  </View>;
}

/** Beside More under a biography: where the whole of it comes from. */
export function ReadMoreLink({ onPress }: { onPress: () => void }) {
  const colors = useM3Colors();
  return <Pressable accessibilityRole="link" accessibilityHint="Opens the whole biography in a browser" hitSlop={8} onPress={onPress}>
    <Text variant="labelLarge" color={colors.primary}>Read more</Text>
  </Pressable>;
}

/** Under a long list's last song: Material's loading indicator while its next page loads, in room kept for it. */
export function NextPageFooter({ loading }: { loading: boolean }) {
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

export type ConfirmRequest = { title: string; message: string; confirm: string; onConfirm: () => void };

/** Asks before something that can't be undone, such as deleting a playlist: Material's dialog. */
export function useConfirm(): { confirm: (request: ConfirmRequest) => void; dialog: ReactElement | null } {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const close = () => setRequest(null);
  return {
    confirm: setRequest,
    dialog: request && <Dialog visible title={request.title} text={request.message} onDismiss={close}
      dismiss={{ label: 'Cancel', onPress: close }}
      confirm={{ label: request.confirm, onPress: () => {
        close();
        request.onConfirm();
      } }} />,
  };
}

const styles = StyleSheet.create({
  page: { flex: 1, overflow: 'hidden' },
  flex: { flex: 1 },
  hidden: { opacity: 0 },
  centered: { textAlign: 'center' },
  offline: { marginRight: 12 },
  header: { alignItems: 'center', paddingHorizontal: gutter, gap: 4 },
  wash: { position: 'absolute', top: 0, left: 0, right: 0 },
  cover: { marginTop: 8, marginBottom: 20, overflow: 'hidden' },
  title: { textAlign: 'center' },
  heroTitleAlone: { alignSelf: 'stretch', textAlign: 'left', marginTop: 24 },
  facts: { alignSelf: 'stretch', alignItems: 'center', gap: 2 },
  actionRow: { alignSelf: 'stretch', marginTop: 16, marginBottom: 4 },
  heroBody: { paddingHorizontal: gutter, gap: 4 },
  bannerTop: { position: 'absolute', top: 0, left: 0, right: 0 },
  bannerFoot: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '45%' },
  bannerTitle: { position: 'absolute', left: gutter, right: gutter, bottom: 4 },
  description: { marginHorizontal: gutter, marginTop: 16, gap: 4 },
  flush: { marginTop: 0 },
  moreRow: { flexDirection: 'row', alignItems: 'center', gap: 20 },
  measure: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0 },
  loading: { alignItems: 'center', paddingVertical: 48 },
  section: { marginTop: 24 },
  sectionHeader: { paddingHorizontal: gutter },
  similarColumns: { gap: similarGap },
  disc: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: gutter, paddingTop: 20, paddingBottom: 8 },
  albumFooter: { marginHorizontal: gutter, marginTop: 20, gap: 2 },
  blocked: { marginHorizontal: gutter, marginTop: 16, borderRadius: shape.large },
  blockedBody: { padding: 16, gap: 8 },
  blockedHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  blockedButton: { alignSelf: 'flex-start', marginTop: 4 },
  gridBody: { paddingHorizontal: gutter },
  gridTitle: { justifyContent: 'flex-end', paddingBottom: 16, gap: 2 },
  gridHeading: { paddingHorizontal: 0 },
  gridHeadingAfter: { marginTop: 10 },
  more: { alignItems: 'center', marginVertical: 20 },
  nextPage: { height: 72, alignItems: 'center', justifyContent: 'center' },
  albumTracks: { marginTop: 16 },
  lookingUp: { alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 28, marginHorizontal: gutter },
  placeholderRows: { marginTop: 8 },
});
