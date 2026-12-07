import { argbFromHex, Hct } from '@material/material-color-utilities';
import { rgbaToThumbHash } from 'thumbhash';
import { describe, expect, it } from 'vitest';
import { contrast } from './contrast';
import { coverSwatches, pageMesh, readableUnder, seedColor, tileColor } from './coverPalette';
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
});
