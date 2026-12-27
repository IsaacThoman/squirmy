import { argbFromHex, Hct } from '@material/material-color-utilities';
import { rgbaToThumbHash } from 'thumbhash';
import { describe, expect, it } from 'vitest';
import { artworkSeed, contrast, schemeFromSeed } from '../material/scheme';
import { backdropColorAt, coverBackdrop, glowBand, lightGlowBand } from './backdrop';
import { followedLook } from './lyricsMotion';

/** A ThumbHash of a cover red at the top and blue at the bottom. */
function stripedCover(): string {
  const w = 32, h = 32;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = (y * w + x) * 4;
      const top = y < h / 2;
      rgba.set(top ? [210, 40, 30, 255] : [30, 60, 200, 255], at);
    }
  }
  return btoa(String.fromCharCode(...rgbaToThumbHash(w, h, rgba)));
}

const hue = (hex: string) => {
  const value = parseInt(hex.slice(1), 16);
  const [r, b] = [(value >> 16) & 255, value & 255];
  return b > r ? 'blue' : 'red';
};

describe('coverBackdrop', () => {
  for (const dark of [false, true]) {
    const scheme = schemeFromSeed('#C0392B', dark, 'content');
    it(`keeps to one hue family top to bottom, readable in ${dark ? 'dark' : 'light'}`, () => {
      // Red above blue: the page takes one of them all the way down, never both.
      const backdrop = coverBackdrop({ thumbhash: stripedCover() }, scheme, dark);
      expect(new Set(backdrop.colors.map(hue)).size).toBe(1);
      for (const color of backdrop.colors) {
        expect(contrast(scheme.onSurface, color)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(scheme.onSurfaceVariant, color)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(scheme.primary, color)).toBeGreaterThanOrEqual(3);
      }
    });

    it(`falls back to the scheme's colours without a ThumbHash, in ${dark ? 'dark' : 'light'}`, () => {
      const backdrop = coverBackdrop(null, scheme, dark);
      for (const color of backdrop.colors) expect(contrast(scheme.onSurfaceVariant, color)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('carries the artwork colour to both system bars across the light player, queue and lyrics', () => {
    // Cool, warm, muted, neutral, and no cover. A white fade can pass text contrast checks.
    for (const rgb of [[24, 148, 99], [202, 120, 34], [52, 72, 99], [155, 155, 155], null]) {
      const pixels = new Uint8Array(16 * 16 * 4);
      if (rgb) for (let i = 0; i < pixels.length; i += 4) pixels.set([...rgb, 255], i);
      const thumbhash = rgb ? btoa(String.fromCharCode(...rgbaToThumbHash(16, 16, pixels))) : null;
      const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null }) ?? '#5B439E', false, 'content');
      for (const glows of [true, false, 'art'] as const) {
        const backdrop = coverBackdrop({ thumbhash }, scheme, false, { glows });
        const at = (y: number) => Hct.fromInt(argbFromHex(backdropColorAt(backdrop, y)));
        const middle = at(0.5);
        for (const y of [0, 1]) {
          const edge = at(y);
          expect(edge.tone).toBeLessThanOrEqual(middle.tone + 4.5);
          if (middle.chroma >= 8) expect(edge.chroma).toBeGreaterThanOrEqual(middle.chroma * 0.7);
          else expect(edge.chroma).toBeLessThan(8);
          const color = backdropColorAt(backdrop, y);
          expect(contrast(scheme.onSurfaceVariant, color)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(scheme.primary, color)).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it('keeps the previous and upcoming large lyrics readable outside the header fade', () => {
    const thumbhash = stripedCover();
    for (const dark of [false, true]) {
      const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null })!, dark, 'content');
      const backdrop = coverBackdrop({ thumbhash }, scheme, dark, { glows: 'art' });
      for (const [distance, y] of [[-1, 0.22], [1, 0.48]] as const) {
        const bg = backdropColorAt(backdrop, y);
        const { opacity } = followedLook(distance, { blur: true, reach: 5, dark });
        const text = [16, 8, 0].map(shift => {
          const under = (argbFromHex(bg) >> shift) & 255;
          const ink = (argbFromHex(scheme.onSurface) >> shift) & 255;
          return Math.round(under + opacity * (ink - under)).toString(16).padStart(2, '0');
        });
        expect(contrast(bg, '#' + text.join(''))).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('runs no band of another hue through the page, in light or dark', () => {
    // Mint, with a peach band across the middle: the page stays mint (no pink band, no olive average).
    const w = 32, h = 32;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.set(y > 12 && y < 20 && x > 8 ? [245, 170, 150, 255] : [176, 214, 196, 255], (y * w + x) * 4);
    const thumbhash = btoa(String.fromCharCode(...rgbaToThumbHash(w, h, rgba)));
    const tone = (hex: string) => parseInt(hex.slice(1), 16);
    const warm = (hex: string) => (tone(hex) >> 16 & 255) > (tone(hex) >> 8 & 255);
    for (const dark of [false, true]) {
      const backdrop = coverBackdrop({ thumbhash }, schemeFromSeed('#71B48D', dark, 'content'), dark);
      expect(backdrop.colors.some(warm)).toBe(false);
    }
  });

  it('keeps a band of the same hue family in its own shade', () => {
    // A light green over a deep green: both greens, so the page shades from one to the other.
    const w = 32, h = 32;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.set(y < 16 ? [150, 220, 150, 255] : [20, 110, 60, 255], (y * w + x) * 4);
    const thumbhash = btoa(String.fromCharCode(...rgbaToThumbHash(w, h, rgba)));
    const backdrop = coverBackdrop({ thumbhash }, schemeFromSeed('#3C9A5A', true, 'content'), true);
    expect(new Set(backdrop.colors).size).toBeGreaterThan(1);
  });

  it('reads the colour at a height as the gradient draws it', () => {
    const backdrop = { colors: ['#000000', '#646464', '#C8C8C8', '#FFFFFF'] as [string, string, string, string], locations: [0, 0.5, 0.75, 1] as [number, number, number, number] };
    expect(backdropColorAt(backdrop, 0)).toBe('#000000');
    expect(backdropColorAt(backdrop, 0.25)).toBe('#323232');
    expect(backdropColorAt(backdrop, 0.5)).toBe('#646464');
    expect(backdropColorAt(backdrop, 1)).toBe('#FFFFFF');
    expect(backdropColorAt(backdrop, 2)).toBe('#FFFFFF');
  });

  it('gives the page depth with glows of its own hue, readable, and clear of where its colour is read', () => {
    // Pale Fruit, Concrete Gospel, Afterglow Drive, 夜明けの庭 and Sleep Cycles from the demo library.
    const covers = ['MugFDwZKOqhbmXZghphopkhr90M5OngA', 'SvgFFwALlma/dWeed7ZYiHZmxvJr00AK', 'kDcKJwgnh4iKhYiAikenh4iIeKAYZ4sA',
      'ZygSLwqGeod/iHeVZqhod4d4p/UYPI4A', 'i9YFFwIHh3iIiIeBeYaIh2eHdo/4+IcP'];
    const hct = (hex: string) => Hct.fromInt(argbFromHex(hex.slice(0, 7)));
    const channels = (hex: string) => [16, 8, 0].map(shift => (parseInt(hex.slice(1, 7), 16) >> shift) & 255);
    const hex = (rgb: number[]) => `#${rgb.map(c => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
    for (const thumbhash of covers) {
      for (const dark of [false, true]) {
        const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null })!, dark, 'content');
        const backdrop = coverBackdrop({ thumbhash }, scheme, dark, { glows: 'art' });
        const glow = backdrop.glow!;
        expect(glow.uri.startsWith('data:image/png')).toBe(true);
        let lit = 0;
        for (let y = 0; y < glow.h; y++) {
          const v = glow.top + (glow.bottom - glow.top) * (y / (glow.h - 1));
          const under = backdropColorAt(backdrop, v);
          for (let x = 0; x < glow.w; x++) {
            const at = (y * glow.w + x) * 4;
            const alpha = glow.rgba[at + 3]! / 255;
            // Gone at the band's edges, where the lyrics' washes and the queue's heading take the gradient's colour.
            if (y === 0 || y === glow.h - 1) expect(alpha).toBe(0);
            if (alpha < 0.05) continue;
            lit++;
            const over = channels(under), own = [0, 1, 2].map(c => glow.rgba[at + c]!);
            const shown = hex(over.map((c, i) => c + (own[i]! - c) * alpha));
            // Readable wherever a glow lies, and in the page's own hue family.
            expect(contrast(scheme.onSurface, shown)).toBeGreaterThanOrEqual(4.5);
            expect(contrast(scheme.onSurfaceVariant, shown)).toBeGreaterThanOrEqual(4.5);
            expect(contrast(scheme.primary, shown)).toBeGreaterThanOrEqual(3);
            const page = hct(under), seen = hct(shown);
            if (page.chroma > 8 && seen.chroma > 8) {
              const d = Math.abs(page.hue - seen.hue) % 360;
              expect(Math.min(d, 360 - d)).toBeLessThanOrEqual(15);
            }
          }
        }
        // And they are there: depth, not a flat page.
        expect(lit).toBeGreaterThan(glow.w * glow.h / 3);
      }
    }
    expect(glowBand.top).toBeGreaterThan(0.2);
    expect(glowBand.bottom).toBeLessThan(0.7);
  });

  it('lights light mode behind the title and transport too, readable, in the page\'s hue', () => {
    const covers = ['MugFDwZKOqhbmXZghphopkhr90M5OngA', 'SvgFFwALlma/dWeed7ZYiHZmxvJr00AK', 'kDcKJwgnh4iKhYiAikenh4iIeKAYZ4sA',
      'ZygSLwqGeod/iHeVZqhod4d4p/UYPI4A', 'i9YFFwIHh3iIiIeBeYaIh2eHdo/4+IcP'];
    const channels = (hex: string) => [16, 8, 0].map(shift => (parseInt(hex.slice(1, 7), 16) >> shift) & 255);
    const hex = (rgb: number[]) => `#${rgb.map(c => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
    for (const thumbhash of covers) {
      const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null })!, false, 'content');
      const glow = coverBackdrop({ thumbhash }, scheme, false).glow!;
      const backdrop = coverBackdrop({ thumbhash }, scheme, false);
      expect(glow.top).toBe(lightGlowBand.top);
      expect(glow.bottom).toBe(lightGlowBand.bottom);
      let behindTransport = 0;
      for (let y = 0; y < glow.h; y++) {
        const v = glow.top + (glow.bottom - glow.top) * (y / (glow.h - 1));
        const under = channels(backdropColorAt(backdrop, v));
        for (let x = 0; x < glow.w; x++) {
          const at = (y * glow.w + x) * 4;
          const alpha = glow.rgba[at + 3]! / 255;
          if (y === 0 || y === glow.h - 1) expect(alpha).toBe(0);
          const shown = hex(under.map((c, i) => c + (glow.rgba[at + i]! - c) * alpha));
          expect(contrast(scheme.onSurface, shown)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(scheme.onSurfaceVariant, shown)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(scheme.primary, shown)).toBeGreaterThanOrEqual(3);
          if (v > 0.68 && v < 0.88 && x > 4 && x < 11 && alpha > 0.5) behindTransport++;
        }
      }
      // A glow behind the transport, not a flat page under it.
      expect(behindTransport).toBeGreaterThan(10);
    }
    // Dark keeps its one glow behind the artwork.
    const dark = schemeFromSeed('#C0392B', true, 'content');
    expect(coverBackdrop({ thumbhash: covers[0] }, dark, true).glow!.bottom).toBe(glowBand.bottom);
  });

  it('leaves the queue its flat field', () => {
    const scheme = schemeFromSeed('#C0392B', true, 'content');
    expect(coverBackdrop({ thumbhash: stripedCover() }, scheme, true, { glows: false }).glow).toBeNull();
  });

  it('reuses cached gradients across glow modes and shares dark art/full backdrops', () => {
    const thumbhash = stripedCover();
    const light = schemeFromSeed('#C0392B', false, 'content');
    const lightFull = coverBackdrop({ thumbhash }, light, false, { glows: true });
    const lightArt = coverBackdrop({ thumbhash }, light, false, { glows: 'art' });
    const lightFlat = coverBackdrop({ thumbhash }, light, false, { glows: false });
    expect(lightArt.colors).toBe(lightFull.colors);
    expect(lightFlat.colors).toBe(lightFull.colors);
    expect(lightFlat.glow).toBeNull();
    expect(lightFull.glow!.bottom).toBe(lightGlowBand.bottom);
    expect(lightArt.glow!.bottom).toBe(glowBand.bottom);

    const dark = schemeFromSeed('#C0392B', true, 'content');
    const darkFull = coverBackdrop({ thumbhash }, dark, true, { glows: true });
    const darkArt = coverBackdrop({ thumbhash }, dark, true, { glows: 'art' });
    expect(darkArt).toBe(darkFull);
  });
});
