import { createContext, useContext } from 'react';
import { useWindowDimensions } from 'react-native';

/**
 * The width a page's content has, where a part of it lays out in less than the window (the song
 * column beside a collection's header). Without a provider it is the window's.
 */
export const ContentWidth = createContext<number | null>(null);

export function useContentWidth(): number {
  const window = useWindowDimensions().width;
  return useContext(ContentWidth) ?? window;
}

/**
 * Inside a page section whose short song list may spread into columns in a wide window (an
 * artist's top songs, as Apple Music's grid of them): `SongList` on iOS reads it.
 */
export const SpreadSongs = createContext(false);
