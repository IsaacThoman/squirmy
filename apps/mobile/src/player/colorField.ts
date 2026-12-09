import { rgbaToDataURL, thumbHashToRGBA } from 'thumbhash';

/**
 * Now Playing's colour field on iOS: the cover's ThumbHash, already blurred past recognition,
 * held in a narrow band of lightness and a low ceiling of colour, as Apple Music's is. The shared
 * backdrop (client-core's `backdropPixel`) doubles the cover's saturation, which on a bright
 * cover reads as neon in dark appearance and as a washed pastel in light. Here each pixel is
 * taken to OKLab, where lightness and colourfulness are separate and perceptual: lightness is
 * mapped into the band, chroma is capped, and the hue is kept. The field is also pulled toward
 * its own mean, so it reads as one calm colour with a little movement rather than a mesh.
 */

export type FieldAppearance = 'dark' | 'light';

type Band = {
  /** OKLab lightness the darkest and the brightest part of the cover map to. */
  from: number;
  to: number;
  /** The most OKLab chroma any pixel keeps. */
  chroma: number;
  /** How far each pixel is pulled toward the field's mean, 0 to 1. */
  calm: number;
};

/**
 * White text keeps at least 8:1 over every pixel of a dark field (relative luminance at most
 * about 0.035, OKLab lightness 0.33), and black text over a light one (luminance at least 0.62,
 * lightness 0.853). Increase Contrast narrows both bands and takes out more colour.
 */
export const fieldBands: Readonly<Record<FieldAppearance, Readonly<Record<'normal' | 'contrast', Band>>>> = {
  dark: {
    normal: { from: 0.2, to: 0.32, chroma: 0.07, calm: 0.4 },
    contrast: { from: 0.16, to: 0.24, chroma: 0.05, calm: 0.5 },
  },
  light: {
    normal: { from: 0.885, to: 0.94, chroma: 0.032, calm: 0.45 },
    contrast: { from: 0.92, to: 0.96, chroma: 0.03, calm: 0.5 },
  },
};

const toLinear = (value: number) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toByte = (linear: number) => {
  const c = Math.min(1, Math.max(0, linear));
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
};

type Lab = [number, number, number];

function toOklab(r: number, g: number, b: number): Lab {
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function toLinearRgb([L, a, b]: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** Relative luminance of linear RGB. */
const luminance = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * One OKLab colour into the band, as sRGB bytes. Chroma that would leave the gamut at that
 * lightness is reduced further rather than clipped per channel, which would shift the hue.
 */
function inBand(lab: Lab, band: Band): [number, number, number] {
  const [L, a, b] = lab;
  const lightness = band.from + (band.to - band.from) * Math.min(1, Math.max(0, L));
  const chroma = Math.hypot(a, b);
  let keep = chroma > band.chroma ? band.chroma / chroma : 1;
  let rgb = toLinearRgb([lightness, a * keep, b * keep]);
  for (let tries = 0; tries < 8 && rgb.some(c => c < 0 || c > 1); tries++) {
    keep *= 0.7;
    rgb = toLinearRgb([lightness, a * keep, b * keep]);
  }
  return rgb.map(toByte) as [number, number, number];
}

/** RGBA pixels (a decoded ThumbHash) made Now Playing's field, in place. */
export function fieldPixels(rgba: Uint8Array | Uint8ClampedArray, appearance: FieldAppearance, increaseContrast: boolean): void {
  const band = fieldBands[appearance][increaseContrast ? 'contrast' : 'normal'];
  const count = rgba.length / 4;
  const labs: Lab[] = [];
  const mean: Lab = [0, 0, 0];
  for (let at = 0; at < rgba.length; at += 4) {
    const lab = toOklab(rgba[at]!, rgba[at + 1]!, rgba[at + 2]!);
    labs.push(lab);
    for (let channel = 0; channel < 3; channel++) mean[channel]! += lab[channel]! / count;
  }
  labs.forEach((lab, index) => {
    const calmed = lab.map((value, channel) => value + (mean[channel]! - value) * band.calm) as Lab;
    const [r, g, b] = inBand(calmed, band);
    const at = index * 4;
    rgba[at] = r;
    rgba[at + 1] = g;
    rgba[at + 2] = b;
    rgba[at + 3] = 255;
  });
}

/** `#RRGGBB` into the band: the field's flat colour, before the cover's hash draws or without one, and under Reduce Transparency. */
export function fieldColor(hex: string, appearance: FieldAppearance, increaseContrast: boolean): string {
  const match = /^#?([0-9a-f]{6})/i.exec(hex);
  const value = match ? parseInt(match[1]!, 16) : 0x3f4854;
  const band = fieldBands[appearance][increaseContrast ? 'contrast' : 'normal'];
  const pixel = inBand(toOklab(value >> 16 & 255, value >> 8 & 255, value & 255), band);
  return `#${pixel.map(c => c.toString(16).padStart(2, '0')).join('')}`;
}

/** The relative luminance of `#RRGGBB`, for the tests' contrast checks. */
export function hexLuminance(hex: string): number {
  const value = parseInt(hex.slice(1, 7), 16);
  return luminance([toLinear(value >> 16 & 255), toLinear(value >> 8 & 255), toLinear(value & 255)]);
}

/** The OKLab chroma of `#RRGGBB`, for the tests. */
export function hexChroma(hex: string): number {
  const value = parseInt(hex.slice(1, 7), 16);
  const [, a, b] = toOklab(value >> 16 & 255, value >> 8 & 255, value & 255);
  return Math.hypot(a, b);
}

function base64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const made = new Map<string, string | null>();
const keep = 24;

/** The field for a cover's ThumbHash as a PNG data URI; null for a hash that does not decode. */
export function fieldImage(thumbhash: string, appearance: FieldAppearance, increaseContrast: boolean): string | null {
  const key = `${appearance}:${increaseContrast ? 1 : 0}:${thumbhash}`;
  const cached = made.get(key);
  if (cached !== undefined) {
    made.delete(key);
    made.set(key, cached);
    return cached;
  }
  let uri: string | null = null;
  try {
    const bytes = base64Bytes(thumbhash);
    if (bytes.length < 5) throw new RangeError('ThumbHash too short');
    const { w, h, rgba } = thumbHashToRGBA(bytes);
    fieldPixels(rgba, appearance, increaseContrast);
    uri = rgbaToDataURL(w, h, rgba);
  } catch {
    uri = null;
  }
  made.set(key, uri);
  if (made.size > keep) made.delete(made.keys().next().value!);
  return uri;
}
