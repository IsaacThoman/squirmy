import { describe, expect, it } from 'vitest';
import { blurReach, lineLook } from './lyrics';
import { lookIndex, lookTable, upcoming, wordFade, wordFadeMs, wordLightsUp } from './lyricsMotion';

describe('wordFadeMs', () => {
  const words = [{ startMs: 1000, endMs: 1300 }, { startMs: 1400, endMs: 1400 }, { startMs: 1450 }, { startMs: 3000 }];

  it('is nothing before a word starts', () => {
    expect(wordFadeMs(words, 0)).toBe(0);
    expect(wordFadeMs([], 1)).toBe(0);
  });

  it('lasts as long as the word is sung', () => {
    expect(wordFadeMs(words, 1)).toBe(300);
  });

  it('falls back to the next word, then the line end, without a usable end time', () => {
    // Its end is its start: the next word starts 50 ms later, which is too quick to see.
    expect(wordFadeMs(words, 2)).toBe(wordFade.min);
    expect(wordFadeMs(words, 3)).toBe(wordFade.max);
    expect(wordFadeMs(words, 4, 3250)).toBe(250);
    expect(wordFadeMs(words, 4)).toBe(wordFade.fallback);
  });
});

describe('wordLightsUp', () => {
  it('fades in only the next word while playing', () => {
    expect(wordLightsUp(2, 3, true)).toBe(true);
    expect(wordLightsUp(2, 3, false)).toBe(false);
    expect(wordLightsUp(2, 5, true)).toBe(false);
    expect(wordLightsUp(3, 0, true)).toBe(false);
  });
});

describe('lookTable', () => {
  it('holds lineLook for every distance, clamping beyond the reach', () => {
    const table = lookTable(blurReach, { blur: true, timed: true });
    for (const distance of [-30, -9, -3, -1, 0, 2, 8, 9, 40]) {
      const index = lookIndex(table, distance);
      const clamped = Math.max(-blurReach - 1, Math.min(blurReach + 1, distance));
      expect({ opacity: table.opacity[index], blur: table.blur[index] }).toEqual(lineLook(clamped, { browsing: false, blur: true }));
      expect(table.browsedOpacity[index]).toBe(lineLook(clamped, { browsing: true, blur: true }).opacity);
    }
    // The next line is readable, quieter than the sung one and brighter than the rest.
    expect({ opacity: table.opacity[lookIndex(table, 1)], blur: table.blur[lookIndex(table, 1)] }).toEqual(upcoming);
    expect(upcoming.opacity).toBeGreaterThan(lineLook(2, { browsing: false, blur: true }).opacity);
    // Past the reach, lines are only dimmed.
    expect(table.blur[lookIndex(table, 40)]).toBe(0);
  });

  it('keeps every line bright and sharp for plain lyrics, and unblurred without blur', () => {
    const plain = lookTable(blurReach, { blur: true, timed: false });
    expect(new Set([...plain.opacity, ...plain.browsedOpacity])).toEqual(new Set([1]));
    expect(Math.max(...lookTable(blurReach, { blur: false, timed: true }).blur)).toBe(0);
  });
});
