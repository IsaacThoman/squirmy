import { describe, expect, it } from 'vitest';
import { carouselKeylines, carouselPlace, carouselScrollRange, carouselVisible } from './carouselKeylines';

describe('carouselKeylines', () => {
  it('fills a phone\'s width with a large, a medium and a small item', () => {
    const keylines = carouselKeylines(380, 184);
    expect(keylines.largeCount).toBe(1);
    expect(keylines.large).toBe(184);
    // The next card peeks about a quarter of a large one; the medium is wide enough for two words a line.
    expect(keylines.small / keylines.large).toBeCloseTo(0.26, 1);
    expect(keylines.medium).toBeGreaterThanOrEqual(128);
    expect(keylines.large + keylines.medium + keylines.small + keylines.gap * 2).toBe(380);
  });

  it('leads with more large items on a wide screen', () => {
    const keylines = carouselKeylines(900, 190);
    expect(keylines.largeCount).toBeGreaterThan(1);
    expect(keylines.largeCount * (keylines.large + keylines.gap) + keylines.medium + keylines.gap + keylines.small).toBe(900);
    expect(keylines.medium).toBeLessThan(keylines.large);
  });
});

describe('carouselPlace', () => {
  const keylines = carouselKeylines(379, 190);
  const range = carouselScrollRange(keylines, 6);

  it('starts large, medium, small, with the rest off the end', () => {
    expect(carouselPlace(keylines, 0, 0, range)).toEqual({ x: 0, width: keylines.large });
    expect(carouselPlace(keylines, 1, 0, range)).toEqual({ x: keylines.large + keylines.gap, width: keylines.medium });
    expect(carouselPlace(keylines, 2, 0, range).width).toBe(keylines.small);
    expect(carouselPlace(keylines, 4, 0, range).x).toBeGreaterThan(keylines.available);
  });

  it('narrows an item as it moves along and off the start', () => {
    const half = carouselPlace(keylines, 0, keylines.unit / 2, range);
    expect(half.width).toBeLessThan(keylines.large);
    expect(half.x).toBeLessThan(0);
    expect(carouselPlace(keylines, 0, keylines.unit, range).x + keylines.small).toBeLessThanOrEqual(0);
  });

  it('ends mirrored, the last item large at the end', () => {
    const last = carouselPlace(keylines, 5, range, range);
    expect(last.width).toBe(keylines.large);
    expect(last.x + last.width).toBe(keylines.available);
    expect(carouselPlace(keylines, 6 - carouselVisible(keylines), range, range)).toEqual({ x: 0, width: keylines.small });
  });

  it('does not scroll when every item fits', () => {
    expect(carouselScrollRange(keylines, 3)).toBe(0);
    expect(carouselPlace(keylines, 1, 0, 0).width).toBe(keylines.medium);
  });
});
