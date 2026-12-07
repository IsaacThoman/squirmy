import { LinearGradient } from 'expo-linear-gradient';
import { memo, useMemo } from 'react';
import { Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import Animated, { Extrapolation, interpolate, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { displayFontScale } from '../fontScale';
import { Text, gutter, haptics, listPressDelay, shape, state, withAlpha } from '../material';
import { useMenuSheet } from '../MenuSheet';
import { unavailableOpacity } from '../theme';
import type { RowAction } from './BrowseControls';
import { carouselKeylines, carouselPlace, carouselScrollRange, type CarouselKeylines } from './carouselKeylines';
import { useCollectionActions } from './collectionActions';
import { collectionLabel } from './collectionLabel';
import { CollectionCover, useCollectionDim, type Collection } from './shared';
import { ZoomLink } from './ZoomLink';

/** The large item's preferred width: about half a phone's width, as Compose's multi-browse default suggests. */
const preferredLarge = 190;
const scrim = ['rgba(0,0,0,0)', 'rgba(0,0,0,0.62)'] as const;

/**
 * Made for you on Android: a Material 3 Expressive multi-browse carousel (`carouselKeylines`).
 * A large item leads, a medium and a small one peek after it, and each item's mask narrows
 * around the middle of its cover as it moves to a smaller place, on the UI thread from the
 * scroll, with nothing re-rendered. Its title sits on the cover and fades as its mask narrows,
 * so no peek shows a clipped word. A fling steps one item at a time. Long press opens its menu.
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
  const { large, medium } = keylines;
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
  const labelStyle = useAnimatedStyle(() => {
    const { width } = carouselPlace(keylines, index, scrollX.value, range);
    return { opacity: interpolate(width, [medium, large], [0, 1], Extrapolation.CLAMP) };
  });
  const open = actions.length ? () => { haptics.longPress(); menu.open(item.title, actions); } : undefined;
  const label = collectionLabel(item);
  return <Animated.View style={[styles.mask, { height: large, borderRadius: shape.extraLarge }, maskStyle]}>
    <Animated.View style={[{ width: large, height: large }, coverStyle]}>
      <ZoomLink href={item.href} preview={item.preview}>
        <Pressable accessibilityRole="button" accessibilityLabel={label} onLongPress={open} unstable_pressDelay={listPressDelay}
          android_ripple={{ color: withAlpha('#FFFFFF', state.pressed * 1.6), foreground: true }}
          style={item.dim ? styles.dimItem : styles.item}>
          <CollectionCover item={item} size={large} radius={0} />
          <LinearGradient pointerEvents="none" colors={scrim} style={styles.scrim} />
          <Animated.View pointerEvents="none" style={[styles.label, labelStyle]}>
            <Text variant="titleMediumEmphasized" color="#FFFFFF" numberOfLines={2} maxFontSizeMultiplier={displayFontScale}>{item.title}</Text>
            {item.subtitle ? <Text variant="bodySmall" color="rgba(255,255,255,0.82)" numberOfLines={1} maxFontSizeMultiplier={displayFontScale}>{item.subtitle}</Text> : null}
          </Animated.View>
        </Pressable>
      </ZoomLink>
    </Animated.View>
    {menu.sheet}
  </Animated.View>;
});

const styles = StyleSheet.create({
  mask: { position: 'absolute', top: 0, left: 0, overflow: 'hidden' },
  item: { flex: 1 },
  // One style, not an array: the link hands its child's style to a Slot, which drops arrays.
  dimItem: { flex: 1, opacity: unavailableOpacity },
  scrim: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '55%' },
  label: { position: 'absolute', left: 16, right: 16, bottom: 14, gap: 2 },
});
