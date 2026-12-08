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

export function hueDistance(a: number, b: number): number {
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
 * A cover colour for a page in light or dark: its hue, its chroma lifted by `lift` (a ThumbHash
 * is a blur, which greys colours a little) up to `cap` and what the tone can show, at `tone`,
 * moved towards the surface's end of the scale until `readable` passes.
 */
export function pageColor(swatch: Pick<Swatch, 'hue' | 'chroma'>, tone: number, dark: boolean, readable: (color: string) => boolean, lift = 1.5, cap = dark ? 64 : 34): string {
  const chroma = Math.min(swatch.chroma * lift, cap);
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
 * button) is a colour, never near-black, near-white, brown or a grey that reads as disabled.
 * Warm hues (orange to yellow) turn brown at the tones an accent sits at unless they are
 * colourful, so they keep more chroma. A cover with any colour at all (a sepia map, a beige
 * sleeve) gets the same floor: its page stays quiet (`pageMesh` follows the cover's own chroma)
 * while its accent is its hue at a chroma that reads as a control. A grey cover has no seed.
 */
export function seedColor(swatch: Pick<Swatch, 'hue' | 'chroma' | 'tone'>): string {
  const warm = swatch.hue >= 15 && swatch.hue <= 105;
  const chroma = Math.max(swatch.chroma, warm ? 52 : 36);
  return hctHex(swatch.hue, chroma, Math.min(Math.max(swatch.tone, 42), 68));
}

export type PageMesh = {
  /** The page's colours: along the top (the app bar fills with it), the glow to the start, the glow to the end, along the bottom. */
  top: string; start: string; end: string; bottom: string;
  /** A quiet surface in the cover's hue, for a page drawn on one even tint (an artist's, under the picture). */
  ground: string;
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
 * Colours that sit near opposite on the hue wheel turn to mud where they meet (lime over lilac
 * blends to grey-olive), so a mesh takes a cover's other colours only within this distance of
 * its dominant one, and otherwise a neighbour of the dominant hue.
 */
const meshHueReach = 150;

/** A colour that covers less of the cover than this (by `dominance`) is a speck: it never glows on a page. */
const glowDominance = 0.03;

/**
 * A cover's colours for a mesh: its dominant colour, then up to two more that cover enough of
 * it to count and sit within `meshHueReach` of the dominant one.
 */
export function meshAccents(swatches: readonly Swatch[]): Swatch[] {
  const accents = accentSwatches(swatches);
  return accents.filter((swatch, index) => index === 0 || (dominance(swatch) >= glowDominance && hueDistance(swatch.hue, accents[0]!.hue) <= meshHueReach));
}

/**
 * Where a page's colours sit. The page itself (`base`, along the top and the bottom) is a
 * surface: the cover's hue, quiet, as Material keeps surfaces near-neutral. The glows are
 * where the colour is: the cover's colours at a chroma a surface never takes, lighter than
 * the page in light (they glow) and a step up from it in dark. In light a glow is a pastel
 * (chroma at most 28): a vivid cover (Concrete Gospel's lime) at full chroma behind a track
 * list is a slab, not a glow. In dark the ground keeps some of the cover's tint all the way
 * down rather than going flat near-black.
 */
const meshTones = {
  light: { top: 93, bottom: 95, glow: 87, crown: 89, baseChroma: 14, bottomChroma: 10.5, glowChroma: 28, glowFloor: 20 },
  dark: { top: 22, bottom: 17, glow: 27, crown: 25, baseChroma: 20, bottomChroma: 18, glowChroma: 46, glowFloor: 26 },
} as const;

/**
 * Where the glows sit on the page (0 to 1 across and down) and how far they reach. In light
 * they gather round the header and fade into the surface by about the third row, so the rows
 * below sit on the quiet ground; in dark, where a glow is a deeper tone rather than a brighter
 * one, they spread down the page.
 */
const meshGlows = {
  light: { crown: [1.0, 0.16, 0.4], start: [-0.05, 0.36, 0.36], end: [1.05, 0.5, 0.36], fade: [0.42, 0.62] },
  dark: { crown: [1.0, 0.2, 0.42], start: [-0.05, 0.5, 0.42], end: [1.05, 0.8, 0.46], fade: [2, 3] },
} as const;

/**
 * A page's backdrop from its cover, iOS's artwork mesh in Material's roles: a quiet surface in
 * the cover's hue across the top (where the app bar fills with it) and the bottom, and the
 * cover's colours glowing on it: its dominant colour to the end beside the header, its second
 * to the start lower down and its third to the end further down. The glows' colours are the
 * cover's own, analogous to the dominant one (`meshHueReach`). Every colour keeps the cover's
 * hue at a tone `readable` passes (the page's text and controls). Small pixels, scaled up: drawn
 * once, never shaded per frame.
 */
export function pageMesh(swatches: readonly Swatch[], fallback: Pick<Swatch, 'hue' | 'chroma'>, dark: boolean, readable: (color: string) => boolean): PageMesh {
  if (dark) return darkMesh(swatches, fallback, readable);
  const accents = meshAccents(swatches);
  const first = accents[0] ?? fallback;
  const tones = dark ? meshTones.dark : meshTones.light;
  const glows = dark ? meshGlows.dark : meshGlows.light;
  // One colour: its glows are its neighbours on the hue wheel, so the page still has depth.
  const second = accents[1] ?? { hue: (first.hue + 330) % 360, chroma: first.chroma };
  const third = accents[2] ?? (accents[1] ? first : { hue: (first.hue + 24) % 360, chroma: first.chroma });
  const top = pageColor(first, tones.top, dark, readable, 1, tones.baseChroma);
  const bottom = pageColor(first, tones.bottom, dark, readable, 1, tones.bottomChroma);
  // A ThumbHash greys a cover's smaller colours most (Pale Fruit's peach comes out at chroma 8):
  // a glow is at least `glowFloor`, so it shows as the colour it is on the cover.
  const vivid = (swatch: Pick<Swatch, 'hue' | 'chroma'>) => ({ hue: swatch.hue, chroma: Math.max(swatch.chroma * 2.2, tones.glowFloor) });
  const crown = pageColor(vivid(first), tones.crown, dark, readable, 1, tones.glowChroma * 0.85);
  const start = pageColor(vivid(second), tones.glow, dark, readable, 1, tones.glowChroma);
  const end = pageColor(vivid(third), tones.glow + (dark ? -2 : 2), dark, readable, 1, tones.glowChroma);
  const { w, h } = meshSize;
  const rgba = new Uint8Array(w * h * 4);
  const [cTop, cCrown, cStart, cEnd, cBottom] = [top, crown, start, end, bottom].map(channels) as [number, number, number][];
  const aspect = h / w / 2.1;
  // A glow at (u, v) of the page, `radius` across, as strong as `weight` at its heart.
  const glow = (u: number, v: number, cu: number, cv: number, radius: number, weight: number) =>
    Math.exp(-((u - cu) ** 2 + ((v - cv) * aspect * 2.1) ** 2) / (2 * radius ** 2)) * weight;
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    const base = smoothstep(0.1, 1, v);
    // The glows stay clear of the very top, so the bar's fill meets the page without an edge,
    // and (in light) fade out under the header.
    const below = smoothstep(0.04, 0.16, v) * (1 - smoothstep(glows.fade[0], glows.fade[1], v));
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const wCrown = glow(u, v, glows.crown[0], glows.crown[1], glows.crown[2], 0.8) * below;
      const wStart = glow(u, v, glows.start[0], glows.start[1], glows.start[2], 0.9) * below;
      const wEnd = glow(u, v, glows.end[0], glows.end[1], glows.end[2], 0.8) * below;
      const at = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        let value = cTop[c]! + (cBottom[c]! - cTop[c]!) * base;
        value += (cCrown[c]! - value) * wCrown;
        value += (cStart[c]! - value) * wStart;
        value += (cEnd[c]! - value) * wEnd;
        rgba[at + c] = Math.round(value);
      }
      rgba[at + 3] = 255;
    }
  }
  return { top, start, end, bottom, ground: top, w, h, rgba };
}

/** sRGB hex to OKLab. */
function oklab(hex: string): [number, number, number] {
  const [r, g, b] = channels(hex).map(value => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab to sRGB channels, clipped. */
function fromOklab([L, A, B]: readonly [number, number, number]): [number, number, number] {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map(c => {
    const v = Math.min(1, Math.max(0, c));
    return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255);
  }) as [number, number, number];
}

/** OKLCh hues (radians) where a dark page turns olive or khaki: a blend avoids crossing them. */
const muddyHues = [95 * Math.PI / 180, 175 * Math.PI / 180] as const;

/** How much of the way round from `from` by `delta` (radians) lies in `muddyHues`. */
function muddyCrossing(from: number, delta: number): number {
  let crossed = 0;
  for (let step = 1; step <= 24; step++) {
    let hue = (from + delta * step / 24) % (2 * Math.PI);
    if (hue < 0) hue += 2 * Math.PI;
    if (hue > muddyHues[0] && hue < muddyHues[1]) crossed += 1;
  }
  return crossed;
}

/**
 * Which way round the hue wheel (radians, signed) to go from `a` to `b`, so opposite colours meet
 * in the colours between them, never in the grey or brown a straight blend crosses: the shorter
 * way, unless it runs through olive and khaki and the longer one avoids them altogether (navy to
 * orange passes through violet and red, as a sunset and iOS's mesh do, not through teal and
 * green; copper to green has no clean way, and the long one would be a rainbow). Chosen once per
 * pair of colours: chosen per pixel, it could flip partway down the page and leave an edge.
 */
function hueWay(a: readonly [number, number, number], b: readonly [number, number, number]): number | null {
  const ha = Math.atan2(a[2], a[1]);
  let dh = Math.atan2(b[2], b[1]) - ha;
  if (dh > Math.PI) dh -= 2 * Math.PI;
  if (dh < -Math.PI) dh += 2 * Math.PI;
  const other = dh > 0 ? dh - 2 * Math.PI : dh + 2 * Math.PI;
  if (muddyCrossing(ha, dh) === 0) return dh;
  // The long way round, if it is clean and not a rainbow; otherwise straight across, a darker seam between the two.
  return muddyCrossing(ha, other) === 0 && Math.abs(other) <= Math.PI * 1.1 ? other : null;
}

/** `t` of the way from `a` to `b` in OKLCh, `way` round the hue wheel (`hueWay`), or straight across in OKLab without one. */
function blendLch(a: readonly [number, number, number], b: readonly [number, number, number], t: number, way: number | null): [number, number, number] {
  if (way === null) return blendLab(a, b, t);
  const ca = Math.hypot(a[1], a[2]), cb = Math.hypot(b[1], b[2]);
  const c = ca + (cb - ca) * t, h = Math.atan2(a[2], a[1]) + way * t;
  return [a[0] + (b[0] - a[0]) * t, c * Math.cos(h), c * Math.sin(h)];
}

/** `t` of the way from `a` to `b` in OKLab: for two shades of one colour. */
function blendLab(a: readonly [number, number, number], b: readonly [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** sRGB channels as #rrggbb. */
function hexOf([r, g, b]: readonly number[]): string {
  return `#${[r!, g!, b!].map(c => c.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Dark pages carry the cover's colour across the whole page, as iOS's do, rather than a quiet
 * ground with glows (which read slate and muddy brown at dark tones): two or three of the
 * cover's own colours as bands down the page, a little aslant, at a chroma well above what the
 * ThumbHash's blur leaves them, each at a tone the page's text (4.5:1) and controls (3:1) read on.
 */
const darkStops = { tone: 32, bottomTone: 24, lift: 2.2, floor: 38, cap: 64, crownTone: 40 } as const;

/**
 * Mustard and olive turn khaki and brown at a dark page's tones, whatever their chroma: a dark
 * page takes such a colour as its warmer neighbour (amber, nearer orange) or its cooler one
 * (green), whichever it is closer to (HCT hue).
 */
export function clearOfOlive(hue: number): number {
  if (hue < 60 || hue > 105) return hue;
  return hue < 84 ? 50 : 122;
}

function darkMesh(swatches: readonly Swatch[], fallback: Pick<Swatch, 'hue' | 'chroma'>, readable: (color: string) => boolean): PageMesh {
  // Any of the cover's colours that cover enough of it, whatever their hue: blended round the
  // hue wheel, opposite colours meet in the colours between them rather than in mud.
  const accents = accentSwatches(swatches).filter((swatch, index) => index === 0 || dominance(swatch) >= glowDominance);
  const first = accents[0] ?? fallback;
  // A ThumbHash greys a cover's colours (Sleep Cycles' royal blue comes out navy at chroma 27):
  // a colour gets most of it back. One that is barely coloured (a sepia map), or a black whose
  // tint is a few points of chroma (Concrete Gospel's night sky), stays quiet.
  const colourful = (swatch: Pick<Swatch, 'chroma'> & { tone?: number }) => swatch.chroma >= 16 && (swatch.tone ?? 50) >= 10;
  const vivid = (swatch: Pick<Swatch, 'hue' | 'chroma'> & { tone?: number }) => ({
    hue: clearOfOlive(swatch.hue),
    chroma: Math.min(darkStops.cap, colourful(swatch) ? Math.max(swatch.chroma * darkStops.lift, darkStops.floor) : swatch.chroma * 1.6),
  });
  const one = vivid(first);
  // With one colour, its neighbours on the wheel shade the page, so it still has depth.
  const second = accents[1] ? vivid(accents[1]) : { hue: (first.hue + 340) % 360, chroma: one.chroma };
  const third = accents[2] ? vivid(accents[2]) : { hue: (first.hue + 14) % 360, chroma: one.chroma * 0.9 };
  const top = pageColor(one, darkStops.tone, true, readable, 1, darkStops.cap);
  const middle = pageColor(second, darkStops.tone, true, readable, 1, darkStops.cap);
  const bottom = pageColor(third, darkStops.bottomTone, true, readable, 1, darkStops.cap);
  const crown = pageColor(one, darkStops.crownTone, true, readable, 1, darkStops.cap);
  const ground = pageColor(first, meshTones.dark.top, true, readable, 1, meshTones.dark.baseChroma);
  const [lTop, lMiddle, lBottom, lCrown] = [top, middle, bottom, crown].map(oklab) as [number, number, number][];
  const down = hueWay(lTop, lMiddle), on = hueWay(lMiddle, lBottom);
  const { w, h } = meshSize;
  const rgba = new Uint8Array(w * h * 4);
  const aspect = h / w;
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      // A light on the cover's colour beside the header, at the end edge, as iOS's mesh has: the
      // top colour itself is lit there, so it is one colour in two shades.
      const crownWeight = Math.exp(-((u - 1) ** 2 + ((v - 0.16) * aspect * 0.5) ** 2) / (2 * 0.42 ** 2)) * 0.7 * smoothstep(0.02, 0.12, v);
      const lit = blendLab(lTop, lCrown, crownWeight);
      // Aslant, lower at the start edge, so the bands read as a mesh rather than stripes; the
      // very top stays the top colour, where the bar fills with it.
      const t = v + (0.5 - u) * 0.16 * smoothstep(0.02, 0.2, v);
      const color = t < 0.48
        ? blendLch(lit, lMiddle, smoothstep(0.1, 0.48, t), down)
        : blendLch(lMiddle, lBottom, smoothstep(0.48, 0.95, t), on);
      // Between two readable colours a blend can come out a shade too light: darken it until the text reads.
      let rgb = fromOklab(color);
      for (let step = 0; step < 12 && !readable(hexOf(rgb)); step++) {
        color[0] *= 0.97;
        rgb = fromOklab(color);
      }
      const at = (y * w + x) * 4;
      rgba[at] = rgb[0]; rgba[at + 1] = rgb[1]; rgba[at + 2] = rgb[2]; rgba[at + 3] = 255;
    }
  }
  return { top, start: middle, end: crown, bottom, ground, w, h, rgba };
}
