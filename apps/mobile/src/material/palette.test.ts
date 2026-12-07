import { describe, expect, it } from 'vitest';
import { appPalette } from './palette';
import { brandSeed, contrast, schemeFromSeed } from './scheme';

const seeds = [brandSeed, '#D0312D', '#1E88E5', '#2E7D32', '#F9A825', '#6D4C41', '#888888', '#00ACC1'];

describe('the app palette in Material roles', () => {
  it('keeps the shared screens legible in every scheme', () => {
    for (const seed of seeds) {
      for (const dark of [false, true]) {
        for (const variant of ['tonalSpot', 'content'] as const) {
          const colors = appPalette(schemeFromSeed(seed, dark, variant), dark);
          const where = `${seed} ${variant} ${dark ? 'dark' : 'light'}`;
          for (const ground of [colors.background, colors.surface, colors.sheet, colors.floating]) {
            expect(contrast(colors.text, ground), `text on ${ground}, ${where}`).toBeGreaterThanOrEqual(4.5);
            expect(contrast(colors.muted, ground), `muted on ${ground}, ${where}`).toBeGreaterThanOrEqual(4.5);
            expect(contrast(colors.accent, ground), `accent on ${ground}, ${where}`).toBeGreaterThanOrEqual(3);
          }
          expect(contrast(colors.onAccent, colors.accent), `onAccent, ${where}`).toBeGreaterThanOrEqual(4.5);
          // Swipe actions draw white glyphs on these.
          expect(contrast('#FFFFFF', colors.swipeNext), `swipeNext, ${where}`).toBeGreaterThanOrEqual(3);
          expect(contrast('#FFFFFF', colors.swipeQueue), `swipeQueue, ${where}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });
});
