import { rgbaToThumbHash } from 'thumbhash';
import { describe, expect, it } from 'vitest';
import { backdropColor, backdropImage, backdropPixel, gradientThumbhash, type BackdropAppearance } from './backdrop';
import { contrastRatio, over } from './faded';
import { artworkText as artworkPalettes, pillFill, pillLabel } from './artworkText';

const hex = ([r, g, b]: readonly number[]) => `#${[r, g, b].map(c => c!.toString(16).padStart(2, '0')).join('')}`;
/** A `#RRGGBBAA` text colour as it shows over `under`. */
const shown = (color: string, under: string) => color.length === 9 ? over(color.slice(0, 7), parseInt(color.slice(7), 16) / 255, under) : color;

// Covers' colours at their extremes: white, black, pure primaries, and the pale and muddy middles between.
const samples: [number, number, number][] = [];
for (const r of [0, 64, 128, 200, 255]) for (const g of [0, 64, 128, 200, 255]) for (const b of [0, 64, 128, 200, 255]) samples.push([r, g, b]);

describe('backdropPixel', () => {
  it.each<[BackdropAppearance, number, number]>([['dark', 7, 4.5], ['light', 7, 4.5]])(
    'keeps %s text readable over every colour', (appearance, text, secondary) => {
      const palette = artworkPalettes[appearance];
      for (const sample of samples) {
        const under = hex(backdropPixel(...sample, appearance));
        expect(contrastRatio(shown(palette.text, under), under)).toBeGreaterThanOrEqual(text);
        expect(contrastRatio(shown(palette.muted, under), under)).toBeGreaterThanOrEqual(secondary);
        // Quieter text and a gray song's credit are large or secondary, as in the plain palettes: 3:1.
        expect(contrastRatio(shown(palette.quiet, under), under)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(shown(palette.fadedCredit, under), under)).toBeGreaterThanOrEqual(3);
        // The format pill's label over its fill (`FormatPill`).
        const fill = shown(`${palette.text}${pillFill}`, under);
        expect(contrastRatio(shown(`${palette.text}${pillLabel}`, fill), fill)).toBeGreaterThanOrEqual(secondary);
      }
    });

  it('doubles the saturation of a colour already in the band', () => {
    // A dark, muted red: its channels move twice as far from its luma, and it is dark enough to keep.
    const [r, g, b] = backdropPixel(60, 30, 30, 'dark');
    expect(r - g).toBeGreaterThan(55);
    expect(g).toBe(b);
  });

  it('keeps the hue while darkening a bright colour', () => {
    const [r, g, b] = backdropPixel(240, 200, 80, 'dark');
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
  });

  it('leaves gray gray', () => {
    const [r, g, b] = backdropPixel(128, 128, 128, 'light');
    expect(r).toBe(g);
    expect(g).toBe(b);
  });
});

describe('backdropColor', () => {
  it('takes a cover colour into the band', () => {
    expect(backdropColor('#FFFFFF', 'dark')).toMatch(/^#([0-9a-f]{2})\1\1$/);
    expect(contrastRatio('#FFFFFF', backdropColor('#F2E3A0', 'dark'))).toBeGreaterThanOrEqual(7);
  });
});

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
