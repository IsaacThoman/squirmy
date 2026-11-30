import { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { barsFrame, barsMove, barTrack, playingBars, tvBarsScale } from './playingBarsModel';

type Props = {
  /** Moving while the song plays; still at uneven heights while it is paused. */
  playing: boolean;
  color: string;
  /** Against the phone's bars, which sit beside 17 pt text; the TV's rows have 29 pt. */
  scale?: number;
};

/**
 * Apple Music's playing indicator on the TV, beside or over the song playing: four capsules,
 * each bouncing between its own heights at its own pace (the phone's, `src/playingBars.ts`).
 * Each bar's bounce is one native-driven loop, so nothing runs in JavaScript while it plays.
 * Still while paused and under Reduce Motion. Hidden from VoiceOver; the row says it plays.
 */
export function PlayingBars({ playing, color, scale = tvBarsScale }: Props) {
  const reduceMotion = useReducedMotion();
  const moving = barsMove(playing, reduceMotion);
  const frame = barsFrame(scale);
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
    style={[styles.bars, { width: frame.width, height: frame.height, gap: frame.gap }]}>
    {playingBars.map((bar, index) => <Bar key={index} bar={bar} moving={moving} still={reduceMotion} color={color} scale={scale} />)}
  </View>;
}

function Bar({ bar, moving, still, color, scale }: {
  bar: (typeof playingBars)[number]; moving: boolean; still: boolean; color: string; scale: number;
}) {
  const phase = useRef(new Animated.Value(0)).current;
  const track = barTrack(bar, scale);
  const { barWidth, height } = barsFrame(scale);
  useEffect(() => {
    if (!moving) {
      if (still) return phase.setValue(0);
      // Back to its rest height, the nearer way round the bounce.
      phase.stopAnimation(at => {
        Animated.timing(phase, { toValue: at < 0.5 ? 0 : 1, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: true })
          .start(({ finished }) => { if (finished) phase.setValue(0); });
      });
      return;
    }
    phase.setValue(0);
    const loop = Animated.loop(Animated.timing(phase, { toValue: 1, duration: track.seconds * 1000, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [moving, still, phase, track.seconds]);
  const along = (values: number[]) => phase.interpolate({ inputRange: track.phases, outputRange: values });
  const cap = { width: barWidth, height: barWidth, borderRadius: barWidth / 2, backgroundColor: color };
  return <View style={{ width: barWidth, height }}>
    <View style={[styles.bottom, cap]} />
    <Animated.View style={[styles.body, {
      bottom: barWidth / 2, width: barWidth, height: height - barWidth, backgroundColor: color,
      transform: [{ translateY: along(track.bodyShift) }, { scaleY: along(track.bodyScale) }],
    }]} />
    <Animated.View style={[styles.top, cap, { transform: [{ translateY: along(track.capShift) }] }]} />
  </View>;
}

const styles = StyleSheet.create({
  bars: { flexDirection: 'row', alignItems: 'flex-end' },
  bottom: { position: 'absolute', bottom: 0, left: 0 },
  body: { position: 'absolute', left: 0 },
  top: { position: 'absolute', top: 0, left: 0 },
});
