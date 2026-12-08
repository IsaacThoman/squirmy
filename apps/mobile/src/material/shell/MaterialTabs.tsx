import { LinearGradient } from 'expo-linear-gradient';
import { Tabs, type BottomTabBarProps } from 'expo-router/tabs';
import { useEffect, useMemo } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Reanimated, { useAnimatedStyle, useSharedValue, withTiming, Easing as ReanimatedEasing } from 'react-native-reanimated';
import { MiniPlayer } from '../../MiniPlayer';
import Player from '../../Player';
import { useCurrentTrack } from '../../playback';
import { PlayerErrorBoundary } from '../../player/PlayerError';
import { NavigationBar, type NavigationItem } from '../components/NavigationBar';
import { ContentScheme, useM3Colors } from '../MaterialTheme';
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
 * takes the rest, as Material times it (90 ms out, 210 ms in). Between them the frame shows the
 * tabs' own `surface` (the root's fill), which is what each page is drawn on, so nothing flashes.
 * The navigator runs it on the native driver, so a busy JS thread does not stall it.
 */
const fadeThrough = {
  animation: 'fade' as const,
  transitionSpec: {
    animation: 'timing' as const,
    config: { duration: motion.duration.medium2, easing: Easing.bezier(x1, y1, x2, y2) },
  },
  sceneStyleInterpolator: ({ current }: { current: { progress: Animated.Value } }) => ({
    sceneStyle: {
      opacity: current.progress.interpolate({ inputRange: [-1, -0.48, -0.3, 0, 0.3, 0.48, 1], outputRange: [0, 0, 0.6, 1, 0.6, 0, 0] }),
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

/** A colour that eases into a new one (the next song's), on the UI thread. */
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
 * mini-player floating `gap` above it, a card with full corners and elevation, in the playing
 * song's scheme as Now Playing (which grows out of it) is. Under the card the page fades into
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
 * The mini-player's card, in the playing song's scheme (the app's while nothing plays): its fill
 * eases to the next song's colour on the UI thread, and the scheme changes under it without
 * remounting it, so its cover never blanks.
 */
function PlayingSongCard() {
  const artwork = useCurrentTrack()?.album?.artwork;
  return <ContentScheme artwork={artwork}><Card /></ContentScheme>;
}

function Card() {
  const colors = useM3Colors();
  const fill = useEasedColor(colors.secondaryContainer);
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
