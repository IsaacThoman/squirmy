import { describe, expect, it, vi } from 'vitest';
import { rgbaToThumbHash } from 'thumbhash';
import { fieldBands, fieldColor, fieldImage, fieldPixels, fieldSpots, hexChroma, hexLuminance, spotsOf } from './colorField';

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  useColorScheme: () => 'dark',
  AccessibilityInfo: {},
}));

const { palettesFor } = await import('../theme');
/** The liked heart over Now Playing: the artwork palettes' `liked`, with Increase Contrast's step. */
const liked = (appearance: 'dark' | 'light', increaseContrast: boolean) => palettesFor(increaseContrast, false)[`${appearance}Artwork`].liked;

const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const hex = (r: number, g: number, b: number) => `#${[r, g, b].map(c => c.toString(16).padStart(2, '0')).join('')}`;

// Covers that went wrong on the old backdrop: a neon yellow-green (Verano Eterno went neon), a
// dark blue (Sleep Cycles went lavender in light), a hot pink, white, black and a mid grey.
const covers = ['#B8F000', '#14246B', '#FF2D8A', '#FFFFFF', '#000000', '#808080', '#00C2FF', '#7A3B12'];

function pixelsOf(colors: readonly string[]) {
  const rgba = new Uint8Array(colors.length * 4);
  colors.forEach((color, index) => {
    const value = parseInt(color.slice(1), 16);
    rgba.set([value >> 16 & 255, value >> 8 & 255, value & 255, 255], index * 4);
  });
  return rgba;
}

function fieldColors(colors: readonly string[], appearance: 'dark' | 'light', increaseContrast: boolean) {
  const rgba = pixelsOf(colors);
  fieldPixels(rgba, appearance, increaseContrast);
  return colors.map((_, index) => hex(rgba[index * 4]!, rgba[index * 4 + 1]!, rgba[index * 4 + 2]!));
}

describe('Now Playing colour field', () => {
  for (const increaseContrast of [false, true]) {
    const which = increaseContrast ? 'with Increase Contrast' : 'by default';

    it(`keeps white text 8:1 and its secondary 4.5:1 over every pixel of a dark field, ${which}`, () => {
      for (const color of [...fieldColors(covers, 'dark', increaseContrast), ...covers.map(cover => fieldColor(cover, 'dark', increaseContrast))]) {
        const under = hexLuminance(color);
        expect(contrast(1, under)).toBeGreaterThanOrEqual(8);
        // `artworkText.dark.muted` is white at 75%.
        const muted = 0.75 + 0.25 * under;
        expect(contrast(muted, under)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(hexLuminance(liked('dark', increaseContrast)), under)).toBeGreaterThanOrEqual(7);
      }
    });

    it(`keeps black text 8:1 and the liked purple 4.5:1 over every pixel of a light field, ${which}`, () => {
      for (const color of [...fieldColors(covers, 'light', increaseContrast), ...covers.map(cover => fieldColor(cover, 'light', increaseContrast))]) {
        const under = hexLuminance(color);
        expect(contrast(0, under)).toBeGreaterThanOrEqual(8);
        expect(contrast(hexLuminance(liked('light', increaseContrast)), under)).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`is never neon or candy: chroma stays under its ceiling, ${which}`, () => {
      for (const appearance of ['dark', 'light'] as const) {
        const ceiling = fieldBands[appearance][increaseContrast ? 'contrast' : 'normal'].chroma;
        // A little over the ceiling for rounding to bytes.
        for (const color of fieldColors(covers, appearance, increaseContrast)) expect(hexChroma(color)).toBeLessThanOrEqual(ceiling + 0.006);
      }
    });
  }

  it('keeps the cover\'s hue: a blue cover gives a blue field, a warm one a warm field', () => {
    const [blue, warm] = fieldColors(['#14246B', '#7A3B12'], 'dark', false).map(color => parseInt(color.slice(1), 16));
    expect(blue! & 255).toBeGreaterThan(blue! >> 16 & 255);
    expect(warm! >> 16 & 255).toBeGreaterThan(warm! & 255);
  });

  it('calms the field toward its mean, so two far-apart colours come closer together', () => {
    const [a, b] = fieldColors(['#B8F000', '#14246B'], 'dark', false).map(hexLuminance);
    const [alone] = fieldColors(['#B8F000'], 'dark', false).map(hexLuminance);
    expect(Math.abs(a! - b!)).toBeLessThan(Math.abs(alone! - fieldColors(['#14246B'], 'dark', false).map(hexLuminance)[0]!));
  });

  it('makes a field image from a cover\'s ThumbHash, and nothing from a hash that does not decode', () => {
    const size = 8;
    const rgba = new Uint8Array(size * size * 4);
    for (let at = 0; at < rgba.length; at += 4) rgba.set([184, 240, 0, 255], at);
    const bytes = rgbaToThumbHash(size, size, rgba);
    const thumbhash = btoa(String.fromCharCode(...bytes));
    expect(fieldImage(thumbhash, 'dark', false)).toMatch(/^data:image\/png;base64,/);
    expect(fieldImage('AAA=', 'dark', false)).toBeNull();
  });

  describe('spots', () => {
    /** A 2×2 cover, one colour a quarter, as the spots read it. */
    const quarters = (colors: readonly [string, string, string, string]) => pixelsOf(colors);
    /** Half of one colour over another, blended in sRGB as Core Animation composites the spots. */
    const mix = (a: string, b: string) => {
      const [x, y] = [a, b].map(color => parseInt(color.slice(1), 16));
      return hex(...[16, 8, 0].map(shift => Math.round(((x! >> shift & 255) + (y! >> shift & 255)) / 2)) as [number, number, number]);
    };

    for (const increaseContrast of [false, true]) {
      it(`keeps the text's contrast over every spot, the base, and where they overlap, ${increaseContrast ? 'with' : 'without'} Increase Contrast`, () => {
        for (const appearance of ['dark', 'light'] as const) {
          const band = fieldBands[appearance][increaseContrast ? 'contrast' : 'normal'];
          for (let start = 0; start < covers.length; start++) {
            const four = [0, 1, 2, 3].map(step => covers[(start + step) % covers.length]!) as [string, string, string, string];
            const { base, spots } = spotsOf(2, 2, quarters(four), band);
            const all = [base, ...spots, ...spots.map(spot => mix(base, spot)), ...spots.flatMap(a => spots.map(b => mix(a, b)))];
            for (const color of all) {
              const under = hexLuminance(color);
              if (appearance === 'dark') {
                expect(contrast(1, under)).toBeGreaterThanOrEqual(8);
                expect(contrast(hexLuminance(liked('dark', increaseContrast)), under)).toBeGreaterThanOrEqual(7);
              } else {
                expect(contrast(0, under)).toBeGreaterThanOrEqual(8);
                expect(contrast(hexLuminance(liked('light', increaseContrast)), under)).toBeGreaterThanOrEqual(4.5);
              }
              expect(hexChroma(color)).toBeLessThanOrEqual(band.spotChroma + 0.006);
            }
          }
        }
      });
    }

    it('moves in light and shade even on a cover of one colour, brightest where the cover is brightest', () => {
      const band = fieldBands.dark.normal;
      const flat = spotsOf(2, 2, quarters(['#7A3B12', '#7A3B12', '#7A3B12', '#7A3B12']), band).spots.map(hexLuminance);
      expect(new Set(flat.map(value => value.toFixed(4))).size).toBe(4);
      const lit = spotsOf(2, 2, quarters(['#202020', '#F0F0F0', '#606060', '#A0A0A0']), band).spots.map(hexLuminance);
      expect(Math.max(...lit)).toBe(lit[1]);
      expect(Math.min(...lit)).toBe(lit[0]);
    });

    it('keeps each quarter\'s hue where it sits on the cover', () => {
      const { spots } = spotsOf(2, 2, quarters(['#14246B', '#7A3B12', '#14246B', '#7A3B12']), fieldBands.dark.normal);
      const [blue, warm] = spots.map(color => parseInt(color.slice(1), 16));
      expect(blue! & 255).toBeGreaterThan(blue! >> 16 & 255);
      expect(warm! >> 16 & 255).toBeGreaterThan(warm! & 255);
    });

    it('gives a small vivid part of the cover a spot of its own, at its corner', () => {
      // A purple cover with one orange pixel at the bottom right: quarter means would lose it.
      const colors = Array.from({ length: 16 }, (_, index) => index === 15 ? '#F07A1E' : '#4A1450');
      const { spots } = spotsOf(4, 4, pixelsOf(colors), fieldBands.dark.normal);
      const [r, , b] = [1, 3, 5].map(at => parseInt(spots[3].slice(at, at + 2), 16));
      expect(r!).toBeGreaterThan(b! * 1.5);
      for (const spot of spots.slice(0, 3)) expect(parseInt(spot.slice(5, 7), 16)).toBeGreaterThan(parseInt(spot.slice(3, 5), 16));
    });

    it('reads them from a cover\'s ThumbHash, and nothing from a hash that does not decode', () => {
      const size = 8;
      const rgba = new Uint8Array(size * size * 4);
      for (let at = 0; at < rgba.length; at += 4) rgba.set([20, 36, 107, 255], at);
      const thumbhash = btoa(String.fromCharCode(...rgbaToThumbHash(size, size, rgba)));
      expect(fieldSpots(thumbhash, 'light', false)?.spots).toHaveLength(4);
      expect(fieldSpots('AAA=', 'light', false)).toBeNull();
    });
  });
});
