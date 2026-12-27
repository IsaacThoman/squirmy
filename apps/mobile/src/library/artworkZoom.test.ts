import { describe, expect, it } from 'vitest';
import { artworkTap, clampZoom, contact, dismissesArtwork, fit, maxZoom, moveArtwork, originTransform, remainingTouches, restingArtwork, startsDismissal, viewerLayout } from './artworkZoom';

describe('artworkTap', () => {
  const down = { pageX: 143, pageY: 224 };

  it('rejects a cancelled Back pull even when the finger returns to the cover', () => {
    const tap = artworkTap();
    tap.begin(down);
    tap.move({ pageX: 143, pageY: 298 });
    tap.move(down);
    expect(tap.accepts(down)).toBe(false);
    expect(tap.accepts()).toBe(true); // VoiceOver activation.
    tap.begin(down);
    expect(tap.accepts({ pageX: 149, pageY: 232 })).toBe(true);
  });

  it('checks the release when a fast swipe has no intermediate move event', () => {
    const tap = artworkTap();
    tap.begin(down);
    expect(tap.accepts({ pageX: 162, pageY: 225 })).toBe(false);
  });
});

describe('viewerLayout', () => {
  it('fills a phone between its sides, above the caption', () => {
    const layout = viewerLayout({ width: 393, height: 852 }, { top: 59, bottom: 34 }, 60);
    expect(layout.size).toBe(353);
    expect(layout.left).toBe(20);
    // Centered in the safe area with the caption under it.
    expect(layout.top + layout.size + 60 - 59).toBeCloseTo(852 - 34 - layout.top);
  });

  it('stops growing on a large screen, and fits a short one', () => {
    expect(viewerLayout({ width: 1366, height: 1024 }, { top: 24, bottom: 20 }, 60).size).toBe(760);
    expect(viewerLayout({ width: 852, height: 393 }, { top: 0, bottom: 21 }, 60).size).toBe(184);
  });
});

describe('originTransform', () => {
  const layout = { size: 300, left: 50, top: 200 };

  it('places the square over the cover it grows out of', () => {
    expect(originTransform({ x: 125, y: 100, width: 150, height: 150 }, layout)).toEqual({ x: 0, y: -175, scale: 0.5 });
  });

  it('fits a banner by its shorter side', () => {
    expect(originTransform({ x: 0, y: 0, width: 400, height: 450 }, layout).scale).toBeCloseTo(400 / 300);
  });
});

describe('moving artwork', () => {
  const layout = { size: 300, left: 50, top: 200 };
  const pinch = (x: number, y: number, span: number) => contact([{ x: x - span / 2, y }, { x: x + span / 2, y }])!;
  const finger = (x: number, y: number) => contact([{ x, y }])!;

  it('follows a moving midpoint from an already panned and zoomed picture', () => {
    const start = { scale: 3, x: 30, y: 60 };
    const next = moveArtwork(start, pinch(260, 440, 120), pinch(275, 430, 160), layout);
    expect(next.scale).toBe(4);
    // The same detail, ten points right and down in the original, is still between the fingers.
    expect(200 + next.x + 10 * next.scale).toBe(275);
    expect(350 + next.y + 10 * next.scale).toBe(430);
  });

  it('keeps the new scale while dragging with either remaining finger and pinching again', () => {
    const zoomed = moveArtwork(fit, pinch(200, 350, 80), pinch(200, 350, 240), layout);
    const left = { id: 3, x: 80, y: 350 };
    const right = { id: 1, x: 320, y: 350 };
    for (const lifted of [left, right]) {
      const from = contact(remainingTouches([left, right], [lifted]))!;
      const x = lifted === left ? right.x : left.x;
      const moved = moveArtwork(zoomed, from, finger(x - 8, 355), layout);
      expect(moved).toEqual({ scale: 3, x: zoomed.x - 8, y: zoomed.y + 5 });
      const pair = pinch(150, 420, 100);
      expect(moveArtwork(moved, pair, pair, layout)).toEqual(moved);
    }
  });

  it('ignores a third finger until a pair remains and ends when both lift together', () => {
    const pair = [{ id: 0, x: 10, y: 20 }, { id: 1, x: 70, y: 100 }];
    const third = { id: 2, x: 20, y: 60 };
    expect(contact([...pair, third])).toBeNull();
    expect(contact(remainingTouches([...pair, third], [third]))).toEqual({ x: 40, y: 60, span: 100 });
    expect(contact(remainingTouches(pair, pair))).toBeNull();
  });

  it('keeps a bottom-left detail between the fingers from the first small spread', () => {
    const start = pinch(80, 475, 48);
    const small = moveArtwork(fit, start, pinch(80, 475, 54), layout);
    const zoomed = moveArtwork(small, pinch(80, 475, 54), pinch(130, 425, 120), layout);
    // The detail starts 120 points left and 125 below the cover's center.
    expect(200 + small.x - 120 * small.scale).toBeCloseTo(80);
    expect(350 + small.y + 125 * small.scale).toBeCloseTo(475);
    expect(200 + zoomed.x - 120 * zoomed.scale).toBeCloseTo(130);
    expect(350 + zoomed.y + 125 * zoomed.scale).toBeCloseTo(425);
  });

  it('lets a zoomed corner move freely even when the backdrop comes into view', () => {
    const zoomed = moveArtwork(fit, pinch(80, 475, 48), pinch(80, 475, 96), layout);
    const moved = moveArtwork(zoomed, finger(80, 475), finger(230, 310), layout);
    expect(moved).toEqual({ scale: 2, x: 270, y: -290 });
    expect(restingArtwork(moved, layout.size)).toBe(moved);
    expect(moveArtwork(moved, finger(230, 310), finger(80, 475), layout)).toEqual(zoomed);
  });

  it('keeps a touched detail under the finger and settles the nearest edge on release', () => {
    const start = { scale: 2.5, x: -180, y: 40 };
    const moved = moveArtwork(start, finger(360, 350), finger(30, 350), layout);
    expect(moved.x).toBe(-510);
    expect(restingArtwork(moved, layout.size)).toEqual({ scale: 2.5, x: -375, y: 40 });
    expect(restingArtwork({ scale: 2, x: 700, y: -800 }, layout.size)).toEqual({ scale: 2, x: 300, y: -300 });
  });

  it('lets another drag on the backdrop bring the picture back but never push it off screen', () => {
    const corner = { scale: 2, x: -300, y: 300 };
    const outside = finger(360, 100);
    expect(moveArtwork(corner, outside, finger(20, 700), layout)).toEqual(corner);
    expect(moveArtwork(corner, outside, finger(382, 80), layout)).toEqual({ ...corner, x: -278, y: 280 });
  });

  it('reverses immediately at maximum zoom', () => {
    const max = moveArtwork(fit, pinch(200, 350, 40), pinch(200, 350, 240), layout);
    expect(max.scale).toBe(maxZoom);
    expect(moveArtwork(max, pinch(200, 350, 240), pinch(200, 350, 216), layout).scale).toBe(4.5);
  });

  it('keeps the focal point through the last step of a pinch back to 1×', () => {
    const offset = { scale: 2, x: 160, y: -100 };
    const last = moveArtwork(offset, pinch(160, 450, 160), pinch(160, 450, 80), layout);
    expect(last).toEqual({ scale: 1, x: 60, y: 0 });
    expect(restingArtwork(last, layout.size)).toEqual(fit);
    expect(moveArtwork(fit, finger(100, 400), finger(150, 395), layout)).toEqual(fit);
  });
});

describe('clampZoom', () => {
  it('stays strictly within [1, maxZoom] without overshoot', () => {
    expect(clampZoom(0.5)).toBe(1);
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(2.5)).toBe(2.5);
    expect(clampZoom(maxZoom + 2)).toBe(maxZoom);
  });
});

describe('swiping down to close artwork', () => {
  const start = { x: 120, y: 240, span: 0 };
  const down = { x: 122, y: 251, span: 0 };

  it('only starts on a downward drag at fit', () => {
    expect(startsDismissal(1, start, down)).toBe(true);
    expect(startsDismissal(1, down, start)).toBe(false);
    expect(startsDismissal(1, start, { ...down, x: 160 })).toBe(false);
    expect(startsDismissal(2, start, down)).toBe(false);
    expect(startsDismissal(1, { ...start, span: 70 }, { ...down, span: 100 })).toBe(false);
  });

  it('accepts a long pull or quick flick and returns a short or reversed pull', () => {
    expect(dismissesArtwork(100, 500)).toBe(true);
    expect(dismissesArtwork(50, 55)).toBe(true);
    expect(dismissesArtwork(50, 200)).toBe(false);
    expect(dismissesArtwork(12, 5)).toBe(false);
    expect(dismissesArtwork(0, 300)).toBe(false);
  });
});
