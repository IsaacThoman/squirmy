import { useIsFocused } from 'expo-router';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, Animated, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { playingBars, playingBarsSize, type PlayingBar } from '../playingBars';
import { nowIndicatorMode } from './rowModel';

/** The TV's text is about this much larger than the phone's body size, and so are its bars. */
const scale = 1.6;
const height = playingBarsSize.height * scale;

/**
 * Beside the song playing, in a row, a card or the carousel, as the system's music app and the
 * phone's rows mark it (`playingBars`): bars that move while it plays, the same bars standing
 * still while it is paused, and a spinner while it waits for its audio. The bars stand still
 * while their screen is covered (a tab stays mounted) and under Reduce Motion. Hidden from
 * VoiceOver; the row says it plays.
 */
export function NowIndicator({ playing, loading, color }: { playing: boolean; loading: boolean; color: string }) {
  const onScreen = useIsFocused();
  const reduceMotion = useReducedMotion();
  const mode = nowIndicatorMode({ playing, loading });
  if (mode === 'loading') return <ActivityIndicator color={color} style={styles.spinner} />;
  const moving = mode === 'playing' && onScreen && !reduceMotion;
  return <View style={styles.bars} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    {playingBars.map((bar, index) => <Bar key={index} bar={bar} color={color} moving={moving} />)}
  </View>;
}

function Bar({ bar, color, moving }: { bar: PlayingBar; color: string; moving: boolean }) {
  const rest = bar.rest / playingBarsSize.height;
  const level = useRef(new Animated.Value(rest)).current;
  useEffect(() => {
    if (!moving) {
      level.setValue(rest);
      return;
    }
    const duration = bar.seconds * 1000;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(level, { toValue: bar.high / playingBarsSize.height, duration, useNativeDriver: true }),
      Animated.timing(level, { toValue: bar.low / playingBarsSize.height, duration, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [bar, level, moving, rest]);
  return <Animated.View style={[styles.bar, { backgroundColor: color, transform: [{ scaleY: level }] }]} />;
}

const styles = StyleSheet.create({
  spinner: { transform: [{ scale: 0.8 }] },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: playingBarsSize.gap * scale, height },
  bar: { width: playingBarsSize.barWidth * scale, height, borderRadius: 2, transformOrigin: 'bottom' },
});
