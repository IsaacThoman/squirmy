import { rgbaToThumbHash } from 'thumbhash';
import { describe, expect, it } from 'vitest';
import { backdropBand } from '@squirmy/client-core';
import { artTone, artToneLimits, backdropImage, blankTone, contrastBackdropColor, gradientThumbhash, pageBackdrop } from './backdrop';
import { contrastRatio } from './faded';

// The backdrop's colours and their contrast are client-core's (`backdrop.test.ts` there).

describe('backdropImage', () => {
  const hash = () => {
    const rgba = new Uint8Array(8 * 8 * 4);
    for (let at = 0; at < rgba.length; at += 4) {
      rgba[at] = (at / 4) % 8 * 32;
      rgba[at + 1] = 120;
      rgba[at + 2] = 200;
      rgba[at + 3] = 255;
    }
    return Buffer.from(rgbaToThumbHash(8, 8, rgba)).toString('base64');
  };

  it('draws a ThumbHash as a PNG, the same one again from the cache', () => {
    const thumbhash = hash();
    const image = backdropImage(thumbhash, 'dark');
    expect(image?.uri).toMatch(/^data:image\/png;base64,/);
    expect(image?.top).toMatch(/^#[0-9a-f]{6}$/);
    expect(contrastRatio('#FFFFFF', image!.bottom)).toBeGreaterThanOrEqual(7);
    expect(backdropImage(thumbhash, 'dark')).toBe(image);
    expect(backdropImage(thumbhash, 'light')).not.toBe(image);
  });

  it('gives null for a hash that does not decode', () => {
    expect(backdropImage('', 'dark')).toBeNull();
  });

  it('holds the backdrop further from its text under Increase Contrast', () => {
    const thumbhash = hash();
    const plain = backdropImage(thumbhash, 'dark')!;
    const held = backdropImage(thumbhash, 'dark', true)!;
    expect(held).not.toBe(plain);
    expect(contrastRatio('#FFFFFF', held.bottom)).toBeGreaterThan(contrastRatio('#FFFFFF', plain.bottom));
    const light = backdropImage(thumbhash, 'light')!;
    expect(contrastRatio('#000000', backdropImage(thumbhash, 'light', true)!.top)).toBeGreaterThan(contrastRatio('#000000', light.top));
  });
  it('draws a vibrant backdrop brighter, kept apart in the cache, with white text still at 7:1', () => {
    const thumbhash = hash();
    const plain = backdropImage(thumbhash, 'dark')!;
    const vibrant = backdropImage(thumbhash, 'dark', false, true)!;
    expect(vibrant).not.toBe(plain);
    expect(backdropImage(thumbhash, 'dark', false, true)).toBe(vibrant);
    expect(contrastRatio('#FFFFFF', vibrant.top)).toBeLessThan(contrastRatio('#FFFFFF', plain.top));
    expect(contrastRatio('#FFFFFF', vibrant.top)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio('#FFFFFF', vibrant.bottom)).toBeGreaterThanOrEqual(7);
    // Increase Contrast still holds a vibrant one further from its text.
    const held = backdropImage(thumbhash, 'dark', true, true)!;
    expect(contrastRatio('#FFFFFF', held.top)).toBeGreaterThan(contrastRatio('#FFFFFF', vibrant.top));
    // Light is drawn the same either way.
    expect(backdropImage(thumbhash, 'light', false, true)!.uri).toBe(backdropImage(thumbhash, 'light')!.uri);
  });
});

describe('contrastBackdropColor', () => {
  it('darkens a dark backdrop\'s colour and lightens a light one\'s', () => {
    expect(contrastRatio('#FFFFFF', contrastBackdropColor('#3a2f5c', 'dark'))).toBeGreaterThan(contrastRatio('#FFFFFF', '#3a2f5c'));
    expect(contrastRatio('#000000', contrastBackdropColor('#b9aee0', 'light'))).toBeGreaterThan(contrastRatio('#000000', '#b9aee0'));
  });
});

describe('gradientThumbhash', () => {
  it('makes a backdrop running from the first colour to the last', () => {
    const backdrop = backdropImage(gradientThumbhash(['#C6B4FA', '#7862B4', '#30274A']), 'dark');
    expect(backdrop?.uri).toMatch(/^data:image\/png;base64,/);
    // Lighter at the top-left start than at the bottom-right end, though both are held dark.
    const level = (hex: string) => [1, 3, 5].reduce((sum, at) => sum + parseInt(hex.slice(at, at + 2), 16), 0);
    expect(level(backdrop!.top)).toBeGreaterThan(level(backdrop!.bottom));
  });
});

/** A colour's OKLCH hue (degrees) and chroma, to check what a page backdrop keeps of its cover. */
function lch(hex: string) {
  const [r, g, b] = [1, 3, 5].map(at => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { hue: (Math.atan2(bb, a) * 180 / Math.PI + 360) % 360, chroma: Math.hypot(a, bb) };
}
const hueGap = (one: number, other: number) => Math.abs(((one - other + 540) % 360) - 180);

describe('pageBackdrop', () => {
  // A pink and mint cover, the kind that blended into brown.
  const twoColours = gradientThumbhash(['#FF8FA3', '#FF8FA3', '#7FD6B5', '#7FD6B5']);

  it('takes one hue from a cover of several, from its top to its bottom', () => {
    for (const appearance of ['dark', 'light'] as const) {
      const page = pageBackdrop({ color: '#FF8FA3', thumbhash: twoColours }, appearance);
      expect(page.uri).toMatch(/^data:image\/png;base64,/);
      const [top, bottom, flat] = [page.top, page.bottom, page.color].map(lch);
      expect(hueGap(top!.hue, bottom!.hue)).toBeLessThan(8);
      expect(hueGap(top!.hue, flat!.hue)).toBeLessThan(8);
    }
  });

  it('keeps its text\'s contrast: as dark (or light) as client-core\'s band', () => {
    const covers = [twoColours, gradientThumbhash(['#FFF200', '#FFF200']), gradientThumbhash(['#FC7465', '#21E07A', '#FFF200'])];
    for (const thumbhash of covers) {
      const dark = pageBackdrop({ color: '#808080', thumbhash }, 'dark');
      const light = pageBackdrop({ color: '#808080', thumbhash }, 'light');
      for (const hex of [dark.top, dark.bottom, dark.color]) expect(contrastRatio('#FFFFFF', hex)).toBeGreaterThanOrEqual(1.05 / (backdropBand.dark + 0.05) - 0.2);
      for (const hex of [light.top, light.bottom, light.color]) expect(contrastRatio('#000000', hex)).toBeGreaterThanOrEqual((backdropBand.light + 0.05) / 0.05 - 0.2);
    }
  });

  it('leaves a gray cover gray, and holds a dark yellow near gray rather than olive', () => {
    expect(lch(pageBackdrop({ color: '#808080', thumbhash: null }, 'dark').color).chroma).toBeLessThan(0.005);
    expect(lch(pageBackdrop({ color: '#CCFD2F', thumbhash: null }, 'dark').color).chroma).toBeLessThan(0.03);
    expect(lch(pageBackdrop({ color: '#CCFD2F', thumbhash: null }, 'light').color).chroma).toBeGreaterThan(0.03);
  });

  it('is its flat colour alone for a cover with no ThumbHash', () => {
    const page = pageBackdrop({ color: '#3a2f5c', thumbhash: null }, 'dark');
    expect(page.uri).toBe('');
    expect(page.top).toBe(page.color);
  });

  it('holds the page further from its text under Increase Contrast', () => {
    const plain = pageBackdrop({ color: '#FF8FA3', thumbhash: twoColours }, 'dark');
    const held = pageBackdrop({ color: '#FF8FA3', thumbhash: twoColours }, 'dark', true);
    expect(contrastRatio('#FFFFFF', held.color)).toBeGreaterThan(contrastRatio('#FFFFFF', plain.color));
    expect(contrastRatio('#FFFFFF', held.bottom)).toBeGreaterThan(contrastRatio('#FFFFFF', plain.bottom));
    const light = pageBackdrop({ color: '#FF8FA3', thumbhash: twoColours }, 'light');
    expect(contrastRatio('#000000', pageBackdrop({ color: '#FF8FA3', thumbhash: twoColours }, 'light', true).top)).toBeGreaterThan(contrastRatio('#000000', light.top));
  });
});

describe('artTone', () => {
  it('takes a cover\'s hue, deep enough for white text', () => {
    const covers = [gradientThumbhash(['#FF8FA3', '#FF8FA3', '#7FD6B5']), gradientThumbhash(['#FFF200', '#FFF200']), gradientThumbhash(['#3366FF', '#3366FF'])];
    for (const thumbhash of covers) expect(contrastRatio('#FFFFFF', artTone({ color: '#808080', thumbhash }))).toBeGreaterThanOrEqual(4.5);
    expect(hueGap(lch(artTone({ color: null, thumbhash: gradientThumbhash(['#3366FF', '#3366FF']) })).hue, lch('#3366FF').hue)).toBeLessThan(10);
  });

  it('holds a loud cover\'s colour back and leaves a gray one gray', () => {
    expect(lch(artTone({ color: '#FF0000', thumbhash: null })).chroma).toBeLessThan(artToneLimits.chroma + 0.002);
    expect(lch(artTone({ color: '#808080', thumbhash: null })).chroma).toBeLessThan(0.005);
  });

  it('is the blank tone without art', () => {
    expect(artTone(null)).toBe(blankTone);
    expect(artTone({ color: null, thumbhash: null })).toBe(blankTone);
  });
});
