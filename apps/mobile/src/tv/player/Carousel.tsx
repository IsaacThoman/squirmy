import type { TrackSummary } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useArtworkImage } from '../../data/artwork';
import { useArtist } from '../../data/queries';
import { useIsPlaying, usePlaybackActions, usePlaybackSignal } from '../../playback';
import { useTvAccessibility } from '../appearance';
import { Artwork } from '../Artwork';
import { ExplicitMark } from '../ExplicitMark';
import { Focusable } from '../Focusable';
import { MarqueeText } from '../MarqueeText';
import { Menu } from '../Menu';
import { useNowPlayingMenu } from '../menus';
import { colors, radii, type } from '../theme';
import { formatLine, type Panel } from './model';

type Props = {
  track: TrackSummary | undefined;
  view: Panel;
  idle: boolean;
  visible: boolean;
  dock: boolean;
  settled: Animated.Value;
  awake: () => boolean;
  failed: boolean;
};

/** One current cover across all three views. Keep the idle transform outside the native artwork's focus lift. */
export function Carousel({ track, view, idle, visible, dock, settled, awake, failed }: Props) {
  const playing = useIsPlaying();
  const { playPause } = usePlaybackActions();
  const menu = useNowPlayingMenu(track);
  const { reduceMotion } = useTvAccessibility();
  const scale = useRef(new Animated.Value(playing ? 1 : 0.93)).current;
  const format = formatLine(usePlaybackSignal());
  const solo = view === 'artwork';
  const queue = view === 'queue';
  const size = queue ? 460 : 500;
  useEffect(() => {
    const toValue = playing ? 1 : 0.93;
    if (reduceMotion) return scale.setValue(toValue);
    const spring = Animated.spring(scale, { toValue, speed: 8, bounciness: 3, useNativeDriver: true });
    spring.start();
    return () => spring.stop();
  }, [playing, reduceMotion, scale]);
  const grow = settled.interpolate({ inputRange: [0, 1], outputRange: [1, 620 / size] });
  const lower = settled.interpolate({ inputRange: [0, 1], outputRange: [0, solo ? 118 : 94] });
  return <Animated.View style={[solo ? styles.solo : styles.split, solo && dock && styles.docked, { transform: [{ translateY: lower }] }]}>
    <Menu {...menu} title={track?.title}>
      <Focusable accessibilityRole="button" accessibilityLabel={`${playing ? 'Pause' : 'Play'} ${track?.title ?? 'current song'}`}
        onPress={() => { if (awake()) playPause(); }} scale={reduceMotion ? 1 : 1.03} shadow={false} focusable={visible}>
        {() => <Animated.View style={[styles.shadow, { transform: [{ scale: solo ? Animated.multiply(scale, grow) : scale }] }]}>
          <Artwork artwork={track?.album?.artwork} size={size} radius={radii.cover} dim={failed} focusEffect={!reduceMotion} />
        </Animated.View>}
      </Focusable>
    </Menu>
    <View style={solo ? styles.words : styles.below}>
      <View style={[styles.line, !solo && styles.center]}>
        <MarqueeText active style={[type.playingTitle, queue && styles.queueTitle, solo && idle && styles.idleTitle]}>
          {track?.title ?? 'Loading…'}
        </MarqueeText>
        {track?.explicit && <ExplicitMark color={colors.sectionTitle} />}
      </View>
      <Text numberOfLines={1} style={[styles.artist, !solo && styles.centerText, solo && idle && styles.idleArtist]}>
        {solo ? track?.artistCredit : [track?.artistCredit, !queue && track?.album?.title].filter(Boolean).join(' · ')}
      </Text>
      {solo && !idle && track?.album && <Text numberOfLines={1} style={styles.album}>{track.album.title}</Text>}
      {format && idle ? <Text numberOfLines={1} style={[styles.format, !solo && styles.badge]}>{format}</Text> : null}
    </View>
  </Animated.View>;
}

/** Leave the gallery underneath until a real portrait has loaded, including when the server is offline. */
export function ArtistPoster({ track, artistId }: { track: TrackSummary; artistId: string }) {
  const artist = useArtist(artistId, { poll: false });
  const image = useArtworkImage(artist.data?.image, 1920);
  const [ready, setReady] = useState(false);
  const { reduceMotion } = useTvAccessibility();
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const fade = Animated.timing(opacity, { toValue: ready ? 1 : 0, duration: reduceMotion ? 0 : 600, useNativeDriver: true });
    fade.start();
    return () => fade.stop();
  }, [opacity, ready, reduceMotion]);
  if (!image) return null;
  return <Animated.View pointerEvents="none" accessibilityElementsHidden={!ready} style={[StyleSheet.absoluteFill, { opacity }]}>
    <Image source={image.source} contentFit="cover" contentPosition="top center" style={StyleSheet.absoluteFill}
      accessible={false} onLoad={() => setReady(true)} onError={() => setReady(false)} />
    <LinearGradient colors={['transparent', 'rgba(0,0,0,0.34)', 'rgba(0,0,0,0.94)']}
      locations={[0, 0.62, 1]} start={{ x: 0.6, y: 0.2 }} end={{ x: 0.25, y: 1 }} style={StyleSheet.absoluteFill} />
    <View style={styles.corner}>
      <Artwork artwork={track.album?.artwork} size={112} focusEffect={false} />
      <View style={styles.posterText}>
        <MarqueeText active={ready} style={styles.posterTitle}>{track.title}</MarqueeText>
        <Text numberOfLines={1} style={styles.posterArtist}>{track.artistCredit}</Text>
      </View>
    </View>
  </Animated.View>;
}

const styles = StyleSheet.create({
  solo: { position: 'absolute', left: 244, right: 180, top: 172, flexDirection: 'row', gap: 156, alignItems: 'center' },
  docked: { right: 340 },
  split: { position: 'absolute', left: 106, width: 560, top: 90, alignItems: 'center' },
  shadow: { shadowColor: '#000', shadowOffset: { width: 0, height: 32 }, shadowOpacity: 0.58, shadowRadius: 42, borderRadius: radii.cover },
  words: { flex: 1, gap: 12 },
  below: { width: '100%', alignItems: 'center', gap: 7, marginTop: 32 },
  line: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%', gap: 12 },
  center: { justifyContent: 'center' },
  queueTitle: { fontSize: 36 },
  idleTitle: { fontSize: 46 },
  artist: { fontSize: 28, fontWeight: '500', color: 'rgba(255,255,255,0.78)' },
  centerText: { fontSize: 26, textAlign: 'center' },
  idleArtist: { fontSize: 30 },
  album: { fontSize: 26, fontWeight: '500', color: 'rgba(255,255,255,0.78)' },
  format: { fontSize: 21, fontWeight: '500', color: 'rgba(255,255,255,0.68)', marginTop: 12 },
  badge: { marginTop: 6, backgroundColor: colors.platter, borderRadius: 12, overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 4 },
  corner: { position: 'absolute', bottom: 96, left: 104, right: 320, flexDirection: 'row', alignItems: 'center', gap: 30 },
  posterText: { flex: 1, gap: 6 },
  posterTitle: { ...type.playingTitle, fontSize: 54 },
  posterArtist: { fontSize: 32, fontWeight: '500', color: colors.sectionTitle },
});
