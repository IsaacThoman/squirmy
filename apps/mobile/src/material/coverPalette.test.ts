import { argbFromHex, Hct } from '@material/material-color-utilities';
import { rgbaToThumbHash } from 'thumbhash';
import { describe, expect, it } from 'vitest';
import { contrast } from './contrast';
import { clearOfOlive, coverSwatches, meshAccents, pageMesh, readableUnder, seedColor, tileColor } from './coverPalette';
import { artworkSeed, schemeFromSeed } from './scheme';

type Paint = (x: number, y: number) => [number, number, number];

/** A ThumbHash of a 32×32 cover painted by `paint` (0 to 1 across and down). */
function cover(paint: Paint): string {
  const size = 32;
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) rgba.set([...paint(x / size, y / size), 255], (y * size + x) * 4);
  }
  return btoa(String.fromCharCode(...rgbaToThumbHash(size, size, rgba)));
}

const hct = (hex: string) => Hct.fromInt(argbFromHex(hex.slice(0, 7)));
const isWarm = (hex: string) => { const { hue } = hct(hex); return hue >= 345 || hue <= 105; };

/** A navy and violet night with a small orange sun: Night Drive's cover, roughly. */
const nightSky = cover((x, y) => ((x - 0.5) ** 2 + (y - 0.55) ** 2 < 0.02 ? [250, 140, 40] : y < 0.5 ? [12, 18, 90] : [70, 30, 110]));
/** Mint, with a large peach fruit in the middle: Pale Fruit's, roughly. */
const paleFruit = cover((x, y) => ((x - 0.4) ** 2 + (y - 0.55) ** 2 < 0.06 ? [245, 170, 150] : [176, 214, 196]));
/** Black, with a small lime mark: Concrete Gospel's. */
const blackWithLime = cover((x, y) => (Math.abs(x - 0.5) < 0.1 && Math.abs(y - 0.5) < 0.1 ? [200, 250, 50] : [12, 12, 12]));
const grey = cover(() => [128, 128, 128]);
/** A pale sepia map: beige paper with a few brown lines, the long-title album's cover. */
const sepia = cover((x, y) => (Math.abs(Math.sin(x * 20 + y * 7)) < 0.08 ? [150, 120, 90] : [222, 212, 190]));
/** Black with a lime mark and a lilac speck: the explicit album's lime and lilac. */
const limeAndLilac = cover((x, y) => (Math.abs(x - 0.5) < 0.12 && Math.abs(y - 0.4) < 0.12 ? [200, 250, 50] : x > 0.75 && y > 0.75 ? [170, 140, 230] : [14, 14, 14]));

describe('cover colours', () => {
  it('picks the colour that covers the cover, not its most vivid speck', () => {
    const seed = artworkSeed({ thumbhash: nightSky, color: null })!;
    expect(isWarm(seed)).toBe(false);
    expect(hct(seed).hue).toBeGreaterThan(240);
    expect(hct(seed).hue).toBeLessThan(320);
  });

  it('ranks a cover’s colours by dominance', () => {
    const swatches = coverSwatches(paleFruit);
    expect(swatches[0]!.hue).toBeGreaterThan(130);
    // The peach, blurred a little towards the mint by the ThumbHash, comes next.
    expect(swatches[1]!.hue <= 105 && swatches[1]!.chroma >= 6).toBe(true);
  });

  it('keeps the accent a colour, never near-black or brown', () => {
    for (const thumbhash of [nightSky, blackWithLime, paleFruit]) {
      const seed = artworkSeed({ thumbhash, color: null })!;
      for (const dark of [false, true]) {
        const { primary } = schemeFromSeed(seed, dark, 'content');
        expect(hct(primary).tone).toBeGreaterThan(dark ? 60 : 25);
        expect(hct(primary).chroma).toBeGreaterThan(16);
      }
    }
    // A warm colour keeps enough chroma to read as orange or red rather than brown.
    expect(hct(seedColor({ hue: 45, chroma: 20, tone: 30 })).chroma).toBeGreaterThan(44);
  });

  it('leaves a grey cover to the app’s scheme', () => {
    expect(artworkSeed({ thumbhash: grey, color: null })).toBeNull();
  });

  it('builds the page from the cover’s colours, readable in light and dark', () => {
    for (const dark of [false, true]) {
      const scheme = schemeFromSeed(artworkSeed({ thumbhash: paleFruit, color: null })!, dark, 'content');
      const mesh = pageMesh(coverSwatches(paleFruit), { hue: 0, chroma: 0 }, dark, readableUnder(scheme));
      expect(isWarm(mesh.top)).toBe(false);
      // Pale Fruit is mint and peach: the peach glows on the page.
      expect(isWarm(mesh.start)).toBe(true);
      for (const color of [mesh.top, mesh.start, mesh.end, mesh.bottom]) {
        expect(contrast(scheme.onSurface, color)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(scheme.onSurfaceVariant, color)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(scheme.primary, color)).toBeGreaterThanOrEqual(3);
      }
      expect(mesh.rgba.length).toBe(mesh.w * mesh.h * 4);
    }
  });

  it('colours a genre tile vividly, under a white label at 4.5:1', () => {
    for (const thumbhash of [nightSky, paleFruit, blackWithLime, grey]) {
      for (const dark of [false, true]) {
        const tile = tileColor(thumbhash, null, dark);
        expect(contrast('#FFFFFF', tile)).toBeGreaterThanOrEqual(4.5);
        if (thumbhash !== grey) expect(hct(tile).chroma).toBeGreaterThan(30);
      }
    }
  });

  it('gives a low-chroma cover an accent that reads as a control, not a disabled grey', () => {
    const seed = artworkSeed({ thumbhash: sepia, color: null })!;
    for (const dark of [false, true]) expect(hct(schemeFromSeed(seed, dark, 'content').primary).chroma).toBeGreaterThan(30);
  });

  it('keeps a light page a quiet surface and lets the cover’s colours glow on it', () => {
    for (const thumbhash of [nightSky, paleFruit, sepia]) {
      const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null })!, false, 'content');
      const mesh = pageMesh(coverSwatches(thumbhash), { hue: 0, chroma: 0 }, false, readableUnder(scheme));
      // Material's light surfaces are near-neutral: never a full-chroma slab.
      expect(hct(mesh.top).chroma).toBeLessThanOrEqual(15);
      expect(hct(mesh.bottom).chroma).toBeLessThanOrEqual(12);
      // The glows carry the colour, more of it than the surface.
      expect(Math.max(hct(mesh.start).chroma, hct(mesh.end).chroma)).toBeGreaterThan(hct(mesh.top).chroma + 8);
    }
  });

  it('carries a colourful cover’s colours across a dark page, every pixel readable', () => {
    for (const thumbhash of [nightSky, paleFruit, blackWithLime, sepia]) {
      const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null })!, true, 'content');
      const mesh = pageMesh(coverSwatches(thumbhash), { hue: 0, chroma: 0 }, true, readableUnder(scheme));
      for (let at = 0; at < mesh.rgba.length; at += 4) {
        const color = `#${[0, 1, 2].map(c => mesh.rgba[at + c]!.toString(16).padStart(2, '0')).join('')}`;
        expect(contrast(scheme.onSurface, color)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(scheme.onSurfaceVariant, color)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(scheme.primary, color)).toBeGreaterThanOrEqual(3);
      }
      // An artist's page keeps the quiet ground.
      expect(hct(mesh.ground).chroma).toBeLessThanOrEqual(21);
    }
    // Night Drive's navy sky is a deep, vivid blue in dark, not slate.
    const night = pageMesh(coverSwatches(nightSky), { hue: 0, chroma: 0 }, true, readableUnder(schemeFromSeed(artworkSeed({ thumbhash: nightSky, color: null })!, true, 'content')));
    expect(hct(night.top).chroma).toBeGreaterThan(36);
    // A sepia cover stays a quiet page: its colour is barely there to begin with.
    const old = pageMesh(coverSwatches(sepia), { hue: 0, chroma: 0 }, true, readableUnder(schemeFromSeed(artworkSeed({ thumbhash: sepia, color: null })!, true, 'content')));
    expect(hct(old.top).chroma).toBeLessThan(30);
  });

  it('turns mustard and olive to amber or green on a dark page', () => {
    expect(clearOfOlive(71)).toBe(50);
    expect(clearOfOlive(97)).toBe(122);
    expect(clearOfOlive(30)).toBe(30);
    expect(clearOfOlive(140)).toBe(140);
  });

  it('keeps a vivid cover’s light page to a pastel that fades out by the rows', () => {
    const scheme = schemeFromSeed(artworkSeed({ thumbhash: blackWithLime, color: null })!, false, 'content');
    const mesh = pageMesh(coverSwatches(blackWithLime), { hue: 0, chroma: 0 }, false, readableUnder(scheme));
    for (const color of [mesh.start, mesh.end]) expect(hct(color).chroma).toBeLessThanOrEqual(29);
    // From about the third row of songs down, the page is its quiet ground, glow-free.
    const pixel = (x: number, y: number) => {
      const at = (y * mesh.w + x) * 4;
      return `#${[0, 1, 2].map(c => mesh.rgba[at + c]!.toString(16).padStart(2, '0')).join('')}`;
    };
    for (let y = Math.ceil(mesh.h * 0.64); y < mesh.h; y++) {
      for (const x of [0, mesh.w >> 1, mesh.w - 1]) expect(hct(pixel(x, y)).chroma).toBeLessThanOrEqual(15);
    }
  });

  it('glows in colours that sit together, never a cover’s near-complement', () => {
    const all = coverSwatches(limeAndLilac);
    // The cover has both colours…
    expect(all.some(swatch => swatch.hue > 260 && swatch.hue < 320 && swatch.chroma >= 6)).toBe(true);
    const accents = meshAccents(all);
    const lime = accents[0]!;
    for (const other of accents.slice(1)) {
      const d = Math.abs(other.hue - lime.hue) % 360;
      expect(Math.min(d, 360 - d)).toBeLessThanOrEqual(150);
    }
  });
});
