import type { Artwork as ArtworkInfo } from '@squirmy/contracts';
import { StyleSheet, View } from 'react-native';
import { MadeCover } from '../../library/MadeCover';
import { madeCover } from '../../library/madeArt';
import { mosaicCovers } from '../../library/mosaic';
import { SpecialCover } from '../../library/SpecialCover';
import { Artwork } from '../Artwork';

export type ArtKind = 'liked' | 'recent' | 'playlist';

/**
 * A collection's large cover on its page, the same picture as the phone's: a playlist's first
 * four covers as a mosaic, or its one cover; Liked Songs' heart on its flat tone; and a mix's,
 * Top Songs', a Home section's or a list's with no covers, its made cover (`madeCover`): its
 * name on its art's colour over a row of its covers.
 */
export function CollectionArt({ artworks, name, special = 'playlist', made, size, radius = 20 }: {
  artworks: readonly (ArtworkInfo | null | undefined)[];
  /** What a made cover says: the page's title (a mix's by `mixCoverName`). */
  name: string;
  special?: ArtKind;
  /** A mix, or a list made from songs (Top Songs, a Home section): its made cover even with covers. */
  made?: boolean;
  size: number;
  radius?: number;
}) {
  const covers = mosaicCovers(artworks.filter((artwork): artwork is ArtworkInfo => Boolean(artwork)));
  const frame = { width: size, height: size, borderRadius: radius };
  const drawn = madeCover({ kind: 'playlist', title: name, artworks: covers, special, made });
  if (drawn) return <View style={[styles.shadow, frame]}><MadeCover made={drawn} size={size} radius={radius} /></View>;
  if (special === 'liked' && !covers[0]) return <View style={[styles.shadow, frame]}><SpecialCover special="liked" size={size} radius={radius} /></View>;
  if (covers.length >= 4) {
    const half = size / 2;
    return <View style={[styles.mosaic, styles.shadow, frame]}>
      {covers.slice(0, 4).map(artwork => <Artwork key={artwork.id} artwork={artwork} size={half} radius={0} focusEffect={false} />)}
    </View>;
  }
  return <Artwork artwork={covers[0]} size={size} radius={radius} focusEffect={false} style={styles.shadow} />;
}

const styles = StyleSheet.create({
  mosaic: { flexDirection: 'row', flexWrap: 'wrap', overflow: 'hidden' },
  shadow: { shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 30, shadowOffset: { width: 0, height: 20 } },
});
