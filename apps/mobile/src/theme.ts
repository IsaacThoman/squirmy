import { createContext, createElement, useContext, type ReactNode } from 'react';
import { Platform, useColorScheme } from 'react-native';
import { artworkText } from '@squirmy/client-core';
import { fadedArtOpacity, fadedText } from './faded';

const base = {
  dark: {
    background: Platform.OS === 'ios' ? '#000000' : '#111014',
    surface: '#24212B',
    sheet: '#201C29',
    text: '#F5F2FF',
    muted: '#A9A2B4',
    quiet: '#938B9F',
    accent: '#CBC1FF',
    danger: '#FF8F87',
    onAccent: '#19142B',
    stroke: '#FFFFFF22',
    // The unfilled part of a slider: at least 3:1 against Now Playing's backdrop and the sheets, so the control shows before any of it is filled.
    sliderTrack: '#7A7484',
    overlay: '#FFFFFF0D',
    // An off toggle on a translucent backdrop, such as the queue's Shuffle, Repeat and Autoplay.
    chip: '#FFFFFF24',
    selection: '#CBC1FF1F',
    grabber: '#FFFFFF66',
    draggedRow: '#332A49',
    floating: '#282333D9',
    albumTint: 0.38,
    fadedTitle: fadedText.dark.title,
    fadedCredit: fadedText.dark.credit,
    // Swipe actions on song and queue rows: Play next and Add to queue. White glyphs sit on them in both appearances.
    swipeNext: '#8071D4',
    swipeQueue: '#3D826D',
    // What marks the song playing in a list: the waveform beside its title.
    nowPlaying: '#CBC1FF',
  },
  light: {
    background: '#FFFFFF',
    surface: '#F0EDF5',
    sheet: '#F8F6FB',
    text: '#211B2D',
    muted: '#625A70',
    quiet: '#6C627A',
    accent: '#5B439E',
    danger: '#C42B2B',
    onAccent: '#FFFFFF',
    stroke: '#30213B26',
    sliderTrack: '#857D91',
    overlay: '#30213B0D',
    chip: '#30213B17',
    selection: '#5B439E17',
    grabber: '#30213B75',
    draggedRow: '#E9E0F6',
    floating: '#F8F6FBE6',
    albumTint: 0.13,
    fadedTitle: fadedText.light.title,
    fadedCredit: fadedText.light.credit,
    swipeNext: '#8071D4',
    swipeQueue: '#3D826D',
    nowPlaying: '#5B439E',
  },
} as const;

export type Palette = { [K in keyof typeof base.dark]: (typeof base.dark)[K] extends string ? string : (typeof base.dark)[K] extends number ? number : never };

/** Over a cover's backdrop: the plain palettes with the artwork text colours (client-core's `artworkText`). */
const artwork = {
  dark: { ...base.dark, ...artworkText.dark },
  light: { ...base.light, ...artworkText.light },
} satisfies Record<'dark' | 'light', Palette>;

const palettes: Record<PaletteKey, Palette> = {
  dark: base.dark, light: base.light, darkArtwork: artwork.dark, lightArtwork: artwork.light,
};
export type PaletteKey = 'dark' | 'light' | 'darkArtwork' | 'lightArtwork';
export type Palettes = Record<PaletteKey, Palette>;

/**
 * Android's Material palettes (`MaterialThemeProvider`, src/material): the wallpaper's scheme, or the
 * brand's, or a cover's, in the keys below. iOS never provides one and keeps the palettes above.
 */
export const PaletteOverride = createContext<Palettes | null>(null);


/**
 * How far a gray (unavailable) tile, or a gray song's artwork, fades, the same everywhere.
 * A gray song's text takes `fadedTitle` and `fadedCredit` instead, which stay readable.
 */
export const unavailableOpacity = fadedArtOpacity;

export function useAppearance() {
  return useColorScheme() === 'dark' ? 'dark' : 'light';
}

const OnArtwork = createContext(false);

/** Marks what it wraps as drawn over a cover's backdrop: `useColors` and themed styles there take the artwork palette. */
export function ArtworkSurface({ children, on = true }: { children: ReactNode; on?: boolean }) {
  return createElement(OnArtwork.Provider, { value: on }, children);
}

function usePaletteKey(): PaletteKey {
  const appearance = useAppearance();
  return useContext(OnArtwork) ? `${appearance}Artwork` : appearance;
}

export function useColors(): Palette {
  return (useContext(PaletteOverride) ?? palettes)[usePaletteKey()];
}

export function createThemedStyles<T>(create: (colors: Palette) => T) {
  const make = (from: Palettes): Record<PaletteKey, T> => ({
    light: create(from.light), dark: create(from.dark), lightArtwork: create(from.lightArtwork), darkArtwork: create(from.darkArtwork),
  });
  const styles = make(palettes);
  // Android's palettes change with the wallpaper and over a cover; each set is styled once.
  const overridden = new WeakMap<Palettes, Record<PaletteKey, T>>();
  return function useStyles() {
    const override = useContext(PaletteOverride);
    const key = usePaletteKey();
    if (!override) return styles[key];
    let made = overridden.get(override);
    if (!made) {
      made = make(override);
      overridden.set(override, made);
    }
    return made[key];
  };
}

/**
 * Corner radii, from Apple Music's: artwork is only softly rounded, smaller the smaller it is,
 * and cards and rows sit a step under the system's grouped lists. Round things (pills,
 * circles) stay round; their radius is half their height.
 */
export const radii = {
  /** Now Playing's cover. */
  playerCover: 12,
  /** A page's cover, centered under the buttons. */
  heroCover: 12,
  /** A page's cover beside its title, and grid and rail tiles. */
  largeCover: 9,
  tile: 8,
  /** A song row's cover, and the mini player's. */
  rowCover: 5,
  /** Cards, menu rows, fields and the highlighted row. */
  card: 12,
  row: 10,
} as const;
