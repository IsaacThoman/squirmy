import { guestCodeColors, guestCodeShape } from '@squirmy/client-core/guest-code';
import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { useEffect, useMemo, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useJamLink } from '../../player/jam';
import { tv, type } from '../theme';
import { ink } from './ink';

const size = 256;
/** From the code's left edge to the side of the screen. */
export const guestCodeWidth = size + tv.gutter;
const captionHeight = 88;
const bottom = 60;
export const guestCodeTop = 1080 - bottom - captionHeight - size;

/**
 * The code guests scan from the couch, set as a small cover as on the web: the big cover's
 * shadow, the playing cover's colour, and its words where a title and artist go. The remote never
 * needs to reach it, so a link that didn't load is asked for again by itself.
 */
export function GuestCode({ id, artwork }: { id: string; artwork: Artwork | null | undefined }) {
  const link = useJamLink(id);
  const { isError, refetch } = link;
  useEffect(() => {
    if (!isError) return;
    const timer = setInterval(() => void refetch(), 10_000);
    return () => clearInterval(timer);
  }, [isError, refetch]);
  const url = link.data?.url;
  const { ink: dark, paper } = guestCodeColors(artwork?.color);
  const picture = useMemo(() => {
    if (!url) return null;
    const shape = guestCodeShape(url);
    return `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${shape.size} ${shape.size}"><path fill="${dark}" fill-rule="evenodd" d="${shape.path}"/></svg>`)}`;
  }, [url, dark]);
  const opacity = useRef(new Animated.Value(0)).current;
  const shown = Boolean(picture) || isError;
  useEffect(() => {
    if (shown) Animated.timing(opacity, { toValue: 1, duration: 350, useNativeDriver: true }).start();
  }, [shown, opacity]);
  if (!shown) return null;
  return <Animated.View pointerEvents="none" style={[styles.frame, { opacity }]}>
    {picture ? <>
      <View style={[styles.paper, { backgroundColor: paper }]}>
        <Image source={{ uri: picture }} cachePolicy="none" style={styles.code} accessible accessibilityLabel="QR code to join as a guest" />
      </View>
      <View style={styles.words}>
        <Text numberOfLines={1} style={styles.title}>Add a song</Text>
        <Text numberOfLines={1} style={styles.detail}>Scan with your camera</Text>
      </View>
    </> : <Text style={styles.detail}>Couldn’t load the QR code.</Text>}
  </Animated.View>;
}

const styles = StyleSheet.create({
  frame: { position: 'absolute', right: tv.gutter, bottom, width: size, height: size + captionHeight, justifyContent: 'flex-end' },
  paper: { width: size, height: size, borderRadius: tv.radius, shadowColor: '#000', shadowOpacity: 0.38, shadowOffset: { width: 0, height: 16 }, shadowRadius: 24 },
  code: { width: size, height: size },
  words: { height: captionHeight, paddingTop: 14, gap: 2 },
  title: { ...type.callout, fontSize: 30, fontWeight: '600', letterSpacing: -0.4, color: ink.text },
  detail: { ...type.footnote, color: ink.muted },
});
