import { Host } from '@expo/ui/swift-ui';
import { useIsFocused } from 'expo-router';
import { ActivityIndicator, StyleSheet } from 'react-native';
import { PlayingBars } from '../native/PlayingBars';
import { nowIndicatorMode } from './rowModel';

/** The TV's text is about this much larger than the phone's body size, and so are its bars. */
const scale = 1.6;

/**
 * Beside the song playing, in a row, a card or the carousel, as the phone's rows mark it
 * (`PlayingBars`): bars that dance to the music while it plays, the same bars standing still
 * while it is paused, and a spinner while it waits for its audio. The bars stand still while
 * their screen is covered (a tab stays mounted) and under Reduce Motion. Hidden from VoiceOver;
 * the row says it plays.
 */
export function NowIndicator({ playing, loading, color }: { playing: boolean; loading: boolean; color: string }) {
  const onScreen = useIsFocused();
  const mode = nowIndicatorMode({ playing, loading });
  if (mode === 'loading') return <ActivityIndicator color={color} style={[styles.frame, styles.spinner]} />;
  return <Host style={styles.frame}>
    <PlayingBars playing={mode === 'playing' && onScreen} color={color} scale={scale} />
  </Host>;
}

const styles = StyleSheet.create({
  // PlayingBarsView has six 2.5 pt bars and five 2 pt gaps. Keep its space across playback changes.
  frame: { width: 25 * scale, height: 14 * scale, flexShrink: 0 },
  spinner: { transform: [{ scale: 0.8 }] },
});
