import { argbFromHex, hexFromArgb, Hct } from '@material/material-color-utilities';
import { rgbaToDataURL, thumbHashToRGBA } from 'thumbhash';
import { contrast, contrastRatio, hexLuminance, rgbLuminance } from './contrast';

/**
 * A cover's colours, as Android reads them for content-based colour: the page's scheme, its
 * backdrop, Now Playing's, a genre's tile. They come from the cover's ThumbHash (a few hundred
 * pixels, decoded in well under a millisecond), quantized, and ranked by visual weight
 * (`salience`): how much of the cover a colour covers, nearer the middle counting for more, by how
 * colourful and how light it is. Neither its most vivid speck nor the colour with the most pixels
 * wins: Afterglow Drive (Night Drive's cover) is a near-black navy sky over a magenta sea with an
 * orange sun in the middle, and it reads as the sunset, as the eye does, not as the night.
 */
export type Swatch = {
  argb: number; hue: number; chroma: number; tone: number;
  /** Its share of the cover's pixels. */
  share: number;
  /** Its share with the pixels weighted towards the cover's middle, where the subject is. */
  focus: number;
};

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

/** How much the middle of a cover counts in `focus`: a pixel's weight falls off as a Gaussian of this spread from the centre. */
const focusSpread = 0.28;
/** Colours darker than this tone weigh little: a near-black ground is the night behind the subject, not its colour. */
const toneWeight = { from: 4, full: 36, least: 0.12 } as const;

/**
 * How much a colour weighs on the cover, as the eye reads it: its area (the plain share and the
 * centre-weighted `focus` together, so the focal subject counts for more than a border), by how
 * colourful it is (`fullChroma` counts in full, greys not at all) and by how light it is (a
 * near-black weighs little whatever its hue). The cover's colour is the one that weighs most.
 */
export function salience(swatch: Pick<Swatch, 'chroma' | 'tone' | 'share' | 'focus'>): number {
  if (swatch.chroma < greyChroma) return 0;
  const area = swatch.share * 0.6 + swatch.focus * 0.4;
  const colour = Math.min(1, (swatch.chroma - greyChroma / 2) / fullChroma);
  const light = Math.min(1, Math.max(toneWeight.least, (swatch.tone - toneWeight.from) / (toneWeight.full - toneWeight.from)));
  return area * colour * light;
}

const WU_SIDE = 33;
const WU_TOTAL = WU_SIDE * WU_SIDE * WU_SIDE;
const wuWeights = new Int32Array(WU_TOTAL);
const wuMomentsR = new Int32Array(WU_TOTAL);
const wuMomentsG = new Int32Array(WU_TOTAL);
const wuMomentsB = new Int32Array(WU_TOTAL);
const wuMoments = new Float64Array(WU_TOTAL);
const wuArea = new Int32Array(WU_SIDE);
const wuAreaR = new Int32Array(WU_SIDE);
const wuAreaG = new Int32Array(WU_SIDE);
const wuAreaB = new Int32Array(WU_SIDE);
const wuArea2 = new Float64Array(WU_SIDE);

let wuCubeCap = 16;
let wuR0 = new Int32Array(wuCubeCap);
let wuR1 = new Int32Array(wuCubeCap);
let wuG0 = new Int32Array(wuCubeCap);
let wuG1 = new Int32Array(wuCubeCap);
let wuB0 = new Int32Array(wuCubeCap);
let wuB1 = new Int32Array(wuCubeCap);
let wuVol = new Int32Array(wuCubeCap);
let wuVolVar = new Float64Array(wuCubeCap);

function ensureWuCubes(count: number): void {
  if (count <= wuCubeCap) return;
  wuCubeCap = count;
  wuR0 = new Int32Array(count);
  wuR1 = new Int32Array(count);
  wuG0 = new Int32Array(count);
  wuG1 = new Int32Array(count);
  wuB0 = new Int32Array(count);
  wuB1 = new Int32Array(count);
  wuVol = new Int32Array(count);
  wuVolVar = new Float64Array(count);
}

function wuIndex(r: number, g: number, b: number): number {
  return (r << 10) + (r << 6) + r + (g << 5) + g + b;
}

function wuVolume(cube: number, moment: Int32Array | Float64Array): number {
  const r0 = wuR0[cube]!, r1 = wuR1[cube]!, g0 = wuG0[cube]!, g1 = wuG1[cube]!, b0 = wuB0[cube]!, b1 = wuB1[cube]!;
  return moment[wuIndex(r1, g1, b1)]! - moment[wuIndex(r1, g1, b0)]! - moment[wuIndex(r1, g0, b1)]! + moment[wuIndex(r1, g0, b0)]!
    - moment[wuIndex(r0, g1, b1)]! + moment[wuIndex(r0, g1, b0)]! + moment[wuIndex(r0, g0, b1)]! - moment[wuIndex(r0, g0, b0)]!;
}

function wuBottom(cube: number, dir: number, moment: Int32Array): number {
  const r0 = wuR0[cube]!, r1 = wuR1[cube]!, g0 = wuG0[cube]!, g1 = wuG1[cube]!, b0 = wuB0[cube]!, b1 = wuB1[cube]!;
  if (dir === 0) return -moment[wuIndex(r0, g1, b1)]! + moment[wuIndex(r0, g1, b0)]! + moment[wuIndex(r0, g0, b1)]! - moment[wuIndex(r0, g0, b0)]!;
  if (dir === 1) return -moment[wuIndex(r1, g0, b1)]! + moment[wuIndex(r1, g0, b0)]! + moment[wuIndex(r0, g0, b1)]! - moment[wuIndex(r0, g0, b0)]!;
  return -moment[wuIndex(r1, g1, b0)]! + moment[wuIndex(r1, g0, b0)]! + moment[wuIndex(r0, g1, b0)]! - moment[wuIndex(r0, g0, b0)]!;
}

function wuTop(cube: number, dir: number, pos: number, moment: Int32Array): number {
  const r0 = wuR0[cube]!, r1 = wuR1[cube]!, g0 = wuG0[cube]!, g1 = wuG1[cube]!, b0 = wuB0[cube]!, b1 = wuB1[cube]!;
  if (dir === 0) return moment[wuIndex(pos, g1, b1)]! - moment[wuIndex(pos, g1, b0)]! - moment[wuIndex(pos, g0, b1)]! + moment[wuIndex(pos, g0, b0)]!;
  if (dir === 1) return moment[wuIndex(r1, pos, b1)]! - moment[wuIndex(r1, pos, b0)]! - moment[wuIndex(r0, pos, b1)]! + moment[wuIndex(r0, pos, b0)]!;
  return moment[wuIndex(r1, g1, pos)]! - moment[wuIndex(r1, g0, pos)]! - moment[wuIndex(r0, g1, pos)]! + moment[wuIndex(r0, g0, pos)]!;
}

function wuMaximize(cube: number, dir: number, first: number, last: number, wholeR: number, wholeG: number, wholeB: number, wholeW: number): { max: number; cut: number } {
  const bR = wuBottom(cube, dir, wuMomentsR);
  const bG = wuBottom(cube, dir, wuMomentsG);
  const bB = wuBottom(cube, dir, wuMomentsB);
  const bW = wuBottom(cube, dir, wuWeights);
  let max = 0.0;
  let cut = -1;
  for (let i = first; i < last; i++) {
    const hR = bR + wuTop(cube, dir, i, wuMomentsR);
    const hG = bG + wuTop(cube, dir, i, wuMomentsG);
    const hB = bB + wuTop(cube, dir, i, wuMomentsB);
    const hW = bW + wuTop(cube, dir, i, wuWeights);
    if (hW === 0) continue;
    let temp = (hR * hR + hG * hG + hB * hB) / hW;
    const rR = wholeR - hR, rG = wholeG - hG, rB = wholeB - hB, rW = wholeW - hW;
    if (rW === 0) continue;
    temp += (rR * rR + rG * rG + rB * rB) / rW;
    if (temp > max) {
      max = temp;
      cut = i;
    }
  }
  return { max, cut };
}

function wuVariance(cube: number): number {
  const dr = wuVolume(cube, wuMomentsR);
  const dg = wuVolume(cube, wuMomentsG);
  const db = wuVolume(cube, wuMomentsB);
  const xx = wuVolume(cube, wuMoments);
  return xx - (dr * dr + dg * dg + db * db) / wuVolume(cube, wuWeights);
}

function wuCut(one: number, two: number): boolean {
  const wR = wuVolume(one, wuMomentsR);
  const wG = wuVolume(one, wuMomentsG);
  const wB = wuVolume(one, wuMomentsB);
  const wW = wuVolume(one, wuWeights);
  const mR = wuMaximize(one, 0, wuR0[one]! + 1, wuR1[one]!, wR, wG, wB, wW);
  const mG = wuMaximize(one, 1, wuG0[one]! + 1, wuG1[one]!, wR, wG, wB, wW);
  const mB = wuMaximize(one, 2, wuB0[one]! + 1, wuB1[one]!, wR, wG, wB, wW);
  let dir = 0;
  if (mR.max >= mG.max && mR.max >= mB.max) {
    if (mR.cut < 0) return false;
    dir = 0;
  } else if (mG.max >= mR.max && mG.max >= mB.max) {
    dir = 1;
  } else {
    dir = 2;
  }
  wuR1[two] = wuR1[one]!;
  wuG1[two] = wuG1[one]!;
  wuB1[two] = wuB1[one]!;
  if (dir === 0) {
    wuR1[one] = mR.cut;
    wuR0[two] = mR.cut;
    wuG0[two] = wuG0[one]!;
    wuB0[two] = wuB0[one]!;
  } else if (dir === 1) {
    wuG1[one] = mG.cut;
    wuR0[two] = wuR0[one]!;
    wuG0[two] = mG.cut;
    wuB0[two] = wuB0[one]!;
  } else {
    wuB1[one] = mB.cut;
    wuR0[two] = wuR0[one]!;
    wuG0[two] = wuG0[one]!;
    wuB0[two] = mB.cut;
  }
  wuVol[one] = (wuR1[one]! - wuR0[one]!) * (wuG1[one]! - wuG0[one]!) * (wuB1[one]! - wuB0[one]!);
  wuVol[two] = (wuR1[two]! - wuR0[two]!) * (wuG1[two]! - wuG0[two]!) * (wuB1[two]! - wuB0[two]!);
  return true;
}

/**
 * Bit-exact Wu color quantizer matching `@material/material-color-utilities`'s `QuantizerWu`,
 * using reused module-scoped typed arrays and clearing/integrating only the occupied RGB bounding box.
 */
export function quantizeWu(pixels: readonly number[], maxColors: number): number[] {
  if (pixels.length === 0 || maxColors <= 0) return [];
  let minR = 32, maxR = 0, minG = 32, maxG = 0, minB = 32, maxB = 0;
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i]!;
    if (((p >>> 24) & 255) < 255) continue;
    const iR = ((p >> 19) & 31) + 1;
    const iG = ((p >> 11) & 31) + 1;
    const iB = ((p >> 3) & 31) + 1;
    if (iR < minR) minR = iR;
    if (iR > maxR) maxR = iR;
    if (iG < minG) minG = iG;
    if (iG > maxG) maxG = iG;
    if (iB < minB) minB = iB;
    if (iB > maxB) maxB = iB;
  }
  if (maxR < minR) return [];
  const rStart = minR - 1, gStart = minG - 1, bStart = minB - 1;
  for (let r = rStart; r <= maxR; r++) {
    const rOff = (r << 10) + (r << 6) + r;
    for (let g = gStart; g <= maxG; g++) {
      const rgOff = rOff + (g << 5) + g;
      const start = rgOff + bStart;
      const end = rgOff + maxB + 1;
      wuWeights.fill(0, start, end);
      wuMomentsR.fill(0, start, end);
      wuMomentsG.fill(0, start, end);
      wuMomentsB.fill(0, start, end);
      wuMoments.fill(0, start, end);
    }
  }
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i]!;
    if (((p >>> 24) & 255) < 255) continue;
    const red = (p >> 16) & 255, green = (p >> 8) & 255, blue = p & 255;
    const idx = wuIndex((red >> 3) + 1, (green >> 3) + 1, (blue >> 3) + 1);
    wuWeights[idx]! += 1;
    wuMomentsR[idx]! += red;
    wuMomentsG[idx]! += green;
    wuMomentsB[idx]! += blue;
    wuMoments[idx]! += red * red + green * green + blue * blue;
  }
  for (let r = minR; r <= maxR; r++) {
    wuArea.fill(0, minB, maxB + 1);
    wuAreaR.fill(0, minB, maxB + 1);
    wuAreaG.fill(0, minB, maxB + 1);
    wuAreaB.fill(0, minB, maxB + 1);
    wuArea2.fill(0, minB, maxB + 1);
    const rOff = (r << 10) + (r << 6) + r;
    const prevROff = ((r - 1) << 10) + ((r - 1) << 6) + (r - 1);
    for (let g = minG; g <= maxG; g++) {
      let line = 0, lineR = 0, lineG = 0, lineB = 0, line2 = 0.0;
      const gOff = (g << 5) + g;
      const rgOff = rOff + gOff;
      const prevRgOff = prevROff + gOff;
      for (let b = minB; b <= maxB; b++) {
        const idx = rgOff + b;
        line += wuWeights[idx]!;
        lineR += wuMomentsR[idx]!;
        lineG += wuMomentsG[idx]!;
        lineB += wuMomentsB[idx]!;
        line2 += wuMoments[idx]!;
        const ab = (wuArea[b]! += line);
        const ar = (wuAreaR[b]! += lineR);
        const ag = (wuAreaG[b]! += lineG);
        const abl = (wuAreaB[b]! += lineB);
        const a2 = (wuArea2[b]! += line2);
        const prevIdx = prevRgOff + b;
        wuWeights[idx] = wuWeights[prevIdx]! + ab;
        wuMomentsR[idx] = wuMomentsR[prevIdx]! + ar;
        wuMomentsG[idx] = wuMomentsG[prevIdx]! + ag;
        wuMomentsB[idx] = wuMomentsB[prevIdx]! + abl;
        wuMoments[idx] = wuMoments[prevIdx]! + a2;
      }
    }
  }
  ensureWuCubes(maxColors);
  wuR0[0] = rStart; wuG0[0] = gStart; wuB0[0] = bStart;
  wuR1[0] = maxR; wuG1[0] = maxG; wuB1[0] = maxB;
  wuVolVar.fill(0, 0, maxColors);
  let generated = maxColors;
  let next = 0;
  for (let i = 1; i < maxColors; i++) {
    if (wuCut(next, i)) {
      wuVolVar[next] = wuVol[next]! > 1 ? wuVariance(next) : 0.0;
      wuVolVar[i] = wuVol[i]! > 1 ? wuVariance(i) : 0.0;
    } else {
      wuVolVar[next] = 0.0;
      i--;
    }
    next = 0;
    let temp = wuVolVar[0]!;
    for (let j = 1; j <= i; j++) {
      if (wuVolVar[j]! > temp) {
        temp = wuVolVar[j]!;
        next = j;
      }
    }
    if (temp <= 0.0) {
      generated = i + 1;
      break;
    }
  }
  const colors: number[] = [];
  for (let i = 0; i < generated; i++) {
    const w = wuVolume(i, wuWeights);
    if (w > 0) {
      const r = Math.round(wuVolume(i, wuMomentsR) / w);
      const g = Math.round(wuVolume(i, wuMomentsG) / w);
      const b = Math.round(wuVolume(i, wuMomentsB) / w);
      colors.push((255 << 24) | ((r & 255) << 16) | ((g & 255) << 8) | (b & 255));
    }
  }
  return colors;
}

/**
 * The colours of `pixels`, the most salient first: quantized to a dozen clusters, clusters of
 * one hue merged (a sky's two blues are one colour), greys last. Each keeps its largest
 * cluster's colour, so a merged colour is one the cover has, never an average of two. `width`:
 * the pixels are rows of this many, so the middle can be weighed (`focus`); without it every
 * pixel weighs the same.
 */
export function swatchesOf(pixels: readonly number[], width = 0): Swatch[] {
  if (pixels.length === 0) return [];
  const rows = width > 0 ? Math.ceil(pixels.length / width) : 0;
  // Wu's quantizer, which is deterministic (Celebi's refinement starts from random clusters, so a
  // cover's colours could change from one launch to the next); each pixel counts for its nearest.
  const centres = quantizeWu(pixels, 12);
  if (centres.length === 0) return [];
  const invTwoSpreadSq = 1 / (2 * focusSpread * focusSpread);
  const countArr = new Int32Array(centres.length);
  const focusArr = new Float64Array(centres.length);
  const cR = new Int32Array(centres.length);
  const cG = new Int32Array(centres.length);
  const cB = new Int32Array(centres.length);
  for (let c = 0; c < centres.length; c++) {
    const centre = centres[c]!;
    cR[c] = (centre >> 16) & 255;
    cG[c] = (centre >> 8) & 255;
    cB[c] = centre & 255;
  }
  let totalFocus = 0;
  for (let index = 0; index < pixels.length; index++) {
    const pixel = pixels[index]!;
    const pR = (pixel >> 16) & 255;
    const pG = (pixel >> 8) & 255;
    const pB = pixel & 255;
    let best = 0;
    let bestDistance = Infinity;
    for (let c = 0; c < centres.length; c++) {
      const dr = pR - cR[c]!;
      const dg = pG - cG[c]!;
      const db = pB - cB[c]!;
      const distance = dr * dr + dg * dg + db * db;
      if (distance < bestDistance) {
        best = c;
        bestDistance = distance;
      }
    }
    let focus = 1;
    if (rows) {
      const u = ((index % width) + 0.5) / width - 0.5;
      const v = (Math.floor(index / width) + 0.5) / rows - 0.5;
      focus = Math.exp(-(u * u + v * v) * invTwoSpreadSq);
    }
    countArr[best]! += 1;
    focusArr[best]! += focus;
    totalFocus += focus;
  }
  const clusters: Swatch[] = [];
  for (let c = 0; c < centres.length; c++) {
    const count = countArr[c]!;
    if (count === 0) continue;
    const argb = centres[c]!;
    const hct = Hct.fromInt(argb);
    clusters.push({ argb, hue: hct.hue, chroma: hct.chroma, tone: hct.tone, share: count / pixels.length, focus: focusArr[c]! / totalFocus });
  }
  clusters.sort((a, b) => b.share - a.share);
  const merged: Swatch[] = [];
  for (const cluster of clusters) {
    const into = cluster.chroma >= greyChroma
      ? merged.find(swatch => swatch.chroma >= greyChroma && hueDistance(swatch.hue, cluster.hue) <= sameHue && Math.abs(swatch.tone - cluster.tone) <= sameTone)
      : merged.find(swatch => swatch.chroma < greyChroma && Math.abs(swatch.tone - cluster.tone) <= sameTone);
    if (into) {
      // The more colourful shade speaks for the colour when the two are close in size.
      if (cluster.chroma > into.chroma * 1.25 && cluster.share > into.share * 0.6) Object.assign(into, { argb: cluster.argb, hue: cluster.hue, chroma: cluster.chroma, tone: cluster.tone });
      into.share += cluster.share;
      into.focus += cluster.focus;
    } else {
      merged.push({ ...cluster });
    }
  }
  return merged.sort((a, b) => salience(b) - salience(a) || b.share - a.share);
}

const swatchCache = new Map<string, Swatch[]>();

/** A cover's colours (`swatchesOf`), from its ThumbHash; empty when it has none or it does not decode. */
export function coverSwatches(thumbhash: string | null | undefined): Swatch[] {
  if (!thumbhash) return [];
  const cached = swatchCache.get(thumbhash);
  if (cached) return cached;
  const image = decodeCover(thumbhash);
  const swatches = image ? swatchesOf(coverPixels(image), image.w) : [];
  if (swatchCache.size >= 128) swatchCache.delete(swatchCache.keys().next().value!);
  swatchCache.set(thumbhash, swatches);
  return swatches;
}

/** The cover's colours worth painting with: its most salient colours of distinct hues, up to `count`. */
export function accentSwatches(swatches: readonly Swatch[], count = 3): Swatch[] {
  const picked: Swatch[] = [];
  for (const swatch of swatches) {
    if (picked.length >= count) break;
    if (salience(swatch) <= 0.004) continue;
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

export type ReadableCheck = ((color: string) => boolean) & {
  /** Direct numeric check for sRGB bytes (0–255), avoiding hex encoding and parsing in pixel loops. */
  rgb?: (r: number, g: number, b: number) => boolean;
};

/** Text in `onSurface` and `onSurfaceVariant` at 4.5:1 and controls in `primary` at 3:1, on `color`. */
export function readableUnder(colors: { onSurface: string; onSurfaceVariant: string; primary: string }): ReadableCheck {
  const onSurface = hexLuminance(colors.onSurface);
  const onSurfaceVariant = hexLuminance(colors.onSurfaceVariant);
  const primary = hexLuminance(colors.primary);
  const checkLuminance = (lum: number) =>
    contrastRatio(onSurface, lum) >= 4.5 && contrastRatio(onSurfaceVariant, lum) >= 4.5 && contrastRatio(primary, lum) >= 3;
  const check: ReadableCheck = (color: string) => checkLuminance(hexLuminance(color));
  check.rgb = (r: number, g: number, b: number) => checkLuminance(rgbLuminance(r, g, b));
  return check;
}

/**
 * A genre's tile: the cover's most salient colour at full chroma, deep enough for a white label
 * at 4.5:1 (about tone 40 in light, 30 in dark), as iOS's art-coloured tiles are. `muted`: the
 * tile of something out of reach (offline), greyed at the same tone, so its label stays readable.
 */
export function tileColor(thumbhash: string | null | undefined, fallback: string | null | undefined, dark: boolean, muted = false): string {
  const swatch = coverSwatches(thumbhash)[0];
  let hct: Pick<Swatch, 'hue' | 'chroma'> | null = swatch && swatch.chroma >= greyChroma ? swatch : null;
  if (!hct && fallback && /^#[0-9a-f]{6}$/i.test(fallback)) hct = Hct.fromInt(parseInt(`FF${fallback.slice(1)}`, 16) >>> 0);
  const hue = hct?.hue ?? 260;
  const chroma = Math.min(Math.max((hct?.chroma ?? 8) * 1.4, hct && hct.chroma >= greyChroma ? 36 : 8), 72) * (muted ? 0.3 : 1);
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

const meshSize = { w: 16, h: 32 } as const;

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

/** A colour that weighs less on the cover than this (`salience`) is a speck: it never glows on a page. */
const glowSalience = 0.03;

/**
 * A cover's colours for a mesh: its dominant colour, then up to two more that cover enough of
 * it to count and sit within `meshHueReach` of the dominant one.
 */
export function meshAccents(swatches: readonly Swatch[]): Swatch[] {
  const accents = accentSwatches(swatches);
  return accents.filter((swatch, index) => index === 0 || (salience(swatch) >= glowSalience && hueDistance(swatch.hue, accents[0]!.hue) <= meshHueReach));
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

function srgbByte(linear: number): number {
  const v = Math.min(1, Math.max(0, linear));
  return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255);
}

/** OKLab to sRGB channels, clipped, written into `out` to keep pixel loops allocation-free. */
function writeOklabRgb(L: number, A: number, B: number, out: [number, number, number]): void {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  out[0] = srgbByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  out[1] = srgbByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  out[2] = srgbByte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
}

/** sRGB channels as #rrggbb. */
function hexOf(r: number, g: number, b: number): string {
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

/**
 * Mustard, olive and lime turn khaki and brown at a dark page's tones, whatever their chroma: a
 * dark page takes such a colour as its warmer neighbour (amber, nearer orange) or its cooler one
 * (green), whichever it is closer to (HCT hue). Lime is Concrete Gospel's: dark, it is a green.
 */
export function clearOfOlive(hue: number): number {
  if (hue < 60 || hue > 128) return hue;
  return hue < 84 ? 50 : 138;
}

/**
 * A dark page is one hue family, the cover's most salient one, rich rather than muted: its
 * surface runs from `top` (where the app bar fills with it) down to `bottom` (the ground the
 * bottom chrome takes, so the rows run into the navigation bar), all within tones 20 to 30, at a
 * chroma of at least `floor` (the cover's own, lifted from the ThumbHash's blur, up to `cap`), so
 * Sleep Cycles is a deep electric blue and Red Mesa a glowing rust, never slate or mauve-brown. A
 * crown of the same hue, a few tones up and more colourful, lights the header at the end edge. A
 * second colour of the cover may show only as one soft glow at the start edge, where the cover
 * has one that weighs enough (`secondGlow`) and sits near enough on the hue wheel to blend
 * without mud (Night Drive's sunset is orange with a magenta glow); otherwise that glow is the
 * page's own hue. Nothing runs across the page as a band, and the glows have faded out above the
 * chrome, so the foot is the plain ground. A barely coloured cover (a sepia map) still gets the
 * floor, in its own warm hue rather than the khaki it would turn.
 */
export const darkMeshTones = {
  top: 25, bottom: 20, crown: 30, start: 27,
  /** The page's chroma: the cover's, lifted from the ThumbHash's blur, between `floor` and `cap`. */
  lift: 1.3, floor: 24, cap: 40,
  /** The glows' chroma over the page's, and their own cap. */
  glowLift: 1.25, glowCap: 52,
} as const;

/** Where the dark page's glows sit (0 to 1 across and down), how far they reach and how strong they are. */
const darkGlows = { crown: [1.0, 0.17, 0.48, 0.85], start: [0, 0.46, 0.44, 0.62] } as const;

/** A second colour glows on a dark page only if it weighs this much on the cover (`salience`) and sits this close in hue. */
export const secondGlow = { salience: 0.1, reach: 100 } as const;

/** Where the dark page's glows have faded out (fractions of the height): the bottom chrome's ground is plain below. */
const darkGlowFade = [0.6, 0.84] as const;

/** A low-chroma warm hue (sepia, beige, khaki) on a dark page: amber-brown, as paper reads in the dark. */
const sepiaHue = 58;

function darkMesh(swatches: readonly Swatch[], fallback: Pick<Swatch, 'hue' | 'chroma'>, readable: (color: string) => boolean): PageMesh {
  const accents = accentSwatches(swatches);
  const first = accents[0] ?? fallback;
  // A barely coloured warm cover (paper) turns brown rather than khaki; a colourful mustard, olive
  // or lime turns amber or green (`clearOfOlive`).
  const sepia = first.chroma < 16 && first.hue >= 40 && first.hue <= 128;
  const hue = sepia ? sepiaHue : clearOfOlive(first.hue);
  const chroma = Math.min(darkMeshTones.cap, Math.max(first.chroma * darkMeshTones.lift, darkMeshTones.floor));
  const glowChroma = Math.min(darkMeshTones.glowCap, chroma * darkMeshTones.glowLift);
  const shade = (h: number, tone: number, c: number, cap: number) => pageColor({ hue: h, chroma: c }, tone, true, readable, 1, cap);
  const second = accents.slice(1).find(swatch => salience(swatch) >= secondGlow.salience && hueDistance(swatch.hue, first.hue) <= secondGlow.reach);
  const top = shade(hue, darkMeshTones.top, chroma, darkMeshTones.cap);
  const bottom = shade(hue, darkMeshTones.bottom, chroma, darkMeshTones.cap);
  const crown = shade(hue, darkMeshTones.crown, glowChroma, darkMeshTones.glowCap);
  const start = second
    ? shade(clearOfOlive(second.hue), darkMeshTones.start, Math.min(darkMeshTones.glowCap, Math.max(second.chroma * darkMeshTones.lift, darkMeshTones.floor) * darkMeshTones.glowLift), darkMeshTones.glowCap)
    : shade(hue, darkMeshTones.start, glowChroma, darkMeshTones.glowCap);
  const ground = pageColor(first, meshTones.dark.top, true, readable, 1, meshTones.dark.baseChroma);
  const [lTop, lBottom, lCrown, lStart] = [top, bottom, crown, start].map(oklab) as [number, number, number][];
  const { w, h } = meshSize;
  const rgba = new Uint8Array(w * h * 4);
  const aspect = h / w / 2.1;
  const glow = (u: number, v: number, [cu, cv, radius, weight]: readonly number[]) =>
    Math.exp(-((u - cu!) ** 2 + ((v - cv!) * aspect * 2.1) ** 2) / (2 * radius! ** 2)) * weight!;
  const readableRgb = (readable as ReadableCheck).rgb ?? ((r: number, g: number, b: number) => readable(hexOf(r, g, b)));
  const rgb: [number, number, number] = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    // The glows stay clear of the very top, where the app bar fills with the top colour, and of
    // the foot, where the bottom chrome takes the ground.
    const reach = smoothstep(0.03, 0.14, v) * (1 - smoothstep(darkGlowFade[0], darkGlowFade[1], v));
    const tBase = smoothstep(0.12, darkGlowFade[1], v);
    const baseL = lTop[0] + (lBottom[0] - lTop[0]) * tBase;
    const baseA = lTop[1] + (lBottom[1] - lTop[1]) * tBase;
    const baseB = lTop[2] + (lBottom[2] - lTop[2]) * tBase;
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      const wCrown = glow(u, v, darkGlows.crown) * reach;
      let L = baseL + (lCrown[0] - baseL) * wCrown;
      let A = baseA + (lCrown[1] - baseA) * wCrown;
      let B = baseB + (lCrown[2] - baseB) * wCrown;
      const wStart = glow(u, v, darkGlows.start) * reach;
      L += (lStart[0] - L) * wStart;
      A += (lStart[1] - A) * wStart;
      B += (lStart[2] - B) * wStart;
      // Every colour on the way is readable already; a rounding step can still come out a shade light.
      writeOklabRgb(L, A, B, rgb);
      for (let step = 0; step < 12 && !readableRgb(rgb[0], rgb[1], rgb[2]); step++) {
        L *= 0.97;
        writeOklabRgb(L, A, B, rgb);
      }
      const at = (y * w + x) * 4;
      rgba[at] = rgb[0]; rgba[at + 1] = rgb[1]; rgba[at + 2] = rgb[2]; rgba[at + 3] = 255;
    }
  }
  return { top, start, end: crown, bottom, ground, w, h, rgba };
}

export type CachedPageMesh = PageMesh & { uri: string };
type PageMeshColors = { primaryContainer: string; onSurface: string; onSurfaceVariant: string; primary: string };
const cachedMeshes = new Map<string, CachedPageMesh>();

function meshCacheKey(thumbhash: string | null | undefined, colors: Pick<PageMeshColors, 'primaryContainer' | 'onSurface'>, dark: boolean): string {
  return `${thumbhash ?? ''}|${colors.primaryContainer}|${colors.onSurface}|${dark ? 'd' : 'l'}`;
}

/**
 * The page's backdrop as a cached PNG data URL for `thumbhash` in `colors` (`light` or `dark`).
 * Shared between press-in pre-warming (`prepareContentScheme`) and `DetailPage`.
 */
export function cachedPageMesh(thumbhash: string | null | undefined, colors: PageMeshColors, dark: boolean): CachedPageMesh {
  const key = meshCacheKey(thumbhash, colors, dark);
  let mesh = cachedMeshes.get(key);
  if (!mesh) {
    // Without a cover, the page's own scheme gives it its colour.
    const own = Hct.fromInt(argbFromHex(colors.primaryContainer.slice(0, 7)));
    const made = pageMesh(coverSwatches(thumbhash), { hue: own.hue, chroma: own.chroma }, dark, readableUnder(colors));
    mesh = { ...made, uri: rgbaToDataURL(made.w, made.h, made.rgba) };
    if (cachedMeshes.size >= 32) cachedMeshes.delete(cachedMeshes.keys().next().value!);
    cachedMeshes.set(key, mesh);
  }
  return mesh;
}

/**
 * A quiet surface in the cover's hue for pages drawn on one even tint (such as an artist page),
 * matching `pageMesh(...).ground` without generating the backdrop image.
 */
export function pageGround(thumbhash: string | null | undefined, colors: PageMeshColors, dark: boolean): string {
  const cached = cachedMeshes.get(meshCacheKey(thumbhash, colors, dark));
  if (cached) return cached.ground;
  const swatches = coverSwatches(thumbhash);
  const first = (dark ? accentSwatches(swatches) : meshAccents(swatches))[0]
    ?? Hct.fromInt(argbFromHex(colors.primaryContainer.slice(0, 7)));
  const tones = dark ? meshTones.dark : meshTones.light;
  return pageColor(first, tones.top, dark, readableUnder(colors), 1, tones.baseChroma);
}
