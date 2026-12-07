import { describe, expect, it } from 'vitest';
import { artworkSeed, brandSeed, contrast, fromSystem, roles, schemeFromSeed, withAlpha } from './scheme';

const seeds = [brandSeed, '#E53935', '#FDD835', '#00897B', '#1E88E5', '#000000', '#FFFFFF', '#7B5E3B'];

describe('schemeFromSeed', () => {
  it('resolves every role to an opaque colour', () => {
    for (const dark of [false, true]) {
      const scheme = schemeFromSeed(brandSeed, dark);
      for (const role of roles) expect(scheme[role], role).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it('keeps text and controls readable on every surface, for any seed and variant', () => {
    for (const seed of seeds) {
      for (const variant of ['tonalSpot', 'content'] as const) {
        for (const dark of [false, true]) {
          const s = schemeFromSeed(seed, dark, variant);
          const name = `${seed} ${variant} ${dark ? 'dark' : 'light'}`;
          for (const surface of [s.surface, s.surfaceContainerLow, s.surfaceContainer, s.surfaceContainerHigh, s.surfaceContainerHighest]) {
            expect(contrast(s.onSurface, surface), name).toBeGreaterThanOrEqual(4.5);
            expect(contrast(s.onSurfaceVariant, surface), name).toBeGreaterThanOrEqual(4.5);
            expect(contrast(s.primary, surface), name).toBeGreaterThanOrEqual(3);
            expect(contrast(s.outline, surface), name).toBeGreaterThanOrEqual(3);
          }
          expect(contrast(s.onPrimary, s.primary), name).toBeGreaterThanOrEqual(4.5);
          expect(contrast(s.onPrimaryContainer, s.primaryContainer), name).toBeGreaterThanOrEqual(4.5);
          expect(contrast(s.onSecondaryContainer, s.secondaryContainer), name).toBeGreaterThanOrEqual(4.5);
          expect(contrast(s.onTertiaryContainer, s.tertiaryContainer), name).toBeGreaterThanOrEqual(4.5);
          expect(contrast(s.onError, s.error), name).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('is dark in dark mode and light in light mode', () => {
    expect(contrast(schemeFromSeed(brandSeed, true).surface, '#000000')).toBeLessThan(1.5);
    expect(contrast(schemeFromSeed(brandSeed, false).surface, '#FFFFFF')).toBeLessThan(1.2);
  });

  it('returns the same object for the same seed', () => {
    expect(schemeFromSeed(brandSeed, true)).toBe(schemeFromSeed(brandSeed, true));
  });
});

describe('artworkSeed', () => {
  it('picks a seed from a ThumbHash', () => {
    // A ThumbHash of a mostly red image.
    const seed = artworkSeed({ thumbhash: '1QcSHQRnh493V4dIh4eXh1h4kJUI', color: null });
    expect(seed).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('falls back to the dominant colour, then to nothing', () => {
    expect(artworkSeed({ thumbhash: null, color: '#336699' })).toBe('#336699');
    expect(artworkSeed({ thumbhash: null, color: null })).toBeNull();
    expect(artworkSeed(null)).toBeNull();
  });
});

describe('fromSystem', () => {
  it('shortens opaque #RRGGBBAA roles and fills the ones the system leaves out', () => {
    const colors = fromSystem({ primary: '#6750A4FF', scrim: '#00000080' }, false);
    expect(colors.primary).toBe('#6750A4');
    expect(colors.scrim).toBe('#00000080');
    expect(colors.shadow).toMatch(/^#[0-9A-F]{6}$/);
  });
});

describe('withAlpha', () => {
  it('sets the alpha of a colour', () => {
    expect(withAlpha('#112233', 0.1)).toBe('#1122331A');
    expect(withAlpha('#112233FF', 1)).toBe('#112233FF');
  });
});
