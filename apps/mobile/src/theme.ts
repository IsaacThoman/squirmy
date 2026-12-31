import { createContext, createElement, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, useColorScheme } from 'react-native';
import { artworkText } from '@squirmy/client-core';
import { useAccentColor } from './accentColor';
import { accentOverrides, type AccentColor } from './accentShades';
import { deriveIosPalette, isCustomBackgroundHex, isDarkColor, resolveBackgroundHex, type BackgroundChoice } from './backgroundShades';
import { fadedArtOpacity, fadedText } from './faded';

/** The iPhone and iPad app, not the TV's: only it follows the accent rule and Increase Contrast below. */
const phone = Platform.OS === 'ios' && !Platform.isTV;

const base = {
  dark: {
    background: Platform.OS === 'ios' ? '#000000' : '#111014',
    surface: '#24212B',
    sheet: '#201C29',
    text: '#F5F2FF',
    muted: '#A9A2B4',
    quiet: '#938B9F',
    // A purple white text reads on (3.6:1, enough for a button's bold label), and 5.9:1 on black
    // as a link or a switch: the pale lavender with dark text read as a disabled button.
    accent: phone ? '#8B74F2' : '#CBC1FF',
    // A liked heart: the accent, and still the accent over a cover's backdrop, where the accent
    // itself turns white or black (`docs/ios-design.md`, the accent rule).
    liked: phone ? '#8B74F2' : '#CBC1FF',
    // The one prominent button on a screen, which carries white text (5.9:1): the accent itself is too light there.
    prominent: '#6A50C4',
    danger: '#FF8F87',
    onAccent: phone ? '#FFFFFF' : '#19142B',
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
    liked: '#5B439E',
    prominent: '#5B439E',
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

/**
 * Over a cover's backdrop: the plain palettes with the artwork text colours (client-core's
 * `artworkText`). A liked heart stays the app's accent there, where the accent turns white or
 * black. In dark mode the pale one, which keeps 4.5:1 or more over any backdrop white text reads
 * on at 8:1 (`backdropImage`, behind collection pages and Now Playing), where the deeper accent fell to 2:1;
 * in light mode a step deeper than the accent, for 3:1 over any backdrop black text reads on.
 */
const artwork = {
  dark: { ...base.dark, ...artworkText.dark, liked: '#CBC1FF' },
  light: { ...base.light, ...artworkText.light, liked: '#523C94' },
} satisfies Record<'dark' | 'light', Palette>;

const palettes: Record<PaletteKey, Palette> = {
  dark: base.dark, light: base.light, darkArtwork: artwork.dark, lightArtwork: artwork.light,
};
export type PaletteKey = 'dark' | 'light' | 'darkArtwork' | 'lightArtwork';
export type Palettes = Record<PaletteKey, Palette>;

/**
 * The palettes under Increase Contrast (iOS's Darker System Colors): secondary text and the
 * text of gray songs close to the primary, separators and fills about twice as strong, and the
 * accent a step further from the background. Over a cover the backdrop is held darker (or
 * lighter) instead (`backdropImage`), and its text is full white (or black).
 */
const contrast = {
  dark: {
    muted: '#D2CCDC', quiet: '#C3BCCE', stroke: '#FFFFFF52', sliderTrack: '#A39DAD', overlay: '#FFFFFF1F', chip: '#FFFFFF3D',
    grabber: '#FFFFFFA6', accent: '#A291FF', liked: '#A291FF', selection: '#A291FF33', nowPlaying: '#D9D1FF', fadedTitle: '#FFFFFFB3', fadedCredit: '#FFFFFFA3',
  },
  light: {
    muted: '#433C4F', quiet: '#4A4256', stroke: '#30213B4D', sliderTrack: '#5F5869', overlay: '#30213B1A', chip: '#30213B2E',
    grabber: '#30213BA6', accent: '#46308A', liked: '#46308A', prominent: '#46308A', selection: '#46308A26', nowPlaying: '#46308A', fadedTitle: '#000000A3', fadedCredit: '#00000099',
  },
  darkArtwork: { liked: '#DDD6FF', muted: '#FFFFFFE0', quiet: '#FFFFFFC2', stroke: '#FFFFFF4D', sliderTrack: '#FFFFFF80', chip: '#FFFFFF47', fadedTitle: '#FFFFFFB8', fadedCredit: '#FFFFFFB0' },
  lightArtwork: { liked: '#3A2870', muted: '#000000D1', quiet: '#000000B3', stroke: '#00000038', sliderTrack: '#00000070', chip: '#00000033', fadedTitle: '#000000A8', fadedCredit: '#000000A3' },
} satisfies Record<PaletteKey, Partial<Palette>>;

/**
 * Under Reduce Transparency, what floats over the page (the floating player and nav of older
 * systems) is opaque. The system's own glass (the tab bar, the mini-player) handles it itself.
 */
const solid = { dark: { floating: '#282333' }, light: { floating: '#F8F6FB' } } as const;

const variants = new Map<string, Palettes>();

/** The palettes for the settings in effect: `palettes`, with Increase Contrast's, Reduce Transparency's, the chosen accent's and the chosen background's changes. */
export function palettesFor(
  high: boolean,
  opaque: boolean,
  accent: AccentColor = 'purple',
  background: BackgroundChoice = 'default',
): Palettes {
  if (!high && !opaque && accent === 'purple' && background === 'default') return palettes;
  const key = `${high}:${opaque}:${accent}:${background}`;
  let made = variants.get(key);
  if (!made) {
    const keys = Object.keys(palettes) as PaletteKey[];
    const chosen = accentOverrides(accent, high);
    const baseSet = Object.fromEntries(keys.map(name => [name, {
      ...palettes[name],
      ...high ? contrast[name] : {},
      ...chosen[name],
      ...opaque ? solid[name.startsWith('dark') ? 'dark' : 'light'] : {},
    }])) as Palettes;
    if (background === 'default') {
      made = baseSet;
    } else {
      const darkBg = resolveBackgroundHex(background, 'dark', baseSet.dark.background);
      const lightBg = resolveBackgroundHex(background, 'light', baseSet.light.background);
      made = {
        ...baseSet,
        dark: deriveIosPalette(darkBg, baseSet.dark, baseSet.light, high, opaque),
        light: deriveIosPalette(lightBg, baseSet.dark, baseSet.light, high, opaque),
      };
    }
    if (variants.size >= 48) variants.delete(variants.keys().next().value!);
    variants.set(key, made);
  }
  return made;
}

type Accessibility = { contrast: boolean; reduceTransparency: boolean };
let accessibility: Accessibility = { contrast: false, reduceTransparency: false };
const accessibilityListeners = new Set<() => void>();

function setAccessibility(next: Partial<Accessibility>) {
  const contrast = next.contrast ?? accessibility.contrast;
  const reduceTransparency = next.reduceTransparency ?? accessibility.reduceTransparency;
  if (contrast === accessibility.contrast && reduceTransparency === accessibility.reduceTransparency) return;
  accessibility = { contrast, reduceTransparency };
  for (const listener of accessibilityListeners) listener();
}

let following = false;

/**
 * Starts following the two settings the first time anything reads them, not when this module
 * loads. Once started it follows them for the app's life: the look is read on every screen, so
 * stopping and starting again as screens come and go would only ask the system over and over.
 */
function followAccessibility() {
  if (following || !phone) return;
  following = true;
  void AccessibilityInfo.isDarkerSystemColorsEnabled().then(on => setAccessibility({ contrast: on }), () => undefined);
  void AccessibilityInfo.isReduceTransparencyEnabled().then(on => setAccessibility({ reduceTransparency: on }), () => undefined);
  AccessibilityInfo.addEventListener('darkerSystemColorsChanged', on => setAccessibility({ contrast: on }));
  AccessibilityInfo.addEventListener('reduceTransparencyChanged', on => setAccessibility({ reduceTransparency: on }));
}

function subscribeAccessibility(listener: () => void) {
  followAccessibility();
  accessibilityListeners.add(listener);
  return () => { accessibilityListeners.delete(listener); };
}

const getAccessibility = () => accessibility;

/**
 * Increase Contrast and Reduce Transparency, as iOS has them set (both off elsewhere). `useColors`
 * already follows them; a native view that draws on its own (the lists' cells, a blur) reads them here.
 */
export const useAccessibilityLook: () => Accessibility = phone
  ? function usePhoneAccessibilityLook() {
      return useSyncExternalStore(subscribeAccessibility, getAccessibility);
    }
  : function useDefaultAccessibilityLook() {
      return accessibility;
    };

/**
 * Android's Material palettes (`MaterialThemeProvider`, src/material): the wallpaper's scheme, or the
 * brand's, or a cover's, in the keys below. iOS uses a local override for solid collection pages.
 */
export const PaletteOverride = createContext<Palettes | null>(null);


/**
 * How far a gray (unavailable) tile, or a gray song's artwork, fades, the same everywhere.
 * A gray song's text takes `fadedTitle` and `fadedCredit` instead, which stay readable.
 */
export const unavailableOpacity = fadedArtOpacity;

/** Native grouped forms reset this to default: their rows always follow the system. */
export const AppBackground = createContext<BackgroundChoice>('default');

/** Artwork in Now Playing always has a dark backdrop on iOS. */
const ForcedAppearance = createContext<'dark' | null>(null);

export function useSystemAppearance(): 'dark' | 'light' {
  return useColorScheme() === 'dark' ? 'dark' : 'light';
}

/** Cover gradients, their text, and system bars must agree even when a fixed colour opposes the OS. */
export function useAppearance(): 'dark' | 'light' {
  const system = useSystemAppearance();
  const background = useContext(AppBackground);
  const forced = useContext(ForcedAppearance);
  if (forced || !isCustomBackgroundHex(background)) return forced ?? system;
  return isDarkColor(background) ? 'dark' : 'light';
}

const OnArtwork = createContext(false);

/**
 * Marks what it wraps as drawn over a cover's backdrop: `useColors` and themed styles there take
 * the artwork palette. With `dark`, the backdrop is dark whatever the system's appearance (Now
 * Playing, as Apple Music's), so what it wraps takes the dark artwork palette. `on={false}`
 * leaves both again, for what is drawn over it in the page's own colours.
 */
export function ArtworkSurface({ children, on = true, dark = false }: { children: ReactNode; on?: boolean; dark?: boolean }) {
  return createElement(ForcedAppearance.Provider, { value: on && dark ? 'dark' : null },
    createElement(OnArtwork.Provider, { value: on }, children));
}

function usePaletteKey(): PaletteKey {
  const appearance = useAppearance();
  return useContext(OnArtwork) ? `${appearance}Artwork` : appearance;
}

/** The palettes in effect: Android's own, or the ones for the settings, accent and background the iPhone has. */
function usePalettes(): Palettes {
  const { contrast: high, reduceTransparency } = useAccessibilityLook();
  const accent = useAccentColor();
  const background = useContext(AppBackground);
  return useContext(PaletteOverride) ?? palettesFor(high, reduceTransparency, accent, background);
}

/** Keep the pale accent of the playing indicator on dark solid pages, including custom
 * backgrounds where nowPlaying has already been adjusted for contrast. */
export function solidCollectionPalettes(palettes: Palettes): Palettes {
  return { ...palettes, dark: { ...palettes.dark, liked: palettes.dark.nowPlaying } };
}

export function SolidCollectionSurface({ children }: { children: ReactNode }) {
  const palettes = usePalettes();
  const value = useMemo(() => solidCollectionPalettes(palettes), [palettes]);
  return createElement(PaletteOverride.Provider, { value }, children);
}

export function useColors(): Palette {
  return usePalettes()[usePaletteKey()];
}

/**
 * The cover-backdrop palette for the current appearance (`darkArtwork` or `lightArtwork`), for
 * controls inside translucent Liquid Glass (such as the mini-player pill) that float over cover
 * backdrops and artwork tiles where a liked heart takes the cover `liked` token.
 */
export function useArtworkColors(): Palette {
  const appearance = useAppearance();
  return usePalettes()[`${appearance}Artwork`];
}

export function createThemedStyles<T>(create: (colors: Palette) => T) {
  // Android's palettes change with the wallpaper and over a cover, and iOS's with Increase
  // Contrast, Reduce Transparency and the accent; each palette key is created lazily on first use so
  // module evaluation does not eagerly run 4× StyleSheet.create across unused screens/themes.
  const styled = new WeakMap<Palettes, Partial<Record<PaletteKey, T>>>();
  return function useStyles() {
    const key = usePaletteKey();
    const from = usePalettes();
    let made = styled.get(from);
    if (!made) {
      made = {};
      styled.set(from, made);
    }
    let result = made[key];
    if (result === undefined) {
      result = create(from[key]);
      made[key] = result;
    }
    return result;
  };
}

/**
 * An iOS sheet's fill and its rows', the system's grouped background and grouped row colours as a
 * sheet shows them at full height. A sheet keeps them at every height: the system would otherwise
 * draw it glass at half height, with see-through rows, and switch to these as it is dragged up.
 */
export const iosSheetColors = {
  background: { light: '#F2F2F7', dark: '#1C1C1E' },
  row: { light: '#FFFFFF', dark: '#2C2C2E' },
} as const;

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
