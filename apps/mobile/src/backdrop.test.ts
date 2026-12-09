import { rgbaToThumbHash } from 'thumbhash';
import { describe, expect, it } from 'vitest';
import { backdropImage, contrastBackdropColor, gradientThumbhash } from './backdrop';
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
