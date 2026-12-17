import { useRouter, type Href } from 'expo-router';
import type { ComponentRef, Ref } from 'react';
import { type Pressable, StyleSheet, Text, View } from 'react-native';
import { useRealtime } from '../data/realtime';
import { useJam, usePlaybackState } from '../playback';
import { Icon } from '../ui';
import { Artwork } from './Artwork';
import { Focusable } from './Focusable';
import { GlassPill } from './GlassSurface';
import { NowIndicator } from './NowIndicator';
import { colors, radii, tv } from './theme';

type Props = {
  ref?: Ref<ComponentRef<typeof Pressable>>;
  focusable?: boolean;
  onFocusChange?: (focused: boolean) => void;
};

export function MiniPlayerPill({ ref, focusable = true, onFocusChange }: Props) {
  const router = useRouter();
  const { session, track } = usePlaybackState();
  const jam = useJam();
  const { offline } = useRealtime();
  if (!track) return null;
  const status = session.playing ? 'Playing' : 'Paused';
  return <Focusable ref={ref} focusable={focusable} onFocusChange={onFocusChange} accessibilityRole="button"
    accessibilityLabel={`Now Playing, ${track.title}, ${track.artistCredit}, ${status}${jam ? ', Listening Together' : ''}`}
    remember={false} scale={1.04} style={[styles.layer, offline && styles.besideOffline]}
    onPress={() => router.navigate('/(tabs)/now-playing' as Href)}>
    {({ focused }) => <GlassPill isInteractive focused={focused} style={styles.pill}>
      <Artwork artwork={track.album?.artwork} size={48} radius={radii.row} focusEffect={false} />
      <View style={styles.words}>
        <Text numberOfLines={1} style={[styles.title, focused && styles.focused]}>{track.title}</Text>
        <Text numberOfLines={1} style={[styles.artist, focused && styles.focusedSecondary]}>{track.artistCredit}</Text>
      </View>
      {jam && <View style={[styles.live, focused && styles.liveFocused]} />}
      {session.playing ? <NowIndicator playing loading={false} color={focused ? colors.onFocused : colors.text} />
        : <Icon name="pause.fill" size={22} color={focused ? colors.onFocusedSecondary : colors.secondary} />}
    </GlassPill>}
  </Focusable>;
}

const height = 72;
const styles = StyleSheet.create({
  // tv.top is the first content row. Leave 12 pt between it and the bottom of the pill.
  layer: { position: 'absolute', right: tv.gutter, top: tv.top - 12 - height, maxWidth: 520, zIndex: 1 },
  besideOffline: { right: tv.gutter + 184 },
  pill: { height, borderRadius: height / 2, flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 12, paddingRight: 24 },
  words: { flexShrink: 1, gap: 1 },
  title: { fontSize: 22, fontWeight: '700', color: colors.text },
  artist: { fontSize: 18, color: colors.secondary },
  focused: { color: colors.onFocused },
  focusedSecondary: { color: colors.onFocusedSecondary },
  live: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.liked },
  liveFocused: { backgroundColor: colors.accent },
});
