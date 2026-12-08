import { LinearGradient } from 'expo-linear-gradient';
import { Tabs, type BottomTabBarProps } from 'expo-router/tabs';
import { useEffect, useMemo } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Reanimated, { useAnimatedStyle, useSharedValue, withTiming, Easing as ReanimatedEasing } from 'react-native-reanimated';
import { MiniPlayer } from '../../MiniPlayer';
import Player from '../../Player';
import { PlayerErrorBoundary } from '../../player/PlayerError';
import { NavigationBar, type NavigationItem } from '../components/NavigationBar';
import { useM3Colors } from '../MaterialTheme';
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

/**
 * Android's tabs: expo-router's JS tabs with Material's navigation bar and a floating mini-player
 * over the pages (see `BottomChrome`). The pages run to the bottom edge, under the chrome, and pad
 * their last row clear of it (`useTabChrome`).
 */
export function MaterialTabs({ tabs }: { tabs: readonly MaterialTab[] }) {
  const colors = useM3Colors();
  return <View style={[styles.root, { backgroundColor: colors.surface }]}>
    <Tabs
      tabBar={props => <BottomChrome {...props} tabs={tabs} />}
      screenOptions={{ headerShown: false, ...fadeThrough }}>
      {tabs.map(tab => <Tabs.Screen key={tab.route} name={tab.route} options={{ title: tab.label }} />)}
    </Tabs>
    {/*
      Now Playing covers the tabs from here rather than from the root layout (as on iOS), so the
      sheets the root stack presents (the device picker, a song's menu) show over it.
    */}
    <PlayerErrorBoundary><Player /></PlayerErrorBoundary>
  </View>;
}

const [e1, e2, e3, e4] = motion.easing.standard;
const recolour = { duration: motion.duration.medium4, easing: ReanimatedEasing.bezier(e1, e2, e3, e4) };

/** A colour that eases into a new one (a new scheme's), on the UI thread. */
function useEasedColor(color: string) {
  const value = useSharedValue(color);
  useEffect(() => {
    value.set(withTiming(color, recolour));
  }, [color, value]);
  return useAnimatedStyle(() => ({ backgroundColor: value.get() }));
}

/** The page's fade into the navigation bar: eased, so it starts unseen and is solid where the bar begins. */
const fadeStops = [0, 0.3, 0.55, 0.8, 1] as const;
const fadeAlphas = [0, 0.24, 0.6, 0.88, 1] as const;

/**
 * The bottom chrome, over the pages: the navigation bar on the app's scheme (it never takes a
 * page's or a song's colours, so it never changes colour as pages come and go), and the
 * mini-player floating `gap` above it, a card with full corners and elevation, in the app's
 * scheme too (Now Playing grows out of it into the song's). Under the card the page fades into
 * the bar's colour, so rows go under the chrome rather than stopping at an edge; the fade and the
 * room beside and under the card take no touches.
 */
function BottomChrome({ state, emitter, navigateToTab, tabs }: BottomTabBarProps & { tabs: readonly MaterialTab[] }) {
  const colors = useM3Colors();
  const hidden = useBottomChromeHidden();
  const items = useMemo<NavigationItem[]>(() => tabs.map(tab => ({ key: tab.route, label: tab.label, icon: tab.icon })), [tabs]);
  const fade = useMemo(() => fadeAlphas.map(alpha => withAlpha(colors.surfaceContainer, alpha)) as unknown as readonly [string, string, ...string[]], [colors.surfaceContainer]);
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
  return <View pointerEvents="box-none" style={styles.chrome}>
    <View pointerEvents="box-none" style={styles.above}>
      <LinearGradient pointerEvents="none" colors={fade} locations={fadeStops} style={StyleSheet.absoluteFill} />
      <PlayingSongCard />
    </View>
    <NavigationBar items={items} selected={state.routes[state.index]?.name ?? ''} onSelect={press} onReselect={press} />
  </View>;
}

/**
 * The mini-player's card, in the app's scheme (Material You's on Android 12 and later), as the
 * navigation bar under it is: persistent chrome never takes a song's or a page's colours, so it
 * sits with every page. Only its progress line is the song's (`MiniPlayerContent`). Its fill
 * eases to a new scheme (a new wallpaper) on the UI thread.
 */
function PlayingSongCard() {
  const colors = useM3Colors();
  const fill = useEasedColor(colors.surfaceContainerHigh);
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
