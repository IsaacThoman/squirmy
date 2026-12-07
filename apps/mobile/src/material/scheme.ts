import {
  argbFromHex,
  DynamicScheme,
  hexFromArgb,
  Hct,
  MaterialDynamicColors,
  QuantizerCelebi,
  SchemeContent,
  SchemeTonalSpot,
  Score,
} from '@material/material-color-utilities';
import { thumbHashToRGBA } from 'thumbhash';

/**
 * The Material 3 colour roles, as `#RRGGBB` (or `#RRGGBBAA` when they come from the system's
 * wallpaper palette). Every Android surface reads these: components through `useM3Colors()`,
 * older screens through `useColors()`, whose keys `appPalette` maps onto them.
 */
export type M3Colors = {
  primary: string; onPrimary: string; primaryContainer: string; onPrimaryContainer: string; inversePrimary: string;
  secondary: string; onSecondary: string; secondaryContainer: string; onSecondaryContainer: string;
  tertiary: string; onTertiary: string; tertiaryContainer: string; onTertiaryContainer: string;
  error: string; onError: string; errorContainer: string; onErrorContainer: string;
  background: string; onBackground: string;
  surface: string; onSurface: string; surfaceVariant: string; onSurfaceVariant: string;
  surfaceDim: string; surfaceBright: string;
  surfaceContainerLowest: string; surfaceContainerLow: string; surfaceContainer: string;
  surfaceContainerHigh: string; surfaceContainerHighest: string;
  inverseSurface: string; inverseOnSurface: string; surfaceTint: string;
  outline: string; outlineVariant: string; scrim: string; shadow: string;
  primaryFixed: string; primaryFixedDim: string; onPrimaryFixed: string; onPrimaryFixedVariant: string;
  secondaryFixed: string; secondaryFixedDim: string; onSecondaryFixed: string; onSecondaryFixedVariant: string;
  tertiaryFixed: string; tertiaryFixedDim: string; onTertiaryFixed: string; onTertiaryFixedVariant: string;
};

export type M3Role = keyof M3Colors;

export const roles = [
  'primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer', 'inversePrimary',
  'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
  'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer',
  'error', 'onError', 'errorContainer', 'onErrorContainer',
  'background', 'onBackground', 'surface', 'onSurface', 'surfaceVariant', 'onSurfaceVariant',
  'surfaceDim', 'surfaceBright', 'surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer',
  'surfaceContainerHigh', 'surfaceContainerHighest', 'inverseSurface', 'inverseOnSurface', 'surfaceTint',
  'outline', 'outlineVariant', 'scrim', 'shadow',
  'primaryFixed', 'primaryFixedDim', 'onPrimaryFixed', 'onPrimaryFixedVariant',
  'secondaryFixed', 'secondaryFixedDim', 'onSecondaryFixed', 'onSecondaryFixedVariant',
  'tertiaryFixed', 'tertiaryFixedDim', 'onTertiaryFixed', 'onTertiaryFixedVariant',
] as const satisfies readonly M3Role[];

/** Squirmy's purple: the seed when the system has no wallpaper palette (before Android 12). */
export const brandSeed = '#5B439E';

/**
 * `tonalSpot` is Material You's own style (the app's scheme, from a seed or the wallpaper);
 * `content` keeps a cover's own colour in `primaryContainer`, for pages that sit on their artwork.
 */
export type SchemeVariant = 'tonalSpot' | 'content';

function resolve(scheme: DynamicScheme): M3Colors {
  const colors = {} as M3Colors;
  for (const role of roles) {
    const color = (MaterialDynamicColors as unknown as Record<string, { getArgb(s: DynamicScheme): number } | undefined>)[role];
    colors[role] = color ? hexFromArgb(color.getArgb(scheme)).toUpperCase() : '#000000';
  }
  return colors;
}

const made = new Map<string, M3Colors>();
/** Covers come back again and again (a page, Now Playing, the mini-player); a scheme takes a few milliseconds. */
const keep = 64;

/** The full scheme for a seed colour, in the 2025 (Expressive) colour spec. Cached. */
export function schemeFromSeed(seed: string, dark: boolean, variant: SchemeVariant = 'tonalSpot'): M3Colors {
  const key = `${seed}:${dark ? 'd' : 'l'}:${variant}`;
  const cached = made.get(key);
  if (cached) return cached;
  const source = Hct.fromInt(argbFromHex(seed));
  const scheme = variant === 'content'
    ? new SchemeContent(source, dark, 0, '2025')
    : new SchemeTonalSpot(source, dark, 0, '2025');
  const colors = resolve(scheme);
  if (made.size >= keep) made.delete(made.keys().next().value!);
  made.set(key, colors);
  return colors;
}

function base64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const seeds = new Map<string, string | null>();

/**
 * The colour a cover's scheme grows from, picked the way Material You picks one from a
 * wallpaper (quantize, then score for a colourful, common colour), over the cover's ThumbHash:
 * a few hundred pixels, decoded in well under a millisecond. Falls back to the server's
 * dominant colour, then null (the caller keeps the app's scheme).
 */
export function artworkSeed(artwork: { thumbhash: string | null; color: string | null } | null | undefined): string | null {
  if (!artwork) return null;
  const key = `${artwork.thumbhash ?? ''}|${artwork.color ?? ''}`;
  if (seeds.has(key)) return seeds.get(key)!;
  let seed: string | null = null;
  if (artwork.thumbhash) {
    try {
      const { rgba } = thumbHashToRGBA(base64Bytes(artwork.thumbhash));
      const pixels: number[] = [];
      for (let at = 0; at < rgba.length; at += 4) {
        if (rgba[at + 3]! < 255) continue;
        pixels.push((0xFF << 24 | rgba[at]! << 16 | rgba[at + 1]! << 8 | rgba[at + 2]!) >>> 0);
      }
      const ranked = Score.score(QuantizerCelebi.quantize(pixels, 128), { desired: 1, filter: true, fallbackColorARGB: 0 });
      if (ranked[0]) seed = hexFromArgb(ranked[0]).toUpperCase();
    } catch {
      seed = null;
    }
  }
  if (!seed && artwork.color && /^#[0-9a-f]{6}$/i.test(artwork.color)) seed = artwork.color.toUpperCase();
  if (seeds.size >= 256) seeds.delete(seeds.keys().next().value!);
  seeds.set(key, seed);
  return seed;
}

/** `#RRGGBB` or `#RRGGBBAA` with a new alpha (0 to 1), for state layers and scrims. */
export function withAlpha(color: string, alpha: number): string {
  const hex = color.slice(1, 7);
  return `#${hex}${Math.round(Math.min(1, Math.max(0, alpha)) * 255).toString(16).padStart(2, '0').toUpperCase()}`;
}

/** WCAG relative luminance contrast between two opaque colours. */
export function contrast(a: string, b: string): number {
  const luminance = (color: string) => {
    const value = parseInt(color.slice(1, 7), 16);
    const channel = (shift: number) => {
      const c = ((value >> shift) & 255) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** The system's palette as `getMaterialColors()` returns it (`#RRGGBBAA`), with the two roles it leaves out. */
export function fromSystem(system: Record<string, string>, dark: boolean): M3Colors {
  const colors = {} as M3Colors;
  const fallback = schemeFromSeed(system.primary?.slice(0, 7) ?? brandSeed, dark);
  for (const role of roles) {
    const value = system[role];
    // Opaque roles come as #RRGGBBFF; keep the short form so `withAlpha` and contrast checks read them alike.
    colors[role] = value ? (value.length === 9 && value.endsWith('FF') ? value.slice(0, 7).toUpperCase() : value.toUpperCase()) : fallback[role];
  }
  return colors;
}
