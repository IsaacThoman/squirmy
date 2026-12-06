import { ActionSheetIOS, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { displayFontScale, secondaryFontScale } from '../fontScale';
import { useMenuSheet } from '../MenuSheet';
import { createThemedStyles } from '../theme';

/**
 * A line under the facts, such as the format or the song count. VoiceOver reads `spoken` in its
 * place. With an `action` the line is a button: the action's name ends it, in the accent colour.
 */
export type DetailLine = { text: string; spoken?: string; action?: { label: string; onPress: () => void } };

/**
 * `artistLinks` makes the artist line open those artists' pages: one directly, several from a choice.
 * `beside`: the block sits beside the cover, aligned to its leading edge, as an album page's
 * does, with `details` (lines such as the format and the song count) under the facts.
 */
export type AlbumMetadataProps = {
  /** Left out where the page draws the title itself, such as over an artist's banner. */
  title?: string; info: string; artist?: string; artistLinks?: readonly { name: string; open: () => void }[];
  beside?: boolean; details?: readonly (DetailLine | false | null | undefined)[];
};

const noArtistLinks: NonNullable<AlbumMetadataProps['artistLinks']> = [];

/**
 * The title block of a detail page: title, artist, a line of facts, and any further lines. It
 * is React Native text rather than SwiftUI so the page lays out with its real height, even
 * mid-bounce. Every line under the title looks the same, the artist's link included: one font,
 * size and colour, as written. Its styles resolve here, inside the page's `ArtworkSurface`, so
 * on a cover's backdrop they all take the artwork palette.
 */
export function AlbumMetadata({ title, info, artist, artistLinks = noArtistLinks, beside, details }: AlbumMetadataProps) {
  const plain = useStyles();
  const besideStyles = useBesideStyles();
  const styles = beside ? { ...plain, ...besideStyles } : plain;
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
  return <View style={styles.metadata}>
    {title !== undefined && <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={styles.title}>{title}</Text>}
    {artist && (artistLinks.length
      ? <Pressable accessibilityRole="link" onPress={openArtist} hitSlop={8} style={({ pressed }) => pressed && styles.pressed}>
        <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.line}>{artist}</Text>
      </Pressable>
      : <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.line}>{artist}</Text>)}
    {info ? <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.line}>{info}</Text> : null}
    {details?.map((line, index) => {
      if (!line) return null;
      const { action } = line;
      const text = <Text key={index} maxFontSizeMultiplier={secondaryFontScale} style={styles.line} accessibilityLabel={line.spoken}>
        {line.text}{action && <> · <Text style={styles.action}>{action.label}</Text></>}
      </Text>;
      return action
        ? <Pressable key={index} accessibilityRole="button" onPress={action.onPress} hitSlop={8} style={({ pressed }) => pressed && styles.pressed}>{text}</Pressable>
        : text;
    })}
    {menu.sheet}
  </View>;
}

// Sizes of the iOS large title and footnote styles. Centered under the cover: any page at
// accessibility text sizes.
const useStyles = createThemedStyles(colors => StyleSheet.create({
  metadata: { alignSelf: 'stretch', alignItems: 'center', gap: 4 },
  title: { color: colors.text, fontSize: 34, lineHeight: 41, fontWeight: '700', letterSpacing: 0.4, textAlign: 'center' },
  line: { color: colors.muted, fontSize: 13, lineHeight: 18, textAlign: 'center' },
  action: { color: colors.accent, fontWeight: '600' },
  pressed: { opacity: 0.6 },
}));

// Beside the cover: Apple Music's album header, a title 3 over subheadline-sized lines in the
// page's secondary colour. The artist is a link without the accent: the lines read as one block.
const useBesideStyles = createThemedStyles(colors => StyleSheet.create({
  // Stretched, so a long title wraps within the column instead of running past the screen's edge.
  metadata: { flex: 1, alignSelf: 'auto', alignItems: 'stretch', gap: 2 },
  title: { color: colors.text, fontSize: 20, lineHeight: 25, fontWeight: '600', textAlign: 'left' },
  line: { color: colors.muted, fontSize: 15, lineHeight: 20, textAlign: 'left' },
}));
