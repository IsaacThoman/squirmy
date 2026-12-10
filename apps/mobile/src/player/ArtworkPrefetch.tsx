import { Image } from 'expo-image';
import { Platform, StyleSheet, View } from 'react-native';
import type { QueueEntry } from '@squirmy/contracts';
import { useArtworkImage } from '../data/artwork';
import { useTrack } from '../data/library';
import { useSessionSelection } from '../playback';
import { upcomingArtworkEntries } from './artwork';
import { tabletArtworkLimit } from './layout';

/**
 * Loads the artwork of the songs either side of this one into the image cache's memory, decoded,
 * so a skip shows it sharp at once. The images are laid out as large as Now Playing's but never
 * drawn.
 */
export function ArtworkPrefetch({ size }: { size: number }) {
  // Redrawn only when the songs either side change, not on every edit further down the queue.
  const entries = useSessionSelection(({ queue }) => upcomingArtworkEntries(queue), sameEntries);
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.hidden}>
    {entries.map(entry => <Upcoming key={entry.id} entry={entry} size={size} />)}
  </View>;
}

const sameEntries = (a: readonly QueueEntry[], b: readonly QueueEntry[]) =>
  a.length === b.length && a.every((entry, index) => entry === b[index]);

function Upcoming({ entry, size }: { entry: QueueEntry; size: number }) {
  const track = useTrack(entry.trackId, entry.albumId);
  const image = useArtworkImage(track?.album?.artwork, Platform.OS === 'ios' && Platform.isPad ? tabletArtworkLimit : 440);
  return image ? <Image source={image.source} cachePolicy="memory-disk" allowDownscaling={false}
    style={[styles.image, { width: size, height: size }]} /> : null;
}

const styles = StyleSheet.create({
  hidden: { position: 'absolute', top: 0, left: 0, opacity: 0 },
  image: { position: 'absolute', top: 0, left: 0 },
});
