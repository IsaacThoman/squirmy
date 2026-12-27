import { albumPresentation, isArtistBlocked, type Viewer } from '@squirmy/client-core';
import type { AlbumSummary, Artwork } from '@squirmy/contracts';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  FlatList, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle, type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { gradientThumbhash } from '../backdrop';
import { showAlert } from '../dialog';
import { useRealtime } from '../data/realtime';
import { useKeptCollections, useViewer } from '../downloads/DownloadsProvider';
import { specialCovers as gradients, type Collection } from './collections';
import { SpecialCover } from './SpecialCover';
import { Cover, Icon } from '../ui';
import { BrowseButton, CollectionTile } from './BrowseControls';
import { useCollectionActions } from './collectionActions';
import { mosaicCovers } from './mosaic';
import { MadeCover } from './MadeCover';
import { madeCover } from './madeArt';
import { gutter, largeTextScale } from './gridLayout';
import { wideRailSize, wideRailTile } from './regularLayout';
import { useContentWidth } from './contentWidth';
import { nearListEnd } from './rows';
import { displayFontScale, secondaryFontScale } from '../fontScale';
import { createThemedStyles, radii, useColors } from '../theme';

export { gutter, largeTextScale };

/** iOS browse pages share a title row and the gap down to the first tiles (Home's 19 plus Jump Back In's 4). */
export const titleRowHeight = 48;
export const contentUnderTitle = 19 + 4;
/** Under the safe area when a pushed page's buttons are outside the iPad tab bar. */
export const pushedNavGap = 8;

/**
 * How far a list of songs sits from the screen's edges. Less than the page's gutter, as in
 * Apple Music: a row pads its own number or cover in (`numberedRowLead`, `songRowLead`), so they line up
 * with the page, and the menu and the separators reach nearer the edge.
 */
export const songListInset = 8;
/** How far a song row pads its cover in, from `songListInset` to the page's gutter. */
export const songRowLead = gutter - songListInset;
/**
 * How far a numbered row pads its number column in. The number is centred in a column wider
 * than it, which starts a little before the gutter so that the digits sit on it.
 */
export const numberedRowLead = songRowLead - 4;

/** What an album's type is called in a subtitle ("Single · Tate McRae"). */
export const albumTypeLabels: Record<AlbumSummary['type'], string> = {
  album: 'Album', ep: 'EP', single: 'Single', compilation: 'Compilation', live: 'Live', soundtrack: 'Soundtrack', other: 'Release',
};
/**
 * How wide a rail's tiles are: `size`, or at accessibility text sizes most of the screen's
 * width, so a title wraps into words rather than letters and the next tile still peeks in. Given
 * a `wideTile`, an iPad's wide window fills the rail with whole tiles about that wide instead
 * (`wideRailSize`), as Apple Music's shelves do there.
 */
export function railTileSize(size: number, width: number, fontScale: number, wideTile?: number): number {
  if (fontScale >= largeTextScale) return Math.max(size, Math.floor((width - gutter * 2) * 0.72));
  const wide = wideTile && Platform.OS === 'ios' && !Platform.isTV ? wideRailSize(width, wideTile) : null;
  return wide ?? size;
}

export function tapFeedback() {
  if (!Platform.isTV) void Promise.resolve(Haptics.selectionAsync()).catch(() => undefined);
}

export {
  albumCollection, artistCollection, homeItemCollection, likedCollection, likedId, mixCollection, playlistCollection,
  recentCollection, recentId, type Collection,
} from './collections';


const specialBackdrops = new Map<keyof typeof gradients, Artwork>();

/**
 * The artwork whose colours fill a collection's page behind it (`ArtworkBackdrop`): its cover,
 * the first cover of its mosaic, or, for a built-in list with no cover (Liked Songs, Recently
 * Played, an empty playlist or mix), its tile's gradient, so every page follows Background Blur
 * and Vibrant alike.
 */
export function collectionBackdrop(item: Pick<Collection, 'artwork' | 'artworks' | 'special'>): Artwork | null {
  const cover = item.artwork ?? mosaicCovers(item.artworks ?? [])[0];
  if (cover) return cover;
  if (!item.special) return null;
  let made = specialBackdrops.get(item.special);
  if (!made) {
    const { colors } = gradients[item.special];
    made = { id: `special-${item.special}`, color: colors[1], thumbhash: gradientThumbhash(colors) };
    specialBackdrops.set(item.special, made);
  }
  return made;
}

export function CollectionCover({ item, size, radius = radii.tile, background, name }: {
  item: Pick<Collection, 'artwork' | 'artworks' | 'special' | 'round' | 'dim'> & Partial<Pick<Collection, 'kind' | 'title' | 'made' | 'custom'>>; size: number; radius?: number;
  /** Android: what shows until a cover decodes, when the cover has no colour of its own (its own colour otherwise). */
  background?: string;
  /** The name a made cover shows, where it differs from the item's title (a page's shown title). */
  name?: string;
}) {
  const styles = useStyles();
  // A mix, Top Songs or a list with no covers wears its name on its art's colour.
  const made = madeCover({ ...item, kind: item.kind ?? 'playlist', title: item.title ?? '' }, name);
  if (made) return <MadeCover made={made} size={size} radius={radius} />;
  const covers = mosaicCovers(item.artworks ?? []);
  const tint = (artwork: Artwork | null | undefined) => background ? { backgroundColor: artwork?.color ?? background } : undefined;
  let cover;
  if (covers.length >= 4) {
    const half = size / 2;
    cover = <View style={[styles.mosaic, { width: size, height: size, borderRadius: radius }]}>
      {covers.slice(0, 4).map(artwork => <Cover key={artwork.id} artwork={artwork} size={half} radius={0} style={tint(artwork)} />)}
    </View>;
  } else if (covers[0]) {
    cover = <Cover artwork={covers[0]} size={size} radius={radius} style={tint(covers[0])} />;
  } else if (item.special) {
    cover = <SpecialCover special={item.special} size={size} radius={radius} />;
  } else {
    cover = <Cover artwork={item.artwork} size={size} radius={item.round ? size / 2 : radius} icon={item.round ? 'music.mic' : 'music.note'}
      style={tint(item.artwork)} />;
  }
  return cover;
}

/**
 * Offline, dim albums, artists, playlists and mixes without music that plays on this
 * device. Liked Songs and history stay lit because their pages show what was saved.
 */
export function collectionDim(item: Collection, { viewer, offline, kept }: {
  viewer: Viewer | null | undefined; offline: boolean; kept: ReturnType<typeof useKeptCollections>;
}): boolean {
  if (item.dim) return true;
  if (item.kind === 'artist' && isArtistBlocked(item.key, viewer)) return true;
  if (item.kind === 'album' && albumPresentation({ availability: item.availability ?? 'full', artists: item.artists }, viewer) === 'dimmed') return true;
  if (!offline) return false;
  switch (item.kind) {
    case 'album': return !kept.albums.has(item.key);
    case 'artist': return !kept.artists.has(item.key);
    case 'playlist': return !kept.playlists.has(item.key);
    case 'mix': return !kept.mixes.has(item.key);
    default: return false;
  }
}

/**
 * `collectionDim` for the signed-in viewer, as a function that returns the tile with `dim` set.
 * In Library, Search and throughout iOS, one dimmed only because it is not on the device
 * says so in place of its subtitle (`offlineStatus`). Mixed search results keep the
 * playlist type and distinguish a readable list from the songs that won't play.
 */
export function useCollectionDim({ labelOffline = iosStatus }: { labelOffline?: boolean | 'search' } = {}) {
  const { offline } = useRealtime();
  const kept = useKeptCollections();
  const viewer = useViewer();
  return useCallback((item: Collection): Collection => {
    const dim = collectionDim(item, { viewer, offline, kept });
    if (!dim && offline && labelOffline === 'search' && item.kind === 'playlist' && item.preview?.kind === 'playlist') {
      const total = item.preview.summary.trackCount;
      const count = kept.playlistPlayableCount?.(item.key, total);
      const status = count === undefined ? 'Songs on device' : count === total ? 'All playable'
        : `${count.toLocaleString()} of ${total.toLocaleString()} playable`;
      return { ...item, subtitle: `Playlist · ${status}` };
    }
    if (dim && offline && labelOffline && !item.dim && !collectionDim(item, { viewer, offline: false, kept })) {
      const subtitle = labelOffline === 'search' && item.kind === 'playlist' ? 'Playlist · Can’t play offline' : offlineStatus;
      return { ...item, dim, subtitle };
    }
    return dim === Boolean(item.dim) ? item : { ...item, dim };
  }, [kept, labelOffline, offline, viewer]);
}
const iosStatus = Platform.OS === 'ios' && !Platform.isTV;
/** Short enough for a grid's tiles. The offline mark says why. */
export const offlineStatus = 'Unavailable';

/**
 * Says the server cannot be reached, beside a page's title or back button. `iconOnly` leaves the
 * word to VoiceOver, where a large title and its buttons need the room. On the iPhone and iPad a
 * tap says what that means and leads to the downloads, which still play.
 */
export function OfflineBadge({ iconOnly, style }: { iconOnly?: boolean; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  const styles = useStyles();
  const { offline } = useRealtime();
  const router = useRouter();
  if (!offline) return null;
  const content = <>
    <Icon name="wifi.slash" size={iconOnly ? 16 : 13} color={colors.muted} />
    {!iconOnly && <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.offlineText}>Offline</Text>}
  </>;
  if (Platform.OS !== 'ios' || Platform.isTV) {
    return <View style={[styles.offline, iconOnly && styles.offlineIconOnly, style]} accessible accessibilityRole="text"
      accessibilityLabel="Offline. Only downloaded and cached music plays.">{content}</View>;
  }
  return <Pressable style={({ pressed }) => [styles.offline, iconOnly && styles.offlineIconOnly, style, pressed && { opacity: 0.55 }]}
    hitSlop={10} accessibilityRole="button" accessibilityLabel="Offline" accessibilityHint="Says what plays while offline"
    onPress={() => showAlert('You’re Offline', offlineMessage, [
      { text: 'Downloads', onPress: () => router.push('/downloads') },
      { text: 'OK', style: 'cancel' },
    ])}>{content}</Pressable>;
}

/** What the offline mark explains when tapped. */
export const offlineMessage = 'Downloads are saved for offline listening. Cached songs play now, but your device may clear them to make space. Squirmy reconnects automatically.';

const railKey = (item: Collection) => item.key;
function RailGap() {
  return <View style={{ width: 12 }} />;
}

/**
 * A horizontal rail of tiles. Each tile is a native view of its own, so the rail draws only
 * those near the screen: an artist with thousands of releases mounted them all and froze.
 * A long press on a tile shows its menu.
 */
export function CollectionRail({ items, size: baseSize = 131, wideSize = wideRailTile, onVisible }: {
  items: readonly Collection[]; size?: number;
  /** About how wide the tiles are in an iPad's wide window, which they fill (`railTileSize`). */
  wideSize?: number;
  /** Told which tiles are on screen whenever that changes, as the rail is drawn and scrolled. */
  onVisible?: (items: readonly Collection[]) => void;
}) {
  const styles = useStyles();
  // A list takes one viewability handler for its life: it reaches the latest `onVisible` through a ref.
  const visible = useRef(onVisible);
  visible.current = onVisible;
  const [viewability] = useState(() => onVisible ? {
    viewabilityConfig: { itemVisiblePercentThreshold: 50 },
    onViewableItemsChanged: ({ viewableItems }: { viewableItems: { item: Collection | null }[] }) =>
      visible.current?.(viewableItems.flatMap(token => token.item ? [token.item] : [])),
  } : undefined);
  const { fontScale } = useWindowDimensions();
  const width = useContentWidth();
  const size = railTileSize(baseSize, width, fontScale, wideSize);
  const collectionDim = useCollectionDim();
  const actionsFor = useCollectionActions();
  const data = useMemo(() => items.map(collectionDim), [items, collectionDim]);
  const renderItem = useCallback(({ item }: { item: Collection }) => (
    <CollectionTile title={item.title} subtitle={item.subtitle} size={size}
      dim={item.dim} cover={<CollectionCover item={item} size={size} />} href={item.href} preview={item.preview} actions={actionsFor(item)} />
  ), [actionsFor, size]);
  return <FlatList horizontal data={data} renderItem={renderItem} keyExtractor={railKey} ItemSeparatorComponent={RailGap}
    initialNumToRender={4} maxToRenderPerBatch={4} windowSize={3} showsHorizontalScrollIndicator={false}
    contentContainerStyle={styles.railContent} {...viewability} />;
}

/**
 * The heading of a section of a page: a rail, a song list, About. `detail` follows the title
 * ("10 songs · 49 min"); `onPress` adds "See all". At large text sizes they wrap under it.
 */
const iosPhoneOrPad = Platform.OS === 'ios' && !Platform.isTV;

export function SectionTitle({ title, control, detail, onPress, style }: { title: string; control?: ReactNode; detail?: string; onPress?: () => void; style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  // A native button has no text baseline to line up with, so a row with one is centred instead.
  return <View style={[styles.sectionTitle, !onPress && !control && styles.sectionTitleText, style]}>
    {control ?? <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={styles.sectionText}>{title}</Text>}
    {detail && <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.sectionDetail}>{detail}</Text>}
    {/* iOS: muted, as the native lists' section titles have it (`BrowseCells.swift`). */}
    {onPress && <BrowseButton label={`See all ${title.toLowerCase()}`} title={iosPhoneOrPad ? 'See All' : 'See all'} muted={iosPhoneOrPad} icon="chevron.right" onPress={onPress} />}
  </View>;
}

export { BusyIndicator, EmptyState, QueryState } from './States';

/**
 * A refused change, told under the control or header where it was made (the app has no
 * toasts), as the download's status line is. Its caller announces it to VoiceOver.
 */
export function FailureLine({ message }: { message: string }) {
  const colors = useColors();
  const styles = useStyles();
  return <View style={styles.failure} accessibilityRole="text" accessibilityLabel={message}>
    <Icon name="exclamationmark.circle" size={13} color={colors.danger} />
    <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.failureText}>{message}</Text>
  </View>;
}

/** An `onScroll` that calls `onEnd` as the end of a list comes near, for loading its next page. */
export function onScrollNearEnd(onEnd: () => void) {
  return ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (nearListEnd(nativeEvent.contentOffset.y, nativeEvent.layoutMeasurement.height, nativeEvent.contentSize.height)) onEnd();
  };
}

/** For worklet scroll handlers: the same test as `onScrollNearEnd`. */
export function nearEnd(event: NativeScrollEvent) {
  'worklet';
  return nearListEnd(event.contentOffset.y, event.layoutMeasurement.height, event.contentSize.height);
}

function normalizeSearchText(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) > 127) {
      return trimmed.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }
  }
  return trimmed.toLowerCase();
}

let cachedQuery = '';
let cachedTokens: readonly string[] = [];

function tokenizeQuery(query: string): readonly string[] {
  if (query === cachedQuery) return cachedTokens;
  const cleaned = normalizeSearchText(query);
  cachedQuery = query;
  cachedTokens = cleaned ? cleaned.split(/\s+/) : [];
  return cachedTokens;
}

type CachedHaystack = {
  v0: string | null | undefined;
  v1: string | null | undefined;
  v2: string | null | undefined;
  extra: readonly (string | null | undefined)[] | undefined;
  normalized: string;
};

const haystackCache = new WeakMap<object, CachedHaystack>();

function sameExtra(a: readonly (string | null | undefined)[] | undefined, b: readonly (string | null | undefined)[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function cachedHaystack(target: object, values: readonly (string | null | undefined)[]): string {
  const v0 = values[0];
  const v1 = values[1];
  const v2 = values[2];
  const extra = values.length > 3 ? values.slice(3) : undefined;
  const known = haystackCache.get(target);
  if (known && known.v0 === v0 && known.v1 === v1 && known.v2 === v2 && sameExtra(known.extra, extra)) {
    return known.normalized;
  }
  let combined = '';
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!v) continue;
    combined = combined ? `${combined} ${v}` : v;
  }
  const normalized = normalizeSearchText(combined);
  haystackCache.set(target, { v0, v1, v2, extra, normalized });
  return normalized;
}

function matchTokensInValues(tokens: readonly string[], values: readonly (string | null | undefined)[]): boolean {
  const tokenCount = tokens.length;
  if (tokenCount === 0) return true;
  const valueCount = values.length;
  if (valueCount === 0) return false;
  if (tokenCount === 1) {
    const token = tokens[0]!;
    for (let i = 0; i < valueCount; i++) {
      const v = values[i];
      if (v && normalizeSearchText(v).includes(token)) return true;
    }
    return false;
  }
  // Zero-allocation fast path for the common 1–3 field case (`title`, `artist`, `album`).
  if (valueCount <= 3) {
    let n0: string | undefined;
    let n1: string | undefined;
    let n2: string | undefined;
    for (let t = 0; t < tokenCount; t++) {
      const token = tokens[t]!;
      let hit = false;
      if (n0 === undefined) n0 = values[0] ? normalizeSearchText(values[0]) : '';
      if (n0 && n0.includes(token)) {
        hit = true;
      } else if (valueCount > 1) {
        if (n1 === undefined) n1 = values[1] ? normalizeSearchText(values[1]) : '';
        if (n1 && n1.includes(token)) {
          hit = true;
        } else if (valueCount > 2) {
          if (n2 === undefined) n2 = values[2] ? normalizeSearchText(values[2]) : '';
          if (n2 && n2.includes(token)) hit = true;
        }
      }
      if (!hit) return false;
    }
    return true;
  }
  // General case: lazily normalize values at most once without joining strings.
  const norm = new Array<string | undefined>(valueCount);
  for (let t = 0; t < tokenCount; t++) {
    const token = tokens[t]!;
    let hit = false;
    for (let i = 0; i < valueCount; i++) {
      let text = norm[i];
      if (text === undefined) {
        const raw = values[i];
        text = raw ? normalizeSearchText(raw) : '';
        norm[i] = text;
      }
      if (text && text.includes(token)) { hit = true; break; }
    }
    if (!hit) return false;
  }
  return true;
}

export type CompiledMatcher = {
  readonly tokens: readonly string[];
  (...values: (string | null | undefined)[]): boolean;
  /** Matches `target` using a `WeakMap`-cached normalized haystack keyed by `target` and field strings. */
  item: <T extends object>(target: T, ...values: (string | null | undefined)[]) => boolean;
};

/**
 * Compiles `query` once into normalized tokens for fast repeated matching across large lists,
 * with an ASCII fast path (skipping `.normalize('NFD')`) and `WeakMap`-cached item haystacks.
 */
export function compileMatcher(query: string): CompiledMatcher {
  const tokens = tokenizeQuery(query);
  const matcher = ((...values: (string | null | undefined)[]) => matchTokensInValues(tokens, values)) as CompiledMatcher;
  Object.defineProperty(matcher, 'tokens', { value: tokens, enumerable: true });
  matcher.item = <T extends object>(target: T, ...values: (string | null | undefined)[]): boolean => {
    if (tokens.length === 0) return true;
    const haystack = cachedHaystack(target, values);
    for (let i = 0; i < tokens.length; i++) if (!haystack.includes(tokens[i]!)) return false;
    return true;
  };
  return matcher;
}

/** Case- and accent-insensitive match of every word of `query` against `values`. */
export function matches(query: string, ...values: string[]) {
  return matchTokensInValues(tokenizeQuery(query), values);
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  sectionTitle: {
    marginHorizontal: gutter, marginBottom: 13, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center',
    columnGap: 10, rowGap: 2,
  },
  sectionTitleText: { alignItems: 'baseline' },
  // iOS: the system font's own tracking, as the native lists' section titles (`BrowseMetrics.sectionFont`) beside them have.
  sectionText: { color: colors.text, fontSize: 22, fontWeight: '700', letterSpacing: iosPhoneOrPad ? 0 : -0.65 },
  sectionDetail: { color: colors.quiet, fontSize: 12, fontWeight: '600' },
  railContent: { paddingHorizontal: gutter },
  mosaic: { flexDirection: 'row', flexWrap: 'wrap', overflow: 'hidden', backgroundColor: colors.surface },
  // At least 28 tall, taller when the text is large, so the word is never cut.
  // The toolbar can scroll over raw cover art, where the translucent artwork surface loses contrast.
  offline: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 4, minHeight: 28, borderRadius: 14, backgroundColor: iosStatus ? colors.sheet : colors.surface },
  offlineIconOnly: { width: 32, height: 32, borderRadius: 16, justifyContent: 'center', paddingHorizontal: 0, paddingVertical: 0 },
  offlineText: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  // Stretched and wrapping, as the download's status line is, so a long line stays on the page at large sizes.
  failure: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, marginTop: 14, alignSelf: 'stretch', marginHorizontal: gutter },
  failureText: { color: colors.danger, fontSize: 13, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
}));
