import {
  backdropBand, backdropPixels, coverTone, decodeThumbhash, gradientPixels, isWarmHue, linearHex, linearToSrgb as toByte,
  srgbToLinear as toLinear, type BackdropAppearance, type CoverTone,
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
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  const xStart = Math.floor(w / 4);
  const xEnd = Math.ceil(w * 3 / 4);
  for (let y = from; y < to; y++) {
    let at = (y * w + xStart) * 4;
    for (let x = xStart; x < xEnd; x++, at += 4) {
      sumR += toLinear(rgba[at]!);
      sumG += toLinear(rgba[at + 1]!);
      sumB += toLinear(rgba[at + 2]!);
      count++;
    }
  }
  const n = Math.max(1, count);
  return `#${toByte(sumR / n).toString(16).padStart(2, '0')}${toByte(sumG / n).toString(16).padStart(2, '0')}${toByte(sumB / n).toString(16).padStart(2, '0')}`;
}

/**
 * How far Increase Contrast takes a backdrop further from its text: a dark one keeps this much
 * of its light, a light one goes this much of the way to white. Its text is then full white (or
 * black) over a page that still has the cover's colour.
 */
export const contrastHold = 0.5;

/** Precomputed 0–255 Increase Contrast byte tables per appearance. */
const holdLuts: Partial<Record<BackdropAppearance, Uint8Array>> = {};
function holdLut(appearance: BackdropAppearance): Uint8Array {
  let lut = holdLuts[appearance];
  if (lut) return lut;
  lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const linear = toLinear(i);
    lut[i] = toByte(appearance === 'dark' ? linear * contrastHold : linear + (1 - linear) * contrastHold);
  }
  holdLuts[appearance] = lut;
  return lut;
}

/** One channel (0–255) of a backdrop held further from its text under Increase Contrast. */
function held(value: number, appearance: BackdropAppearance): number {
  return holdLut(appearance)[value]!;
}

/** `rgba`'s pixels held further from their text, in place (`contrastHold`). */
function holdPixels(rgba: Uint8Array | Uint8ClampedArray, appearance: BackdropAppearance) {
  const lut = holdLut(appearance);
  for (let at = 0; at < rgba.length; at += 4) {
    rgba[at] = lut[rgba[at]!]!;
    rgba[at + 1] = lut[rgba[at + 1]!]!;
    rgba[at + 2] = lut[rgba[at + 2]!]!;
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

/** Precomputed constants for evaluating `pagePixel` across all pixels of one cover. */
type PageToneParams = { cos: number; sin: number; baseChroma: number; isDark: boolean; band: number };

function pageToneParams(tone: CoverTone, appearance: BackdropAppearance): PageToneParams {
  const limits = pageTone[appearance];
  const most = isWarmHue(tone.hue) ? limits.warmChroma : limits.chroma;
  const radians = tone.hue * Math.PI / 180;
  const isDark = appearance === 'dark';
  return {
    cos: Math.cos(radians),
    sin: Math.sin(radians),
    baseChroma: Math.min(most, tone.chroma * (isDark ? 1.3 : 1)),
    isDark,
    band: backdropBand[appearance],
  };
}

/** Writes one page pixel (linear sRGB -> sRGB bytes) at `rgba[out..out+3]` without allocations. */
function writePagePixel(L: number, params: PageToneParams, rgba: Uint8Array, out: number): void {
  let chroma = params.baseChroma;
  const { cos, sin, isDark, band } = params;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let step = 0; step <= 12; step++) {
    const a = chroma * cos;
    const okB = chroma * sin;
    const l0 = L + 0.3963377774 * a + 0.2158037573 * okB;
    const m0 = L - 0.1055613458 * a - 0.0638541728 * okB;
    const s0 = L - 0.0894841775 * a - 1.291485548 * okB;
    const l = l0 * l0 * l0;
    const m = m0 * m0 * m0;
    const s = s0 * s0 * s0;
    r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    if (r >= -0.0005 && r <= 1.0005 && g >= -0.0005 && g <= 1.0005 && b >= -0.0005 && b <= 1.0005) break;
    // Less chroma until the colour exists in sRGB: a page shows the hue weaker, never another one.
    if (step < 12) chroma *= 0.8;
  }
  if (r < 0) r = 0; else if (r > 1) r = 1;
  if (g < 0) g = 0; else if (g > 1) g = 1;
  if (b < 0) b = 0; else if (b > 1) b = 1;
  // The band client-core keeps text legible in: a dark page dims, a light one lightens toward white.
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (isDark && luminance > band) {
    const scale = band / luminance;
    r *= scale;
    g *= scale;
    b *= scale;
  } else if (!isDark && luminance < band) {
    const keep = (1 - band) / (1 - luminance);
    r = 1 - (1 - r) * keep;
    g = 1 - (1 - g) * keep;
    b = 1 - (1 - b) * keep;
  }
  rgba[out] = toByte(r);
  rgba[out + 1] = toByte(g);
  rgba[out + 2] = toByte(b);
  rgba[out + 3] = 255;
}

/** The page's flat colour at lightness `L` (linear sRGB), in gamut and inside the band its text needs. */
function pagePixel(L: number, params: PageToneParams): [number, number, number] {
  let chroma = params.baseChroma;
  const { cos, sin, isDark, band } = params;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let step = 0; step <= 12; step++) {
    const a = chroma * cos;
    const okB = chroma * sin;
    const l0 = L + 0.3963377774 * a + 0.2158037573 * okB;
    const m0 = L - 0.1055613458 * a - 0.0638541728 * okB;
    const s0 = L - 0.0894841775 * a - 1.291485548 * okB;
    const l = l0 * l0 * l0;
    const m = m0 * m0 * m0;
    const s = s0 * s0 * s0;
    r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    if (r >= -0.0005 && r <= 1.0005 && g >= -0.0005 && g <= 1.0005 && b >= -0.0005 && b <= 1.0005) break;
    if (step < 12) chroma *= 0.8;
  }
  if (r < 0) r = 0; else if (r > 1) r = 1;
  if (g < 0) g = 0; else if (g > 1) g = 1;
  if (b < 0) b = 0; else if (b > 1) b = 1;
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (isDark && luminance > band) {
    const scale = band / luminance;
    return [r * scale, g * scale, b * scale];
  }
  if (!isDark && luminance < band) {
    const keep = (1 - band) / (1 - luminance);
    return [1 - (1 - r) * keep, 1 - (1 - g) * keep, 1 - (1 - b) * keep];
  }
  return [r, g, b];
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
    const src = index * 4;
    const dst = index * 3;
    linear[dst] = toLinear(source.rgba[src]!);
    linear[dst + 1] = toLinear(source.rgba[src + 1]!);
    linear[dst + 2] = toLinear(source.rgba[src + 2]!);
  }
  const lightnesses = decoded ? new Float32Array(pixels) : undefined;
  const tone = coverTone(linear, appearance, lightnesses);
  const params = pageToneParams(tone, appearance);
  const { lightness: baseL, swing } = pageTone[appearance];
  const flatLinear = pagePixel(baseL, params);
  let flat = linearHex(flatLinear);
  if (contrast) flat = contrastBackdropColor(flat, appearance);
  let made: Backdrop & { color: string };
  if (decoded && lightnesses) {
    const rgba = new Uint8Array(pixels * 4);
    const meanL = tone.lightness;
    for (let index = 0; index < pixels; index++) {
      let delta = (lightnesses[index]! - meanL) * 0.25;
      if (delta < -swing) delta = -swing; else if (delta > swing) delta = swing;
      writePagePixel(baseL + delta, params, rgba, index * 4);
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
