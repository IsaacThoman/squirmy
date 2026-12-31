import { describe, expect, it, vi } from 'vitest';
import { over } from './faded';

const addEventListener = vi.fn(() => ({ remove: () => undefined }));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  useColorScheme: () => 'dark',
  AccessibilityInfo: {
    isDarkerSystemColorsEnabled: () => Promise.resolve(false),
    isReduceTransparencyEnabled: () => Promise.resolve(false),
    addEventListener,
  },
}));

vi.mock('./data/accountStorage', () => ({ accountItem: () => ({ read: () => null, write: () => undefined }) }));

const { palettesFor, solidCollectionPalettes } = await import('./theme');
const { accentColors, blendShades } = await import('./accentShades');
const { backgroundPresets } = await import('./backgroundShades');

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(at => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

const alpha = (hex: string) => (hex.length === 9 ? parseInt(hex.slice(7), 16) : 255);

describe('the iPhone palette', () => {
  it('follows Increase Contrast and Reduce Transparency only once something reads them, not on import', () => {
    expect(addEventListener).not.toHaveBeenCalled();
  });

  describe.each(accentColors)('with %s as the accent', accent => {
    const plain = palettesFor(false, false, accent);
    const high = palettesFor(true, false, accent);

    it('keeps the pale heart on black collection pages without recoloring other controls', () => {
      const solid = solidCollectionPalettes(plain);
      expect(solid.dark).toEqual({ ...plain.dark, liked: plain.darkArtwork.liked });
      expect(solid.light).toBe(plain.light);
      expect(solidCollectionPalettes(high).dark.liked).toBe(high.dark.nowPlaying);
    });

    it('fills a liked heart in it everywhere, a pale one over a dark cover where the accent turns white', () => {
      for (const palettes of [plain, high]) {
        expect(palettes.dark.liked).toBe(palettes.dark.accent);
        expect(palettes.light.liked).toBe(palettes.light.accent);
        expect(palettes.lightArtwork.liked).not.toBe(palettes.lightArtwork.accent);
        // Over the lightest backdrop white text keeps 8:1 on (#505050), and the darkest black text
        // keeps 8:1 on (#A0A0A0): a heart is a symbol, so 3:1 is its floor (WCAG 1.4.11).
        expect(contrast(palettes.darkArtwork.liked, '#505050')).toBeGreaterThanOrEqual(4.5);
        expect(contrast(palettes.lightArtwork.liked, '#A0A0A0')).toBeGreaterThanOrEqual(3);
        expect(palettes.lightArtwork.liked).not.toBe(palettes.light.liked);
      }
      // The plain dark accent would not do there.
      expect(contrast(plain.dark.accent, '#505050')).toBeLessThan(3);
      expect(high.darkArtwork.liked).not.toBe(plain.darkArtwork.liked);
    });

    it('fills a prominent button its white label reads on, and links read on the page', () => {
      const { dark, light } = plain;
      expect(dark.onAccent).toBe('#FFFFFF');
      // A button's label is bold: 3:1 is the large-text minimum.
      expect(contrast(dark.accent, dark.onAccent)).toBeGreaterThanOrEqual(3);
      expect(contrast(dark.accent, dark.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(light.accent, light.onAccent)).toBeGreaterThanOrEqual(4.5);
      for (const palettes of [plain, high]) {
        expect(contrast(palettes.dark.prominent, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
        expect(palettes.light.prominent).toBe(palettes.light.accent);
      }
    });

    it('moves a step further from the page under Increase Contrast', () => {
      for (const key of ['dark', 'light'] as const) {
        expect(contrast(high[key].accent, high[key].background)).toBeGreaterThanOrEqual(7);
        expect(contrast(high[key].accent, high[key].background)).toBeGreaterThan(contrast(plain[key].accent, plain[key].background));
      }
    });

    it('changes nothing but what the accent colours', () => {
      const accented = ['accent', 'liked', 'prominent', 'selection', 'nowPlaying'];
      const purple = palettesFor(false, false);
      for (const key of ['dark', 'light', 'darkArtwork', 'lightArtwork'] as const) {
        const changed = Object.entries(plain[key]).filter(([name, value]) => value !== purple[key][name as keyof typeof purple.dark]);
        expect(changed.map(([name]) => name).filter(name => !accented.includes(name))).toEqual([]);
      }
      // Over a cover the accent stays white or black, whichever is chosen.
      expect([plain.darkArtwork.accent, plain.lightArtwork.accent]).toEqual(['#FFFFFF', '#000000']);
      expect(new Set(blendShades[accent]).size).toBe(6);
    });
  });

  it('under Increase Contrast, takes secondary text toward the primary and strengthens separators and fills', () => {
    const plain = palettesFor(false, false);
    const high = palettesFor(true, false);
    for (const key of ['dark', 'light'] as const) {
      expect(contrast(high[key].muted, high[key].background)).toBeGreaterThan(contrast(plain[key].muted, plain[key].background));
      expect(contrast(high[key].quiet, high[key].background)).toBeGreaterThanOrEqual(7);
      expect(alpha(high[key].stroke)).toBeGreaterThan(alpha(plain[key].stroke));
      expect(alpha(high[key].chip)).toBeGreaterThan(alpha(plain[key].chip));
      expect(contrast(high[key].accent, high[key].background)).toBeGreaterThan(contrast(plain[key].accent, plain[key].background));
    }
    expect(alpha(high.darkArtwork.muted)).toBeGreaterThan(alpha(plain.darkArtwork.muted));
  });

  it('under Reduce Transparency, makes what floats opaque, and keeps each set the same object', () => {
    expect(alpha(palettesFor(false, true).dark.floating)).toBe(255);
    expect(alpha(palettesFor(false, false).dark.floating)).toBeLessThan(255);
    expect(palettesFor(true, true)).toBe(palettesFor(true, true));
    expect(palettesFor(false, false, 'rose')).toBe(palettesFor(false, false, 'rose'));
    expect(palettesFor(false, false, 'purple')).toBe(palettesFor(false, false));
    expect(palettesFor(false, false, 'purple', 'midnight')).toBe(palettesFor(false, false, 'purple', 'midnight'));
  });

  describe.each(backgroundPresets.map(preset => preset.id))('with %s as the background', preset => {
    it('keeps text, muted text, slider tracks and every accent readable in Light and Dark', () => {
      for (const accent of accentColors) {
        const plain = palettesFor(false, false, accent, preset);
        const high = palettesFor(true, false, accent, preset);
        for (const key of ['dark', 'light'] as const) {
          expect(contrast(plain[key].text, plain[key].background)).toBeGreaterThanOrEqual(7);
          expect(contrast(plain[key].muted, plain[key].background)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(plain[key].accent, plain[key].background)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(plain[key].sliderTrack, plain[key].background)).toBeGreaterThanOrEqual(3);
          expect(contrast(high[key].muted, high[key].background)).toBeGreaterThanOrEqual(7);
          expect(contrast(high[key].accent, high[key].background)).toBeGreaterThanOrEqual(7);
        }
      }
    });
  });

  it('adapts text and accent contrast for arbitrary custom hex backgrounds', () => {
    for (const hex of ['#1A1026', '#FDF6E3', '#6B7280', '#777777', '#77727F', '#75707F', '#D946EF'] as const) {
      const p = palettesFor(false, false, 'purple', hex);
      for (const key of ['dark', 'light'] as const) {
        expect(p[key].background).toBe(hex);
        for (const high of [false, true]) {
          const colors = palettesFor(high, true, 'purple', hex)[key];
          const selected = over(colors.selection, alpha(colors.selection) / 255, colors.background);
          for (const bg of [colors.background, colors.surface, colors.floating, colors.sheet, colors.draggedRow, selected]) {
            for (const fg of [colors.text, colors.muted, colors.accent, colors.quiet]) {
              expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
            }
            for (const fg of [colors.fadedTitle, colors.fadedCredit]) {
              expect(contrast(over(fg, alpha(fg) / 255, bg), bg)).toBeGreaterThanOrEqual(3);
            }
          }
        }
      }
    }
  });

  it('skips accessibility store subscriptions on Android and tvOS', async () => {
    for (const platform of [{ OS: 'android', isTV: false }, { OS: 'ios', isTV: true }]) {
      vi.resetModules();
      vi.doMock('react-native', () => ({
        Platform: platform,
        useColorScheme: () => 'dark',
        AccessibilityInfo: {
          isDarkerSystemColorsEnabled: () => Promise.resolve(true),
          isReduceTransparencyEnabled: () => Promise.resolve(true),
          addEventListener,
        },
      }));
      const { useAccessibilityLook } = await import('./theme');
      // Calling without a React dispatcher succeeds only when no hook / store subscription is registered.
      expect(useAccessibilityLook()).toEqual({ contrast: false, reduceTransparency: false });
      expect(addEventListener).not.toHaveBeenCalled();
    }
  });
});
