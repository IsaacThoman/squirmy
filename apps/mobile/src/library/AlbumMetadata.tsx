import { ActionSheetIOS, PixelRatio, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { displayFontScale, secondaryFontScale } from '../fontScale';
import { useMenuSheet } from '../MenuSheet';
import { createThemedStyles, useColors } from '../theme';
import { Icon } from '../ui';
import { explicitMarkLift } from './explicitMark';
import { InfoMenuButton, type InfoMenu } from './InfoMenuButton';

/**
 * A line under the facts, such as the format or the song count. VoiceOver reads `spoken` in its
 * place. With an `action` the line is a button: the action's name ends it, in the accent colour.
 * `role`: where iOS puts it. A `fact` (the format) joins the line of facts after `info`, so the
 * header keeps one line of details; a `count` ("8 songs · 7 min") goes under the songs, as Apple
 * Music's does, and the header leaves it out. Android shows every line as written.
 */
export type DetailLine = { text: string; spoken?: string; action?: { label: string; onPress: () => void }; role?: 'fact' | 'count' };

/**
 * `artistLinks` makes the artist line open those artists' pages: one directly, several from a choice.
 * `beside`: the block sits beside the cover, aligned to its leading edge, as an album page's
 * does, with `details` (lines such as the format and the song count) under the facts. `under`:
 * the block goes under a cover it would not fit beside (a long title), at the page's full width,
 * still aligned to the leading edge. `wide`: beside a wide window's larger cover, in larger type.
 */
export type AlbumMetadataProps = {
  /** Left out where the page draws the title itself, such as over an artist's banner. */
  title?: string; info: string; infoMenu?: InfoMenu; artist?: string; artistLinks?: readonly { name: string; open: () => void }[];
  beside?: boolean; under?: boolean; wide?: boolean; details?: readonly (DetailLine | false | null | undefined)[];
  /** An "E" after the title, as Apple Music marks a record with an explicit song. */
  explicit?: boolean;
  /** iOS: over the block's own, as where it heads a column with a description under it. */
  style?: StyleProp<ViewStyle>;
  /** iOS: where the block is laid out, for the top bar that takes its title (`DetailPage`). */
  onLayout?: (event: LayoutChangeEvent) => void;
};

const noArtistLinks: NonNullable<AlbumMetadataProps['artistLinks']> = [];

/**
 * The title block of a detail page: the title, the artist as a link, one line of facts (the
 * genre, the year and the format), and any further lines (a note, a download's status). It is
 * React Native text rather than SwiftUI so the page lays out with its real height, even
 * mid-bounce. Its styles resolve here, inside the page's `ArtworkSurface`, so on a cover's
 * backdrop they all take the artwork palette.
 */
export function AlbumMetadata({ title, info, infoMenu, artist, artistLinks = noArtistLinks, beside, under, wide, details, explicit, style, onLayout }: AlbumMetadataProps) {
  const plain = useStyles();
  const besideStyles = useBesideStyles();
  const wideStyles = useWideStyles();
  const styles = beside || under ? { ...plain, ...besideStyles, ...wide ? wideStyles : null } : plain;
  const sizes = wide ? wideSizes : besideSizes;
  const artistScale = Math.min(useWindowDimensions().fontScale, secondaryFontScale);
  const artistHeight = styles.artist.lineHeight * artistScale;
  const artistSlop = Math.max(8, Math.ceil((44 - artistHeight) / 2));
  const chevronSize = Math.round(12 * artistScale);
  // TextKit places the inline chevron on the same low baseline as the title's explicit mark.
  const chevronLift = PixelRatio.roundToNearestPixel(explicitMarkLift(artistHeight, chevronSize));
  const menu = useMenuSheet();
  const openArtist = () => {
    if (artistLinks.length === 1) {
      artistLinks[0].open();
    } else if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({
        options: [...artistLinks.map(link => link.name), 'Cancel'], cancelButtonIndex: artistLinks.length,
      }, index => artistLinks[index]?.open());
    } else {
      // A credit can name more artists than an Android alert has buttons.
      menu.open(artist ?? '', artistLinks.map(link => ({ title: link.name, icon: 'music.mic', onPress: link.open })));
    }
  };
  const colors = useColors();
  const lines = (details ?? []).filter((line): line is DetailLine => Boolean(line) && (line as DetailLine).role !== 'count');
  const facts = [info ? { text: info } : null, ...lines.filter(line => line.role === 'fact')].filter((line): line is DetailLine => Boolean(line));
  const rest = lines.filter(line => line.role !== 'fact');
  return <View style={[styles.metadata, under && styles.under, style]} onLayout={onLayout}>
    {title !== undefined && <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={styles.title} lineBreakStrategyIOS="standard"
      accessibilityLabel={explicit ? `${title}, Explicit` : undefined}>
      {title}{explicit && <>{'\u00a0'}<ExplicitMark size={beside || under ? sizes.title : titleSize}
        lineHeight={beside || under ? sizes.titleLine : titleLine} /></>}
    </Text>}
    {artist && (artistLinks.length
      ? <Pressable accessibilityRole="link" accessibilityHint={artistLinks.length > 1 ? 'Chooses an artist to open' : 'Opens the artist'}
        onPress={openArtist} hitSlop={{ top: artistSlop, bottom: artistSlop, left: 8, right: 8 }} style={({ pressed }) => [styles.artistPress, pressed && styles.pressed]}>
        {/* A chevron after the name says it opens the artist, where over a cover the link is the text's own white or black. */}
        <Text maxFontSizeMultiplier={secondaryFontScale} style={[styles.artist, styles.link]} numberOfLines={2} lineBreakStrategyIOS="standard">
          {artist}{'\u2009'}<Icon name="chevron.right" size={chevronSize} color={colors.muted} style={{ transform: [{ translateY: -chevronLift }] }} />
        </Text>
      </Pressable>
      : <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.artist} numberOfLines={2} lineBreakStrategyIOS="standard">{artist}</Text>)}
    {infoMenu
      ? <InfoMenuButton menu={infoMenu} beside={Boolean(beside || under)} wide={Boolean(wide)} />
      : facts.length > 0 && <Text maxFontSizeMultiplier={secondaryFontScale} style={[styles.line, styles.factsLine]} numberOfLines={2}
        accessibilityLabel={facts.map(line => line.spoken ?? line.text).join(', ')}>
        {facts.map(line => line.role === 'fact' ? line.text.replaceAll(' ', '\u00a0') : line.text).join('\u00a0· ')}
      </Text>}
    {rest.map((line, index) => {
      const { action } = line;
      const text = <Text key={index} maxFontSizeMultiplier={secondaryFontScale} style={styles.line} accessibilityLabel={line.spoken} lineBreakStrategyIOS="standard">
        {line.text}{action && <> ·{'\u00a0'}<Text style={styles.action}>{action.label.replaceAll(' ', '\u00a0')}</Text></>}
      </Text>;
      return action
        ? <Pressable key={index} accessibilityRole="button" accessibilityLabel={line.spoken} onPress={action.onPress} hitSlop={8} style={({ pressed }) => [styles.lineAction, pressed && styles.pressed]}>{text}</Pressable>
        : text;
    })}
    {menu.sheet}
  </View>;
}

/**
 * The explicit mark inside the title's text, so it follows the last word onto its line: a rounded
 * square with an "E", the size of the title's capitals, in the secondary colour, centred on them.
 */
function ExplicitMark({ size, lineHeight }: { size: number; lineHeight: number }) {
  const styles = useMarkStyles();
  const scale = Math.min(useWindowDimensions().fontScale, displayFontScale);
  const side = Math.round(size * 0.68 * scale);
  // Only iOS marks a title (`Pages`); the lift is its text layout's.
  const lift = Platform.OS === 'ios' ? PixelRatio.roundToNearestPixel(explicitMarkLift(lineHeight * scale, side)) : 0;
  return <View style={[styles.mark, { width: side, height: side, borderRadius: Math.round(side / 4.5), transform: [{ translateY: -lift }] }]}>
    <Text allowFontScaling={false} style={[styles.markText, { fontSize: Math.round(side * 0.72), lineHeight: side }]}>E</Text>
  </View>;
}

const useMarkStyles = createThemedStyles(colors => StyleSheet.create({
  mark: { backgroundColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
  markText: { color: colors.background, fontWeight: '700', textAlign: 'center' },
}));

/**
 * Whether a title is too long to sit beside a cover `size` wide on a page `width` wide: its lines
 * there, with the artist's and the facts', would run past the cover's foot. An estimate from the
 * number of characters (a bold title averages a little over half its size per character), so
 * the page lays out once, without measuring first.
 */
export function titleFitsBeside(title: string, artist: string | undefined, { width, size, gap, fontScale, wide = false }: {
  width: number; size: number; gap: number; fontScale: number; wide?: boolean;
}): boolean {
  const column = width - size - gap;
  if (column <= 0) return false;
  const sizes = wide ? wideSizes : besideSizes;
  const scale = Math.min(fontScale, displayFontScale);
  const perLine = (points: number, weight: number) => Math.max(1, Math.floor(column / (points * scale * weight)));
  const titleLines = Math.ceil(title.length / perLine(sizes.title, 0.56));
  // Who is drawn in two lines at most (a long one, a custom mix's sources, is cut short there).
  const artistLines = artist ? Math.min(2, Math.ceil(artist.length / perLine(sizes.artist, 0.52))) : 0;
  const height = titleLines * sizes.titleLine * scale + artistLines * sizes.artistLine * scale + 2 * sizes.line * scale + 8;
  return titleLines <= 4 && height <= size;
}

const titleSize = 28;
const titleLine = 34;
/** Beside a phone's cover: Title 2 bold over the artist in 18 points. */
const besideSizes = { title: 24, titleLine: 29, artist: 18, artistLine: 23, line: 20 };
/** Beside a wide window's larger cover: the large title's 34 points over Title 2. */
const wideSizes = { title: 34, titleLine: 41, artist: 22, artistLine: 28, line: 22 };

// Sizes of the iOS large title and footnote styles. Centered under the cover: any page at
// accessibility text sizes.
const useStyles = createThemedStyles(colors => StyleSheet.create({
  metadata: { alignSelf: 'stretch', alignItems: 'center', gap: 4 },
  title: { color: colors.text, fontSize: titleSize, lineHeight: titleLine, fontWeight: '700', letterSpacing: 0.2, textAlign: 'center' },
  artistPress: { alignSelf: 'center' },
  artist: { color: colors.text, fontSize: 20, lineHeight: 25, fontWeight: '400', textAlign: 'center' },
  // The artist opens their page: a link, in the accent colour (white or black over a cover, as Apple Music's).
  link: { color: colors.accent },
  line: { color: colors.muted, fontSize: 15, lineHeight: 20, textAlign: 'center' },
  // What the page is (its genre and year, "Playlist", "Mix") small and semibold under who, as Apple Music's album header.
  factsLine: { fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: -0.08, marginTop: 2 },
  under: {},
  lineAction: { minHeight: 28, justifyContent: 'center' },
  action: { color: colors.accent, fontWeight: '600' },
  pressed: { opacity: 0.6 },
}));

// Beside the cover: Apple Music's album header, a bold title, the artist as a link under it in
// regular weight, then the facts small and semibold in the page's secondary colour. The block
// sits centred against the cover, so a short one leaves no empty corner under it.
const useBesideStyles = createThemedStyles(colors => StyleSheet.create({
  // Stretched, so a long title wraps within the column instead of running past the screen's edge.
  metadata: { flex: 1, alignSelf: 'center', alignItems: 'stretch', gap: 0 },
  under: { flex: 0, alignSelf: 'stretch', marginTop: 16 },
  title: { color: colors.text, fontSize: besideSizes.title, lineHeight: besideSizes.titleLine, fontWeight: '700', letterSpacing: -0.4, textAlign: 'left' },
  artistPress: { alignSelf: 'flex-start', marginTop: 3 },
  artist: { color: colors.text, fontSize: besideSizes.artist, lineHeight: besideSizes.artistLine, fontWeight: '400', textAlign: 'left' },
  line: { color: colors.muted, fontSize: 15, lineHeight: besideSizes.line, textAlign: 'left' },
  factsLine: { fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: -0.08, marginTop: 8 },
}));

// Beside a wide window's cover, read from further away: the same block a size or two up.
// (Whole styles: they replace the beside ones key by key.)
const useWideStyles = createThemedStyles(colors => StyleSheet.create({
  title: { color: colors.text, fontSize: wideSizes.title, lineHeight: wideSizes.titleLine, fontWeight: '700', letterSpacing: -0.6, textAlign: 'left' },
  artistPress: { alignSelf: 'flex-start', marginTop: 4 },
  artist: { color: colors.text, fontSize: wideSizes.artist, lineHeight: wideSizes.artistLine, fontWeight: '400', textAlign: 'left' },
  line: { color: colors.muted, fontSize: 17, lineHeight: wideSizes.line, textAlign: 'left' },
  factsLine: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, marginTop: 10 },
}));
