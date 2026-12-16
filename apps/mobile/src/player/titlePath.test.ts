import { describe, expect, it } from 'vitest';
import { artworkTextLayout, miniTextLayout, titleAroundCover, type CoverBox, type Point } from './titlePath';

/** The title's corner is clear of the cover when it is right of it or below it (the text runs right and down). */
const clear = (cover: CoverBox, point: Point) =>
  point.x >= cover.x + cover.size - 1e-6 || point.y >= cover.y + cover.size - 1e-6;

describe('miniTextLayout', () => {
  it('keeps the standard card and reserves the progress strip at enlarged sizes', () => {
    expect(miniTextLayout(1)).toEqual({ lineHeight: 20, bottom: 0 });
    for (const scale of [1.1, 1.2, 1.3, 1.5, 1.75, 2]) {
      const { lineHeight, bottom } = miniTextLayout(scale);
      expect(bottom).toBe(6);
      expect(2 * lineHeight * scale + 1).toBeLessThanOrEqual(56 - bottom);
      expect(lineHeight * scale).toBeGreaterThanOrEqual(18 * Math.min(scale, 1.3));
    }
  });
});

describe('artworkTextLayout', () => {
  it('leaves normal and small-screen typography and the cover unchanged at standard size', () => {
    expect(artworkTextLayout(1, 430, false)).toEqual({ lines: 1, height: 64 });
    expect(artworkTextLayout(1, 240, true)).toEqual({ lines: 1, height: 56 });
  });

  it('reserves two lines of both title and artist at larger type, up to their separate caps', () => {
    expect(artworkTextLayout(1.2, 430, false)).toEqual({ lines: 2, height: 150 });
    expect(artworkTextLayout(1.75, 430, false)).toEqual({ lines: 2, height: 176 });
    expect(artworkTextLayout(2, 430, false)).toEqual(artworkTextLayout(1.75, 430, false));
  });

  it('keeps a short player on one line per field until the cover and second lines fit', () => {
    expect(artworkTextLayout(1.75, 271, true).lines).toBe(1);
    expect(artworkTextLayout(1.75, 272, true)).toEqual({ lines: 2, height: 176 });
  });
});

describe('titleAroundCover', () => {
  // A cover flying from a 42 pt mini-player cover to a 360 pt one, the title beside it and then under it.
  const covers: CoverBox[] = [
    { x: 16, y: 8, size: 42 },
    { x: 20, y: 30, size: 120 },
    { x: 24, y: 90, size: 260 },
    { x: 26, y: 88, size: 360 },
  ];

  it('starts beside the cover and lands under it', () => {
    for (const cover of covers) {
      const beside = { x: cover.x + cover.size + 12, y: cover.y + 4 };
      const under = { x: cover.x, y: cover.y + cover.size + 24 };
      expect(titleAroundCover(cover, beside, under, 0)).toEqual(beside);
      const end = titleAroundCover(cover, beside, under, 1);
      expect(end.x).toBeCloseTo(under.x);
      expect(end.y).toBeCloseTo(under.y);
    }
  });

  it('never lets the cover pass over the title, and moves smoothly', () => {
    for (const cover of covers) {
      for (const gapX of [4, 12, 30]) {
        for (const gapY of [2, 16, 40]) {
          const beside = { x: cover.x + cover.size + gapX, y: cover.y + 2 };
          const under = { x: cover.x - 8, y: cover.y + cover.size + gapY };
          let before = titleAroundCover(cover, beside, under, 0);
          for (let step = 1; step <= 400; step += 1) {
            const point = titleAroundCover(cover, beside, under, step / 400);
            expect(clear(cover, point)).toBe(true);
            // No jumps: each step is a small share of the whole way.
            expect(Math.hypot(point.x - before.x, point.y - before.y)).toBeLessThan(cover.size / 50 + 2);
            before = point;
          }
        }
      }
    }
  });

  it('moves straight where the title lands beside a small cover (the lyrics and the queue)', () => {
    const cover = { x: 24, y: 70, size: 50 };
    const beside = { x: 86, y: 74 };
    const under = { x: 96, y: 80 };
    expect(titleAroundCover(cover, beside, under, 0.5)).toEqual({ x: 91, y: 77 });
  });

  it('clamps its progress', () => {
    const cover = covers[2]!;
    const beside = { x: 300, y: 92 };
    const under = { x: 24, y: 380 };
    expect(titleAroundCover(cover, beside, under, -1)).toEqual(beside);
    expect(titleAroundCover(cover, beside, under, 2)).toEqual(titleAroundCover(cover, beside, under, 1));
  });
});
