import { Button, ContentUnavailableView, Host } from '@expo/ui/swift-ui';
import { buttonStyle, controlSize, tint } from '@expo/ui/swift-ui/modifiers';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import type { TrackSummary } from '@squirmy/contracts';
import type { ComponentProps } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { createThemedStyles, useColors } from '../theme';
import { Icon } from '../ui';
import { selectionFeedback } from './design';
import { stateTitle } from '../library/stateTitle';
import { lyricsEmptyState, type LyricsEmptyState } from './lyricsEmptyState';

type Lyrics = Parameters<typeof lyricsEmptyState>[0] & { refetch: () => unknown };
type SymbolName = NonNullable<ComponentProps<typeof ContentUnavailableView>['systemImage']>;

/**
 * The page with no lines to show (`lyricsEmptyState`): loading, none and failed look different.
 * On the iPhone and iPad it is the system's `ContentUnavailableView`, centred in the pane, as
 * every empty state is (`docs/ios-design.md`, States); the TV keeps its own drawing.
 */
export default function LyricsEmpty({ lyrics, track }: { lyrics: Lyrics; track: TrackSummary | undefined }) {
  const colors = useColors();
  const styles = useStyles();
  const empty = lyricsEmptyState(lyrics, track?.hasLyrics);
  const retry = () => { selectionFeedback(); void lyrics.refetch(); };

  if (!empty) {
    return <View style={styles.noLyrics} accessible accessibilityLabel="Loading lyrics">
      <ActivityIndicator color={colors.muted} />
    </View>;
  }
  if (!Platform.isTV) return <View style={styles.noLyrics}>
    <Unavailable empty={empty} action={empty.retry ? { label: 'Try Again', run: retry } : undefined} />
  </View>;
  return (
    <View style={styles.noLyrics}>
      <Icon name={empty.icon} size={29} color={colors.quiet} />
      <Text style={styles.noLyricsTitle}>{empty.title}</Text>
      {empty.detail && <Text style={styles.noLyricsDetail}>{empty.detail}</Text>}
      {empty.retry && <Pressable accessibilityRole="button" hitSlop={10} onPress={retry}
        style={({ pressed }) => [styles.retry, pressed && styles.pressed]}>
        <Text style={styles.retryText}>Try again</Text>
      </Pressable>}
    </View>
  );
}

export function NoSongLyrics({ onFindMusic }: { onFindMusic: () => void }) {
  const styles = useStyles();
  return <View style={styles.noLyrics}>
    <Unavailable empty={{ icon: 'quote.bubble', title: 'Not Playing', detail: 'Choose a song to see its lyrics.' }}
      action={{ label: 'Search Music', run: onFindMusic }} />
  </View>;
}

function Unavailable({ empty, action }: { empty: LyricsEmptyState; action?: { label: string; run: () => void } }) {
  const colors = useColors();
  const glass = isLiquidGlassAvailable();
  const button = action && <Button label={action.label} onPress={action.run}
    modifiers={[buttonStyle(glass ? 'glass' : 'bordered'), controlSize('large'), tint(colors.text)]} />;
  return <Host matchContents={{ vertical: true }} style={unavailable.host}>
    <ContentUnavailableView title={stateTitle(empty.title)} systemImage={empty.icon as SymbolName} description={empty.detail} actions={button} />
  </Host>;
}

const unavailable = StyleSheet.create({ host: { alignSelf: 'stretch' } });

const useStyles = createThemedStyles(colors => StyleSheet.create({
  noLyrics: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  noLyricsTitle: { color: colors.muted, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  noLyricsDetail: { color: colors.quiet, fontSize: 14, textAlign: 'center', marginTop: -6 },
  retry: { minHeight: 44, paddingHorizontal: 16, justifyContent: 'center' },
  retryText: { color: colors.accent, fontSize: 16, fontWeight: '700' },
  pressed: { opacity: 0.65 },
}));
