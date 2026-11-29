import type { ReactNode } from 'react';
import { ActionSheetIOS, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { displayFontScale, secondaryFontScale } from '../fontScale';
import { useMenuSheet } from '../MenuSheet';
import { createThemedStyles } from '../theme';

/**
 * `artistLinks` makes the artist line open those artists' pages: one directly, several from a choice.
 * `beside`: the block sits beside the cover, aligned to its leading edge, as an album page's
 * does, with `details` (lines such as the quality and the song count) under the facts.
 */
export type AlbumMetadataProps = {
  title: string; info: string; artist?: string; artistLinks?: readonly { name: string; open: () => void }[];
  beside?: boolean; details?: ReactNode;
};

const noArtistLinks: NonNullable<AlbumMetadataProps['artistLinks']> = [];

/**
 * The title block of a detail page: title, artist, and a line of facts. It is React Native
 * text rather than SwiftUI so the page lays out with its real height, even mid-bounce.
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
    <Text accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={styles.title}>{title}</Text>
    {artist && (artistLinks.length
      ? <Pressable accessibilityRole="link" onPress={openArtist} hitSlop={8} style={({ pressed }) => pressed && styles.pressed}>
        <Text maxFontSizeMultiplier={secondaryFontScale} style={[styles.artist, styles.artistLink]}>{artist}</Text>
      </Pressable>
      : <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.artist}>{artist}</Text>)}
    {info ? <Text maxFontSizeMultiplier={secondaryFontScale} style={styles.info}>{info}</Text> : null}
    {details}
    {menu.sheet}
  </View>;
}

// Sizes of the iOS large title, title 3 and footnote styles.
const useStyles = createThemedStyles(colors => StyleSheet.create({
  metadata: { alignSelf: 'stretch', alignItems: 'center', gap: 4 },
  title: { color: colors.text, fontSize: 34, lineHeight: 41, fontWeight: '700', letterSpacing: 0.4, textAlign: 'center' },
  artist: { color: colors.text, fontSize: 20, lineHeight: 25, fontWeight: '500', textAlign: 'center' },
  artistLink: { color: colors.accent, fontWeight: '600' },
  info: { color: colors.muted, fontSize: 13, lineHeight: 18, textAlign: 'center' },
  pressed: { opacity: 0.6 },
}));

// Beside the cover: Apple Music's album header, a title 3 over body-sized lines in the page's
// secondary colour. The artist is a link without the accent: the line reads as one block.
const useBesideStyles = createThemedStyles(colors => StyleSheet.create({
  // Stretched, so a long title wraps within the column instead of running past the screen's edge.
  metadata: { flex: 1, alignSelf: 'auto', alignItems: 'stretch', gap: 2 },
  title: { color: colors.text, fontSize: 20, lineHeight: 25, fontWeight: '600', textAlign: 'left' },
  artist: { color: colors.muted, fontSize: 17, lineHeight: 22, fontWeight: '400', textAlign: 'left' },
  artistLink: { color: colors.muted, fontWeight: '400' },
  info: { color: colors.muted, fontSize: 15, lineHeight: 20, textAlign: 'left' },
}));
