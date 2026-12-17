import { headingTitle, mixCoverName } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { CollectionCover, type Collection } from '../../library/shared';
import { useTvAccessibility } from '../appearance';
import { Artwork } from '../Artwork';
import { songCountSentence } from '../format';
import { colors, liftShadow, radii, tv, type } from '../theme';

const coverSize = 196;
const fadeIn = FadeIn.duration(210);
const fadeOut = FadeOut.duration(150);

export function homeTitle(item: Collection) {
  return item.kind === 'mix' ? mixCoverName(item.title, item.custom) : item.made ? headingTitle(item.title) : item.title;
}

/** Keep the same made covers, mosaics and Liked Songs artwork at both sizes. */
export function HomeCover({ item, size, radius }: { item: Collection; size: number; radius: number }) {
  if (item.special || item.made || item.kind === 'mix') {
    return <CollectionCover item={item} size={size} radius={radius} name={homeTitle(item)} />;
  }
  return <Artwork artwork={item.artwork ?? item.artworks?.[0]} size={size} circle={item.round} radius={radius} focusEffect={false} />;
}

function eyebrow(item: Collection, jumpBackIn: boolean) {
  if (item.kind === 'mix' && !item.custom) return 'Mix · Made for You';
  const kind = item.kind === 'liked' || item.kind === 'recent' ? 'Playlist' : item.kind;
  return jumpBackIn ? `Jump Back In · ${kind}` : kind;
}

function subtitle(item: Collection) {
  if (item.preview?.kind === 'playlist') {
    const { ownerName, trackCount } = item.preview.summary;
    return [ownerName, songCountSentence(trackCount)].filter(Boolean).join(' · ');
  }
  return item.subtitle;
}

/** A display only. The first focusable thing below the pills is the music itself. */
export function HomeHero({ item, jumpBackIn }: { item: Collection | TrackSummary; jumpBackIn: boolean }) {
  const { reduceMotion } = useTvAccessibility();
  const collection = 'kind' in item;
  const title = collection ? homeTitle(item) : item.title;
  const detail = collection ? subtitle(item) : [item.artistCredit, item.album?.title].filter(Boolean).join(' · ');
  const hint = !collection ? 'Select to play · Hold for more options'
    : item.dim || item.empty ? 'Select to open' : 'Select to open · Play/Pause to start';
  return <View style={styles.hero} pointerEvents="none" accessibilityElementsHidden>
    <Animated.View key={collection ? item.key : item.id} style={styles.content}
      entering={reduceMotion ? undefined : fadeIn} exiting={reduceMotion ? undefined : fadeOut}>
      <View style={[styles.cover, collection && item.round && styles.circle]}>
        {collection ? <HomeCover item={item} size={coverSize} radius={radii.card} />
          : <Artwork artwork={item.album?.artwork} size={coverSize} radius={radii.card} focusEffect={false} />}
      </View>
      <View style={styles.words}>
        <View style={styles.tag}>
          <View style={styles.dot} />
          <Text style={styles.eyebrow}>{collection ? eyebrow(item, jumpBackIn) : 'Song'}</Text>
        </View>
        <Text numberOfLines={2} style={styles.title}>{title}</Text>
        <Text numberOfLines={1} style={type.tileSubtitle}>{detail}</Text>
        <Text style={styles.hint}>{hint}</Text>
      </View>
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  hero: {
    height: 248, marginHorizontal: tv.gutter, marginTop: 12, marginBottom: 32, borderRadius: 28, overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.10)',
  },
  content: { ...StyleSheet.absoluteFill, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 25, gap: 36 },
  cover: { ...liftShadow, borderRadius: radii.card, backgroundColor: colors.placeholder },
  circle: { borderRadius: coverSize / 2 },
  words: { flex: 1, gap: 4 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 3 },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.liked },
  eyebrow: { color: colors.secondary, fontSize: 18, lineHeight: 22, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 2 },
  title: { ...type.playingTitle, fontSize: 44, lineHeight: 50 },
  hint: { color: colors.tertiary, marginTop: 10, fontSize: 20, lineHeight: 24 },
});
