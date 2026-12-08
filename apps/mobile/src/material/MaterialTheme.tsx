import { getMaterialColors, isDynamicColorAvailable } from '@expo/ui/jetpack-compose';
import type { Artwork } from '@squirmy/contracts';
import { createContext, use, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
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
  const [pages] = useState(createPageSchemes);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active') return;
      const fresh = systemSchemes();
      setPair(current => samePair(current, fresh) ? current : fresh);
    });
    return () => subscription.remove();
  }, []);
  return <SchemeContext value={pair}><PageSchemesContext value={pages}>
    <PaletteOverride value={palettes(pair)}>{children}</PaletteOverride>
  </PageSchemesContext></SchemeContext>;
}

/**
 * The cover-coloured page on screen, for what is opened from it rather than drawn inside it:
 * its sheets. Pages say when they are shown (`show`); the latest one shown that has not gone
 * wins, so a page pushed over another takes over and hands back as it is popped. The navigation
 * bar never follows it (it stays in the app's scheme) and the mini-player is in the playing
 * song's (`MaterialTabs`).
 */
type Shown = { owner: object; seed: string; chrome: boolean };
type PageSchemes = {
  shown: readonly Shown[];
  readonly listeners: Set<() => void>;
};

function createPageSchemes(): PageSchemes {
  return { shown: [], listeners: new Set() };
}

const PageSchemesContext = createContext<PageSchemes | null>(null);

function setShown(pages: PageSchemes, owner: object, seed: string | null, chrome = true) {
  const rest = pages.shown.filter(entry => entry.owner !== owner);
  const next = seed ? [...rest, { owner, seed, chrome }] : rest;
  if (next.length === pages.shown.length && next.every((entry, index) => entry === pages.shown[index])) return;
  pages.shown = next;
  for (const listener of [...pages.listeners]) listener();
}

/**
 * Makes the page around `artwork`'s cover the one its sheets follow while `shown()` says it is
 * on screen; `follow` subscribes to changes of that (a page going behind another, a tab switch).
 */
export function useShowPageScheme(artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined, shown: () => boolean, follow?: (listener: () => void) => () => void) {
  const pages = use(PageSchemesContext);
  const seed = artworkSeed(artwork);
  useEffect(() => {
    if (!pages || !seed) return;
    const owner = {};
    const update = () => setShown(pages, owner, shown() ? seed : null);
    update();
    const stop = follow?.(update);
    return () => {
      stop?.();
      setShown(pages, owner, null);
    };
  }, [follow, pages, seed, shown]);
}

/**
 * Now Playing, while it is open, for the sheets opened from it (a song's details, its
 * credits): they take its cover's scheme.
 */
export function useShowPlayerScheme(artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined, open: boolean) {
  const pages = use(PageSchemesContext);
  const seed = artworkSeed(artwork);
  const [owner] = useState(() => ({}));
  useEffect(() => {
    if (!pages) return;
    setShown(pages, owner, open ? seed : null, false);
  }, [open, owner, pages, seed]);
  useEffect(() => () => { if (pages) setShown(pages, owner, null); }, [owner, pages]);
}

const noPages = () => () => undefined;

/**
 * The seed of the cover-coloured page on screen, or null when the page on screen has no cover
 * colours. `sheets`: for a sheet, which also follows Now Playing while it is open.
 */
export function useShownPageSeed(sheets = false): string | null {
  const pages = use(PageSchemesContext);
  return useSyncExternalStore(
    pages ? listener => { pages.listeners.add(listener); return () => { pages.listeners.delete(listener); }; } : noPages,
    () => (sheets ? pages?.shown : pages?.shown.filter(entry => entry.chrome))?.at(-1)?.seed ?? null,
  );
}

/**
 * What it wraps takes the scheme of the cover-coloured page on screen (`useShownPageSeed`), or
 * keeps its own when there is none, or when it already sits in a cover's scheme. `sheet`: it is
 * a sheet, which takes the scheme of what it was opened from, Now Playing included.
 */
export function ShownPageScheme({ sheet = false, children }: { sheet?: boolean; children: ReactNode }) {
  const seed = useShownPageSeed(sheet);
  const parent = use(SchemeContext) ?? fallback;
  const pair = seed && parent.source !== 'artwork' ? contentPair(seed) : parent;
  return <SchemeLayer pair={pair}>{children}</SchemeLayer>;
}

/**
 * Provides `pair` to what it wraps. Always the same two providers, whether or not the scheme
 * changes here: a wrapper that came and went with the scheme would remount everything under
 * it, and the mini-player's cover would blank for a frame each time the bar recoloured.
 */
function SchemeLayer({ pair, children }: { pair: SchemePair; children: ReactNode }) {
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
 * Works out a cover's scheme ahead of the page that will take it (a finger has landed on its tile),
 * so the page's first render finds it made: deriving the seed and both schemes of a cover not seen
 * yet takes 10–30 ms of JavaScript on an emulator, on the way to the push's first frame.
 */
export function prepareContentScheme(artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined): void {
  const seed = artworkSeed(artwork);
  if (seed) contentPair(seed);
}

/**
 * Content-based colour: what it wraps takes a scheme grown from the cover (`SchemeContent`, which
 * keeps the cover's own colour in `primaryContainer`), as YouTube Music's and the iOS app's album
 * pages and Now Playing do. Without a usable cover it keeps the app's scheme.
 */
export function ContentScheme({ artwork, children }: { artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined; children: ReactNode }) {
  const seed = artworkSeed(artwork);
  const parent = use(SchemeContext) ?? fallback;
  return <SchemeLayer pair={seed ? contentPair(seed) : parent}>{children}</SchemeLayer>;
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
