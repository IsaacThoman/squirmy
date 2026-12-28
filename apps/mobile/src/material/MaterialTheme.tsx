import { getMaterialColors, isDynamicColorAvailable } from '@expo/ui/jetpack-compose';
import type { Artwork } from '@squirmy/contracts';
import { createContext, use, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Appearance, AppState } from 'react-native';
import { useBackgroundColor } from '../backgroundColor';
import { applyBackgroundToM3, isDarkColor, type BackgroundChoice } from '../backgroundShades';
import { PaletteOverride, useAppearance, type Palette, type Palettes } from '../theme';
import { appPalette, artworkPalette } from './palette';
import { chromeSurfaces } from './chromeColors';
import { cachedPageMesh } from './coverPalette';
import { chromeRecolour, RecolourContext, type ChromeChange } from './easedColor';
import { artworkSeed, brandSeed, fromSystem, schemeFromSeed, type M3Colors } from './scheme';

/** Where the scheme came from: the wallpaper (Material You), Squirmy's purple, or a cover. */
export type SchemeSource = 'wallpaper' | 'brand' | 'artwork';
type SchemePair = { readonly light: M3Colors; readonly dark: M3Colors; readonly source: SchemeSource };

const SchemeContext = createContext<SchemePair | null>(null);

function lazyPair(source: SchemeSource, getLight: () => M3Colors, getDark: () => M3Colors): SchemePair {
  let light: M3Colors | undefined;
  let dark: M3Colors | undefined;
  return {
    source,
    get light() { return (light ??= getLight()); },
    get dark() { return (dark ??= getDark()); },
  };
}

function systemSchemes(): SchemePair {
  if (!isDynamicColorAvailable) {
    return lazyPair('brand', () => schemeFromSeed(brandSeed, false), () => schemeFromSeed(brandSeed, true));
  }
  return lazyPair(
    'wallpaper',
    () => fromSystem(getMaterialColors({ scheme: 'light' }), false),
    () => fromSystem(getMaterialColors({ scheme: 'dark' }), true),
  );
}

function samePair(a: SchemePair, b: SchemePair, dark: boolean): boolean {
  if (a.source !== b.source) return false;
  if (a.source === 'brand') return true;
  const x = dark ? a.dark : a.light;
  const y = dark ? b.dark : b.light;
  return x.primary === y.primary && x.surface === y.surface && x.tertiary === y.tertiary;
}

const palettesFor = new WeakMap<SchemePair, Palettes>();
function palettes(pair: SchemePair): Palettes {
  let made = palettesFor.get(pair);
  if (!made) {
    let light: Palette | undefined;
    let dark: Palette | undefined;
    let lightArtwork: Palette | undefined;
    let darkArtwork: Palette | undefined;
    made = {
      get light() { return (light ??= appPalette(pair.light, false)); },
      get dark() { return (dark ??= appPalette(pair.dark, true)); },
      get lightArtwork() { return (lightArtwork ??= artworkPalette(pair.light, false)); },
      get darkArtwork() { return (darkArtwork ??= artworkPalette(pair.dark, true)); },
    };
    palettesFor.set(pair, made);
  }
  return made;
}

const customBackgroundPairs = new WeakMap<SchemePair, Map<BackgroundChoice, SchemePair>>();

function pairWithBackground(base: SchemePair, background: BackgroundChoice): SchemePair {
  if (background === 'default') return base;
  let map = customBackgroundPairs.get(base);
  if (!map) {
    map = new Map();
    customBackgroundPairs.set(base, map);
  }
  let derived = map.get(background);
  if (!derived) {
    derived = lazyPair(
      base.source,
      () => applyBackgroundToM3(base.light, base.dark, 'light', background),
      () => applyBackgroundToM3(base.light, base.dark, 'dark', background),
    );
    if (map.size >= 16) map.delete(map.keys().next().value!);
    map.set(background, derived);
  }
  return derived;
}

/**
 * The app's Material scheme on Android: Material You's from the wallpaper on Android 12 and
 * later, Squirmy's purple before, optionally re-anchored on the user's chosen background colour.
 * It is read again when the app comes back to the front, so a new wallpaper shows without a
 * relaunch. Everything below reads it: `useM3Colors()`, and `useColors()` and themed styles
 * through `PaletteOverride`.
 */
export function MaterialThemeProvider({ children }: { children: ReactNode }) {
  const [pair, setPair] = useState(systemSchemes);
  const [pages] = useState(createPageSchemes);
  const [chrome] = useState(createChrome);
  const { color: background } = useBackgroundColor();
  const dark = useAppearance() === 'dark';
  const darkRef = useRef(dark);
  darkRef.current = dark;
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active') return;
      const fresh = systemSchemes();
      setPair(current => samePair(current, fresh, darkRef.current) ? current : fresh);
    });
    return () => subscription.remove();
  }, []);
  const active = pairWithBackground(pair, background);
  return <SchemeContext value={active}><PageSchemesContext value={pages}><ChromeContext value={chrome}>
    <PaletteOverride value={palettes(active)}>{children}</PaletteOverride>
  </ChromeContext></PageSchemesContext></SchemeContext>;
}

/**
 * The cover-coloured page on screen, for what is opened from it rather than drawn inside it:
 * its sheets. Pages say when they are shown (`show`); the latest one shown that has not gone
 * wins, so a page pushed over another takes over and hands back as it is popped. The bottom
 * chrome follows the screen in front through its own store (`ChromeScheme`), which also hears a
 * back gesture's commit.
 */
type Shown = { owner: object; seed: string; chrome: boolean };
type PageSchemes = {
  shown: readonly Shown[];
  readonly listeners: Set<() => void>;
  readonly subscribe: (listener: () => void) => () => void;
};

function createPageSchemes(): PageSchemes {
  const listeners = new Set<() => void>();
  return {
    shown: [],
    listeners,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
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
    pages?.subscribe ?? noPages,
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
  const parent = use(SchemeContext) ?? getFallback();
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

/**
 * The bottom chrome's scheme (the navigation bar, the mini-player and what Now Playing grows out
 * of): the scheme of the browse screen in front. One scheme per screen: a collection page's
 * chrome is in its cover's scheme, its fills the page's own ground, so the page runs into the
 * bar without a seam; Home, Library, Search and every other screen leave it in the app's. Never
 * the playing song's.
 *
 * Screens say they are in front (`useChromeFront`) as the navigation state changes (a push, a
 * Back from the app bar, a tab switch: the same commit that starts the transition) and as a pop
 * the system started natively begins (a back gesture's commit, which JS hears as the screen
 * beneath starting to appear, long before the stack's state pops). Pages with colours of their
 * own register them under their screen's key (`useChromePage`). What brought a screen to the
 * front (`ChromeChange`) sets how the chrome's colours follow its transition (`chromeRecolour`).
 */
type ChromePage = { seed: string | null; ground: string | null };
type Chrome = {
  front: string | null;
  change: ChromeChange;
  readonly pages: Map<string, ChromePage>;
  readonly listeners: Set<() => void>;
  readonly subscribe: (listener: () => void) => () => void;
};

function createChrome(): Chrome {
  const listeners = new Set<() => void>();
  return {
    front: null,
    change: 'tab',
    pages: new Map(),
    listeners,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

const ChromeContext = createContext<Chrome | null>(null);

function chromeChanged(chrome: Chrome) {
  for (const listener of [...chrome.listeners]) listener();
}

/**
 * The browse screen `key` is in front while `shown` holds (its tab selected, the top of its
 * stack), and from the moment `onAppearStart` says it has begun to appear again in the selected
 * tab (`visible`): a back gesture's commit. `root`: it is its tab's first screen, which comes in
 * by the tabs' fade through the first time, not by a push.
 */
export function useChromeFront(key: string, shown: boolean, visible: boolean, onAppearStart: (listener: () => void) => () => void, root = false): void {
  const chrome = use(ChromeContext);
  const inTab = useRef(visible);
  const seen = useRef(false);
  useLayoutEffect(() => {
    // Its tab just selected: the fade through. Shown for the first time: pushed (or its tab's
    // first showing). Shown again: what was over it went back.
    const tabSwitch = visible && !inTab.current;
    const first = !seen.current;
    inTab.current = visible;
    if (shown) seen.current = true;
    if (!chrome || !shown || chrome.front === key) return;
    chrome.front = key;
    chrome.change = tabSwitch || (first && root) ? 'tab' : first ? 'enter' : 'return';
    chromeChanged(chrome);
  }, [chrome, key, root, shown, visible]);
  useEffect(() => {
    if (!chrome) return;
    return onAppearStart(() => {
      if (!inTab.current || chrome.front === key) return;
      chrome.front = key;
      chrome.change = 'return';
      chromeChanged(chrome);
    });
  }, [chrome, key, onAppearStart]);
}

/** The colours of the page on the browse screen `key` for the chrome while it is in front: its scheme's seed, and its ground. */
export function useChromePage(key: string | null, seed: string | null, ground: string | null): void {
  const chrome = use(ChromeContext);
  useLayoutEffect(() => {
    if (!chrome || key === null) return;
    const now = chrome.pages.get(key);
    if (now?.seed === seed && now.ground === ground) return;
    chrome.pages.set(key, { seed, ground });
    if (chrome.front === key) chromeChanged(chrome);
  }, [chrome, ground, key, seed]);
  useEffect(() => () => {
    if (!chrome || key === null) return;
    chrome.pages.delete(key);
    if (chrome.front === key) chromeChanged(chrome);
  }, [chrome, key]);
}

const noChrome = () => () => undefined;

function subscribeChrome(chrome: Chrome | null) {
  return chrome?.subscribe ?? noChrome;
}

function useChromePageInFront(): ChromePage | null {
  const chrome = use(ChromeContext);
  return useSyncExternalStore(
    subscribeChrome(chrome),
    () => (chrome?.front != null ? chrome.pages.get(chrome.front) ?? null : null),
  );
}

/** What brought the screen in front, for the chrome's colours to follow its transition. */
function useChromeChange(): ChromeChange {
  const chrome = use(ChromeContext);
  return useSyncExternalStore(subscribeChrome(chrome), () => chrome?.change ?? 'tab');
}

const chromePairs = new Map<string, SchemePair>();
/** `parent`, or the page's content scheme, with its chrome surfaces on the page's ground in the current appearance. */
function chromePair(parent: SchemePair, page: ChromePage | null, dark: boolean): SchemePair {
  if (!page || (!page.seed && !page.ground)) return parent;
  const base = page.seed ? contentPair(page.seed) : parent;
  if (!page.ground) return base;
  const activeParent = dark ? parent.dark : parent.light;
  const key = `${page.seed ?? `app:${activeParent.primary}`}|${page.ground}|${dark ? 'd' : 'l'}`;
  let pair = chromePairs.get(key);
  if (!pair) {
    const colors = dark ? base.dark : base.light;
    const tinted = { ...colors, ...chromeSurfaces(page.ground, colors, dark) };
    pair = lazyPair(
      base.source,
      dark ? () => base.light : () => tinted,
      dark ? () => tinted : () => base.dark,
    );
    if (chromePairs.size >= 48) chromePairs.delete(chromePairs.keys().next().value!);
    chromePairs.set(key, pair);
  }
  return pair;
}

/**
 * The bottom chrome's scheme (see `useChromeFront`), around the navigation bar and the
 * mini-player, whose colours ease into a new one at the pace of the transition that brought it.
 */
export function ChromeScheme({ children }: { children: ReactNode }) {
  const page = useChromePageInFront();
  const change = useChromeChange();
  const parent = use(SchemeContext) ?? getFallback();
  const dark = useAppearance() === 'dark';
  return <RecolourContext value={chromeRecolour[change]}>
    <SchemeLayer pair={chromePair(parent, page, dark)}>{children}</SchemeLayer>
  </RecolourContext>;
}

/** The bottom chrome's colours, for Now Playing growing out of the mini-player. */
export function useChromeColors(): M3Colors {
  const page = useChromePageInFront();
  const parent = use(SchemeContext) ?? getFallback();
  const dark = useAppearance() === 'dark';
  const pair = chromePair(parent, page, dark);
  return dark ? pair.dark : pair.light;
}

const contentPairs = new Map<string, SchemePair>();
function contentPair(seed: string): SchemePair {
  let pair = contentPairs.get(seed);
  if (!pair) {
    pair = lazyPair(
      'artwork',
      () => schemeFromSeed(seed, false, 'content'),
      () => schemeFromSeed(seed, true, 'content'),
    );
    if (contentPairs.size >= 48) contentPairs.delete(contentPairs.keys().next().value!);
    contentPairs.set(seed, pair);
  }
  return pair;
}

/**
 * Works out a cover's scheme (and optionally its backdrop mesh) ahead of the page that will take
 * it (a finger has landed on its tile), so the page's first render finds the active appearance
 * cached rather than solving it on the way to the push's first frame.
 */
export function prepareContentScheme(
  artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined,
  options?: { dark?: boolean; mesh?: boolean },
): void {
  const seed = artworkSeed(artwork);
  if (!seed) return;
  const dark = options?.dark ?? Appearance?.getColorScheme?.() === 'dark';
  const pair = contentPair(seed);
  const colors = dark ? pair.dark : pair.light;
  if (options?.mesh) cachedPageMesh(artwork?.thumbhash, colors, dark);
}

/**
 * Content-based colour: what it wraps takes a scheme grown from the cover (`SchemeContent`, which
 * keeps the cover's own colour in `primaryContainer`), as YouTube Music's and the iOS app's album
 * pages and Now Playing do. Without a usable cover it keeps the app's scheme.
 */
export function ContentScheme({ artwork, children }: { artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined; children: ReactNode }) {
  const seed = artworkSeed(artwork);
  const parent = use(SchemeContext) ?? getFallback();
  return <SchemeLayer pair={seed ? contentPair(seed) : parent}>{children}</SchemeLayer>;
}

let fallbackPair: SchemePair | null = null;
function getFallback(): SchemePair {
  return (fallbackPair ??= lazyPair('brand', () => schemeFromSeed(brandSeed, false), () => schemeFromSeed(brandSeed, true)));
}

/** The scheme in effect here, for the current appearance. */
export function useM3Scheme(): { colors: M3Colors; dark: boolean; source: SchemeSource } {
  const pair = use(SchemeContext) ?? getFallback();
  const dark = useAppearance() === 'dark';
  return useMemo(() => {
    const colors = dark ? pair.dark : pair.light;
    return { colors, dark: isDarkColor(colors.surface), source: pair.source };
  }, [dark, pair]);
}

/** Every Material 3 colour role in effect here (the app's scheme, or a cover's inside `ContentScheme`). */
export function useM3Colors(): M3Colors {
  const pair = use(SchemeContext) ?? getFallback();
  return useAppearance() === 'dark' ? pair.dark : pair.light;
}

/** A cover's scheme without wrapping anything, for a backdrop or a single control; null without a usable cover. */
export function useArtworkScheme(artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined): M3Colors | null {
  const seed = artworkSeed(artwork);
  const dark = useAppearance() === 'dark';
  return seed ? (dark ? contentPair(seed).dark : contentPair(seed).light) : null;
}
