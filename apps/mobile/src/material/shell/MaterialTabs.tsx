import { LinearGradient } from 'expo-linear-gradient';
import { useIsFocused } from 'expo-router';
import { Tabs, type BottomTabBarProps } from 'expo-router/tabs';
import { useCallback, useMemo } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import { MiniPlayer } from '../../MiniPlayer';
import Player from '../../Player';
import { layerAccess } from '../layerAccess';
import { usePlayerShown } from '../../player/visibility';
import { PlayerErrorBoundary } from '../../player/PlayerError';
import { NavigationBar, type NavigationItem } from '../components/NavigationBar';
import { useCrossFade, useEasedBackground } from '../easedColor';
import { ChromeScheme, useM3Colors } from '../MaterialTheme';
import { withAlpha } from '../scheme';
import { elevation, floatingMiniPlayer, motion } from '../tokens';
import { useBottomChromeHidden } from './bottomChrome';

export type MaterialTab = { route: string; label: string; icon: string };

const [x1, y1, x2, y2] = motion.easing.emphasized;

/**
 * Material's fade through between destinations, on the emphasized curve: the page being left
 * fades out, and only then does the new one fade and grow in from 92 %, so two pages' large
 * titles never show over each other. The emphasized curve covers the first half of the way in
 * about the first quarter of the time, so the outgoing page goes quickly and the incoming one
 * takes the rest, as Material times it (90 ms out, 210 ms in). Both are drawn on the tabs' own
 * `surface` (the root's fill). The hand-over is that steep part of the curve, about 0.07 of the
 * way per frame, so each page keeps a little opacity just past halfway: a frame there shows both
 * faintly (each at about a fifth) rather than only the surface, which read as a blank frame when
 * both reached 0 together. The navigator runs it on the native driver, so a busy JS thread does not
 * stall it.
 */
const fadeThrough = {
  animation: 'fade' as const,
  transitionSpec: {
    animation: 'timing' as const,
    config: { duration: motion.duration.medium2, easing: Easing.bezier(x1, y1, x2, y2) },
  },
  sceneStyleInterpolator: ({ current }: { current: { progress: Animated.Value } }) => ({
    sceneStyle: {
      opacity: current.progress.interpolate({ inputRange: [-1, -0.55, -0.45, -0.3, 0, 0.3, 0.45, 0.55, 1], outputRange: [0, 0, 0.35, 0.75, 1, 0.75, 0.35, 0, 0] }),
      transform: [{ scale: current.progress.interpolate({ inputRange: [-1, -0.48, 0, 0.48, 1], outputRange: [0.92, 0.92, 1, 0.92, 0.92] }) }],
    },
  }),
};

const tabScreenOptions = { headerShown: false, ...fadeThrough };

/**
 * Android's tabs: expo-router's JS tabs with Material's navigation bar and a floating mini-player
 * over the pages (see `BottomChrome`). The pages run to the bottom edge, under the chrome, and pad
 * their last row clear of it (`useTabChrome`).
 */
export function MaterialTabs({ tabs }: { tabs: readonly MaterialTab[] }) {
  const colors = useM3Colors();
  const focused = useIsFocused();
  const playerShown = usePlayerShown();
  const renderTabBar = useCallback((props: BottomTabBarProps) => <ChromeScheme><BottomChrome {...props} tabs={tabs} /></ChromeScheme>, [tabs]);
  return <View style={[styles.root, { backgroundColor: colors.surface }]} {...layerAccess(focused)} pointerEvents="box-none">
    <View style={styles.root} {...layerAccess(!playerShown)} pointerEvents="box-none">
      <Tabs
        tabBar={renderTabBar}
        screenOptions={tabScreenOptions}>
        {tabs.map(tab => <Tabs.Screen key={tab.route} name={tab.route} options={{ title: tab.label }} />)}
      </Tabs>
    </View>
    {/*
      Now Playing covers the tabs from here rather than from the root layout (as on iOS), so the
      sheets the root stack presents (the device picker, a song's menu) show over it.
    */}
    <PlayerErrorBoundary><Player /></PlayerErrorBoundary>
  </View>;
}

/**
 * The page's fade into the navigation bar: eased, so it starts unseen, and solid a few points above
 * the card's top (at `floatingMiniPlayer.fade` of the area's height, 0.47), so nothing of the page
 * shows at the card's rounded corners or in the gap under it.
 */
const fadeStops = [0, 0.18, 0.32, 0.4, 0.44, 1] as const;
const fadeAlphas = [0, 0.22, 0.62, 0.92, 1, 1] as const;
const fadeColors = (color: string) => fadeAlphas.map(alpha => withAlpha(color, alpha)) as unknown as readonly [string, string, ...string[]];

/**
 * The bottom chrome, over the pages, in the scheme of the screen in front (`ChromeScheme`): the
 * app's on Home, Library and Search, a collection page's on that page, never the playing song's.
 * The navigation bar, and the mini-player floating `gap` above it, a card with full corners and
 * elevation (Now Playing grows out of it into the song's scheme). Under the card the page fades
 * into the bar's colour, so rows go under the chrome rather than stopping at an edge; the fade and
 * the room beside and under the card take no touches. A new scheme eases in with the page
 * transition that brought it (`recolour`), the fade by cross-fading two gradients.
 */
function BottomChrome({ state, emitter, navigateToTab, tabs }: BottomTabBarProps & { tabs: readonly MaterialTab[] }) {
  const colors = useM3Colors();
  const hidden = useBottomChromeHidden();
  const items = useMemo<NavigationItem[]>(() => tabs.map(tab => ({ key: tab.route, label: tab.label, icon: tab.icon })), [tabs]);
  const fade = useCrossFade(colors.surfaceContainer);
  const under = useMemo(() => fadeColors(fade.under), [fade.under]);
  const over = useMemo(() => fadeColors(fade.over), [fade.over]);
  const press = (name: string) => {
    const route = state.routes.find(item => item.name === name);
    if (!route) return;
    const focused = state.routes[state.index]?.key === route.key;
    // Pressing the open tab again pops its stack to the top or scrolls its page up, as stock tabs do.
    const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
    if (!focused && !event.defaultPrevented) navigateToTab(route.key);
  };
  // A full-screen mode (reordering a playlist) has the screen to itself.
  if (hidden) return null;
  // Never flattened: the card's elevation must order it within the chrome only. Flattened, the
  // card became a sibling of Now Playing's overlay, and Android hands touches to the higher Z
  // first, so the hidden card under Now Playing took every native touch in its rectangle (the
  // volume slider's Compose view, which React Native's own hit testing does not cover).
  return <View collapsable={false} pointerEvents="box-none" style={styles.chrome}>
    <View pointerEvents="box-none" style={styles.above}>
      <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, fade.underOpacity]}>
        <LinearGradient colors={under} locations={fadeStops} style={StyleSheet.absoluteFill} />
      </Reanimated.View>
      <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, fade.overOpacity]}>
        <LinearGradient colors={over} locations={fadeStops} style={StyleSheet.absoluteFill} />
      </Reanimated.View>
      <PlayingSongCard />
    </View>
    <NavigationBar items={items} selected={state.routes[state.index]?.name ?? ''} onSelect={press} onReselect={press} />
  </View>;
}

/**
 * The mini-player's card, in the chrome's scheme as the navigation bar under it is: the page's on
 * a collection page, the app's (Material You's on Android 12 and later) elsewhere, never the
 * song's. Its fill eases to a new scheme on the UI thread.
 */
function PlayingSongCard() {
  const colors = useM3Colors();
  const fill = useEasedBackground(colors.surfaceContainerHigh);
  return <Reanimated.View style={[styles.card, fill]}>
    <MiniPlayer card={floatingMiniPlayer} />
  </Reanimated.View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  chrome: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  above: { height: floatingMiniPlayer.fade + floatingMiniPlayer.height + floatingMiniPlayer.gap, justifyContent: 'flex-end' },
  card: {
    height: floatingMiniPlayer.height,
    marginHorizontal: floatingMiniPlayer.margin,
    marginBottom: floatingMiniPlayer.gap,
    borderRadius: floatingMiniPlayer.radius,
    elevation: elevation.level2,
    overflow: 'hidden',
  },
});
