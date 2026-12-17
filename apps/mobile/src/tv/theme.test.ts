import { describe, expect, it, vi } from 'vitest';

import { colors, tv } from './theme';

vi.mock('react-native', () => ({ StyleSheet: { create: <T>(styles: T) => styles } }));

function channels(hex: string) {
  const value = parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

function luminance(hex: string) {
  const [r, g, b] = channels(hex).map(channel => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

describe('the TV palette', () => {
  it('keeps the page black and separates saved hearts from the accent', () => {
    expect(colors.background).toBe('#000000');
    expect(colors.liked).toBe('#CBC1FF');
    expect(colors.accent).toBe('#8B74F2');
    expect(contrast(colors.liked, colors.surfaceElevated)).toBeGreaterThan(7);
    expect(contrast(colors.accent, colors.background)).toBeGreaterThan(4.5);
  });

  it('fits six covers with five gaps inside the safe area', () => {
    expect(2 * tv.gutter + 6 * tv.tile + 5 * tv.tileGap).toBe(1920);
  });

  it('is neutral: the page, placeholders and focused ink carry no tint', () => {
    for (const color of [colors.background, colors.placeholder, colors.onFocused]) {
      const [r, g, b] = channels(color);
      expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!)).toBeLessThanOrEqual(2);
    }
  });

  it('keeps text legible', () => {
    expect(contrast(colors.text, colors.background)).toBeGreaterThan(15);
    expect(contrast(colors.onFocused, colors.focused)).toBeGreaterThan(15);
    // A cover still waiting for its image stands apart from the page.
    expect(contrast(colors.placeholder, colors.background)).toBeGreaterThan(1.2);
  });
});

