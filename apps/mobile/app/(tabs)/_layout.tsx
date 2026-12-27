import { BlurView } from 'expo-blur';
import { Tabs } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { useMemo } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSharedPagePrefetch } from '../../src/data/queries';
import { useAvailabilityFlags } from '../../src/downloads/DownloadsProvider';
import { MiniPlayer } from '../../src/MiniPlayer';
import { minimizeBehavior, useTabBarMinimizes } from '../../src/tabBarMinimize';
import { useTabBarHidden } from '../../src/tabBarHidden';
import { miniPlayerMaxWidth, TabWindowInsets, usesNativeTabs } from '../../src/tabChrome';
import { useColors } from '../../src/theme';
import { Icon } from '../../src/ui';

const tabs = [
  { route: '(home)', label: 'Home', icon: 'music.note.house' },
  { route: '(library)', label: 'Library', icon: 'music.note.list' },
  { route: '(search)', label: 'Search', icon: 'magnifyingglass' },
] as const;

// Android's Material tabs, loaded only there.
const MaterialTabs: typeof import('../../src/material/shell/MaterialTabs').MaterialTabs | null = Platform.OS === 'android'
  ? require('../../src/material/shell/MaterialTabs').MaterialTabs
  : null;

function Accessory() {
  return <MiniPlayer native compact={NativeTabs.BottomAccessory.usePlacement() === 'inline'} />;
}

export default function TabLayout() {
  // Tiles start loading their page as a finger lands on them (`ZoomLink`); register once for all tabs.
  useSharedPagePrefetch(useAvailabilityFlags());
  if (MaterialTabs) return <MaterialTabs tabs={tabs} />;
  if (!usesNativeTabs()) return <FallbackTabs />;
  return <NativeTabLayout />;
}

function NativeTabLayout() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const minimizes = useTabBarMinimizes();
  // Hidden while a playlist is reordered (src/tabBarHidden.ts).
  const hidden = useTabBarHidden();
  const labelStyle = useMemo(() => ({ color: colors.muted }), [colors.muted]);

  return (
    <TabWindowInsets.Provider value={insets}>
      {/* When enabled (off by default), the bar shrinks as a page scrolls down, and the mini-player moves in beside it.
          On iPad the three tabs stay a bar at the top of the window, with no sidebar: a sidebar of three
          entries took a third of a landscape window, and closing it left the pages laid out for it.
          `false`, not left out: left out, the system may still choose a sidebar (UITabBarController's automatic mode). */}
      <NativeTabs tintColor={colors.accent} labelStyle={labelStyle} minimizeBehavior={minimizeBehavior(minimizes)} hidden={hidden}
        sidebarAdaptable={false}>
        {/* Gone with the tab bar while a list is edited: alone it would still float over the rows' handles. */}
        {!hidden && <NativeTabs.BottomAccessory><Accessory /></NativeTabs.BottomAccessory>}
        <NativeTabs.Trigger name="(home)" disableAutomaticContentInsets>
          <NativeTabs.Trigger.Icon sf={{ default: 'music.note.house', selected: 'music.note.house.fill' }} />
          <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="(library)" disableAutomaticContentInsets>
          <NativeTabs.Trigger.Icon sf="music.note.list" />
          <NativeTabs.Trigger.Label>Library</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
        {/* The system's search tab with a landing page (genres, recently viewed): selecting it shows
            the page with its field at the top, unfocused, and keeps the tab in the bar (iOS 27). */}
        <NativeTabs.Trigger name="(search)" role="search" disableAutomaticSearchActivation disableAutomaticContentInsets disableScrollToTop>
          <NativeTabs.Trigger.Label>Search</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
      </NativeTabs>
    </TabWindowInsets.Provider>
  );
}

function FallbackTabs() {
  const colors = useColors();
  const { bottom } = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const side = Math.max(14, (width - miniPlayerMaxWidth) / 2);
  return (
    <View style={styles.root}>
      <Tabs screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.stroke },
        tabBarLabelStyle: styles.label,
        tabBarHideOnKeyboard: true,
      }}>
        {tabs.map(tab => <Tabs.Screen key={tab.route} name={tab.route} options={{
          title: tab.label,
          tabBarIcon: ({ color, size }) => <Icon name={tab.icon} color={color} size={size} />,
        }} />)}
      </Tabs>
      <BlurView tint="systemMaterial" intensity={50} style={[styles.floating, {
        left: side, right: side, bottom: 69 + bottom, borderColor: colors.stroke, backgroundColor: colors.floating,
      }]}>
        <MiniPlayer />
      </BlurView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  label: { fontSize: 11, fontWeight: '600' },
  floating: { position: 'absolute', height: 60, borderRadius: 30, overflow: 'hidden', borderWidth: 1 },
});
