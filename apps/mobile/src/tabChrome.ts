import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { createContext, useContext } from 'react';
import { Dimensions, Platform, useWindowDimensions } from 'react-native';
import { initialWindowMetrics, useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context';
import { floatingMiniPlayer, navigationBar } from './material/tokens';

/** The live window insets, before the native tabs add their own safe area. */
export const TabWindowInsets = createContext<EdgeInsets | null>(null);

/** Whether the tabs are the system's floating glass bar, with the mini-player as its accessory. */
export function usesNativeTabs(): boolean {
  return Platform.OS === 'ios' && isLiquidGlassAvailable();
}

/**
 * The widest the mini-player gets; past it, as in a wide iPad window, it stays centered. The
 * system's accessory takes the same number from the `react-native-screens` patch.
 */
export const miniPlayerMaxWidth = 600;

/**
 * The glass tab bar and the mini-player above it, measured from the top of the home
 * indicator's inset to the top of the mini-player. Neither grows with Dynamic Type: the tab
 * bar shows large labels in a popover instead, and the accessory has a fixed height.
 */
const nativeBottomTabsHeight = 105;
const nativeAccessoryHeight = 64;
/** Room left between a page's last row and the top of the mini-player. */
export const clearance = 16;
/** The floating mini-player and the opaque tab bar of older iOS systems. */
const fallbackInset = 155;

/**
 * What the tab bar and mini-player cover at the bottom of a page: `contentInset` is the
 * padding a scrolling page needs for its last row to clear them.
 */
export function useTabChrome(): { contentInset: number } {
  const insets = useSafeAreaInsets();
  const windowInsets = useContext(TabWindowInsets) ?? initialWindowMetrics?.insets ?? insets;
  // Android's navigation bar and the mini-player floating over it cover the foot of the page.
  if (Platform.OS === 'android') {
    return { contentInset: insets.bottom + navigationBar.height + floatingMiniPlayer.gap + floatingMiniPlayer.height + clearance };
  }
  if (!usesNativeTabs()) return { contentInset: fallbackInset };
  // A wide iPad window has top tabs and only the mini-player at the bottom. When the
  // window narrows, the top safe area drops and the tabs move below the mini-player.
  const topTabs = Platform.OS === 'ios' && Platform.isPad && insets.top - windowInsets.top >= navButtonHeight;
  const chromeHeight = topTabs ? nativeAccessoryHeight : nativeBottomTabsHeight;
  return { contentInset: windowInsets.bottom + chromeHeight + clearance };
}

/** The pushed pages' floating buttons: the back button and the round buttons beside it. */
export const navButtonHeight = 44;
/** The room the system's tab bar, with its sidebar button, takes in the middle of the top row of a wide iPad window. */
const tabBarWidth = 330;

function useBrowseWindow() {
  const { top } = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const screen = Dimensions.get('screen');
  const windowed = Platform.OS === 'ios' && Platform.isPad && usesNativeTabs()
    && (width < screen.width || height < screen.height);
  // Window controls draw over the first row without contributing to the window's safe area.
  return { top: windowed ? Math.max(top, navButtonHeight) : top, width, windowed };
}

/**
 * Where a pushed page's floating buttons go: `top` is the top of their row.
 *
 * On iPad the glass tab bar floats at the top of the page, inside its safe area. The buttons then
 * sit in the tab bar's row (`inTabBar`), at either side of it, as a system navigation bar's do
 * there, and the page keeps no room for them over its content. Elsewhere they float `gap` under
 * the safe area. `contentTop` is where the page's content starts without them, and `side` the
 * width either side of the tabs.
 */
export function useFloatingNav(gap: number): { top: number; contentTop: number; inTabBar: boolean; side: number } {
  const { top, width, windowed } = useBrowseWindow();
  const side = (width - tabBarWidth) / 2;
  // The status bar's inset. Inside a native tab the safe area also takes in a tab bar at the top.
  const statusBar = initialWindowMetrics?.insets.top ?? top;
  // None in a narrow window, where an iPad puts the tab bar at the bottom.
  const tabBar = top - statusBar;
  if (!windowed && Platform.OS === 'ios' && Platform.isPad && usesNativeTabs() && tabBar >= navButtonHeight) {
    // The tab bar's glass starts right under the status bar and is as tall as the buttons.
    return { top: statusBar, contentTop: top, inTabBar: true, side };
  }
  return { top: top + gap, contentTop: top, inTabBar: false, side };
}

/**
 * How far a docked iPad sidebar reaches over a tab's page: the system lays the page out under it,
 * the whole window wide, and says so in the page's leading safe area. Zero with the tab bar at the
 * top, and with the sidebar over the page as a portrait window shows it, where it adds no inset.
 */
export function useSidebarInset(): number {
  const insets = useSafeAreaInsets();
  const windowInsets = useContext(TabWindowInsets);
  if (Platform.OS !== 'ios' || !Platform.isPad || !windowInsets || !usesNativeTabs()) return 0;
  return Math.max(0, insets.left - windowInsets.left);
}

