import { likedCoverTone, likedHeartMin, likedHeartScale } from '@squirmy/client-core';
import { StyleSheet, View } from 'react-native';
import { Cover, Icon } from '../ui';
import { specialCovers, type Collection } from './collections';

/**
 * A built-in list's cover when it has no covers of its own, the same on every platform: Liked
 * Songs' heart in white on one flat tone (`likedCoverTone`), as Apple's Favorite Songs is; any
 * other the placeholder, its symbol on gray, as a cover that hasn't loaded (history and an
 * empty playlist or mix normally wear a made cover instead, `madeCover`). No gradients, shapes
 * or theme colours: a cover is a picture or plainly none.
 */
export function SpecialCover({ special, size, radius }: { special: NonNullable<Collection['special']>; size: number; radius: number }) {
  if (special !== 'liked') return <Cover artwork={null} size={size} radius={radius} icon={specialCovers[special].icon} />;
  return <View style={[styles.cover, { width: size, height: size, borderRadius: radius }]}>
    <Icon name={specialCovers.liked.icon} size={Math.max(likedHeartMin, size * likedHeartScale)} color="#FFFFFF" filled />
  </View>;
}

const styles = StyleSheet.create({
  cover: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: likedCoverTone },
});
