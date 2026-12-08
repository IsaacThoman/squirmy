import { rgbaToThumbHash } from 'thumbhash';
import { describe, expect, it } from 'vitest';
import { contrast, schemeFromSeed } from '../material/scheme';
import { backdropColorAt, coverBackdrop } from './backdrop';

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
});
