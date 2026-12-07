import type { TrackSummary } from '@squirmy/contracts';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { useLyrics } from '../data/queries';
import { createThemedStyles, useColors } from '../theme';
import { Icon } from '../ui';
import { selectionFeedback } from './design';
import { lyricsEmptyState } from './lyricsEmptyState';

/** The page with no lines to show (`lyricsEmptyState`): loading, none and failed look different. */
export default function LyricsEmpty({ lyrics, track }: { lyrics: ReturnType<typeof useLyrics>; track: TrackSummary | undefined }) {
  const colors = useColors();
  const styles = useStyles();
  const empty = lyricsEmptyState(lyrics, track?.hasLyrics);

  return empty ? (
    <View style={styles.noLyrics}>
      <Icon name={empty.icon} size={29} color={colors.quiet} />
      <Text style={styles.noLyricsTitle}>{empty.title}</Text>
      {empty.detail && <Text style={styles.noLyricsDetail}>{empty.detail}</Text>}
      {empty.retry && <Pressable accessibilityRole="button" hitSlop={10} onPress={() => { selectionFeedback(); void lyrics.refetch(); }}
        style={({ pressed }) => [styles.retry, pressed && styles.pressed]}>
        <Text style={styles.retryText}>Try again</Text>
      </Pressable>}
    </View>
  ) : (
    <View style={styles.noLyrics} accessible accessibilityLabel="Loading lyrics">
      <ActivityIndicator color={colors.muted} />
    </View>
  );
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  noLyrics: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  noLyricsTitle: { color: colors.muted, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  noLyricsDetail: { color: colors.quiet, fontSize: 14, textAlign: 'center', marginTop: -6 },
  retry: { minHeight: 44, paddingHorizontal: 16, justifyContent: 'center' },
  retryText: { color: colors.accent, fontSize: 16, fontWeight: '700' },
  pressed: { opacity: 0.65 },
}));
