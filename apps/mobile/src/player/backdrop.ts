import { createContext } from 'react';
import { argbFromHex, Hct, hexFromArgb } from '@material/material-color-utilities';
import type { Artwork } from '@squirmy/contracts';
import { coverPixels, coverSwatches, decodeCover, dominance, hueDistance, pageColor, readableUnder, swatchesOf, type Swatch } from '../material/coverPalette';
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
 * page and a pinned heading can take it (`backdropColorAt`).
 */
export type Backdrop = { colors: [string, string, string, string]; locations: [number, number, number, number] };

const locations: Backdrop['locations'] = [0, 0.38, 0.72, 1];
/**
 * Tones and chroma by stop. Dark: deep, deepening down the page, each band in as much of the
 * cover's chroma as its tone holds. Light: a quiet surface at the top (under the bar and the
 * artwork) and the bottom, and the cover's colours glowing across the middle, behind the title
 * and the transport, as iOS's mesh glows: a pale page in one flat pastel reads washed out.
 * The stops differ in tone and chroma; the hue stays the cover's (`bands`).
 */
const stops = {
  light: { tones: [91, 83, 85, 94], lift: [1, 2.2, 2.2, 1], cap: [16, 44, 40, 12], floor: [0, 30, 26, 0] },
  dark: { tones: [32, 26, 20, 15], lift: [1.5, 1.5, 1.5, 1.05], cap: [64, 64, 64, 64], floor: [0, 0, 0, 0] },
} as const;

const made = new Map<string, Backdrop>();

/**
 * The queue's backdrop in dark: the page's, at this share of its chroma. A list of covers on a
 * jewel-toned field reads loud (brick red under a red cover); quieter, the covers carry the colour.
 */
export const queueChroma = 0.68;

export function coverBackdrop(artwork: Pick<Artwork, 'thumbhash'> | null | undefined, colors: M3Colors, dark: boolean, { chroma: share = 1 }: { chroma?: number } = {}): Backdrop {
  const key = `${artwork?.thumbhash ?? ''}|${colors.primaryContainer}|${colors.onSurface}|${dark ? 'd' : 'l'}|${share}`;
  const cached = made.get(key);
  if (cached) return cached;
  // Without a cover, the scheme's primary family (its tertiary is another hue).
  const fallback = [colors.primaryContainer, colors.primaryContainer, colors.secondaryContainer, colors.surfaceContainer]
    .map(hex => Hct.fromInt(argbFromHex(hex.slice(0, 7))));
  const sources: Pick<Swatch, 'hue' | 'chroma'>[] = (artwork?.thumbhash ? bands(artwork.thumbhash, dark) : null) ?? fallback;
  const stop = dark ? stops.dark : stops.light;
  const readable = readableUnder(colors);
  const picked = sources.map((source, index) => {
    const chroma = source.chroma >= 6 ? Math.max(source.chroma * stop.lift[index]!, stop.floor[index]!) : source.chroma;
    return pageColor({ hue: source.hue, chroma: chroma * share }, stop.tones[index]!, dark, readable, 1, stop.cap[index]! * share);
  }) as Backdrop['colors'];
  const backdrop = { colors: picked, locations };
  if (made.size >= 64) made.delete(made.keys().next().value!);
  made.set(key, backdrop);
  return backdrop;
}

/** The backdrop's colour `fraction` of the way down the page, as the gradient draws it there. */
export function backdropColorAt({ colors, locations: at }: Backdrop, fraction: number): string {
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
  const image = decodeCover(thumbhash);
  const cover = coverSwatches(thumbhash)[0];
  if (!image || !cover) return null;
  const edges = [0, 0.3, 0.55, 0.8, 1];
  // A grey cover has no hue to keep to: its bands keep their own greys.
  const colourful = cover.chroma >= 6;
  return edges.slice(0, -1).map((from, band) => {
    const own = swatchesOf(coverPixels(image, from, edges[band + 1]))[0];
    if (!own || dominance(own) <= 0.02) return cover;
    if (colourful && hueDistance(own.hue, cover.hue) > hueFamily) return cover;
    return dark && dullWarm(own) && !dullWarm(cover) && colourful ? cover : own;
  });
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
