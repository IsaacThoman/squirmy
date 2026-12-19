import {
  argbFromHex,
  DynamicScheme,
  hexFromArgb,
  Hct,
  MaterialDynamicColors,
  SchemeContent,
  SchemeTonalSpot,
} from '@material/material-color-utilities';
import { coverSwatches, seedColor } from './coverPalette';

export { contrast } from './contrast';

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

const dynamicColors = MaterialDynamicColors as unknown as Record<M3Role, { getArgb(s: DynamicScheme): number } | undefined>;

function resolveRole(scheme: DynamicScheme, role: M3Role): string {
  const color = dynamicColors[role];
  return color ? hexFromArgb(color.getArgb(scheme)).toUpperCase() : '#000000';
}

function resolve(scheme: DynamicScheme): M3Colors {
  const colors = {} as M3Colors;
  for (const role of roles) colors[role] = resolveRole(scheme, role);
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

const seeds = new Map<string, string | null>();

/**
 * The colour a cover's scheme grows from: its most dominant colour (`coverSwatches`: by how much
 * of the cover it covers and how colourful it is), over the cover's ThumbHash. A cover with no
 * colour to speak of (greys, black) falls back to the server's dominant colour if that has some,
 * then null (the caller keeps the app's scheme).
 */
export function artworkSeed(artwork: { thumbhash: string | null; color: string | null } | null | undefined): string | null {
  if (!artwork) return null;
  const key = `${artwork.thumbhash ?? ''}|${artwork.color ?? ''}`;
  if (seeds.has(key)) return seeds.get(key)!;
  const swatch = coverSwatches(artwork.thumbhash)[0];
  let seed = swatch && swatch.chroma >= 6 ? seedColor(swatch) : null;
  if (!seed && !artwork.thumbhash && artwork.color && /^#[0-9a-f]{6}$/i.test(artwork.color)) seed = artwork.color.toUpperCase();
  if (seeds.size >= 256) seeds.delete(seeds.keys().next().value!);
  seeds.set(key, seed);
  return seed;
}

const sheetSurfaces = new Map<string, string>();
/** How much colour every sheet's surface carries, light and dark, whatever scheme it sits in. */
export const sheetChroma = { light: 6, dark: 8 } as const;

/**
 * A sheet's surface (bottom sheets and form sheets alike): `surfaceContainerLow`'s tone, in the
 * hue of the scheme's `primary` at one fixed chroma. A scheme's own neutrals carry as much colour
 * as its seed has (a vivid red cover's sheet is rosy, a pale mint one's grey), so sheets opened
 * from different pages read as tinted differently; this tints every one the same amount.
 */
export function sheetSurface(colors: Pick<M3Colors, 'primary' | 'surfaceContainerLow'>, dark: boolean): string {
  const key = `${colors.primary}|${colors.surfaceContainerLow}|${dark ? 'd' : 'l'}`;
  let surface = sheetSurfaces.get(key);
  if (!surface) {
    const hue = Hct.fromInt(argbFromHex(colors.primary.slice(0, 7))).hue;
    const tone = Hct.fromInt(argbFromHex(colors.surfaceContainerLow.slice(0, 7))).tone;
    surface = hexFromArgb(Hct.from(hue, dark ? sheetChroma.dark : sheetChroma.light, tone).toInt()).toUpperCase();
    if (sheetSurfaces.size >= keep) sheetSurfaces.delete(sheetSurfaces.keys().next().value!);
    sheetSurfaces.set(key, surface);
  }
  return surface;
}

/** `#RRGGBB` or `#RRGGBBAA` with a new alpha (0 to 1), for state layers and scrims. */
export function withAlpha(color: string, alpha: number): string {
  const hex = color.slice(1, 7);
  return `#${hex}${Math.round(Math.min(1, Math.max(0, alpha)) * 255).toString(16).padStart(2, '0').toUpperCase()}`;
}

/**
 * `color` as text that reads on a light page (its tone at most `lightTone`) or a dark one (at
 * least `darkTone`), keeping its hue and chroma: a warm `primary` (mustard, lime) sits near tone
 * 50 and reads too faintly as a line of type on a pale page.
 */
export function inkTone(color: string, dark: boolean, lightTone = 40, darkTone = 80): string {
  const hct = Hct.fromInt(argbFromHex(color.slice(0, 7)));
  const tone = dark ? Math.max(hct.tone, darkTone) : Math.min(hct.tone, lightTone);
  if (tone === hct.tone) return color;
  return hexFromArgb(Hct.from(hct.hue, hct.chroma, tone).toInt()).toUpperCase();
}

/** The system's palette as `getMaterialColors()` returns it (`#RRGGBBAA`), with the roles it leaves out. */
export function fromSystem(system: Record<string, string>, dark: boolean): M3Colors {
  const colors = {} as M3Colors;
  // Build the fallback DynamicScheme lazily and solve only roles missing from `system`.
  let fallback: DynamicScheme | null = null;
  for (const role of roles) {
    const value = system[role];
    if (value) {
      // Opaque roles come as #RRGGBBFF; keep the short form so `withAlpha` and contrast checks read them alike.
      colors[role] = value.length === 9 && value.endsWith('FF') ? value.slice(0, 7).toUpperCase() : value.toUpperCase();
    } else {
      fallback ??= new SchemeTonalSpot(Hct.fromInt(argbFromHex(system.primary?.slice(0, 7) ?? brandSeed)), dark, 0, '2025');
      colors[role] = resolveRole(fallback, role);
    }
  }
  return colors;
}
