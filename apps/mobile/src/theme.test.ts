import { describe, expect, it, vi } from 'vitest';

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

const { backgroundPalettes, palettesFor } = await import('./theme');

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

  it('fills a liked heart in purple everywhere, the pale one over a dark cover where the accent turns white', () => {
    for (const high of [false, true]) {
      const palettes = palettesFor(high, false);
      expect(palettes.dark.liked).toBe(palettes.dark.accent);
      expect(palettes.light.liked).toBe(palettes.light.accent);
      expect(palettes.lightArtwork.liked).not.toBe(palettes.lightArtwork.accent);
      // Over the lightest backdrop white text keeps 8:1 on (#505050), and the darkest black text
      // keeps 8:1 on (#A0A0A0): a heart is a symbol, so 3:1 is its floor (WCAG 1.4.11).
      expect(contrast(palettes.darkArtwork.liked, '#505050')).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palettes.lightArtwork.liked, '#A0A0A0')).toBeGreaterThanOrEqual(3);
    }
    // The plain dark accent would not do there.
    expect(contrast(palettesFor(false, false).dark.accent, '#505050')).toBeLessThan(3);
    for (const high of [false, true]) {
      expect(palettesFor(high, false).lightArtwork.liked).not.toBe(palettesFor(high, false).light.liked);
    }
    expect(palettesFor(true, false).darkArtwork.liked).not.toBe(palettesFor(false, false).darkArtwork.liked);
  });

  it('fills a prominent button in Dark with a purple its white label reads on, and links read on black', () => {
    const { dark, light } = palettesFor(false, false);
    expect(dark.onAccent).toBe('#FFFFFF');
    // A button's label is bold: 3:1 is the large-text minimum.
    expect(contrast(dark.accent, dark.onAccent)).toBeGreaterThanOrEqual(3);
    expect(contrast(dark.accent, dark.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(light.accent, light.onAccent)).toBeGreaterThanOrEqual(4.5);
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
  });

  it('keeps custom surfaces readable, including a bright pick in dark mode and a dark pick in light mode', () => {
    for (const high of [true, false]) {
      const original = palettesFor(high, true);
      const changed = backgroundPalettes(original, { dark: '#ffff00', light: '#000080' });
      for (const mode of ['light', 'dark'] as const) {
        const colors = changed[mode];
        expect(colors.accent).toBe(original[mode].accent);
        expect(alpha(colors.floating)).toBe(255);
        for (const surface of [colors.background, colors.sheet, colors.surface]) {
          expect(contrast(colors.text, surface)).toBeGreaterThanOrEqual(7);
          expect(contrast(colors.muted, surface)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(colors.accent, surface)).toBeGreaterThanOrEqual(3);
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
