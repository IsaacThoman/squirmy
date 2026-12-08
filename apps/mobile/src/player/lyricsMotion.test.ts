import { describe, expect, it } from 'vitest';
import { blurReach, lineLook } from './lyrics';
import { followedLook, lookIndex, lookTable, sharpAhead, unsungScale, upcoming, wordFade, wordFadeMs, wordLightsUp } from './lyricsMotion';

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
  it('holds followedLook for every distance, clamping beyond the reach', () => {
    const table = lookTable(blurReach, { blur: true, timed: true });
    for (const distance of [-30, -9, -3, -1, 0, 1, 2, 8, 9, 40]) {
      const index = lookIndex(table, distance);
      const clamped = Math.max(-blurReach - 1, Math.min(blurReach + 1, distance));
      expect({ opacity: table.opacity[index], blur: table.blur[index] }).toEqual(followedLook(clamped, { blur: true, reach: blurReach }));
      expect(table.browsedOpacity[index]).toBe(lineLook(clamped, { browsing: true, blur: true }).opacity);
      expect(table.scale[index]).toBe(clamped === 0 ? 1 : unsungScale);
    }
    // Past the reach, lines are only dimmed.
    expect(table.blur[lookIndex(table, 40)]).toBe(0);
  });

  it('keeps every line bright, sharp and full size for plain lyrics, and unblurred without blur', () => {
    const plain = lookTable(blurReach, { blur: true, timed: false });
    expect(new Set([...plain.opacity, ...plain.browsedOpacity, ...plain.scale])).toEqual(new Set([1]));
    expect(Math.max(...lookTable(blurReach, { blur: false, timed: true }).blur)).toBe(0);
  });
});

describe('followedLook', () => {
  const look = (distance: number) => followedLook(distance, { blur: true, reach: blurReach });

  it('leaves the sung line bright and sharp, and the next three sharp and readable', () => {
    expect(look(0)).toEqual({ opacity: 1, blur: 0 });
    expect(look(1)).toEqual(upcoming);
    expect(sharpAhead).toBe(3);
    for (const away of [2, 3]) {
      expect(look(away).blur).toBe(0);
      expect(look(away).opacity).toBeGreaterThanOrEqual(0.45);
    }
    expect(look(4).blur).toBeGreaterThan(0);
  });

  it('fades the line just sung without blurring it', () => {
    expect(look(-1).blur).toBe(0);
    expect(look(-1).opacity).toBeLessThan(0.3);
    expect(look(-2).blur).toBeGreaterThan(0);
  });

  it('dims and blurs lines in steps as they get farther away, the sung ones sooner', () => {
    for (const side of [1, -1]) {
      for (let away = 1; away < 6; away += 1) {
        expect(look(side * (away + 1)).opacity).toBeLessThanOrEqual(look(side * away).opacity);
        expect(look(side * (away + 1)).blur).toBeGreaterThanOrEqual(look(side * away).blur);
      }
    }
    expect(look(-1).opacity).toBeLessThan(look(1).opacity);
    expect(look(-2).blur).toBeGreaterThan(look(2).blur);
    expect(look(3).blur).toBeLessThan(look(4).blur);
  });
});
