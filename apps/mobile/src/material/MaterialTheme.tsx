import { getMaterialColors, isDynamicColorAvailable } from '@expo/ui/jetpack-compose';
import type { Artwork } from '@squirmy/contracts';
import { createContext, use, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { PaletteOverride, useAppearance, type Palettes } from '../theme';
import { appPalette, artworkPalette } from './palette';
import { artworkSeed, brandSeed, fromSystem, schemeFromSeed, type M3Colors } from './scheme';

/** Where the scheme came from: the wallpaper (Material You), Squirmy's purple, or a cover. */
export type SchemeSource = 'wallpaper' | 'brand' | 'artwork';
type SchemePair = { light: M3Colors; dark: M3Colors; source: SchemeSource };

const SchemeContext = createContext<SchemePair | null>(null);

function systemSchemes(): SchemePair {
  if (!isDynamicColorAvailable) {
    return { light: schemeFromSeed(brandSeed, false), dark: schemeFromSeed(brandSeed, true), source: 'brand' };
  }
  return {
    light: fromSystem(getMaterialColors({ scheme: 'light' }), false),
    dark: fromSystem(getMaterialColors({ scheme: 'dark' }), true),
    source: 'wallpaper',
  };
}

const samePair = (a: SchemePair, b: SchemePair) =>
  a.source === b.source && a.light.primary === b.light.primary && a.light.surface === b.light.surface
  && a.dark.primary === b.dark.primary && a.dark.tertiary === b.dark.tertiary;

const palettesFor = new WeakMap<SchemePair, Palettes>();
function palettes(pair: SchemePair): Palettes {
  let made = palettesFor.get(pair);
  if (!made) {
    made = {
      light: appPalette(pair.light, false), dark: appPalette(pair.dark, true),
      lightArtwork: artworkPalette(pair.light, false), darkArtwork: artworkPalette(pair.dark, true),
    };
    palettesFor.set(pair, made);
  }
  return made;
}

/**
 * The app's Material scheme on Android: Material You's from the wallpaper on Android 12 and
 * later, Squirmy's purple before. It is read again when the app comes back to the front, so a
 * new wallpaper shows without a relaunch. Everything below reads it: `useM3Colors()`, and
 * `useColors()` and themed styles through `PaletteOverride`.
 */
export function MaterialThemeProvider({ children }: { children: ReactNode }) {
  const [pair, setPair] = useState(systemSchemes);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active') return;
      const fresh = systemSchemes();
      setPair(current => samePair(current, fresh) ? current : fresh);
    });
    return () => subscription.remove();
  }, []);
  return <SchemeContext value={pair}>
    <PaletteOverride value={palettes(pair)}>{children}</PaletteOverride>
  </SchemeContext>;
}

const contentPairs = new Map<string, SchemePair>();
function contentPair(seed: string): SchemePair {
  let pair = contentPairs.get(seed);
  if (!pair) {
    pair = { light: schemeFromSeed(seed, false, 'content'), dark: schemeFromSeed(seed, true, 'content'), source: 'artwork' };
    if (contentPairs.size >= 48) contentPairs.delete(contentPairs.keys().next().value!);
    contentPairs.set(seed, pair);
  }
  return pair;
}

/**
 * Content-based colour: what it wraps takes a scheme grown from the cover (`SchemeContent`, which
 * keeps the cover's own colour in `primaryContainer`), as YouTube Music's and the iOS app's album
 * pages and Now Playing do. Without a usable cover it keeps the app's scheme.
 */
export function ContentScheme({ artwork, children }: { artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined; children: ReactNode }) {
  const seed = artworkSeed(artwork);
  const parent = use(SchemeContext);
  const pair = seed ? contentPair(seed) : parent;
  if (!pair || pair === parent) return children;
  return <SchemeContext value={pair}>
    <PaletteOverride value={palettes(pair)}>{children}</PaletteOverride>
  </SchemeContext>;
}

const fallback: SchemePair = { light: schemeFromSeed(brandSeed, false), dark: schemeFromSeed(brandSeed, true), source: 'brand' };

/** The scheme in effect here, for the current appearance. */
export function useM3Scheme(): { colors: M3Colors; dark: boolean; source: SchemeSource } {
  const pair = use(SchemeContext) ?? fallback;
  const dark = useAppearance() === 'dark';
  return useMemo(() => ({ colors: dark ? pair.dark : pair.light, dark, source: pair.source }), [dark, pair]);
}

/** Every Material 3 colour role in effect here (the app's scheme, or a cover's inside `ContentScheme`). */
export function useM3Colors(): M3Colors {
  const pair = use(SchemeContext) ?? fallback;
  return useAppearance() === 'dark' ? pair.dark : pair.light;
}

/** A cover's scheme without wrapping anything, for a backdrop or a single control; null without a usable cover. */
export function useArtworkScheme(artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined): M3Colors | null {
  const seed = artworkSeed(artwork);
  const dark = useAppearance() === 'dark';
  return seed ? (dark ? contentPair(seed).dark : contentPair(seed).light) : null;
}
