import type { TrackSummary } from '@squirmy/contracts';
import { memo } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { artworkText } from '../../artworkText';
import { useIsPlaying, useLoading } from '../../playback';
import { PlayingBars } from '../PlayingBars';
import { explicitBadge, type } from '../theme';

/** Type over the cover's backdrop: white at Apple's opacities, as on the phone's Now Playing. */
export const ink = artworkText.dark;

/**
 * A song's title and artist under its cover in Now Playing, centred. The song playing has the
 * playing bars before its title, as the system's music app has: moving while it plays, still
 * while it is paused or waiting for its audio.
 */
export const SongWords = memo(function SongWords({ track, current, style }: {
  track: TrackSummary | undefined;
  current: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[styles.words, style]}>
    <View style={styles.titleLine}>
      {current && <NowIndicator />}
      <Text numberOfLines={1} style={styles.title}>{track?.title ?? ''}</Text>
      {track?.explicit && <Text accessibilityLabel="Explicit" style={styles.explicit}>E</Text>}
    </View>
    <Text numberOfLines={1} style={styles.artist}>{track?.artistCredit ?? ''}</Text>
  </View>;
});

/** Reads the clock-free playing and loading state itself, so only the bars redraw when it changes. */
function NowIndicator() {
  const playing = useIsPlaying();
  const loading = useLoading();
  return <PlayingBars playing={playing && loading === 'none'} color={ink.text} />;
}

const styles = StyleSheet.create({
  words: { alignItems: 'center', gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, maxWidth: '100%' },
  title: { ...type.body, fontSize: 29, fontWeight: '500', color: ink.text, flexShrink: 1, textAlign: 'center' },
  artist: { ...type.body, fontSize: 29, color: ink.muted, textAlign: 'center' },
  explicit: { ...explicitBadge, backgroundColor: ink.muted, color: ink.onAccent },
});
