import { createContext, use, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { interpolate, interpolateColor, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, type AnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { displayFontScale } from '../../fontScale';
import { useM3Colors } from '../MaterialTheme';
import { appBar, gutter, minTouchTarget } from '../tokens';
import { IconButton } from './IconButton';
import { Text } from './Text';

/**
 * The scroll position a top app bar follows, and the handler for the scroll view under it
 * (`Animated.ScrollView`, `Animated.FlatList`, `FlashList` through `Animated.createAnimatedComponent`).
 * Both run on the UI thread: scrolling re-renders nothing.
 */
export function useAppBarScroll() {
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler(event => {
    scrollY.value = event.contentOffset.y;
  });
  return { scrollY, onScroll };
}

export type AppBarAction = { icon: string; accessibilityLabel: string; onPress: () => void; selected?: boolean };

/**
 * A top app bar, pinned under the status bar (it draws the status bar's inset itself; pages are
 * edge to edge). `small` shows the title in the bar. `medium` and `large` are Expressive's
 * flexible bars: their big title is `AppBarTitle`, the first thing in the scroll view, so it
 * scrolls away with the content at no cost, and the bar's own small title fades in as it goes.
 * The bar is transparent over the page at the top and turns `surfaceContainer` once content
 * scrolls under it (M3's scrolled state), interpolated on the UI thread from `scrollY`.
 */
const noActions: readonly AppBarAction[] = [];

export function TopAppBar({ title, subtitle, variant = 'small', scrollY, navigation, actions = noActions, trailing, style, transparent = false, filled = false, fillColor, fillAt, collapseAt: titleAt, overArt = false }: {
  title: string;
  /** A line under a small bar's title: what a contextual bar is working on (the playlist being reordered). */
  subtitle?: string;
  variant?: 'small' | 'medium' | 'large';
  scrollY?: SharedValue<number>;
  /** The leading button: Back (`arrow.left`, the default) or a close (`xmark`). */
  navigation?: { icon?: string; accessibilityLabel: string; onPress: () => void };
  actions?: readonly AppBarAction[];
  /** Anything else at the end (an avatar button). */
  trailing?: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Never fill, as over a cover's colours where the page draws its own edge. */
  transparent?: boolean;
  /** Always filled, whatever the scroll: a contextual bar (a playlist being reordered). */
  filled?: boolean;
  /** The colour it fills with, `surfaceContainer` by default: a page in a cover's colours fills with its own top colour. */
  fillColor?: string;
  /** The scroll offset at which it fills, where that comes before `collapseAt` (content going under it at once). */
  fillAt?: number;
  /**
   * A small bar over a page with its own big title (an album's, under its cover): the scroll
   * offset at which that title has gone under the bar, where the bar fills and shows its title.
   */
  collapseAt?: number;
  /**
   * Over a picture (an artist's hero): every button is a tonal icon button, a 40 dp circle in
   * `secondaryContainer` behind it (Back, and each of `actions` and the buttons in `trailing`
   * through `BarButtonBacking`), opaque so a bright or busy picture never swallows it. The
   * containers fade as the bar fills, which then backs the buttons itself.
   */
  overArt?: boolean;
}) {
  const colors = useM3Colors();
  const { top } = useSafeAreaInsets();
  const collapseAt = titleAt !== undefined ? titleAt : variant === 'large' ? appBar.large - appBar.small : variant === 'medium' ? appBar.medium - appBar.small : 0;
  const fill = useAnimatedStyle(() => {
    const y = scrollY?.value ?? 0;
    const at = fillAt ?? collapseAt;
    const scrolled = filled ? 1 : interpolate(y, [Math.max(0, at - 8), at + 8], [0, 1], 'clamp');
    const fill = fillColor ?? colors.surfaceContainer;
    return { backgroundColor: transparent ? 'transparent' : interpolateColor(scrolled, [0, 1], [`${fill.slice(0, 7)}00`, fill]) };
  });
  const backing = useAnimatedStyle(() => {
    const y = scrollY?.value ?? 0;
    const at = fillAt ?? collapseAt;
    return { opacity: filled ? 0 : interpolate(y, [Math.max(0, at - 8), at + 8], [1, 0], 'clamp') };
  });
  const backingColor = colors.secondaryContainer;
  const smallTitle = useAnimatedStyle(() => {
    if (filled || (variant === 'small' && titleAt === undefined)) return { opacity: 1 };
    const y = scrollY?.value ?? 0;
    // A page's own title (`collapseAt`) hands over to the bar's as the bar fills, so it never sits
    // over the artwork; Material's collapsed title otherwise comes in late and quickly (its TopTitleAlphaEasing).
    if (titleAt !== undefined) return { opacity: interpolate(y, [Math.max(0, collapseAt - 8), collapseAt + 8], [0, 1], 'clamp') };
    return { opacity: interpolate(y, [collapseAt * 0.6, collapseAt], [0, 1], 'clamp') };
  });
  return <Animated.View style={[styles.bar, { paddingTop: top, height: top + appBar.small }, fill, style]}>
    {navigation
      ? <View style={styles.slot}>
        {overArt && <Animated.View pointerEvents="none" style={[styles.circle, { backgroundColor: backingColor }, backing]} />}
        <IconButton icon={navigation.icon ?? 'arrow.left'} accessibilityLabel={navigation.accessibilityLabel} onPress={navigation.onPress}
          color={overArt ? colors.onSecondaryContainer : colors.onSurface} />
      </View>
      : <View style={styles.inset} />}
    <Animated.View style={[styles.titleSlot, smallTitle]}>
      {/* The collapsed form of a page's emphasized title keeps its emphasis; a plain bar's title (and a contextual bar's) is regular. */}
      <Text variant={filled || (variant === 'small' && titleAt === undefined) ? 'titleLarge' : 'titleLargeEmphasized'} numberOfLines={1} maxFontSizeMultiplier={displayFontScale} accessibilityRole="header" style={styles.singleLine}
        accessibilityElementsHidden={!filled && (variant !== 'small' || titleAt !== undefined)} importantForAccessibility={filled || (variant === 'small' && titleAt === undefined) ? 'auto' : 'no-hide-descendants'}>{title}</Text>
      {subtitle ? <Text variant="labelMedium" color={colors.onSurfaceVariant} numberOfLines={1} maxFontSizeMultiplier={displayFontScale} style={styles.singleLine}>{subtitle}</Text> : null}
    </Animated.View>
    <BackingContext value={overArt ? { style: backing, color: backingColor } : null}>
      <View style={styles.actions}>
        {actions.map(action => <View key={action.icon} style={styles.slot}>
          <BarButtonBacking />
          <IconButton icon={action.icon} accessibilityLabel={action.accessibilityLabel} onPress={action.onPress} selected={action.selected}
            color={overArt && !action.selected ? colors.onSecondaryContainer : undefined} />
        </View>)}
        {trailing}
      </View>
    </BackingContext>
  </Animated.View>;
}

const BackingContext = createContext<{ style: AnimatedStyle<ViewStyle>; color: string } | null>(null);

/**
 * The tonal container behind one of a top app bar's buttons while the bar is over a picture
 * (`overArt`), fading as the bar fills; nothing otherwise. A button in the bar's `trailing` puts
 * it first in its 48 dp slot (centred), under the button.
 */
/** Whether the bar's buttons are over a picture, on tonal containers: their glyphs then take `onSecondaryContainer`. */
export function useBarOverArt(): boolean {
  return use(BackingContext) !== null;
}

export function BarButtonBacking() {
  const backing = use(BackingContext);
  if (!backing) return null;
  return <Animated.View pointerEvents="none" style={[styles.circle, { backgroundColor: backing.color }, backing.style]} />;
}

/**
 * The expanded title of a `medium` or `large` top app bar, placed first in the scroll view
 * (its top padding leaves room for the bar). `large` uses displaySmall, `medium` headlineMedium;
 * a subtitle goes under it.
 */
export function AppBarTitle({ title, subtitle, variant = 'large', style }: {
  title: string;
  subtitle?: string;
  variant?: 'medium' | 'large';
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useM3Colors();
  const { top } = useSafeAreaInsets();
  const expanded = variant === 'large'
    ? (subtitle ? appBar.largeWithSubtitle : appBar.large)
    : (subtitle ? appBar.mediumWithSubtitle : appBar.medium);
  return <View style={[styles.expanded, { paddingTop: top + appBar.small, minHeight: top + expanded, paddingBottom: variant === 'large' ? 20 : 16 }, style]}>
    <Text variant={variant === 'large' ? 'displaySmallEmphasized' : 'headlineMediumEmphasized'} accessibilityRole="header"
      maxFontSizeMultiplier={displayFontScale} numberOfLines={3}>{title}</Text>
    {subtitle ? <Text variant={variant === 'large' ? 'titleMedium' : 'labelLarge'} color={colors.onSurfaceVariant} numberOfLines={2}>{subtitle}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', left: 0, right: 0, top: 0, zIndex: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: appBar.padding },
  inset: { width: gutter - appBar.padding },
  titleSlot: { flex: 1, paddingHorizontal: 4 },
  // Center the actual capped glyphs, even when the system's line-height scale is larger.
  singleLine: { lineHeight: undefined, includeFontPadding: false },
  actions: { flexDirection: 'row', alignItems: 'center' },
  slot: { minWidth: minTouchTarget, minHeight: minTouchTarget, alignItems: 'center', justifyContent: 'center' },
  circle: { position: 'absolute', width: 40, height: 40, borderRadius: 20 },
  expanded: { paddingHorizontal: gutter, justifyContent: 'flex-end', gap: 4 },
});
