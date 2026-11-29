import { rgbaToDataURL, rgbaToThumbHash, thumbHashToRGBA } from 'thumbhash';

/**
 * The colour behind an album page and Now Playing, made from the cover: its colours twice as
 * saturated and blurred past recognition, as Apple Music's pages are. A cover's ThumbHash is
 * already that blur (a few dozen pixels of its low frequencies), so the backdrop is the
 * ThumbHash decoded, saturated and kept in a band of brightness where the page's text reads.
 * Nothing is drawn on the GPU per frame: it is one small image, scaled up and left still.
 */
export type BackdropAppearance = 'dark' | 'light';

/** How much more saturated than the cover. */
export const backdropSaturation = 2;

/**
 * The brightest a dark backdrop gets, and the dimmest a light one, as relative luminance.
 * White text keeps 8:1 or more over every pixel of a dark backdrop, and the artwork palettes'
 * secondary text 4.5:1 (`theme.ts`; checked in `backdrop.test.ts`). The light band holds the
 * same for dark text.
 */
export const darkCeiling = 0.085;
export const lightFloor = 0.62;

const toLinear = (value: number) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toByte = (linear: number) => {
  const c = Math.min(1, Math.max(0, linear));
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
};

/**
 * One pixel of the backdrop from one of the cover: saturated as SwiftUI's `saturation` and Core
 * Image's colour controls do (away from its luma, in the encoded values), then darkened (or
 * lightened) toward the band, keeping its hue.
 */
export function backdropPixel(r: number, g: number, b: number, appearance: BackdropAppearance): [number, number, number] {
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const saturated = [r, g, b].map(c => Math.min(255, Math.max(0, luma + backdropSaturation * (c - luma))));
  const linear = saturated.map(toLinear) as [number, number, number];
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  if (appearance === 'dark') {
    if (luminance <= darkCeiling) return saturated.map(Math.round) as [number, number, number];
    const scale = darkCeiling / luminance;
    return linear.map(c => toByte(c * scale)) as [number, number, number];
  }
  if (luminance >= lightFloor) return saturated.map(Math.round) as [number, number, number];
  // Toward white: scaling the distance from white keeps the hue, and luminance is linear in it.
  const keep = (1 - lightFloor) / (1 - luminance);
  return linear.map(c => toByte(1 - (1 - c) * keep)) as [number, number, number];
}

/** `#RRGGBB` through `backdropPixel`: the backdrop's flat colour, for a cover with no ThumbHash or before it draws. */
export function backdropColor(hex: string, appearance: BackdropAppearance): string {
  const match = /^#?([0-9a-f]{6})/i.exec(hex);
  const value = match ? parseInt(match[1]!, 16) : 0x3f4854;
  const pixel = backdropPixel(value >> 16 & 255, value >> 8 & 255, value & 255, appearance);
  return `#${pixel.map(c => c.toString(16).padStart(2, '0')).join('')}`;
}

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

/** The backdrop for a cover's ThumbHash, its image as a PNG data URI; null for a hash that does not decode. */
export function backdropImage(thumbhash: string, appearance: BackdropAppearance): Backdrop | null {
  const key = `${appearance}:${thumbhash}`;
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
    for (let at = 0; at < rgba.length; at += 4) {
      const [r, g, b] = backdropPixel(rgba[at]!, rgba[at + 1]!, rgba[at + 2]!, appearance);
      rgba[at] = r;
      rgba[at + 1] = g;
      rgba[at + 2] = b;
      // A cover with transparency still fills the screen.
      rgba[at + 3] = 255;
    }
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
  const stops = colors.map(hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)));
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * (size - 1)) * (stops.length - 1);
      const from = stops[Math.min(stops.length - 2, Math.floor(t))]!;
      const to = stops[Math.min(stops.length - 1, Math.floor(t) + 1)]!;
      const mix = t - Math.min(stops.length - 2, Math.floor(t));
      const at = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel++) rgba[at + channel] = Math.round(from[channel]! + (to[channel]! - from[channel]!) * mix);
      rgba[at + 3] = 255;
    }
  }
  const bytes = rgbaToThumbHash(size, size, rgba);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
