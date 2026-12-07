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
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return b > r ? 'blue' : 'red';
};

describe('coverBackdrop', () => {
  for (const dark of [false, true]) {
    const scheme = schemeFromSeed('#C0392B', dark, 'content');
    it(`carries the cover's colours top to bottom, readable in ${dark ? 'dark' : 'light'}`, () => {
      const backdrop = coverBackdrop({ thumbhash: stripedCover() }, scheme, dark);
      expect(hue(backdrop.colors[0])).toBe('red');
      expect(hue(backdrop.colors[2])).toBe('blue');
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

  it('reads the colour at a height as the gradient draws it', () => {
    const backdrop = { colors: ['#000000', '#646464', '#C8C8C8', '#FFFFFF'] as [string, string, string, string], locations: [0, 0.5, 0.75, 1] as [number, number, number, number] };
    expect(backdropColorAt(backdrop, 0)).toBe('#000000');
    expect(backdropColorAt(backdrop, 0.25)).toBe('#323232');
    expect(backdropColorAt(backdrop, 0.5)).toBe('#646464');
    expect(backdropColorAt(backdrop, 1)).toBe('#FFFFFF');
    expect(backdropColorAt(backdrop, 2)).toBe('#FFFFFF');
  });
});
