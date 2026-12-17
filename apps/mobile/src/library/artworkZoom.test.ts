import { describe, expect, it } from 'vitest';
import { clampZoom, contact, dismissesArtwork, fit, maxZoom, moveArtwork, originTransform, remainingTouches, startsDismissal, viewerLayout } from './artworkZoom';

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
  const screen = { width: 400, height: 800 };
  const layout = { size: 300, left: 50, top: 200 };
  const pinch = (x: number, y: number, span: number) => contact([{ x: x - span / 2, y }, { x: x + span / 2, y }])!;
  const finger = (x: number, y: number) => contact([{ x, y }])!;

  it('follows a moving midpoint from an already panned and zoomed picture', () => {
    const start = { scale: 3, x: 30, y: 60 };
    const next = moveArtwork(start, pinch(260, 440, 120), pinch(275, 430, 160), layout, screen);
    expect(next.scale).toBe(4);
    // The same detail, ten points right and down in the original, is still between the fingers.
    expect(200 + next.x + 10 * next.scale).toBe(275);
    expect(350 + next.y + 10 * next.scale).toBe(430);
  });

  it('keeps the new scale while dragging with either remaining finger and pinching again', () => {
    const zoomed = moveArtwork(fit, pinch(200, 350, 80), pinch(200, 350, 240), layout, screen);
    const left = { id: 3, x: 80, y: 350 };
    const right = { id: 1, x: 320, y: 350 };
    for (const lifted of [left, right]) {
      const from = contact(remainingTouches([left, right], [lifted]))!;
      const x = lifted === left ? right.x : left.x;
      const moved = moveArtwork(zoomed, from, finger(x - 8, 355), layout, screen);
      expect(moved).toEqual({ scale: 3, x: zoomed.x - 8, y: zoomed.y + 5 });
      const pair = pinch(150, 420, 100);
      expect(moveArtwork(moved, pair, pair, layout, screen)).toEqual(moved);
    }
  });

  it('ignores a third finger until a pair remains and ends when both lift together', () => {
    const pair = [{ id: 0, x: 10, y: 20 }, { id: 1, x: 70, y: 100 }];
    const third = { id: 2, x: 20, y: 60 };
    expect(contact([...pair, third])).toBeNull();
    expect(contact(remainingTouches([...pair, third], [third]))).toEqual({ x: 40, y: 60, span: 100 });
    expect(contact(remainingTouches(pair, pair))).toBeNull();
  });

  it('reverses immediately at an edge and at maximum zoom', () => {
    const edge = moveArtwork(fit, pinch(200, 350, 40), pinch(200, 350, 240), layout, screen);
    expect(edge.scale).toBe(maxZoom);
    const back = moveArtwork(edge, pinch(200, 350, 240), pinch(200, 350, 216), layout, screen);
    expect(back.scale).toBe(4.5);
    const right = moveArtwork(back, finger(0, 400), finger(600, 400), layout, screen);
    expect(right.x).toBe(475);
    expect(moveArtwork(right, finger(600, 400), finger(599, 400), layout, screen).x).toBe(474);
  });

  it('accounts for the caption when reaching the top and bottom edges and returns to fit', () => {
    const start = { scale: 3, x: 0, y: 50 };
    const down = moveArtwork(start, finger(200, 200), finger(200, 600), layout, screen);
    expect(layout.top + layout.size / 2 + down.y - 450).toBe(0);
    const up = moveArtwork(down, finger(200, 600), finger(200, 200), layout, screen);
    expect(layout.top + layout.size / 2 + up.y + 450).toBe(screen.height);
    expect(moveArtwork(up, pinch(180, 290, 240), pinch(120, 420, 60), layout, screen)).toEqual(fit);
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
