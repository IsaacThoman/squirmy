import { argbFromHex, Hct, QuantizerWu } from '@material/material-color-utilities';
import { rgbaToThumbHash } from 'thumbhash';
import { describe, expect, it } from 'vitest';
import { contrast } from './contrast';
import { cachedPageMesh, clearOfOlive, coverPixels, coverSwatches, darkMeshTones, decodeCover, meshAccents, pageGround, pageMesh, quantizeWu, readableUnder, salience, secondGlow, seedColor, tileColor } from './coverPalette';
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

/** A navy and violet night with a small orange sun. */
const nightSky = cover((x, y) => ((x - 0.5) ** 2 + (y - 0.55) ** 2 < 0.02 ? [250, 140, 40] : y < 0.5 ? [12, 18, 90] : [70, 30, 110]));
/** A mid-tone teal field with a vivid orange speck in a corner. */
const tealWithSpeck = cover((x, y) => (x > 0.85 && y > 0.85 ? [255, 120, 20] : [40, 140, 150]));
/** Mint, with a large peach fruit in the middle: Pale Fruit's, roughly. */
const paleFruit = cover((x, y) => ((x - 0.4) ** 2 + (y - 0.55) ** 2 < 0.06 ? [245, 170, 150] : [176, 214, 196]));
/** Black, with a small lime mark: Concrete Gospel's. */
const blackWithLime = cover((x, y) => (Math.abs(x - 0.5) < 0.1 && Math.abs(y - 0.5) < 0.1 ? [200, 250, 50] : [12, 12, 12]));
const grey = cover(() => [128, 128, 128]);
/** A pale sepia map: beige paper with a few brown lines, the long-title album's cover. */
const sepia = cover((x, y) => (Math.abs(Math.sin(x * 20 + y * 7)) < 0.08 ? [150, 120, 90] : [222, 212, 190]));
/**
 * The demo library's covers, as the server describes them (their ThumbHashes): mint and peach
 * fruit, black with neon lime, navy and violet with an orange sun, a red sun over a blue sea, and
 * the rest of the shelf.
 */
const demoCovers = {
  paleFruit: 'MugFDwZKOqhbmXZghphopkhr90M5OngA',
  concreteGospel: 'SvgFFwALlma/dWeed7ZYiHZmxvJr00AK',
  afterglowDrive: 'kDcKJwgnh4iKhYiAikenh4iIeKAYZ4sA',
  nightBus: 'kQYKHwRHWIeWdWiQeIiXJ5Z2hpf3inAI',
  sleepCycles: 'i9YFFwIHh3iIiIeBeYaIh2eHdo/4+IcP',
  yoakeNoNiwa: 'ZygSLwqGeod/iHeVZqhod4d4p/UYPI4A',
  solDeMedianoche: 'FqkKNwgIV3iHeIhxiIl3WJiHiHAYF3gA',
  technicolorHeart: 'WAgGHwxqiaW4qThvhUWpdaVrOdL3BVsJ',
  detailedMap: '8xgCDwAGOGiWh3hhlJeHOHiIB6gmkGsD',
  redMesa: 'UnkOJwhHmGeLd3eAeYWHmGeFdZgIp4kA',
  goldenHour: 'WDcOJwQIZoeHd3dgi2mHeIiImHAnA3YA',
  kitchenTableHymns: '0mkKHwQ3aFeFeXdwe0dneFiYeEMIV3AD',
  greenhouseWeather: 'XJcNDwQHd1iEeYaEd2mHV5iGh5CYaI8N',
  veranoEterno: '6EkKPxw3WVaMd4iQaMh4WIZ2Z9cHiH8E',
  chromeTide: 'mfYJDwI5h4iAd4liiCiYSId4ecr3tJAK',
} as const;

const hueApart = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const meshPixels = (mesh: { rgba: Uint8Array }) => {
  const pixels: string[] = [];
  for (let at = 0; at < mesh.rgba.length; at += 4) pixels.push(`#${[0, 1, 2].map(c => mesh.rgba[at + c]!.toString(16).padStart(2, '0')).join('')}`);
  return pixels;
};

/** Black with a lime mark and a lilac speck: the explicit album's lime and lilac. */
const limeAndLilac = cover((x, y) => (Math.abs(x - 0.5) < 0.12 && Math.abs(y - 0.4) < 0.12 ? [200, 250, 50] : x > 0.75 && y > 0.75 ? [170, 140, 230] : [14, 14, 14]));

describe('cover colours', () => {
  it('picks the colour that weighs most, not its most vivid speck', () => {
    const seed = artworkSeed({ thumbhash: tealWithSpeck, color: null })!;
    expect(hct(seed).hue).toBeGreaterThan(170);
    expect(hct(seed).hue).toBeLessThan(230);
  });

  it('weighs colours by salience, so Night Drive’s sunset outweighs its near-black sky', () => {
    // Afterglow Drive, Night Drive's cover: a near-black navy sky has the most pixels, the
    // magenta sea and the orange sun in the middle weigh more.
    const swatches = coverSwatches(demoCovers.afterglowDrive);
    const sky = swatches.find(swatch => swatch.hue > 250 && swatch.hue < 300)!;
    expect(sky.share).toBeGreaterThan(swatches[0]!.share);
    expect(salience(swatches[0]!)).toBeGreaterThan(salience(sky) * 3);
    const seed = artworkSeed({ thumbhash: demoCovers.afterglowDrive, color: null })!;
    expect(isWarm(seed)).toBe(true);
    for (const dark of [false, true]) {
      const scheme = schemeFromSeed(seed, dark, 'content');
      expect(isWarm(scheme.primary)).toBe(true);
      const mesh = pageMesh(swatches, { hue: 0, chroma: 0 }, dark, readableUnder(scheme));
      // Light and dark alike, the page is warm where its bar fills and where the chrome sits.
      expect(isWarm(mesh.top)).toBe(true);
      expect(isWarm(mesh.bottom)).toBe(true);
    }
    // Red Mesa reads as its glowing orange sky, not the dark red-brown ground.
    expect(hct(artworkSeed({ thumbhash: demoCovers.redMesa, color: null })!).hue).toBeGreaterThan(25);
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
      // Pale Fruit is mint and peach: the peach glows on a light page; a dark one stays mint.
      expect(isWarm(mesh.start)).toBe(!dark);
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

  const darkCovers = {
    nightSky, paintedFruit: paleFruit, blackWithLime, sepia, limeAndLilac, tealWithSpeck, ...demoCovers,
  };
  it.each(Object.entries(darkCovers))('keeps every dark mesh pixel readable and in one rich hue family for %s', (_name, thumbhash) => {
    const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null })!, true, 'content');
    const mesh = pageMesh(coverSwatches(thumbhash), { hue: 0, chroma: 0 }, true, readableUnder(scheme));
    const family = hct(mesh.top).hue;
    const pixel = (x: number, y: number) => {
      const at = (y * mesh.w + x) * 4;
      return `#${[0, 1, 2].map(c => mesh.rgba[at + c]!.toString(16).padStart(2, '0')).join('')}`;
    };
    // Equal RGB values have identical contrast, hue, chroma and tone.
    for (const color of new Set(meshPixels(mesh))) {
      expect(contrast(scheme.onSurface, color)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(scheme.onSurfaceVariant, color)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(scheme.primary, color)).toBeGreaterThanOrEqual(3);
      const { hue, chroma, tone } = hct(color);
      // Rich, not muted: tone 20 to 30 (a rounding step either side), chroma 24 and up.
      expect(tone).toBeGreaterThanOrEqual(19);
      expect(tone).toBeLessThanOrEqual(31);
      expect(chroma).toBeGreaterThanOrEqual(22);
      // A second colour only within reach of the first, so nothing blends to mud.
      expect(hueApart(hue, family)).toBeLessThanOrEqual(secondGlow.reach + 8);
    }
    // A second colour is a glow at the start edge, never a band through the page: the end edge
    // and the foot stay the page's own hue all the way down and across.
    for (let y = 0; y < mesh.h; y++) expect(hueApart(hct(pixel(mesh.w - 1, y)).hue, family)).toBeLessThanOrEqual(8);
    for (let y = Math.ceil(mesh.h * 0.86); y < mesh.h; y++) {
      for (let x = 0; x < mesh.w; x++) {
        // The foot is the plain ground the bottom chrome takes, so rows run into the bar.
        expect(contrast(pixel(x, y), mesh.bottom)).toBeLessThan(1.04);
      }
    }
    expect(hct(mesh.top).chroma).toBeGreaterThanOrEqual(darkMeshTones.floor - 1);
    // An artist's page keeps the quiet ground.
    expect(hct(mesh.ground).chroma).toBeLessThanOrEqual(21);
  });

  it('uses the distinctive hues of the demo covers on dark pages', () => {
    const dark = (thumbhash: string) => {
      const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null })!, true, 'content');
      return pageMesh(coverSwatches(thumbhash), { hue: 0, chroma: 0 }, true, readableUnder(scheme));
    };
    // Pale Fruit is mint all the way down: its faint peach weighs too little to glow, so no maroon.
    for (const color of meshPixels(dark(demoCovers.paleFruit))) {
      if (hct(color).chroma > 6) expect(hueApart(hct(color).hue, 162)).toBeLessThanOrEqual(10);
    }
    // Concrete Gospel is its neon lime turned green, not slate or violet from its black.
    const lime = hct(dark(demoCovers.concreteGospel).top);
    expect(lime.hue).toBeGreaterThan(120);
    expect(lime.hue).toBeLessThan(160);
    // Sleep Cycles is a deep, electric blue, not slate.
    const blue = hct(dark(demoCovers.sleepCycles).top);
    expect(blue.hue).toBeGreaterThan(250);
    expect(blue.chroma).toBeGreaterThanOrEqual(30);
    // Night Drive is its sunset: warm, with its magenta as a glow at the start edge.
    const night = dark(demoCovers.afterglowDrive);
    expect(isWarm(night.top)).toBe(true);
    expect(hct(night.start).hue).toBeGreaterThan(300);
    expect(hct(night.start).hue).toBeLessThan(355);
    // A sepia map gets a warm brown at the floor, never khaki or green.
    const map = dark(demoCovers.detailedMap);
    expect(hct(map.top).hue).toBeGreaterThan(40);
    expect(hct(map.top).hue).toBeLessThan(70);
  });

  it('gives a dark page depth in tone: lighter glows beside the header, deeper at the foot', () => {
    for (const thumbhash of Object.values(demoCovers)) {
      const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null })!, true, 'content');
      const mesh = pageMesh(coverSwatches(thumbhash), { hue: 0, chroma: 0 }, true, readableUnder(scheme));
      expect(hct(mesh.end).tone).toBeGreaterThan(hct(mesh.top).tone + 4);
      expect(hct(mesh.bottom).tone).toBeLessThan(hct(mesh.top).tone - 4);
    }
  });

  it('turns mustard, olive and lime to amber or green on a dark page', () => {
    expect(clearOfOlive(71)).toBe(50);
    expect(clearOfOlive(97)).toBe(138);
    expect(clearOfOlive(117)).toBe(138);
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

  it('computes pageGround identically to pageMesh.ground and caches PNG meshes', () => {
    for (const dark of [false, true]) {
      const seed = artworkSeed({ thumbhash: demoCovers.afterglowDrive, color: null })!;
      const scheme = schemeFromSeed(seed, dark, 'content');
      const ground = pageGround(demoCovers.afterglowDrive, scheme, dark);
      const mesh = cachedPageMesh(demoCovers.afterglowDrive, scheme, dark);
      expect(ground).toBe(mesh.ground);
      expect(mesh.uri).toMatch(/^data:image\/png;base64,/);
      expect(cachedPageMesh(demoCovers.afterglowDrive, scheme, dark)).toBe(mesh);
    }
  });

  it('matches @material/material-color-utilities QuantizerWu bit-for-bit across 50 generated covers, demo covers, and edge cases', () => {
    const generated: string[] = [];
    for (let i = 0; i < 50; i++) {
      const r1 = (i * 53 + 40) % 256, g1 = (i * 97 + 80) % 256, b1 = (i * 149 + 30) % 256;
      const r2 = (i * 131 + 180) % 256, g2 = (i * 71 + 20) % 256, b2 = (i * 37 + 160) % 256;
      generated.push(cover((x, y) => {
        const t = (x + y) / 2;
        return [Math.round(r1 + (r2 - r1) * t), Math.round(g1 + (g2 - g1) * t), Math.round(b1 + (b2 - b1) * t)];
      }));
    }
    const allHashes = [...generated, ...Object.values(demoCovers), grey, blackWithLime, paleFruit, sepia];
    let mismatches = 0;
    for (const thumbhash of allHashes) {
      const pixels = coverPixels(decodeCover(thumbhash)!);
      const expected = new QuantizerWu().quantize([...pixels], 12);
      const actual = quantizeWu(pixels, 12);
      if (expected.length !== actual.length || expected.some((v, idx) => v !== actual[idx])) mismatches++;
    }
    expect(mismatches).toBe(0);

    // Edge cases: empty, translucent-only, mixed alpha, single color, maxColors = 1 and 24.
    expect(quantizeWu([], 12)).toEqual([]);
    expect(quantizeWu([0x80112233, 0x00AABBCC], 12)).toEqual([]);
    const mixedAlpha = [0x80112233, 0xFF102030, 0xFF102031, 0xFFE05020, 0xFEFFFFFF];
    expect(quantizeWu(mixedAlpha, 12)).toEqual(new QuantizerWu().quantize([...mixedAlpha], 12));
    const sample = coverPixels(decodeCover(demoCovers.afterglowDrive)!);
    expect(quantizeWu(sample, 1)).toEqual(new QuantizerWu().quantize([...sample], 1));
    expect(quantizeWu(sample, 24)).toEqual(new QuantizerWu().quantize([...sample], 24));
  });
});
