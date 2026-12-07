import { hexFromArgb, Hct, QuantizerWu } from '@material/material-color-utilities';
import { thumbHashToRGBA } from 'thumbhash';
import { contrast } from './contrast';

/**
 * A cover's colours, as Android reads them for content-based colour: the page's scheme, its
 * backdrop, Now Playing's, a genre's tile. They come from the cover's ThumbHash (a few hundred
 * pixels, decoded in well under a millisecond), quantized, and ranked by how much of the cover
 * a colour covers and how colourful it is, not by how vivid its most vivid speck is: Night
 * Drive's cover is a navy and violet sky with an orange sun, so it reads navy and violet.
 */
export type Swatch = { argb: number; hue: number; chroma: number; tone: number; share: number };

/** Colours under this chroma are greys: they never seed a scheme or tint a page. */
const greyChroma = 6;
/** A colour this colourful counts in full; a duller one counts for less, by its chroma. */
const fullChroma = 28;
/** Clusters this close in hue (and tone) are one colour of the cover, in two shades. */
const sameHue = 24;
const sameTone = 36;

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function base64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export type Decoded = { w: number; h: number; rgba: Uint8Array };

const decoded = new Map<string, Decoded | null>();

/** The ThumbHash's pixels, or null for one that does not decode. Cached: covers come back again and again. */
export function decodeCover(thumbhash: string): Decoded | null {
  if (decoded.has(thumbhash)) return decoded.get(thumbhash)!;
  let image: Decoded | null = null;
  try {
    const bytes = base64Bytes(thumbhash);
    // The header alone is five bytes; anything shorter decodes to an empty image.
    if (bytes.length >= 5) image = thumbHashToRGBA(bytes);
  } catch {
    image = null;
  }
  if (decoded.size >= 128) decoded.delete(decoded.keys().next().value!);
  decoded.set(thumbhash, image);
  return image;
}

/** The opaque pixels of rows `from` to `to` (fractions of the height) as ARGB. */
export function coverPixels({ w, h, rgba }: Decoded, from = 0, to = 1): number[] {
  const pixels: number[] = [];
  const last = Math.max(Math.round(to * h), Math.round(from * h) + 1);
  for (let y = Math.round(from * h); y < Math.min(h, last); y++) {
    for (let x = 0; x < w; x++) {
      const at = (y * w + x) * 4;
      if (rgba[at + 3]! < 255) continue;
      pixels.push((0xFF << 24 | rgba[at]! << 16 | rgba[at + 1]! << 8 | rgba[at + 2]!) >>> 0);
    }
  }
  return pixels;
}

/** How much a colour counts towards being the cover's colour: its share of the cover, by its chroma. */
export function dominance(swatch: Swatch): number {
  if (swatch.chroma < greyChroma) return 0;
  return swatch.share * Math.min(1, (swatch.chroma - greyChroma / 2) / fullChroma);
}

/**
 * The colours of `pixels`, the most dominant first: quantized to a dozen clusters, clusters of
 * one hue merged (a sky's two blues are one colour), greys last. Each keeps its largest
 * cluster's colour, so a merged colour is one the cover has, never an average of two.
 */
export function swatchesOf(pixels: readonly number[]): Swatch[] {
  if (pixels.length === 0) return [];
  // Wu's quantizer, which is deterministic (Celebi's refinement starts from random clusters, so a
  // cover's colours could change from one launch to the next); each pixel counts for its nearest.
  const centres = new QuantizerWu().quantize([...pixels], 12);
  const counts = new Map<number, number>();
  for (const pixel of pixels) {
    let best = centres[0]!, bestDistance = Infinity;
    for (const centre of centres) {
      const distance = ((pixel >> 16 & 255) - (centre >> 16 & 255)) ** 2 + ((pixel >> 8 & 255) - (centre >> 8 & 255)) ** 2 + ((pixel & 255) - (centre & 255)) ** 2;
      if (distance < bestDistance) { best = centre; bestDistance = distance; }
    }
    counts.set(best, (counts.get(best) ?? 0) + 1);
  }
  const clusters = [...counts.entries()]
    .map(([argb, count]) => {
      const hct = Hct.fromInt(argb);
      return { argb, hue: hct.hue, chroma: hct.chroma, tone: hct.tone, share: count / pixels.length };
    })
    .sort((a, b) => b.share - a.share);
  const merged: Swatch[] = [];
  for (const cluster of clusters) {
    const into = cluster.chroma >= greyChroma
      ? merged.find(swatch => swatch.chroma >= greyChroma && hueDistance(swatch.hue, cluster.hue) <= sameHue && Math.abs(swatch.tone - cluster.tone) <= sameTone)
      : merged.find(swatch => swatch.chroma < greyChroma && Math.abs(swatch.tone - cluster.tone) <= sameTone);
    if (into) {
      // The more colourful shade speaks for the colour when the two are close in size.
      if (cluster.chroma > into.chroma * 1.25 && cluster.share > into.share * 0.6) Object.assign(into, { argb: cluster.argb, hue: cluster.hue, chroma: cluster.chroma, tone: cluster.tone });
      into.share += cluster.share;
    } else {
      merged.push({ ...cluster });
    }
  }
  return merged.sort((a, b) => dominance(b) - dominance(a) || b.share - a.share);
}

const swatchCache = new Map<string, Swatch[]>();

/** A cover's colours (`swatchesOf`), from its ThumbHash; empty when it has none or it does not decode. */
export function coverSwatches(thumbhash: string | null | undefined): Swatch[] {
  if (!thumbhash) return [];
  const cached = swatchCache.get(thumbhash);
  if (cached) return cached;
  const image = decodeCover(thumbhash);
  const swatches = image ? swatchesOf(coverPixels(image)) : [];
  if (swatchCache.size >= 128) swatchCache.delete(swatchCache.keys().next().value!);
  swatchCache.set(thumbhash, swatches);
  return swatches;
}

/** The cover's colours worth painting with: its dominant colours of distinct hues, up to `count`. */
export function accentSwatches(swatches: readonly Swatch[], count = 3): Swatch[] {
  const picked: Swatch[] = [];
  for (const swatch of swatches) {
    if (picked.length >= count) break;
    if (dominance(swatch) <= 0.004) continue;
    if (picked.some(other => hueDistance(other.hue, swatch.hue) < 30)) continue;
    picked.push(swatch);
  }
  return picked;
}

/** A hex for an HCT colour (mapped into sRGB, so a chroma out of reach is the most there is). */
export function hctHex(hue: number, chroma: number, tone: number): string {
  return hexFromArgb(Hct.from(hue, chroma, tone).toInt()).toUpperCase();
}

/**
 * The tone bands a page's colour sits in. Light pages stay pale enough for dark text; dark
 * pages deep enough for light text, but not so deep that a cover's colour turns to brown or
 * slate: a dark tone holds little chroma, so dark pages use the top of their band and take as
 * much of the cover's chroma as that tone can show (jewel tones rather than murk).
 */
export const pageTones = { light: { top: 88, middle: 86, bottom: 91 }, dark: { top: 26, middle: 24, bottom: 18 } } as const;

/**
 * A cover colour for a page in light or dark: its hue, its chroma lifted (a ThumbHash is a
 * blur, which greys colours a little) up to what the tone can show, at `tone`, moved towards
 * the surface's end of the scale until `readable` passes.
 */
export function pageColor(swatch: Pick<Swatch, 'hue' | 'chroma'>, tone: number, dark: boolean, readable: (color: string) => boolean, lift = 1.5): string {
  const chroma = Math.min(swatch.chroma * lift, dark ? 64 : 34);
  for (let step = 0; step <= 14; step++) {
    const color = hctHex(swatch.hue, chroma, dark ? tone - step * 1.5 : Math.min(99, tone + step));
    if (readable(color)) return color;
  }
  return hctHex(swatch.hue, chroma, dark ? tone - 21 : 99);
}

/** Text in `onSurface` and `onSurfaceVariant` at 4.5:1 and controls in `primary` at 3:1, on `color`. */
export function readableUnder(colors: { onSurface: string; onSurfaceVariant: string; primary: string }) {
  return (color: string) => contrast(colors.onSurface, color) >= 4.5 && contrast(colors.onSurfaceVariant, color) >= 4.5 && contrast(colors.primary, color) >= 3;
}

/**
 * A genre's tile: the cover's dominant colour at full chroma, deep enough for a white label at
 * 4.5:1 (about tone 40 in light, 30 in dark), as iOS's art-coloured tiles are.
 */
export function tileColor(thumbhash: string | null | undefined, fallback: string | null | undefined, dark: boolean): string {
  const swatch = coverSwatches(thumbhash)[0];
  let hct: Pick<Swatch, 'hue' | 'chroma'> | null = swatch && swatch.chroma >= greyChroma ? swatch : null;
  if (!hct && fallback && /^#[0-9a-f]{6}$/i.test(fallback)) hct = Hct.fromInt(parseInt(`FF${fallback.slice(1)}`, 16) >>> 0);
  const hue = hct?.hue ?? 260;
  const chroma = Math.min(Math.max((hct?.chroma ?? 8) * 1.4, hct && hct.chroma >= greyChroma ? 36 : 8), 72);
  for (let tone = dark ? 32 : 42; tone >= 10; tone -= 2) {
    const color = hctHex(hue, chroma, tone);
    if (contrast('#FFFFFF', color) >= 4.8) return color;
  }
  return hctHex(hue, chroma, 10);
}

/**
 * The seed a cover's scheme grows from: its dominant colour, kept away from the ends of the
 * tone scale and from greyness, so the scheme's accent (`primary`: hearts, links, the play
 * button) is a colour, never near-black, near-white or brown. Warm hues (orange to yellow) turn
 * brown at the tones an accent sits at unless they are colourful, so they keep more chroma.
 * A nearly grey cover keeps its greyness: its scheme stays quiet.
 */
export function seedColor(swatch: Pick<Swatch, 'hue' | 'chroma' | 'tone'>): string {
  const warm = swatch.hue >= 15 && swatch.hue <= 105;
  const chroma = swatch.chroma < 12 ? swatch.chroma : Math.max(swatch.chroma, warm ? 52 : 36);
  return hctHex(swatch.hue, chroma, Math.min(Math.max(swatch.tone, 42), 68));
}

export type PageMesh = {
  /** The page's colours: along the top (the app bar fills with it), the glow to the start, the glow to the end, along the bottom. */
  top: string; start: string; end: string; bottom: string;
  w: number; h: number; rgba: Uint8Array;
};

const meshSize = { w: 24, h: 52 } as const;

function channels(hex: string): [number, number, number] {
  const value = parseInt(hex.slice(1, 7), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

const smoothstep = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * A page's backdrop from its cover, iOS's artwork mesh in Material's tones: the cover's dominant
 * colour across the top (where the app bar fills with it), a glow of its second colour to the
 * start and its third to the end lower down, deepening (or paling) to the bottom. Every colour
 * keeps the cover's hue and as much of its chroma as the tone holds, at a tone `readable` passes
 * (the page's text and controls). Small pixels, scaled up: drawn once, never shaded per frame.
 */
export function pageMesh(swatches: readonly Swatch[], fallback: Pick<Swatch, 'hue' | 'chroma'>, dark: boolean, readable: (color: string) => boolean): PageMesh {
  const accents = accentSwatches(swatches);
  const first = accents[0] ?? fallback;
  const tones = dark ? pageTones.dark : pageTones.light;
  // One colour: its glows are the same hue, a little apart, so the page still has depth.
  const second = accents[1] ?? { hue: first.hue, chroma: first.chroma * 1.3 };
  const third = accents[2] ?? (accents[1] ? first : { hue: (first.hue + 18) % 360, chroma: first.chroma });
  const top = pageColor(first, tones.top, dark, readable, dark ? 1.5 : 1.3);
  // The glows are where the cover's other colours show: they keep more of their chroma.
  const start = pageColor(second, tones.middle + (dark ? 4 : -2), dark, readable, 2.2);
  const end = pageColor(third, tones.middle, dark, readable, 2.2);
  const bottom = pageColor(first, tones.bottom, dark, readable, 1.2);
  const { w, h } = meshSize;
  const rgba = new Uint8Array(w * h * 4);
  const [cTop, cStart, cEnd, cBottom] = [top, start, end, bottom].map(channels) as [number, number, number][];
  const aspect = h / w / 2.1;
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    const base = smoothstep(0.1, 1, v);
    // The glows stay clear of the top, so the bar's fill meets the page without an edge.
    const below = smoothstep(0.1, 0.32, v);
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const dStart = (u + 0.05) ** 2 + ((v - 0.46) * aspect * 2.1) ** 2;
      const dEnd = (u - 1.05) ** 2 + ((v - 0.74) * aspect * 2.1) ** 2;
      const wStart = Math.exp(-dStart / (2 * 0.4 ** 2)) * below * 0.85;
      const wEnd = Math.exp(-dEnd / (2 * 0.44 ** 2)) * below * 0.75;
      const at = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        let value = cTop[c]! + (cBottom[c]! - cTop[c]!) * base;
        value += (cStart[c]! - value) * wStart;
        value += (cEnd[c]! - value) * wEnd;
        rgba[at + c] = Math.round(value);
      }
      rgba[at + 3] = 255;
    }
  }
  return { top, start, end, bottom, w, h, rgba };
}
