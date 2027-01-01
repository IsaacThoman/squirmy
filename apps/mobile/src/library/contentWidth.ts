import { createContext, useContext } from 'react';
import { Platform, useWindowDimensions } from 'react-native';
import type { EdgeInsets } from 'react-native-safe-area-context';

/** The live window insets, before the native tabs add their own safe area. */
export const TabWindowInsets = createContext<EdgeInsets | null>(null);

/**
 * The clock and vertical tabs can share one edge of the window. Constrain the list itself
 * as well as its tiles, so the last column, row actions and floating buttons agree on where
 * the page ends. Backgrounds still fill the window.
 */
export function useBrowseFrame() {
  const { width } = useWindowDimensions();
  const insets = useContext(TabWindowInsets);
  const safe = Platform.OS === 'ios' && !Platform.isTV ? insets : null;
  const marginLeft = safe?.left ?? 0;
  const marginRight = safe?.right ?? 0;
  return { width: width - marginLeft - marginRight, margins: { marginLeft, marginRight } };
}

export function useContentWidth(): number {
  return useBrowseFrame().width;
}

/**
 * Inside a page section whose short song list may spread into columns in a wide window (an
 * artist's top songs and Home's songs, as Apple Music's grid of them): `SongList` on iOS reads it.
 */
export const SpreadSongs = createContext(false);
