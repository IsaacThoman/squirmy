import type { TrackSummary } from '@squirmy/contracts';
import { StyleSheet, View } from 'react-native';
import type { useLyrics } from '../data/queries';
import { Button, LoadingIndicator, Text, useM3Colors } from '../material';
import { Icon } from '../ui';
import { lyricsEmptyState } from './lyricsEmptyState';

/**
 * The page with no lines to show (`lyricsEmptyState`), in Material (Android; iOS has its own):
 * the expressive loading indicator while they load, and otherwise the state's icon in a tonal
 * circle over a title and a supporting line, with Try again as a tonal button when a retry may
 * help. Centred in the room the page gives it (between the song's row and the transport).
 */
export default function LyricsEmpty({ lyrics, track }: { lyrics: ReturnType<typeof useLyrics>; track: TrackSummary | undefined }) {
  const colors = useM3Colors();
  const empty = lyricsEmptyState(lyrics, track?.hasLyrics);
  const detail = empty && (empty.detail ?? supporting[empty.title]);

  if (!empty) return <View style={styles.page}><LoadingIndicator accessibilityLabel="Loading lyrics" /></View>;
  return (
    <View style={styles.page}>
      <View style={[styles.badge, { backgroundColor: colors.secondaryContainer }]}>
        <Icon name={empty.icon} size={32} color={colors.onSecondaryContainer} />
      </View>
      <View style={styles.words}>
        <Text variant="titleLargeEmphasized" style={styles.centred}>{empty.title}</Text>
        {detail && <Text variant="bodyMedium" color={colors.onSurfaceVariant} style={styles.centred}>{detail}</Text>}
      </View>
      {empty.retry && <Button variant="tonal" icon="arrow.clockwise" label="Try again" onPress={() => { void lyrics.refetch(); }} />}
    </View>
  );
}

/** A line under a title that has no detail of its own, saying what the state means. */
const supporting: Record<string, string> = {
  'No lyrics available': 'Squirmy looked for this song’s lyrics and found none.',
  Instrumental: 'This song has no words to follow.',
};

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingHorizontal: 32 },
  badge: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
  words: { alignItems: 'center', gap: 4 },
  centred: { textAlign: 'center' },
});
