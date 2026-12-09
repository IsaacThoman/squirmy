import { rgbaToDataURL, thumbHashToRGBA } from 'thumbhash';

/**
 * Now Playing's colour field on iOS: the cover's ThumbHash, already blurred past recognition,
 * held in a deep band of lightness under a ceiling of colour, as Apple Music's is. Now Playing is a
 * dark stage in either appearance (white text over it, as Apple Music's), so there is one band. It is drawn
 * as a few soft spots of the cover's colours drifting slowly over one base colour (`fieldSpots`,
 * the native `ColorField`), or as the still image of the hash (`fieldImage`) where that view is missing. The shared
 * backdrop (client-core's `backdropPixel`) doubles the cover's saturation, which on a bright
 * cover reads as neon. Here each pixel is
 * taken to OKLab, where lightness and colourfulness are separate and perceptual: lightness is
 * mapped into the band, chroma is capped, and the hue is kept. The field is also pulled toward
 * its own mean, so it reads as one calm colour with a little movement rather than a mesh.
 */

export type Band = {
  /** OKLab lightness the darkest and the brightest part of the cover map to. */
  from: number;
  to: number;
  /** The most OKLab chroma any pixel keeps. */
  chroma: number;
  /** The most the drifting spots keep: a little more, as they are a few colours rather than the whole cover. */
  spotChroma: number;
  /** How far each pixel is pulled toward the field's mean, 0 to 1. */
  calm: number;
  /**
   * How much the cover's chroma is raised before the cap: a pastel cover (mint, peach) has little
   * chroma, and that little at a deep lightness reads as black. Grey stays grey (0 × anything).
   */
  gain: number;
};

/**
 * White text keeps at least 8:1 over every pixel of the field, and the liked heart's pale purple
 * 7:1 (relative luminance at most about 0.035, OKLab lightness 0.33). Within that the field keeps
 * as much of the cover's colour as sRGB shows that dark, so it reads as the cover's own: red stays
 * red and teal teal, not a tinted grey. Increase Contrast holds it darker and takes out colour.
 */
export const fieldBands: Readonly<Record<'normal' | 'contrast', Band>> = {
  normal: { from: 0.22, to: 0.32, chroma: 0.1, spotChroma: 0.14, calm: 0.25, gain: 1.8 },
  contrast: { from: 0.15, to: 0.24, chroma: 0.06, spotChroma: 0.08, calm: 0.45, gain: 1.2 },
};

const bandFor = (increaseContrast: boolean) => fieldBands[increaseContrast ? 'contrast' : 'normal'];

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
  return atLightness(lab, band.from + (band.to - band.from) * Math.min(1, Math.max(0, lab[0])), band.chroma, band.gain);
}

/** `lab`'s hue at `lightness`, its chroma raised by `gain`, capped at `cap` and then to what sRGB can show there. */
function atLightness([, a, b]: Lab, lightness: number, cap: number, gain = 1): [number, number, number] {
  const chroma = Math.hypot(a, b);
  let keep = chroma * gain > cap ? cap / chroma : gain;
  const inGamut = (scale: number) => toLinearRgb([lightness, a * scale, b * scale]).every(c => c >= 0 && c <= 1);
  // The most of that chroma sRGB shows at this lightness, found by halving.
  if (!inGamut(keep)) {
    let low = 0;
    for (let step = 0; step < 12; step++) {
      const middle = (low + keep) / 2;
      if (inGamut(middle)) low = middle;
      else keep = middle;
    }
    keep = low;
  }
  return toLinearRgb([lightness, a * keep, b * keep]).map(toByte) as [number, number, number];
}

/** RGBA pixels (a decoded ThumbHash) made Now Playing's field, in place. */
export function fieldPixels(rgba: Uint8Array | Uint8ClampedArray, increaseContrast: boolean): void {
  const band = bandFor(increaseContrast);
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
export function fieldColor(hex: string, increaseContrast: boolean): string {
  const match = /^#?([0-9a-f]{6})/i.exec(hex);
  const value = match ? parseInt(match[1]!, 16) : 0x3f4854;
  const band = bandFor(increaseContrast);
  return toHex(inBand(toOklab(value >> 16 & 255, value >> 8 & 255, value & 255), band));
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

const toHex = (pixel: readonly number[]) => `#${pixel.map(c => c.toString(16).padStart(2, '0')).join('')}`;

/** The field as the native view draws it: a base colour and four spots (top left, top right, bottom left, bottom right). */
export type FieldSpots = { base: string; spots: [string, string, string, string] };

/**
 * The field for a cover's ThumbHash as spots: the cover's four main colours (k-means in OKLab, hue
 * weighted over lightness), each placed at the corner nearest where it sits on the cover, over the
 * whole cover's mean. Each keeps its hue and (capped) chroma, pulled half as far toward the mean as
 * the image's pixels; their lightness is spread across the whole band, darkest colour at its bottom
 * and brightest at its top, so even a cover of one colour moves in light and shade. Null for a hash
 * that does not decode.
 */
export function fieldSpots(thumbhash: string, increaseContrast: boolean): FieldSpots | null {
  const key = `${increaseContrast ? 1 : 0}:${thumbhash}`;
  const cached = spotsMade.get(key);
  if (cached !== undefined) return cached;
  let spots: FieldSpots | null = null;
  try {
    const bytes = base64Bytes(thumbhash);
    if (bytes.length < 5) throw new RangeError('ThumbHash too short');
    const { w, h, rgba } = thumbHashToRGBA(bytes);
    spots = spotsOf(w, h, rgba, bandFor(increaseContrast));
  } catch {
    spots = null;
  }
  spotsMade.set(key, spots);
  if (spotsMade.size > keep) spotsMade.delete(spotsMade.keys().next().value!);
  return spots;
}

/** `fieldSpots` from decoded pixels, for the tests. */
export function spotsOf(w: number, h: number, rgba: Uint8Array | Uint8ClampedArray, band: Band): FieldSpots {
  const count = w * h;
  const pixels: Lab[] = [];
  const mean: Lab = [0, 0, 0];
  for (let at = 0; at < count; at++) {
    const lab = toOklab(rgba[at * 4]!, rgba[at * 4 + 1]!, rgba[at * 4 + 2]!);
    pixels.push(lab);
    for (let channel = 0; channel < 3; channel++) mean[channel]! += lab[channel]! / count;
  }
  const clusters = mainColours(pixels, w, h);
  const colours = clusters.map(({ lab }) => lab.map((own, channel) => own + (mean[channel]! - own) * band.calm / 2) as Lab);
  // Each colour to the corner nearest its pixels' middle, over every way of placing the four.
  const corners = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]] as const;
  let placing = [0, 1, 2, 3];
  let best = Infinity;
  for (const order of permutations([0, 1, 2, 3])) {
    const cost = order.reduce((sum, cluster, corner) =>
      sum + Math.hypot(clusters[cluster]!.x - corners[corner]![0], clusters[cluster]!.y - corners[corner]![1]), 0);
    if (cost < best - 1e-9) { best = cost; placing = order; }
  }
  // Darkest to brightest, by the cover's own lightness; ties keep their place.
  const order = placing.map((cluster, corner) => ({ lab: colours[cluster]!, corner }))
    .sort((a, b) => a.lab[0] - b.lab[0] || a.corner - b.corner);
  const spots = new Array<string>(4);
  order.forEach(({ lab, corner }, rank) => {
    spots[corner] = toHex(atLightness(lab, band.from + (band.to - band.from) * rank / 3, band.spotChroma, band.gain));
  });
  return { base: toHex(atLightness(mean, (band.from + band.to) / 2, band.spotChroma, band.gain)), spots: spots as FieldSpots['spots'] };
}

type Cluster = { lab: Lab; x: number; y: number };

/** Hue counts for more than lightness: a cover's colours, not its light and shade. */
const hueWeight = 2;
const labDistance = (a: Lab, b: Lab) =>
  (a[0] - b[0]) ** 2 + hueWeight * ((a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);

/**
 * Four colours that stand for the pixels: k-means from a farthest-first start, so a small vivid
 * part of a cover still gets one. Each comes with where its pixels sit (0–1 across and down).
 */
function mainColours(pixels: readonly Lab[], w: number, h: number): Cluster[] {
  const centres: Lab[] = [];
  const chosen = new Set<number>();
  const nearest = pixels.map(() => Infinity);
  // Start from the pixel farthest from the cover's first one, then each farthest from those taken.
  let next = 0;
  for (let k = 0; k < 4; k++) {
    if (k > 0) {
      let far = -1;
      for (let index = 0; index < pixels.length; index++) {
        if (!chosen.has(index) && (far < 0 || nearest[index]! > nearest[far]!)) far = index;
      }
      next = far < 0 ? 0 : far;
    }
    chosen.add(next);
    centres.push([...pixels[next]!] as Lab);
    pixels.forEach((lab, index) => { nearest[index] = Math.min(nearest[index]!, labDistance(lab, centres[k]!)); });
  }
  const member = new Array<number>(pixels.length).fill(0);
  for (let round = 0; round < 8; round++) {
    pixels.forEach((lab, index) => {
      let best = 0;
      for (let k = 1; k < 4; k++) if (labDistance(lab, centres[k]!) < labDistance(lab, centres[best]!)) best = k;
      member[index] = best;
    });
    for (let k = 0; k < 4; k++) {
      const sum: Lab = [0, 0, 0];
      let size = 0;
      pixels.forEach((lab, index) => {
        if (member[index] !== k) return;
        size++;
        for (let channel = 0; channel < 3; channel++) sum[channel]! += lab[channel]!;
      });
      if (size) centres[k] = sum.map(value => value / size) as Lab;
    }
  }
  return centres.map((lab, k) => {
    let x = 0, y = 0, size = 0;
    member.forEach((cluster, index) => {
      if (cluster !== k) return;
      size++;
      x += ((index % w) + 0.5) / w;
      y += (Math.floor(index / w) + 0.5) / h;
    });
    return { lab, x: size ? x / size : 0.5, y: size ? y / size : 0.5 };
  });
}

function permutations(items: readonly number[]): number[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations(items.filter((_, other) => other !== index)).map(rest => [item, ...rest]));
}

const spotsMade = new Map<string, FieldSpots | null>();
const made = new Map<string, string | null>();
const keep = 24;

/** The field for a cover's ThumbHash as a PNG data URI; null for a hash that does not decode. */
export function fieldImage(thumbhash: string, increaseContrast: boolean): string | null {
  const key = `${increaseContrast ? 1 : 0}:${thumbhash}`;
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
    fieldPixels(rgba, increaseContrast);
    uri = rgbaToDataURL(w, h, rgba);
  } catch {
    uri = null;
  }
  made.set(key, uri);
  if (made.size > keep) made.delete(made.keys().next().value!);
  return uri;
}
