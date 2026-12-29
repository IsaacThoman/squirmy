import { describe, expect, it } from 'vitest';
import {
  applyBackgroundToM3, backgroundPresets, contrastRatio, hexToHsv, hsvToHex, isDarkColor,
  normalizeBackgroundChoice, normalizeBackgroundHex, resolveBackgroundHex,
} from './backgroundShades';
import { appPalette } from './material/palette';
import { brandSeed, schemeFromSeed } from './material/scheme';

describe('backgroundShades helpers', () => {
  it('normalizes 3-, 6- and 8-digit hex strings and rejects invalid input', () => {
    expect(normalizeBackgroundHex('#abc')).toBe('#AABBCC');
    expect(normalizeBackgroundHex('0d1526')).toBe('#0D1526');
    expect(normalizeBackgroundHex('#1a2b3cff')).toBe('#1A2B3C');
    expect(normalizeBackgroundHex('nope')).toBeNull();
    expect(normalizeBackgroundChoice('MIDNIGHT')).toBe('midnight');
    expect(normalizeBackgroundChoice('#123456')).toBe('#123456');
    expect(normalizeBackgroundChoice('bogus')).toBe('default');
  });

  it('resolves presets per appearance and keeps custom hex colours as chosen', () => {
    expect(resolveBackgroundHex('default', 'dark', '#000000')).toBe('#000000');
    expect(resolveBackgroundHex('midnight', 'dark', '#000000')).toBe('#0D1526');
    expect(resolveBackgroundHex('midnight', 'light', '#FFFFFF')).toBe('#EFF4FB');
    expect(resolveBackgroundHex('#1A1026', 'light', '#FFFFFF')).toBe('#1A1026');
  });

  it('round-trips HSV conversions accurately', () => {
    for (const hex of ['#000000', '#FFFFFF', '#0D1526', '#191126', '#FBF5EE', '#3B82F6']) {
      const { h, s, v } = hexToHsv(hex);
      expect(hsvToHex(h, s, v)).toBe(hex);
    }
  });
});

describe('applyBackgroundToM3', () => {
  const light = schemeFromSeed(brandSeed, false);
  const dark = schemeFromSeed(brandSeed, true);

  it('returns the base scheme unchanged for default', () => {
    expect(applyBackgroundToM3(light, dark, 'light', 'default')).toBe(light);
    expect(applyBackgroundToM3(light, dark, 'dark', 'default')).toBe(dark);
  });

  it.each(backgroundPresets.flatMap(preset => (['light', 'dark'] as const).map(appearance => [preset.id, appearance] as const)))(
    'keeps readable text and primary contrast for preset %s in %s mode',
    (preset, appearance) => {
      const result = applyBackgroundToM3(light, dark, appearance, preset);
      const expectedBg = resolveBackgroundHex(preset, appearance, '');
      expect(result.surface).toBe(expectedBg);
      expect(result.background).toBe(expectedBg);
      expect(contrastRatio(result.onSurface, result.surface)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(result.onSurfaceVariant, result.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(result.onSurfaceVariant, result.surfaceContainerHigh)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(result.primary, result.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(result.primary, result.surfaceContainerHigh)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['#000000', '#FFFFFF', '#261447', '#FDF6E3', '#6B7280', '#D946EF', '#77727F', '#777777', '#757575', '#767676', '#75707F'] as const)(
    'adapts foreground and primary contrast for arbitrary custom hex %s',
    hex => {
      for (const appearance of ['light', 'dark'] as const) {
        const result = applyBackgroundToM3(light, dark, appearance, hex);
        expect(result.surface).toBe(hex);
        expect(isDarkColor(result.surface)).toBe(isDarkColor(hex));
        const palette = appPalette(result, isDarkColor(hex));
        for (const bg of [result.surface, result.surfaceContainer, result.surfaceContainerHigh, result.surfaceContainerHighest]) {
          for (const fg of [result.onSurface, result.onSurfaceVariant, result.primary, result.error]) {
            expect(contrastRatio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
          }
        }
        for (const bg of [result.surface, result.surfaceContainerHigh, result.secondaryContainer]) {
          for (const fg of [palette.fadedTitle, palette.fadedCredit]) expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(3);
        }
      }
    },
  );
});
