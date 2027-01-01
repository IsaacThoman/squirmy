import { guestCodeColors, guestCodeShape } from '@squirmy/client-core/guest-code';
import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { useEffect, useMemo, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { BrandMark } from '../../BrandMark';
import { useJamLink } from '../../player/jam';
import { tv, type } from '../theme';
import { ink } from './ink';

export const guestCodeSize = 160;

/** Retry automatically since the remote can't reach the corner code. */
export function useCodePicture(id: string, artwork: Artwork | null | undefined, corner = false) {
  const { data, isError, refetch } = useJamLink(id);
  useEffect(() => {
    if (!isError) return;
    const timer = setInterval(() => void refetch(), 10_000);
    return () => clearInterval(timer);
  }, [isError, refetch]);
  const url = data?.url;
  const { ink: dark, paper } = guestCodeColors(artwork?.color);
  const uri = useMemo(() => {
    if (!url) return undefined;
    // Extra error correction covers the mascot in the center of the corner code.
    const shape = guestCodeShape(url, corner ? 'Q' : 'M');
    return `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${shape.size} ${shape.size}"><path fill="${corner ? '#fff' : dark}" fill-rule="evenodd" d="${shape.path}"/></svg>`)}`;
  }, [url, dark, corner]);
  return { uri, paper, failed: isError };
}

export function CodePicture({ uri, paper, size }: { uri: string; paper: string; size: number }) {
  return <View style={[styles.paper, { width: size, height: size, backgroundColor: paper }]}>
    <Image source={{ uri }} cachePolicy="none" style={{ width: size, height: size }} accessible accessibilityLabel="QR code to join as a guest" />
  </View>;
}

export function GuestCode({ id, top, offset }: { id: string; top: number; offset: Animated.Value }) {
  const { uri, failed } = useCodePicture(id, null, true);
  const opacity = useRef(new Animated.Value(0)).current;
  const shown = Boolean(uri) || failed;
  useEffect(() => {
    if (shown) Animated.timing(opacity, { toValue: 1, duration: 350, useNativeDriver: true }).start();
  }, [shown, opacity]);
  if (!shown) return null;
  return <Animated.View pointerEvents="none" style={[styles.frame, { top, opacity, transform: [{ translateY: offset }] }]}>
    {uri ? <View style={styles.corner}>
      <Image source={{ uri }} cachePolicy="none" style={StyleSheet.absoluteFill} accessible accessibilityLabel="Scan to add a song" />
      <View style={styles.mark}><BrandMark size={24} /></View>
    </View> : <Text style={styles.detail}>Couldn’t load the QR code.</Text>}
  </Animated.View>;
}

const styles = StyleSheet.create({
  frame: { position: 'absolute', left: tv.gutter, width: guestCodeSize, height: guestCodeSize, justifyContent: 'flex-end' },
  paper: { borderRadius: tv.radius, shadowColor: '#000', shadowOpacity: 0.38, shadowOffset: { width: 0, height: 16 }, shadowRadius: 24 },
  mark: { padding: 2, borderRadius: 8, backgroundColor: '#201e26' },
  corner: { alignItems: 'center', justifyContent: 'center', width: guestCodeSize, height: guestCodeSize, borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.88)' },
  detail: { ...type.footnote, color: ink.muted },
});
