import { backdropPixels, gradientPixels, type BackdropAppearance } from '@squirmy/client-core';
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
 * not decode. `contrast`: as Increase Contrast draws it, further from its text.
 */
export function backdropImage(thumbhash: string, appearance: BackdropAppearance, contrast = false): Backdrop | null {
  const key = `${appearance}:${contrast ? 'contrast:' : ''}${thumbhash}`;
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
    backdropPixels(rgba, appearance);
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
