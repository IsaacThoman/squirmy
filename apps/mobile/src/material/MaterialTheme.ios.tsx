import type { Artwork } from '@squirmy/contracts';
import { useMemo, type ReactNode } from 'react';
import { backdropStyleAvailable, useBackdropStyle } from '../backdropStyle';
import { backgroundPalettes, palettesFor, PaletteOverride, useAccessibilityLook } from '../theme';
import type { M3Colors } from './scheme';

/**
 * iOS and tvOS keep their own palettes (`theme.ts`): the Material scheme is Android's. The
 * shared root provider applies any iPhone or iPad background picks to the native palettes.
 * The Material hooks below are for Android files only.
 */
export type SchemeSource = 'wallpaper' | 'brand' | 'artwork';

export function MaterialThemeProvider({ children }: { children: ReactNode }) {
  const { backgrounds } = useBackdropStyle();
  const { contrast, reduceTransparency } = useAccessibilityLook();
  const override = useMemo(() => backgrounds && backdropStyleAvailable()
    ? backgroundPalettes(palettesFor(contrast, reduceTransparency), backgrounds) : null,
  [backgrounds, contrast, reduceTransparency]);
  return <PaletteOverride value={override}>{children}</PaletteOverride>;
}

export function ContentScheme({ children }: { artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined; children: ReactNode }) {
  return children;
}

export function prepareContentScheme(
  _artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined,
  _options?: { dark?: boolean; mesh?: boolean },
): void {}

const androidOnly = () => new Error('Material colour roles are for the Android files; iOS reads theme.ts.');

export function useM3Scheme(): { colors: M3Colors; dark: boolean; source: SchemeSource } {
  throw androidOnly();
}

export function useM3Colors(): M3Colors {
  throw androidOnly();
}

export function useArtworkScheme(_artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined): M3Colors | null {
  throw androidOnly();
}

export function ShownPageScheme({ children }: { sheet?: boolean; children: ReactNode }) {
  return children;
}

export function useShowPageScheme(_artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined, _shown: () => boolean, _follow?: (listener: () => void) => () => void): void {
  throw androidOnly();
}

export function useShowPlayerScheme(_artwork: Pick<Artwork, 'thumbhash' | 'color'> | null | undefined, _open: boolean): void {
  throw androidOnly();
}

export function useShownPageSeed(_sheets?: boolean): string | null {
  throw androidOnly();
}

export function ChromeScheme({ children }: { children: ReactNode }) {
  return children;
}

/** Called from the shared browse stack: iOS's chrome is its own (glass over the page). */
export function useChromeFront(_key: string, _shown: boolean, _visible: boolean, _onAppearStart: (listener: () => void) => () => void, _root = false): void {}

export function useChromePage(_key: string | null, _seed: string | null, _ground: string | null): void {
  throw androidOnly();
}

export function useChromeColors(): M3Colors {
  throw androidOnly();
}
