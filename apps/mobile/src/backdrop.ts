import { backdropBand, backdropPixels, gradientPixels, type BackdropAppearance } from '@squirmy/client-core';
import { rgbaToDataURL, rgbaToThumbHash, thumbHashToRGBA } from 'thumbhash';

/**
 * The backdrop behind an album page and Now Playing (client-core's `backdropPixel`: the cover's
 * ThumbHash, saturated and held in a band of brightness) as an image for `expo-image`. Nothing is
 * drawn on the GPU per frame: it is one small image, scaled up and left still.
 */

const toLinear = (value: number) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toByte = (linear: number) => {
  const c = Math.min(1, Math.max(0, linear));
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
};

function base64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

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
    const bytes = base64Bytes(thumbhash);
    // The header alone is five bytes; anything shorter decodes to an empty image.
    if (bytes.length < 5) throw new RangeError('ThumbHash too short');
    const { w, h, rgba } = thumbHashToRGBA(bytes);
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

/** OKLab (L, a, b) of linear sRGB. */
function linearToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Linear sRGB of OKLab (L, a, b), unclamped. */
function oklabToLinear(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const relativeLuminance = ([r, g, b]: readonly number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;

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

/**
 * Hues (OKLCH degrees) that turn brown or olive when held dark: oranges, ambers, yellows and
 * limes. A dark page prefers another hue of the cover to these and keeps them close to gray.
 */
const isWarm = (hue: number) => hue >= 42 && hue <= 128;
const hueBins = 36;

/** One cover's tone for a page: the hue it takes, how much of it, and how light the cover is on average. */
type CoverTone = { hue: number; chroma: number; lightness: number };

/**
 * The hue a page takes from a cover's pixels (linear sRGB, RGBA order): the hue most of the
 * cover's colour is, weighted by how coloured each pixel is, so a small vivid spot doesn't
 * outweigh a large field. Its chroma is the cover's average, so a mostly gray cover makes a
 * mostly gray page. Never a blend of two hues, which is what made a pink and green cover brown.
 */
function coverTone(linear: Float32Array, appearance: BackdropAppearance): CoverTone {
  const count = linear.length / 3;
  const hues = new Float32Array(count);
  const chromas = new Float32Array(count);
  const weights = new Float64Array(hueBins);
  let chromaSum = 0;
  let lightnessSum = 0;
  for (let index = 0; index < count; index++) {
    const [L, a, b] = linearToOklab(linear[index * 3]!, linear[index * 3 + 1]!, linear[index * 3 + 2]!);
    const chroma = Math.hypot(a, b);
    const hue = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
    hues[index] = hue;
    chromas[index] = chroma;
    chromaSum += chroma;
    lightnessSum += L;
    if (chroma >= 0.02) weights[Math.floor(hue / (360 / hueBins)) % hueBins] += chroma;
  }
  let best = -1;
  let bestWeight = 0;
  for (let bin = 0; bin < hueBins; bin++) {
    // A bin with its neighbours, so a hue split across two bins still counts whole.
    let weight = weights[(bin + hueBins - 1) % hueBins]! * 0.5 + weights[bin]! + weights[(bin + 1) % hueBins]! * 0.5;
    if (appearance === 'dark' && isWarm((bin + 0.5) * (360 / hueBins))) weight *= 0.5;
    if (weight > bestWeight) {
      best = bin;
      bestWeight = weight;
    }
  }
  if (best < 0) return { hue: 0, chroma: 0, lightness: lightnessSum / count };
  // The cover's own hue within the winning bins (their pixels' mean, weighted by chroma), not the bin's middle.
  const centre = (best + 0.5) * (360 / hueBins);
  let x = 0;
  let y = 0;
  for (let index = 0; index < count; index++) {
    const off = Math.abs(((hues[index]! - centre + 540) % 360) - 180);
    if (chromas[index]! < 0.02 || off > 360 / hueBins * 1.5) continue;
    x += chromas[index]! * Math.cos(hues[index]! * Math.PI / 180);
    y += chromas[index]! * Math.sin(hues[index]! * Math.PI / 180);
  }
  return { hue: (Math.atan2(y, x) * 180 / Math.PI + 360) % 360, chroma: chromaSum / count, lightness: lightnessSum / count };
}

/** The page's colour at lightness `L` (linear sRGB), in gamut and inside the band its text needs. */
function pagePixel(L: number, tone: CoverTone, appearance: BackdropAppearance): [number, number, number] {
  const limits = pageTone[appearance];
  const most = isWarm(tone.hue) ? limits.warmChroma : limits.chroma;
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

const hexOf = (linear: readonly number[]) => `#${linear.map(channel => toByte(channel).toString(16).padStart(2, '0')).join('')}`;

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
  let decoded: { w: number; h: number; rgba: Uint8Array } | null = null;
  try {
    const bytes = artwork.thumbhash ? base64Bytes(artwork.thumbhash) : null;
    if (bytes && bytes.length >= 5) decoded = thumbHashToRGBA(bytes);
  } catch {
    decoded = null;
  }
  // The cover's colour alone when there is no picture of it.
  const source = decoded ?? { w: 1, h: 1, rgba: new Uint8Array([...[1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16)), 255]) };
  const pixels = source.w * source.h;
  const linear = new Float32Array(pixels * 3);
  for (let index = 0; index < pixels; index++) {
    for (let channel = 0; channel < 3; channel++) linear[index * 3 + channel] = toLinear(source.rgba[index * 4 + channel]!);
  }
  const tone = coverTone(linear, appearance);
  const flatLinear = pagePixel(pageTone[appearance].lightness, tone, appearance);
  let flat = hexOf(flatLinear);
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

// ---------------------------------------------------------------------------
// iOS covers made from art (`artTone`)
// ---------------------------------------------------------------------------

/**
 * A made cover's field (a mix's, Top Songs') and a genre card's name band: the lightness and
 * the most chroma of the one colour they take from the art. Deep enough that white text on it
 * keeps 4.5:1, coloured enough to read as the art's, the same in light and dark appearance:
 * a cover is a picture, not a page.
 */
export const artToneLimits = { lightness: 0.42, chroma: 0.11, warmChroma: 0.085 } as const;

/** A made cover's field with no art to take a colour from: a deep neutral. */
export const blankTone = '#2E2C33';

/** The most relative luminance white text keeps 4.5:1 on. */
const whiteTextLuminance = 1.05 / 4.5 - 0.05;

const tones = new Map<string, string>();

/**
 * The one colour (`#RRGGBB`) a made cover or a genre card's name band takes from `artwork`:
 * the hue most of the cover's colour is (as a page's, `pageBackdrop`), at `artToneLimits`.
 * `blankTone` without art. Same in light and dark appearance.
 */
export function artTone(artwork: { color?: string | null; thumbhash?: string | null } | null | undefined): string {
  if (!artwork) return blankTone;
  const color = /^#?[0-9a-f]{6}/i.test(artwork.color ?? '') ? artwork.color!.replace(/^#?/, '#').slice(0, 7) : null;
  if (!color && !artwork.thumbhash) return blankTone;
  const key = artwork.thumbhash ?? color!;
  const cached = tones.get(key);
  if (cached) return cached;
  let decoded: { w: number; h: number; rgba: Uint8Array } | null = null;
  try {
    const bytes = artwork.thumbhash ? base64Bytes(artwork.thumbhash) : null;
    if (bytes && bytes.length >= 5) decoded = thumbHashToRGBA(bytes);
  } catch {
    decoded = null;
  }
  const source = decoded ?? (color ? { w: 1, h: 1, rgba: new Uint8Array([...[1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16)), 255]) } : null);
  if (!source) return blankTone;
  const pixels = source.w * source.h;
  const linear = new Float32Array(pixels * 3);
  for (let index = 0; index < pixels; index++) {
    for (let channel = 0; channel < 3; channel++) linear[index * 3 + channel] = toLinear(source.rgba[index * 4 + channel]!);
  }
  // Light's weighting: a cover's warm hue is its colour here, held deep but not near black.
  const tone = coverTone(linear, 'light');
  const radians = tone.hue * Math.PI / 180;
  const inGamut = (rgb: readonly number[]) => rgb.every(channel => channel >= -0.0005 && channel <= 1.0005);
  let chroma = Math.min(isWarm(tone.hue) ? artToneLimits.warmChroma : artToneLimits.chroma, tone.chroma * 1.4);
  let rgb = oklabToLinear(artToneLimits.lightness, chroma * Math.cos(radians), chroma * Math.sin(radians));
  for (let step = 0; step < 12 && !inGamut(rgb); step++) {
    chroma *= 0.8;
    rgb = oklabToLinear(artToneLimits.lightness, chroma * Math.cos(radians), chroma * Math.sin(radians));
  }
  let clamped = rgb.map(channel => Math.min(1, Math.max(0, channel)));
  const luminance = relativeLuminance(clamped);
  if (luminance > whiteTextLuminance) clamped = clamped.map(channel => channel * whiteTextLuminance / luminance);
  const made = hexOf(clamped);
  tones.set(key, made);
  if (tones.size > 256) tones.delete(tones.keys().next().value!);
  return made;
}
