import { guestCodeColors, guestCodeShape } from '@squirmy/client-core/guest-code';
import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { useEffect, useMemo, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useJamLink } from '../../player/jam';
import { tv, type } from '../theme';
import { ink } from './ink';

export const guestCodeSize = 256;
const captionHeight = 88;
export const guestCodeHeight = guestCodeSize + captionHeight;

/** The guests' link as a QR code in the playing cover's colour. The remote can't reach it, so a link that didn't load is asked for again by itself. */
export function useCodePicture(id: string, artwork: Artwork | null | undefined) {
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
    const shape = guestCodeShape(url);
    return `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${shape.size} ${shape.size}"><path fill="${dark}" fill-rule="evenodd" d="${shape.path}"/></svg>`)}`;
  }, [url, dark]);
  return { uri, paper, failed: isError };
}

export function CodePicture({ uri, paper, size }: { uri: string; paper: string; size: number }) {
  return <View style={[styles.paper, { width: size, height: size, backgroundColor: paper }]}>
    <Image source={{ uri }} cachePolicy="none" style={{ width: size, height: size }} accessible accessibilityLabel="QR code to join as a guest" />
  </View>;
}

/**
 * The code guests scan from the couch, set as a small cover as on the web: the big cover's shadow
 * and its words where a title and artist go. `top` follows the controls, and `offset` slides it there.
 */
export function GuestCode({ id, artwork, top, offset }: { id: string; artwork: Artwork | null | undefined; top: number; offset: Animated.Value }) {
  const { uri, paper, failed } = useCodePicture(id, artwork);
  const opacity = useRef(new Animated.Value(0)).current;
  const shown = Boolean(uri) || failed;
  useEffect(() => {
    if (shown) Animated.timing(opacity, { toValue: 1, duration: 350, useNativeDriver: true }).start();
  }, [shown, opacity]);
  if (!shown) return null;
  return <Animated.View pointerEvents="none" style={[styles.frame, { top, opacity, transform: [{ translateY: offset }] }]}>
    {uri ? <>
      <CodePicture uri={uri} paper={paper} size={guestCodeSize} />
      <View style={styles.words}>
        <Text numberOfLines={1} style={styles.title}>Add a song</Text>
        <Text numberOfLines={1} style={styles.detail}>Scan with your camera</Text>
      </View>
    </> : <Text style={styles.detail}>Couldn’t load the QR code.</Text>}
  </Animated.View>;
}

const styles = StyleSheet.create({
  frame: { position: 'absolute', left: tv.gutter, width: guestCodeSize, height: guestCodeHeight, justifyContent: 'flex-end' },
  paper: { borderRadius: tv.radius, shadowColor: '#000', shadowOpacity: 0.38, shadowOffset: { width: 0, height: 16 }, shadowRadius: 24 },
  words: { height: captionHeight, paddingTop: 14, gap: 2 },
  title: { ...type.callout, fontSize: 30, fontWeight: '600', letterSpacing: -0.4, color: ink.text },
  detail: { ...type.footnote, color: ink.muted },
});
