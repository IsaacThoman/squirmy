import { backdropColor } from '@squirmy/client-core';
import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused } from 'expo-router';
import { memo, useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { backdropImage, contrastBackdropColor } from '../../backdrop';
import { fallbackTint } from '../../data/color';
import { useIsPlaying } from '../../playback';
import { useBackgroundBlurSetting, useLightsOut, useTvAccessibility, useVibrantBackdropSetting } from '../appearance';

// Wider than the screen's diagonal so every rotation covers all four corners.
const layer = 2340;

export const Ambience = memo(function Ambience({ artwork }: { artwork: Artwork | null | undefined }) {
  const [backgroundBlur] = useBackgroundBlurSetting();
  const [lightsOut] = useLightsOut();
  const [vibrant] = useVibrantBackdropSetting();
  const { reduceMotion, reduceTransparency, increaseContrast } = useTvAccessibility();
  const black = lightsOut || !backgroundBlur;
  const thumbhash = black || reduceTransparency ? null : artwork?.thumbhash;
  const uri = useMemo(() => thumbhash ? backdropImage(thumbhash, 'dark', increaseContrast, vibrant)?.uri : null,
    [thumbhash, increaseContrast, vibrant]);
  const playing = useIsPlaying();
  const onScreen = useIsFocused();
  const moving = onScreen && playing && !black && !reduceMotion && !reduceTransparency;
  const turn = useRef(new Animated.Value(0)).current;
  const stoppedAt = useRef(0);
  const opacity = useRef(new Animated.Value(playing ? 1 : 0.68)).current;
  useEffect(() => {
    const fade = Animated.timing(opacity, { toValue: playing ? 1 : 0.68, duration: reduceMotion ? 0 : 800, useNativeDriver: true });
    fade.start();
    return () => fade.stop();
  }, [opacity, playing, reduceMotion]);
  useEffect(() => {
    if (!moving) return;
    let running = true;
    const spin = (from: number) => {
      turn.setValue(from);
      Animated.timing(turn, { toValue: 1, duration: 150_000 * (1 - from), easing: Easing.linear, useNativeDriver: true, isInteraction: false })
        .start(({ finished }) => { if (finished && running) spin(0); });
    };
    spin(stoppedAt.current);
    return () => {
      running = false;
      turn.stopAnimation(value => { stoppedAt.current = value; });
    };
  }, [moving, turn]);

  if (black) return <View pointerEvents="none" style={styles.fill} />;
  const base = backdropColor(artwork?.color ?? fallbackTint, 'dark');
  const color = increaseContrast ? contrastBackdropColor(base, 'dark') : base;
  const forward = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const back = turn.interpolate({ inputRange: [0, 1], outputRange: ['137deg', '-583deg'] });
  const sweep = turn.interpolate({ inputRange: [0, 0.5, 1], outputRange: [-120, 120, -120] });
  return <View pointerEvents="none" style={styles.fill}>
    <Animated.View style={[StyleSheet.absoluteFill, { opacity, backgroundColor: color }]}>
      {uri && <>
        <Animated.View style={[styles.layer, { transform: [{ rotate: forward }] }]}>
          <Image source={{ uri }} transition={reduceMotion ? 0 : 900} accessible={false} style={StyleSheet.absoluteFill} />
        </Animated.View>
        <Animated.View style={[styles.layer, { opacity: 0.45, transform: [{ rotate: back }, { scale: 1.18 }] }]}>
          <Image source={{ uri }} transition={reduceMotion ? 0 : 900} accessible={false} style={StyleSheet.absoluteFill} />
        </Animated.View>
      </>}
      {!reduceTransparency && !increaseContrast && <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: sweep }] }]}>
        <View style={styles.warm} />
        <View style={styles.cool} />
      </Animated.View>}
    </Animated.View>
    {!reduceTransparency && <LinearGradient colors={['transparent', 'rgba(0,0,0,0.42)']} style={styles.scrim} />}
  </View>;
});

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFill, overflow: 'hidden', backgroundColor: '#000000' },
  layer: { position: 'absolute', width: layer, height: layer, left: (1920 - layer) / 2, top: (1080 - layer) / 2 },
  warm: {
    position: 'absolute', width: 1680, height: 1350, top: -420, left: -380,
    experimental_backgroundImage: 'radial-gradient(ellipse closest-side, rgba(255,210,161,0.14), transparent)',
  },
  cool: {
    position: 'absolute', width: 1520, height: 1500, top: -570, right: -540,
    experimental_backgroundImage: 'radial-gradient(ellipse closest-side, rgba(158,187,255,0.16), transparent)',
  },
  scrim: { position: 'absolute', bottom: 0, left: 0, right: 0, height: 430 },
});
