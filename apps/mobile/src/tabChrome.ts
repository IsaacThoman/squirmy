import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { Dimensions, Platform, useWindowDimensions } from 'react-native';
import { initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';

/** Whether the tabs are the system's floating glass bar, with the mini-player as its accessory. */
export function usesNativeTabs(): boolean {
  return Platform.OS === 'ios' && isLiquidGlassAvailable();
}

/**
 * The glass tab bar and the mini-player above it, measured from the top of the home
 * indicator's inset to the top of the mini-player. Neither grows with Dynamic Type: the tab
 * bar shows large labels in a popover instead, and the accessory has a fixed height. On iPad
 * the tab bar is at the top of the screen and only the mini-player is down here.
 */
const nativeChromeHeight = Platform.OS === 'ios' && Platform.isPad ? 64 : 105;
/** Room left between a page's last row and the top of the mini-player. */
const clearance = 16;
/** The floating mini-player and the opaque tab bar of older systems and Android. */
const fallbackInset = 155;

/**
 * What the tab bar and mini-player cover at the bottom of a page: `contentInset` is the
 * padding a scrolling page needs for its last row to clear them.
 */
export function useTabChrome(): { contentInset: number } {
  const insets = useSafeAreaInsets();
  if (!usesNativeTabs()) return { contentInset: fallbackInset };
  // Inside a native tab the safe area already takes in the tab bar, so measure from the
  // screen's own inset, the home indicator's. The app is portrait only, so it holds.
  const bottom = initialWindowMetrics?.insets.bottom ?? insets.bottom;
  return { contentInset: bottom + nativeChromeHeight + clearance };
}

/** The pushed pages' floating buttons: the back button and the round buttons beside it. */
const navButtonHeight = 44;

function useBrowseWindow() {
  const { top } = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const screen = Dimensions.get('screen');
  const windowed = Platform.OS === 'ios' && Platform.isPad && usesNativeTabs()
    && (width < screen.width || height < screen.height);
  // Window controls draw over the first row without contributing to the window's safe area.
  return { top: windowed ? Math.max(top, navButtonHeight) : top, windowed };
}

export function useBrowseTopInset(): number {
  return useBrowseWindow().top;
}

/**
 * Where a pushed page's floating buttons go: `top` is the top of their row.
 *
 * On iPad the glass tab bar floats at the top of the page, inside its safe area. The buttons then
 * sit in the tab bar's row (`inTabBar`), at either side of it, as a system navigation bar's do
 * there, and the page keeps no room for them over its content. Elsewhere they float `gap` under
 * the safe area.
 */
export function useFloatingNav(gap: number): { top: number; contentTop: number; inTabBar: boolean } {
  const { top, windowed } = useBrowseWindow();
  // The status bar's inset. Inside a native tab the safe area also takes in a tab bar at the top.
  const statusBar = initialWindowMetrics?.insets.top ?? top;
  // None in a narrow window, where an iPad puts the tab bar at the bottom.
  const tabBar = top - statusBar;
  if (!windowed && Platform.OS === 'ios' && Platform.isPad && usesNativeTabs() && tabBar >= navButtonHeight) {
    // The tab bar's glass starts right under the status bar and is as tall as the buttons.
    return { top: statusBar, contentTop: top, inTabBar: true };
  }
  return { top: top + gap, contentTop: top, inTabBar: false };
}
