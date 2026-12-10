import { madeCoverLayout } from '@squirmy/client-core';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useMemo } from 'react';
import { Text as NativeText, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Extrapolation, interpolate, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { displayFontScale } from '../fontScale';
import { Text, gutter, haptics, listPressDelay, shape, state, tileColor, useM3Scheme, withAlpha } from '../material';
import { useMenuSheet } from '../MenuSheet';
import { unavailableOpacity } from '../theme';
import type { RowAction } from './BrowseControls';
import { carouselKeylines, carouselPlace, carouselScrollRange, type CarouselKeylines } from './carouselKeylines';
import { compactTitle } from './carouselTitle';
import { useCollectionActions } from './collectionActions';
import { collectionLabel } from './collectionLabel';
import { MadeCover, madeNameStyle } from './MadeCover';
import { madeCover } from './madeArt';
import { mosaicCovers } from './mosaic';
import { CollectionCover, useCollectionDim, type Collection } from './shared';
import { ZoomLink } from './ZoomLink';

/** The large item's preferred width: under half a phone's width, so the medium card has room for its label. */
const preferredLarge = 184;
/** The scrim's stops: clear over the top of the cover, near-solid under the title. */
const scrimStops = [0, 0.32, 0.58, 1] as const;

/**
 * The colour a mix's scrim is drawn in: the cover under its title (a mosaic's bottom-left
 * cover) at a deep tone of its own dominant colour, as the genre tiles are, so the white title
 * reads at 4.5:1 on any art and the scrim looks like the card's shade rather than a grey film.
 */
export function scrimColor(item: Pick<Collection, 'artwork' | 'artworks'>, dark: boolean): string {
  const covers = mosaicCovers(item.artworks ?? []);
  const under = covers.length >= 4 ? covers[2] : covers[0] ?? item.artwork;
  return tileColor(under?.thumbhash, under?.color, dark);
}

/**
 * Made for you on Android: a Material 3 Expressive multi-browse carousel (`carouselKeylines`).
 * A large item leads, a medium and a small one peek after it, and each item's mask narrows
 * around the middle of its cover as it moves to a smaller place, on the UI thread from the
 * scroll, with nothing re-rendered. Its title sits on the cover over a scrim in the cover's own
 * deep colour; as the mask narrows to the medium size the title gives way to a shorter one set
 * to the medium item's width (each fades out before the other fades in), and the small item
 * shows art alone, so no peek shows a clipped word. A fling steps one item at a time. Long press
 * opens its menu.
 */
export const MixCarousel = memo(function MixCarousel({ items }: { items: readonly Collection[] }) {
  const { width } = useWindowDimensions();
  const collectionDim = useCollectionDim();
  const actionsFor = useCollectionActions();
  const data = useMemo(() => items.map(collectionDim), [items, collectionDim]);
  const keylines = useMemo(() => carouselKeylines(width - gutter * 2, preferredLarge, gutter), [width]);
  const range = carouselScrollRange(keylines, data.length);
  const scrollX = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler(event => { scrollX.value = event.contentOffset.x; });
  return <Animated.ScrollView horizontal onScroll={onScroll} scrollEventThrottle={16} showsHorizontalScrollIndicator={false}
    snapToInterval={keylines.unit} decelerationRate="fast" disableIntervalMomentum
    style={{ height: keylines.large }} contentContainerStyle={{ width: width + range, height: keylines.large }}>
    {data.map((item, index) => <CarouselItem key={item.key} item={item} index={index} keylines={keylines} range={range}
      scrollX={scrollX} actions={actionsFor(item)} />)}
  </Animated.ScrollView>;
});

const CarouselItem = memo(function CarouselItem({ item, index, keylines, range, scrollX, actions }: {
  item: Collection; index: number; keylines: CarouselKeylines; range: number; scrollX: SharedValue<number>; actions: readonly RowAction[];
}) {
  const menu = useMenuSheet();
  const { large, medium, small } = keylines;
  // The mask: where the item sits on screen (riding the scroll back, since it is placed by the
  // arrangement rather than by the content), and how wide it is open.
  const maskStyle = useAnimatedStyle(() => {
    const scroll = scrollX.value;
    const { x, width } = carouselPlace(keylines, index, scroll, range);
    return { width, transform: [{ translateX: scroll + gutter + x }] };
  });
  // The cover stays put under the mask, centred in it.
  const coverStyle = useAnimatedStyle(() => {
    const { width } = carouselPlace(keylines, index, scrollX.value, range);
    return { transform: [{ translateX: -(large - width) / 2 }] };
  });
  // The full title shows from 80 % of the large size up; the medium item's shorter one around
  // the medium size, gone before the full one starts and before the small size.
  const handover = large * 0.8;
  const labelStyle = useAnimatedStyle(() => {
    const { width } = carouselPlace(keylines, index, scrollX.value, range);
    return { opacity: interpolate(width, [handover, large], [0, 1], Extrapolation.CLAMP) };
  });
  const compactStyle = useAnimatedStyle(() => {
    const { width } = carouselPlace(keylines, index, scrollX.value, range);
    return { opacity: interpolate(width, [(small + medium) / 2, medium, (medium + handover) / 2, handover], [0, 1, 1, 0], Extrapolation.CLAMP) };
  });
  const { dark } = useM3Scheme();
  const scrim = useMemo(() => {
    const color = scrimColor(item, dark);
    return [withAlpha(color, 0), withAlpha(color, 0.82), withAlpha(color, 0.96), withAlpha(color, 0.97)] as const;
  }, [item, dark]);
  const open = actions.length ? () => { haptics.longPress(); menu.open(item.title, actions); } : undefined;
  const label = collectionLabel(item);
  const compact = useMemo(() => compactTitle(item.title), [item.title]);
  // A mix wears its made cover, as on every device: at the large size exactly that picture. Its
  // name is drawn here on the mask's start edge rather than on the cover, so as the mask narrows
  // it is never cut; at the medium size a copy set to that width takes over, as the titles do.
  const made = useMemo(() => madeCover(item), [item]);
  const layout = madeCoverLayout(large);
  // Each copy is set as a made cover of its own width would set it, under the large cover's margins.
  const madeName = (width: number, style: typeof labelStyle) => {
    const type = madeCoverLayout(width);
    return <Animated.View pointerEvents="none"
      style={[styles.madeName, { left: layout.inset, top: layout.top, width: width - layout.inset * 2 }, style]}>
      <NativeText numberOfLines={type.lines} allowFontScaling={false} textBreakStrategy="simple"
        style={[madeNameStyle, { fontSize: type.font, lineHeight: Math.round(type.font * type.lineHeight) }]}>{made!.name}</NativeText>
    </Animated.View>;
  };
  if (made) {
    return <Animated.View style={[styles.mask, { height: large, borderRadius: shape.extraLarge }, maskStyle]}>
      <Animated.View style={[{ width: large, height: large }, coverStyle]}>
        <ZoomLink href={item.href} preview={item.preview}>
          <Pressable accessibilityRole="button" accessibilityLabel={label} onLongPress={open} unstable_pressDelay={listPressDelay}
            android_ripple={{ color: withAlpha('#FFFFFF', state.pressed * 1.6), foreground: true }}
            style={styles.item}>
            <View style={item.dim && styles.dimArt}><MadeCover made={made} size={large} radius={0} nameless /></View>
          </Pressable>
        </ZoomLink>
      </Animated.View>
      {madeName(large, labelStyle)}
      {madeName(medium, compactStyle)}
      {menu.sheet}
    </Animated.View>;
  }
  return <Animated.View style={[styles.mask, { height: large, borderRadius: shape.extraLarge }, maskStyle]}>
    <Animated.View style={[{ width: large, height: large }, coverStyle]}>
      <ZoomLink href={item.href} preview={item.preview}>
        <Pressable accessibilityRole="button" accessibilityLabel={label} onLongPress={open} unstable_pressDelay={listPressDelay}
          android_ripple={{ color: withAlpha('#FFFFFF', state.pressed * 1.6), foreground: true }}
          style={styles.item}>
          {/* Offline, the art dims and the title over it keeps its scrim and full contrast. */}
          <View style={item.dim && styles.dimArt}><CollectionCover item={item} size={large} radius={0} /></View>
          <LinearGradient pointerEvents="none" colors={scrim} locations={scrimStops} style={styles.scrim} />
          <Animated.View pointerEvents="none" style={[styles.label, labelStyle]}>
            <Text variant="titleMediumEmphasized" color="#FFFFFF" numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.85}
              maxFontSizeMultiplier={displayFontScale}>{item.title}</Text>
            {item.subtitle ? <Text variant="bodySmall" color="rgba(255,255,255,0.86)" numberOfLines={1} maxFontSizeMultiplier={displayFontScale}>{item.subtitle}</Text> : null}
          </Animated.View>
        </Pressable>
      </ZoomLink>
    </Animated.View>
    {/* The medium item's title: on the mask's start edge (not the cover's), at the medium width, so it is never cut. */}
    <Animated.View pointerEvents="none" style={[styles.compact, { width: medium - 24 }, compactStyle]}>
      {compact.lead ? <Text variant="labelMedium" color="rgba(255,255,255,0.86)" numberOfLines={1} maxFontSizeMultiplier={displayFontScale}>{compact.lead}</Text> : null}
      <Text variant="titleSmallEmphasized" color="#FFFFFF" numberOfLines={3} adjustsFontSizeToFit minimumFontScale={0.8}
        maxFontSizeMultiplier={displayFontScale}>{compact.name}</Text>
    </Animated.View>
    {menu.sheet}
  </Animated.View>;
});

const styles = StyleSheet.create({
  mask: { position: 'absolute', top: 0, left: 0, overflow: 'hidden' },
  item: { flex: 1 },
  dimArt: { opacity: unavailableOpacity },
  scrim: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '72%' },
  label: { position: 'absolute', left: 16, right: 16, bottom: 14, gap: 2 },
  compact: { position: 'absolute', left: 12, bottom: 12 },
  madeName: { position: 'absolute' },
});
