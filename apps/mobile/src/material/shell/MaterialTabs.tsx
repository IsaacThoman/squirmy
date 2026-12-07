import { Tabs, type BottomTabBarProps } from 'expo-router/tabs';
import { useMemo } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { MiniPlayer } from '../../MiniPlayer';
import Player from '../../Player';
import { PlayerErrorBoundary } from '../../player/PlayerError';
import { NavigationBar, type NavigationItem } from '../components/NavigationBar';
import { useM3Colors } from '../MaterialTheme';
import { dockedMiniPlayer, motion } from '../tokens';
import { useBottomChromeHidden } from './bottomChrome';

export type MaterialTab = { route: string; label: string; icon: string };

const [x1, y1, x2, y2] = motion.easing.emphasized;

/**
 * Material's fade through between destinations, on the emphasized curve: the page being left
 * fades out, and the new one fades and grows in from 92 %. The two overlap in the middle (each
 * is opaque for its nearer quarter of the way and gone for its farther one), so no frame shows
 * neither page, only the colour behind them, as a strict fade out and then in did. The navigator
 * runs it on the native driver, so a busy JS thread does not stall it.
 */
const fadeThrough = {
  animation: 'fade' as const,
  transitionSpec: {
    animation: 'timing' as const,
    config: { duration: motion.duration.medium2, easing: Easing.bezier(x1, y1, x2, y2) },
  },
  sceneStyleInterpolator: ({ current }: { current: { progress: Animated.Value } }) => ({
    sceneStyle: {
      opacity: current.progress.interpolate({ inputRange: [-1, -0.75, -0.25, 0.25, 0.75, 1], outputRange: [0, 0, 1, 1, 0, 0] }),
      transform: [{ scale: current.progress.interpolate({ inputRange: [-1, 0, 1], outputRange: [0.92, 1, 0.92] }) }],
    },
  }),
};

/**
 * Android's tabs: expo-router's JS tabs with Material's navigation bar and the docked
 * mini-player above it, as one block of `surfaceContainer` under the pages. The pages end
 * where the block starts, so nothing scrolls under it (see `useTabChrome`).
 */
export function MaterialTabs({ tabs }: { tabs: readonly MaterialTab[] }) {
  return <View style={styles.root}>
    <Tabs
      tabBar={props => <MaterialTabBar {...props} tabs={tabs} />}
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

function MaterialTabBar({ state, emitter, navigateToTab, tabs }: BottomTabBarProps & { tabs: readonly MaterialTab[] }) {
  const colors = useM3Colors();
  const hidden = useBottomChromeHidden();
  const items = useMemo<NavigationItem[]>(() => tabs.map(tab => ({ key: tab.route, label: tab.label, icon: tab.icon })), [tabs]);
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
  return <View style={{ backgroundColor: colors.surfaceContainer }}>
    <View style={[styles.mini, { backgroundColor: colors.surfaceContainerHighest }]}>
      <MiniPlayer docked={dockedMiniPlayer} />
    </View>
    <NavigationBar items={items} selected={state.routes[state.index]?.name ?? ''} onSelect={press} onReselect={press} />
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  mini: {
    height: dockedMiniPlayer.height,
    marginHorizontal: dockedMiniPlayer.margin,
    marginTop: dockedMiniPlayer.margin,
    borderRadius: dockedMiniPlayer.radius,
    overflow: 'hidden',
  },
});
