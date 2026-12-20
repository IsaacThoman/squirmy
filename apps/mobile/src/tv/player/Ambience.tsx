import type { Artwork, TrackSummary } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { useIsFocused } from 'expo-router';
import { memo, useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { backdropColor } from '@squirmy/client-core';
import { backdropImage } from '../../backdrop';
import { fallbackTint } from '../../data/color';
import { VisualizerSurface } from '../../native/VisualizerSurface';
import { useIsPlaying } from '../../playback';
import { useVisualizerSettings } from '../../player/visualizerSettings';

/** Wider than the screen's diagonal, so a turned layer always covers its corners. */
const layer = 2400;
/** One slow turn of the colours, as the system's music app keeps its backdrop moving. */
const turnMs = 120_000;
/** The colours fade from one song's to the next's over this long. */
const fadeMs = 900;

/**
 * Now Playing's backdrop, made from the cover as the phone's is (`backdrop.ts`): its ThumbHash,
 * twice as saturated and held under a ceiling of brightness so white type keeps 8:1 over every
 * pixel, on the cover's flat colour treated the same way. Nothing is laid over it: the type
 * reads by itself. While music plays the colours turn slowly, two layers in opposite
 * directions; they stand still while it is paused, under Reduce Motion, and while Now Playing
 * is not on screen (the tab stays mounted), and go on from where they were. The turning is two
 * transforms on the native driver: nothing is redrawn while it moves.
 *
 * When Liquid Aura Backdrop is enabled (and Reduce Motion is off), the rotating ThumbHash layers
 * give way to the live GPU Liquid Aura shader over the same flat cover base.
 */
export const Ambience = memo(function Ambience({
  artwork,
  track,
  active = true,
}: {
  artwork: Artwork | null | undefined;
  track?: TrackSummary | undefined;
  /** False while a full-screen visualizer owns the stage, avoiding two concurrent GPU surfaces. */
  active?: boolean;
}) {
  const tint = artwork?.color ?? fallbackTint;
  const thumbhash = artwork?.thumbhash;
  const { color, uri } = useMemo(() => ({
    color: backdropColor(tint, 'dark'),
    uri: thumbhash ? backdropImage(thumbhash, 'dark')?.uri ?? null : null,
  }), [thumbhash, tint]);
  const turn = useRef(new Animated.Value(0)).current;
  const stoppedAt = useRef(0);
  const onScreen = useIsFocused();
  const playing = useIsPlaying();
  const reduceMotion = useReducedMotion();
  const { ambientBackdrop } = useVisualizerSettings();
  const liveAura = active && ambientBackdrop && !reduceMotion && Boolean(track);
  const moving = active && !liveAura && onScreen && playing && !reduceMotion;
  useEffect(() => {
    if (!moving) return;
    let running = true;
    // A whole turn looks the same as none, so each one starts again from 0 without a jump.
    const spin = (from: number) => {
      turn.setValue(from);
      Animated.timing(turn, { toValue: 1, duration: turnMs * (1 - from), easing: Easing.linear, useNativeDriver: true, isInteraction: false })
        .start(({ finished }) => { if (finished && running) spin(0); });
    };
    spin(stoppedAt.current);
    return () => {
      running = false;
      turn.stopAnimation(value => { stoppedAt.current = value; });
    };
  }, [moving, turn]);
  const forward = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const back = turn.interpolate({ inputRange: [0, 1], outputRange: ['180deg', '-180deg'] });
  return <View pointerEvents="none" style={[styles.fill, { backgroundColor: color }]}>
    {liveAura && track
      ? <VisualizerSurface mode="liquid-aura" track={track} visible={onScreen} ambient />
      : uri && <>
        <Animated.View style={[styles.layer, { transform: [{ rotate: forward }, { scale: 1.1 }] }]}>
          <Image source={{ uri }} contentFit="cover" transition={fadeMs} accessible={false} style={StyleSheet.absoluteFill} />
        </Animated.View>
        {/* Both layers stay under the ceiling, so what shows through one of the other does too. */}
        <Animated.View style={[styles.layer, styles.second, { transform: [{ rotate: back }, { scaleX: -1 }] }]}>
          <Image source={{ uri }} contentFit="cover" transition={fadeMs} accessible={false} style={StyleSheet.absoluteFill} />
        </Animated.View>
      </>}
  </View>;
});

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  layer: { position: 'absolute', width: layer, height: layer, left: (1920 - layer) / 2, top: (1080 - layer) / 2 },
  second: { opacity: 0.7 },
});
