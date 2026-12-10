import { StyleSheet, View } from 'react-native';
import { Cover, Icon } from '../ui';
import { likedCoverTone, specialCovers, type Collection } from './collections';

/**
 * A built-in list's cover on iOS when it has no covers of its own: Liked Songs' heart in white on
 * one flat tone, as Apple's Favorite Songs is; any other (history, an empty playlist or mix) the
 * system's placeholder, its symbol on gray, as a cover that hasn't loaded. No gradients or
 * rings: a cover is a picture or plainly none.
 */
export function SpecialCover({ special, size, radius }: { special: NonNullable<Collection['special']>; size: number; radius: number }) {
  if (special !== 'liked') return <Cover artwork={null} size={size} radius={radius} icon={specialCovers[special].icon} />;
  return <View style={[styles.cover, { width: size, height: size, borderRadius: radius }]}>
    <Icon name={specialCovers.liked.icon} size={Math.max(18, size * 0.28)} color="#FFFFFF" />
  </View>;
}

const styles = StyleSheet.create({
  cover: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: likedCoverTone },
});
