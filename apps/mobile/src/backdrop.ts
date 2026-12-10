import {
  backdropBand, backdropPixels, coverTone, decodeThumbhash, gradientPixels, isWarmHue, linearHex, linearToOklab, linearToSrgb as toByte,
  oklabToLinear, relativeLuminance, srgbToLinear as toLinear, type BackdropAppearance, type CoverTone,
} from '@squirmy/client-core';
import { rgbaToDataURL, rgbaToThumbHash } from 'thumbhash';

/**
 * The backdrop behind an album page and Now Playing (client-core's `backdropPixel`: the cover's
 * ThumbHash, saturated and held in a band of brightness) as an image for `expo-image`. Nothing is
 * drawn on the GPU per frame: it is one small image, scaled up and left still.
 */

/** A backdrop drawn: the image, and the colours along its top and bottom edges, which the screen's edges fade into. */
export type Backdrop = { uri: string; top: string; bottom: string };

const made = new Map<string, Backdrop | null>();
/** Backdrops kept decoded: a page and Now Playing ask for the same few covers again and again. */
const keep = 48;

/**
 * The mean colour of the rows from `from` to `to`, across the middle half of the image: on a
 * phone in portrait the square cover is scaled to the screen's height, so its sides are cut off.
 */
function bandColor(w: number, rgba: Uint8Array, from: number, to: number): string {
  const sums = [0, 0, 0];
  let count = 0;
  for (let y = from; y < to; y++) {
    for (let x = Math.floor(w / 4); x < Math.ceil(w * 3 / 4); x++) {
      const at = (y * w + x) * 4;
      for (let channel = 0; channel < 3; channel++) sums[channel]! += toLinear(rgba[at + channel]!);
      count++;
    }
  }
  return `#${sums.map(sum => toByte(sum / Math.max(1, count)).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * How far Increase Contrast takes a backdrop further from its text: a dark one keeps this much
 * of its light, a light one goes this much of the way to white. Its text is then full white (or
 * black) over a page that still has the cover's colour.
 */
export const contrastHold = 0.5;

/** One channel (0–255) of a backdrop held further from its text under Increase Contrast. */
function held(value: number, appearance: BackdropAppearance): number {
  const linear = toLinear(value);
  return toByte(appearance === 'dark' ? linear * contrastHold : linear + (1 - linear) * contrastHold);
}

/** `rgba`'s pixels held further from their text, in place (`contrastHold`). */
function holdPixels(rgba: Uint8Array | Uint8ClampedArray, appearance: BackdropAppearance) {
  for (let at = 0; at < rgba.length; at += 4) {
    for (let channel = 0; channel < 3; channel++) rgba[at + channel] = held(rgba[at + channel]!, appearance);
  }
}

/** A backdrop's flat colour (`#RRGGBB`) under Increase Contrast (`contrastHold`). */
export function contrastBackdropColor(hex: string, appearance: BackdropAppearance): string {
  const channels = [1, 3, 5].map(at => held(parseInt(hex.slice(at, at + 2), 16), appearance));
  return `#${channels.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The backdrop for a cover's ThumbHash, its image as a PNG data URI; null for a hash that does
 * not decode. `contrast`: as Increase Contrast draws it, further from its text. `vibrant`: as
 * bright as the band allows (client-core's `BackdropOptions`).
 */
export function backdropImage(thumbhash: string, appearance: BackdropAppearance, contrast = false, vibrant = false): Backdrop | null {
  const key = `${appearance}:${contrast ? 'contrast:' : ''}${vibrant ? 'vibrant:' : ''}${thumbhash}`;
  const cached = made.get(key);
  if (cached !== undefined) {
    // Most recently used last, so the oldest goes first.
    made.delete(key);
    made.set(key, cached);
    return cached;
  }
  let backdrop: Backdrop | null = null;
  try {
    const decoded = decodeThumbhash(thumbhash);
    if (!decoded) throw new RangeError('ThumbHash does not decode');
    const { w, h, rgba } = decoded;
    backdropPixels(rgba, appearance, { vibrant });
    if (contrast) holdPixels(rgba, appearance);
    const band = Math.max(1, Math.round(h * 0.12));
    backdrop = { uri: rgbaToDataURL(w, h, rgba), top: bandColor(w, rgba, 0, band), bottom: bandColor(w, rgba, h - band, h) };
  } catch {
    backdrop = null;
  }
  made.set(key, backdrop);
  if (made.size > keep) made.delete(made.keys().next().value!);
  return backdrop;
}

// ---------------------------------------------------------------------------
// iOS pages: one hue from the cover (`pageBackdrop`)
// ---------------------------------------------------------------------------

/**
 * How an iOS page is coloured from its cover, per appearance: the lightness the page sits at
 * (OKLab), how far the cover's light and shade may move it, and the most chroma it may carry.
 * Dark pages stay deep and light ones pale, so the text over them is white or black at the
 * contrast client-core's `backdropBand` keeps, and a cover's colour tints the page rather than
 * painting it.
 */
export const pageTone = {
  dark: { lightness: 0.29, swing: 0.035, chroma: 0.075, warmChroma: 0.024 },
  light: { lightness: 0.9, swing: 0.025, chroma: 0.06, warmChroma: 0.05 },
} as const satisfies Record<BackdropAppearance, { lightness: number; swing: number; chroma: number; warmChroma: number }>;

/** The page's colour at lightness `L` (linear sRGB), in gamut and inside the band its text needs. */
function pagePixel(L: number, tone: CoverTone, appearance: BackdropAppearance): [number, number, number] {
  const limits = pageTone[appearance];
  const most = isWarmHue(tone.hue) ? limits.warmChroma : limits.chroma;
  const radians = tone.hue * Math.PI / 180;
  const inGamut = (rgb: readonly number[]) => rgb.every(channel => channel >= -0.0005 && channel <= 1.0005);
  let chroma = Math.min(most, tone.chroma * (appearance === 'dark' ? 1.3 : 1));
  let rgb = oklabToLinear(L, chroma * Math.cos(radians), chroma * Math.sin(radians));
  // Less chroma until the colour exists in sRGB: a page shows the hue weaker, never another one.
  for (let step = 0; step < 12 && !inGamut(rgb); step++) {
    chroma *= 0.8;
    rgb = oklabToLinear(L, chroma * Math.cos(radians), chroma * Math.sin(radians));
  }
  const clamped = rgb.map(channel => Math.min(1, Math.max(0, channel))) as [number, number, number];
  // The band client-core keeps text legible in: a dark page dims, a light one lightens toward white.
  const luminance = relativeLuminance(clamped);
  const band = backdropBand[appearance];
  if (appearance === 'dark' && luminance > band) return clamped.map(channel => channel * band / luminance) as [number, number, number];
  if (appearance === 'light' && luminance < band) {
    const keep = (1 - band) / (1 - luminance);
    return clamped.map(channel => 1 - (1 - channel) * keep) as [number, number, number];
  }
  return clamped;
}

/** The lightness a pixel of the cover takes on the page: the page's own, moved a little by the cover's light and shade. */
function pageLightness(L: number, tone: CoverTone, appearance: BackdropAppearance): number {
  const { lightness, swing } = pageTone[appearance];
  return lightness + Math.max(-swing, Math.min(swing, (L - tone.lightness) * 0.25));
}

const pages = new Map<string, Backdrop & { color: string }>();

/**
 * An iOS page's backdrop from its cover (Apple Music's album page: one colour from the cover,
 * deep in dark appearance and pale in light): one hue, the cover's, at a lightness and chroma
 * held per appearance (`pageTone`), shaded a little where the cover is lighter or darker. Never
 * several hues: a multi-colour cover gives its main one. `color` is its flat colour, drawn
 * first and for a cover with no ThumbHash; `uri` the shaded image (null without a ThumbHash).
 * `contrast`: as Increase Contrast draws it, further from its text (`contrastHold`).
 */
export function pageBackdrop(artwork: { color?: string | null; thumbhash?: string | null }, appearance: BackdropAppearance, contrast = false): Backdrop & { color: string } {
  const color = /^#?[0-9a-f]{6}/i.test(artwork.color ?? '') ? artwork.color!.replace(/^#?/, '#').slice(0, 7) : '#3F4854';
  const key = `${appearance}:${contrast ? 'contrast:' : ''}${artwork.thumbhash ?? color}`;
  const cached = pages.get(key);
  if (cached) {
    pages.delete(key);
    pages.set(key, cached);
    return cached;
  }
  const decoded = artwork.thumbhash ? decodeThumbhash(artwork.thumbhash) : null;
  // The cover's colour alone when there is no picture of it.
  const source = decoded ?? { w: 1, h: 1, rgba: new Uint8Array([...[1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16)), 255]) };
  const pixels = source.w * source.h;
  const linear = new Float32Array(pixels * 3);
  for (let index = 0; index < pixels; index++) {
    for (let channel = 0; channel < 3; channel++) linear[index * 3 + channel] = toLinear(source.rgba[index * 4 + channel]!);
  }
  const tone = coverTone(linear, appearance);
  const flatLinear = pagePixel(pageTone[appearance].lightness, tone, appearance);
  let flat = linearHex(flatLinear);
  if (contrast) flat = contrastBackdropColor(flat, appearance);
  let made: Backdrop & { color: string };
  if (decoded) {
    const rgba = new Uint8Array(pixels * 4);
    for (let index = 0; index < pixels; index++) {
      const [L] = linearToOklab(linear[index * 3]!, linear[index * 3 + 1]!, linear[index * 3 + 2]!);
      const pixel = pagePixel(pageLightness(L, tone, appearance), tone, appearance);
      for (let channel = 0; channel < 3; channel++) rgba[index * 4 + channel] = toByte(pixel[channel]!);
      rgba[index * 4 + 3] = 255;
    }
    if (contrast) holdPixels(rgba, appearance);
    const band = Math.max(1, Math.round(decoded.h * 0.12));
    made = { color: flat, uri: rgbaToDataURL(decoded.w, decoded.h, rgba), top: bandColor(decoded.w, rgba, 0, band), bottom: bandColor(decoded.w, rgba, decoded.h - band, decoded.h) };
  } else {
    made = { color: flat, uri: '', top: flat, bottom: flat };
  }
  pages.set(key, made);
  if (pages.size > keep) pages.delete(pages.keys().next().value!);
  return made;
}

/**
 * A ThumbHash of a diagonal gradient through `colors` (`#RRGGBB`), for a list with no cover of
 * its own (Liked Songs, history) to have a backdrop of its tile's colours.
 */
export function gradientThumbhash(colors: readonly string[]): string {
  const size = 16;
  const bytes = rgbaToThumbHash(size, size, gradientPixels(colors, size));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
