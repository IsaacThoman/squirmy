import { describe, expect, it } from 'vitest';
import { blurReach, lineLook } from './lyrics';
import { darkDim, farthestScale, followedLook, followedScale, lookIndex, lookTable, sungLineAnchor, sungLineAt, upcoming, wordFade, wordFadeMs, wordLightsUp } from './lyricsMotion';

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
  it('keeps both sharp neighbours legible in dark and dims the more distant lines', () => {
    const light = lookTable(blurReach, { blur: true, timed: true });
    const dark = lookTable(blurReach, { blur: true, timed: true, dark: true });
    expect(dark.opacity[lookIndex(light, 0)]).toBe(1);
    for (const side of [-1, 1]) {
      const near = lookIndex(light, side), far = lookIndex(light, side * 2);
      expect(dark.opacity[near]).toEqual(light.opacity[near]);
      expect(dark.opacity[far]).toBeCloseTo(light.opacity[far]! * darkDim);
    }
    expect(dark.browsedOpacity).toEqual(light.browsedOpacity);
  });

  it('holds followedLook and followedScale for every distance, clamping beyond the reach', () => {
    const table = lookTable(blurReach, { blur: true, timed: true });
    for (const distance of [-30, -9, -3, -1, 0, 1, 2, 8, 9, 40]) {
      const index = lookIndex(table, distance);
      const clamped = Math.max(-blurReach - 1, Math.min(blurReach + 1, distance));
      expect({ opacity: table.opacity[index], blur: table.blur[index] }).toEqual(followedLook(clamped, { blur: true, reach: blurReach }));
      expect(table.browsedOpacity[index]).toBe(lineLook(clamped, { browsing: true, blur: true }).opacity);
      expect(table.scale[index]).toBe(followedScale(clamped));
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

  it('leaves the sung line bright and the upcoming line sharp', () => {
    expect(look(0)).toEqual({ opacity: 1, blur: 0 });
    expect(look(1)).toEqual(upcoming);
    expect(look(1).opacity).toBeGreaterThanOrEqual(0.6);
    for (const away of [2, 3, 4]) expect(look(away).blur).toBeGreaterThan(0);
  });

  it('keeps the line just sung readable but quieter than the next line', () => {
    expect(look(-1).blur).toBe(0);
    expect(look(-1).opacity).toBeGreaterThan(look(-2).opacity);
    expect(look(-1).opacity).toBeLessThan(upcoming.opacity);
    expect(look(-2).blur).toBeGreaterThan(0);
  });

  it('dims and blurs lines progressively as they get farther away, the sung ones sooner', () => {
    for (const side of [1, -1]) {
      for (let away = 1; away < 6; away += 1) {
        expect(look(side * (away + 1)).opacity).toBeLessThanOrEqual(look(side * away).opacity);
        expect(look(side * (away + 1)).blur).toBeGreaterThanOrEqual(look(side * away).blur);
      }
    }
    expect(look(-2).blur).toBeGreaterThan(look(2).blur);
    expect(look(2).blur).toBeLessThan(look(3).blur);
    expect(look(3).blur).toBeLessThan(look(4).blur);
  });

  it('only dims lines without blur', () => {
    const flat = (distance: number) => followedLook(distance, { blur: false, reach: blurReach });
    for (const distance of [-4, -1, 1, 2, 5]) expect(flat(distance)).toEqual({ opacity: look(distance).opacity, blur: 0 });
  });
});

describe('followedScale', () => {
  it('draws the sung line full size and the others smaller the farther they are, either way', () => {
    expect(followedScale(0)).toBe(1);
    for (let away = 1; away < 8; away += 1) {
      expect(followedScale(away)).toBeLessThan(1);
      expect(followedScale(away)).toBe(followedScale(-away));
      expect(followedScale(away + 1)).toBeLessThanOrEqual(followedScale(away));
      expect(followedScale(away)).toBeGreaterThanOrEqual(farthestScale);
    }
    expect(followedScale(2)).toBeLessThan(followedScale(1));
  });
});

describe('sungLineAnchor', () => {
  it('puts the sung line about a third of the way down the screen', () => {
    expect(sungLineAnchor({ page: 820, chrome: 150, fontScale: 1, screen: 915, pageTop: 92 })).toBe(Math.round(915 * sungLineAt - 92));
  });

  it('keeps room under the chrome for the line before it', () => {
    // A short screen (landscape, a large text size) with tall chrome: under the chrome, not a third down.
    expect(sungLineAnchor({ page: 340, chrome: 180, fontScale: 1.3, screen: 420, pageTop: 80 })).toBe(Math.round(180 + 40 + 26 * 1.3));
    // Before the page is measured.
    expect(sungLineAnchor({ page: 0, chrome: 150, fontScale: 1, screen: 0, pageTop: 0 })).toBe(216);
  });
});
