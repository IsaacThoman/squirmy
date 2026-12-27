import { createContext } from 'react';
import { argbFromHex, Hct, hexFromArgb } from '@material/material-color-utilities';
import { rgbaToDataURL } from 'thumbhash';
import type { Artwork } from '@squirmy/contracts';
import { coverPixels, coverSwatches, decodeCover, hueDistance, salience, pageColor, readableUnder, swatchesOf, type Swatch } from '../material/coverPalette';
import type { M3Colors } from '../material/scheme';

/**
 * Android Now Playing's backdrop: a full-height gradient in the cover's own colour, top to
 * bottom as it sits on the cover (the dominant colour of each of its bands, from its ThumbHash:
 * a colour the cover has, never the average of two, which turns mint and peach to olive), the
 * way iOS's mesh carries the artwork down the page. One hue family per page: a band whose own
 * colour is another hue (a navy sea under a red sun, a peach fruit on mint) takes the cover's
 * dominant colour instead, so the page never splits into two unrelated hues or runs a band of
 * one through the other. Each colour keeps the cover's
 * hue and as much of its chroma as its tone can show (dark pages in jewel tones, not murk), at a
 * tone the page's text and controls stay readable on in the scheme's light or dark: text at
 * 4.5:1 and the controls' `primary` at 3:1, as Material asks. The colour changes down the page
 * in tone and chroma, never in hue family.
 * One gradient, drawn once: a vertical one, so the colour at a height is the same across the
 * page and a pinned heading can take it (`backdropColorAt`). Over its middle (in light, on down
 * behind the transport too), soft glows of its own hue give it depth (`backdropGlows`), clear of
 * where anything takes its colour.
 */
export type Backdrop = {
  colors: [string, string, string, string];
  locations: [number, number, number, number];
  /** Soft glows over the gradient (`backdropGlows`): a small image for the band from `top` to `bottom` of the page. */
  glow: BackdropGlow | null;
};

export type BackdropGlow = { top: number; bottom: number; w: number; h: number; rgba: Uint8Array; uri: string };

const locations: Backdrop['locations'] = [0, 0.38, 0.72, 1];
/**
 * Tones and chroma by stop. Dark: deep, deepening down the page, each band in as much of the
 * cover's chroma as its tone holds. In light mode the artwork colour reaches both system bars.
 * A small lift at the ends
 * separates the heading and controls from the artwork without fading the page to white.
 */
const stops = {
  light: { tones: [85, 81, 83, 85], lift: [1.8, 2.2, 2.2, 1.8], cap: [32, 44, 42, 32], floor: [26, 30, 28, 26] },
  dark: { tones: [32, 26, 20, 15], lift: [1.5, 1.5, 1.5, 1.05], cap: [64, 64, 64, 64], floor: [0, 0, 0, 0] },
} as const;

const made = new Map<string, Backdrop>();
const gradientCache = new Map<string, Pick<Backdrop, 'colors' | 'locations'>>();
const bandCache = new Map<string, Swatch[] | null>();

/**
 * The queue's backdrop in dark: the page's, at this share of its chroma. A list of covers on a
 * jewel-toned field reads loud (brick red under a red cover); quieter, the covers carry the colour.
 */
export const queueChroma = 0.68;

/**
 * Which glows a backdrop has: all of them (with the artwork, and in light the glow behind the
 * title and transport too), `art`'s alone (the lyrics, whose wash under the transport takes the
 * gradient's colour there), or none (the queue).
 */
export type BackdropGlows = boolean | 'art';

export function coverBackdrop(artwork: Pick<Artwork, 'thumbhash'> | null | undefined, colors: M3Colors, dark: boolean,
  { chroma: share = 1, glows = true }: { chroma?: number; glows?: BackdropGlows } = {}): Backdrop {
  const glowKind = !glows ? 'none' : glows === true && !dark ? 'full' : 'art';
  const gradientKey = `${artwork?.thumbhash ?? ''}|${colors.primaryContainer}|${colors.onSurface}|${dark ? 'd' : 'l'}|${share}`;
  const key = `${gradientKey}|${glowKind}`;
  const cached = made.get(key);
  if (cached) return cached;
  let gradient = gradientCache.get(gradientKey);
  let readable: ReturnType<typeof readableUnder> | undefined;
  if (!gradient) {
    const sources: Pick<Swatch, 'hue' | 'chroma'>[] = (artwork?.thumbhash ? (dark ? oneColour(artwork.thumbhash) : null) ?? bands(artwork.thumbhash, dark) : null)
      // Without a cover, the scheme's primary family (its tertiary is another hue).
      ?? [colors.primaryContainer, colors.primaryContainer, colors.secondaryContainer, dark ? colors.surfaceContainer : colors.primaryContainer]
        .map(hex => Hct.fromInt(argbFromHex(hex.slice(0, 7))));
    const stop = dark ? stops.dark : stops.light;
    readable = readableUnder(colors);
    const picked = sources.map((source, index) => {
      const chroma = source.chroma >= 6 ? Math.max(source.chroma * stop.lift[index]!, stop.floor[index]!) : source.chroma;
      return pageColor({ hue: source.hue, chroma: chroma * share }, stop.tones[index]!, dark, readable!, 1, stop.cap[index]! * share);
    }) as Backdrop['colors'];
    gradient = { colors: picked, locations };
    if (gradientCache.size >= 64) gradientCache.delete(gradientCache.keys().next().value!);
    gradientCache.set(gradientKey, gradient);
  }
  const backdrop: Backdrop = {
    ...gradient,
    glow: glowKind === 'none' ? null : backdropGlows(gradient, dark, readable ?? readableUnder(colors), glowKind === 'full'),
  };
  if (made.size >= 64) made.delete(made.keys().next().value!);
  made.set(key, backdrop);
  return backdrop;
}

/**
 * Where the glows may sit, as fractions of the page's height: below the lyrics' song row and
 * chips and above the transport, whose washes (and the queue's pinned heading) take the
 * gradient's colour at their height (`backdropColorAt`), so the glows are gone before them.
 * They fade in and out over `edge`.
 */
export const glowBand = { top: 0.24, bottom: 0.64, edge: 0.1 } as const;
/**
 * Light's glows with the artwork reach on down behind the title and the transport, as iOS's
 * artwork glow does: a pale page in one flat pastel reads washed out next to dark's jewel tones.
 * Nothing under them reads the gradient's colour there (the lyrics take `art`'s band, the queue none).
 */
export const lightGlowBand = { top: 0.24, bottom: 0.99, edge: 0.12 } as const;

/**
 * The glows: where on the page (0 to 1 across and down), how far they reach (in widths; `tall`
 * scales the reach down the page) and how strong they are, and their colour as the gradient's own
 * there, `tone` tones lighter (or darker) and `lift` times as colourful. In dark, one soft radial
 * behind the artwork, wide and shallow so it has faded out well inside the band it may light: a
 * light in the page, never a strip or a pocket. In light, a pale halo and deeper pastel glows.
 * Always the gradient's hue, so the page stays one colour in shades.
 */
type GlowSpot = { u: number; v: number; radius: number; tall: number; weight: number; tone: number; lift: number };
const glowSpots: { dark: readonly GlowSpot[]; light: readonly GlowSpot[] } = {
  dark: [
    { u: 0.5, v: 0.4, radius: 0.62, tall: 0.3, weight: 0.85, tone: 8, lift: 1.25 },
  ],
  light: [
    { u: 0.5, v: 0.36, radius: 0.55, tall: 1, weight: 0.65, tone: 5, lift: 0.8 },
    { u: 1.02, v: 0.5, radius: 0.42, tall: 1, weight: 0.8, tone: -5, lift: 1.3 },
    { u: -0.02, v: 0.32, radius: 0.38, tall: 1, weight: 0.6, tone: -3, lift: 1.2 },
  ],
};
/**
 * Light's glow behind the title and the transport (`lightGlowBand`): a tall soft column of the
 * cover's colour, deeper and more colourful than the page, rising from the foot to the title.
 */
const controlsGlow: GlowSpot = { u: 0.5, v: 0.78, radius: 0.36, tall: 1.7, weight: 1, tone: -6, lift: 1.9 };

const glowSize = { w: 16, h: 24 } as const;
/** The taller band's image keeps about the same rows to a screen. */
const tallGlowRows = 44;

const smoothstep = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * Depth for a backdrop's flat gradient: soft glows in its own hue, lighter or deeper by a few
 * tones, as a small image (`glowSize`) with alpha laid over the band of the page they light
 * (`glowBand`) and scaled up, drawn once. Each glow's colour is readable on its own, as the
 * gradient's are, so the page under the text stays readable wherever they meet.
 */
export function backdropGlows(gradient: Pick<Backdrop, 'colors' | 'locations'>, dark: boolean, readable: (color: string) => boolean, controls = false): BackdropGlow {
  const band = controls ? lightGlowBand : glowBand;
  const spots = (dark ? glowSpots.dark : controls ? [...glowSpots.light, controlsGlow] : glowSpots.light).map(spot => {
    const at = Hct.fromInt(argbFromHex(backdropColorAt(gradient, spot.v)));
    const color = pageColor({ hue: at.hue, chroma: at.chroma * spot.lift }, at.tone + spot.tone, dark, readable, 1, dark ? 64 : 48);
    const value = parseInt(color.slice(1, 7), 16);
    return { ...spot, rgb: [(value >> 16) & 255, (value >> 8) & 255, value & 255] as const };
  });
  const w = glowSize.w, h = controls ? tallGlowRows : glowSize.h;
  const rgba = new Uint8Array(w * h * 4);
  // The page is about twice as tall as it is wide: a glow's reach down the page is in widths too.
  const aspect = 2.1;
  for (let y = 0; y < h; y++) {
    const v = band.top + (band.bottom - band.top) * (y / (h - 1));
    const window = smoothstep(band.top, band.top + band.edge, v) * (1 - smoothstep(band.bottom - band.edge, band.bottom, v));
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      let total = 0;
      const sum = [0, 0, 0];
      for (const spot of spots) {
        const weight = Math.exp(-((u - spot.u) ** 2 + ((v - spot.v) * aspect / spot.tall) ** 2) / (2 * spot.radius ** 2)) * spot.weight;
        total += weight;
        for (let c = 0; c < 3; c++) sum[c]! += spot.rgb[c]! * weight;
      }
      const at = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) rgba[at + c] = total > 0 ? Math.round(sum[c]! / total) : 0;
      rgba[at + 3] = Math.round(Math.min(1, total) * window * 255);
    }
  }
  return { top: band.top, bottom: band.bottom, w, h, rgba, uri: rgbaToDataURL(w, h, rgba) };
}

/** The backdrop's colour `fraction` of the way down the page, as the gradient draws it there. */
export function backdropColorAt({ colors, locations: at }: Pick<Backdrop, 'colors' | 'locations'>, fraction: number): string {
  const y = Math.min(1, Math.max(0, fraction));
  let index = 0;
  while (index < at.length - 2 && y > at[index + 1]!) index++;
  const span = at[index + 1]! - at[index]!;
  const t = span > 0 ? (y - at[index]!) / span : 0;
  const a = parseInt(colors[index]!.slice(1, 7), 16);
  const b = parseInt(colors[index + 1]!.slice(1, 7), 16);
  const value = [16, 8, 0].reduce((sum, shift) => {
    const from = (a >> shift) & 255;
    const to = (b >> shift) & 255;
    return sum | (Math.round(from + (to - from) * t) << shift);
  }, 0);
  return `#${value.toString(16).padStart(6, '0').toUpperCase()}`;
}

/**
 * A dark page in one colour all the way down: the cover's own (`coverSwatches`), deepening in
 * tone. Bands of the cover in their own chroma read as stripes across a dark page (a bright mint
 * strip at mid-height over a deeper band behind the title), so dark keeps to one; the light
 * page's pastel bands stay. Null for a grey cover, which keeps its bands' greys.
 */
function oneColour(thumbhash: string): Swatch[] | null {
  const cover = coverSwatches(thumbhash)[0];
  return cover && cover.chroma >= 6 ? [cover, cover, cover, cover] : null;
}

/** How far a band's hue may stray from the cover's dominant one and still be the same family. */
const hueFamily = 35;

/** Dull pink, peach, tan and orange to yellow: at a dark page's tones these turn maroon or brown (a vivid red stays a ruby). */
const dullWarm = ({ hue, chroma }: Swatch) => (hue >= 345 || hue <= 105) && chroma < 52;

/**
 * The dominant colour of the cover's top, upper-middle, lower-middle and bottom bands, from its
 * ThumbHash, kept to the cover's dominant hue family: a band with no colour of its own (a black
 * sky) or one in another hue takes the cover's dominant colour, so the page is one colour in
 * shades all the way down (`hueFamily`); so does a dull warm band on a dark page when the
 * cover's own colour is not one (it would be brown).
 */
function bands(thumbhash: string, dark: boolean): Swatch[] | null {
  const key = `${thumbhash}|${dark ? 'd' : 'l'}`;
  if (bandCache.has(key)) return bandCache.get(key)!;
  const image = decodeCover(thumbhash);
  const cover = coverSwatches(thumbhash)[0];
  let result: Swatch[] | null = null;
  if (image && cover) {
    const edges = [0, 0.3, 0.55, 0.8, 1];
    // A grey cover has no hue to keep to: its bands keep their own greys.
    const colourful = cover.chroma >= 6;
    result = edges.slice(0, -1).map((from, band) => {
      const own = swatchesOf(coverPixels(image, from, edges[band + 1]), image.w)[0];
      if (!own || salience(own) <= 0.02) return cover;
      if (colourful && hueDistance(own.hue, cover.hue) > hueFamily) return cover;
      return dark && dullWarm(own) && !dullWarm(cover) && colourful ? cover : own;
    });
  }
  if (bandCache.size >= 128) bandCache.delete(bandCache.keys().next().value!);
  bandCache.set(key, result);
  return result;
}
/**
 * A tonal container on the backdrop where it is `color`: the same hue a few tones lighter in
 * dark, as a surface container sits above its surface, rather than the scheme's near-black one
 * (which reads as a hole in a coloured page). Its text stays `onSurface`, which keeps 4.5:1 on it.
 */
export function tonalOn(color: string): string {
  const hct = Hct.fromInt(argbFromHex(color.slice(0, 7)));
  return hexFromArgb(Hct.from(hct.hue, Math.min(hct.chroma, 36), Math.min(hct.tone + 9, 40)).toInt()).toUpperCase();
}

/** The backdrop Now Playing draws, for what sits on it and must match it (the queue's pinned heading). */
export const BackdropContext = createContext<Backdrop | null>(null);
