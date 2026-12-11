import { createContext } from 'react';
import { useWindowDimensions } from 'react-native';

/** The width a page's content lays out in: the window's, every page filling it to its gutters. */
export function useContentWidth(): number {
  return useWindowDimensions().width;
}

/**
 * Inside a page section whose short song list may spread into columns in a wide window (an
 * artist's top songs and Home's songs, as Apple Music's grid of them): `SongList` on iOS reads it.
 */
export const SpreadSongs = createContext(false);
