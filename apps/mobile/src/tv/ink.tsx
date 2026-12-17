import { createContext, createElement, useContext, type ReactNode } from 'react';
import { artworkText } from '@squirmy/client-core';
import { colors } from './theme';

/** The text colours that change over a cover's backdrop (`ArtworkBackdrop`). */
export type Ink = {
  text: string;
  secondary: string;
  tertiary: string;
  /** A shelf's title. */
  sectionTitle: string;
  /** The song playing. */
  accent: string;
  liked: string;
};

/** On the TV's neutral page. */
export const plainInk: Ink = {
  text: colors.text,
  secondary: colors.secondary,
  tertiary: colors.tertiary,
  sectionTitle: colors.sectionTitle,
  accent: colors.text,
  liked: colors.liked,
};

/**
 * Over a cover's backdrop: the phone's dark artwork palette (client-core's `artworkText`), white at
 * Apple's opacities. The page's tinted grays and the violet accent would read as a second
 * colour against the cover's, so the song playing is white there too.
 */
export const artworkInk: Ink = {
  text: artworkText.dark.text,
  secondary: artworkText.dark.muted,
  tertiary: artworkText.dark.quiet,
  sectionTitle: colors.sectionTitle,
  accent: artworkText.dark.nowPlaying,
  liked: colors.liked,
};

const OnArtwork = createContext(false);

/** Marks what it wraps as drawn over a cover's backdrop: `useInk` and ink styles there take `artworkInk`. */
export function ArtworkSurface({ children }: { children: ReactNode }) {
  return createElement(OnArtwork.Provider, { value: true }, children);
}

export function useInk(): Ink {
  return useContext(OnArtwork) ? artworkInk : plainInk;
}

/** Styles made once for each ink, as the phone's `createThemedStyles` makes them for each palette. */
export function createInkStyles<T>(create: (ink: Ink) => T): () => T {
  const plain = create(plainInk);
  const artwork = create(artworkInk);
  return function useInkStyles() {
    return useContext(OnArtwork) ? artwork : plain;
  };
}
