import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  useColorScheme: () => 'dark',
  AccessibilityInfo: {
    isDarkerSystemColorsEnabled: () => Promise.resolve(false),
    isReduceTransparencyEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove: () => undefined }),
  },
}));

const { palettesFor } = await import('./theme');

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
});
