import { describe, expect, it } from 'vitest';
import { clamp, dismisses, originTransform, panLimit, rubberBand, settleSpring, viewerLayout, zoomOffset } from './artworkZoom';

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

describe('zooming', () => {
  it('keeps the point under the fingers still', () => {
    const offset = zoomOffset(100, 0, 1, 2);
    // The point 100 from the center, now drawn twice as far out, is moved back under the fingers.
    expect(100 * 2 + offset).toBe(100);
    expect(zoomOffset(0, 40, 2, 4)).toBe(80);
  });

  it('lets the zoomed artwork move only until its edge reaches the screen’s', () => {
    expect(panLimit(300, 1, 400)).toBe(0);
    expect(panLimit(300, 2, 400)).toBe(100);
    expect(clamp(150, 100)).toBe(100);
    expect(clamp(-150, 100)).toBe(-100);
  });
});

describe('dismisses', () => {
  it('closes on a long drag or a fling the way it moves', () => {
    expect(dismisses(130, 0)).toBe(true);
    expect(dismisses(-130, 0)).toBe(true);
    expect(dismisses(40, 1200)).toBe(true);
    expect(dismisses(40, -1200)).toBe(false);
    expect(dismisses(40, 200)).toBe(false);
  });
});

describe('settleSpring', () => {
  it('sets mass explicitly and is critically damped without overshoot', () => {
    // Reanimated 4 defaults mass to 4; omitting mass halves the damping ratio and bounces.
    expect(settleSpring.mass).toBe(1);
    expect(settleSpring.overshootClamping).toBe(true);
    const dampingRatio = settleSpring.damping / (2 * Math.sqrt(settleSpring.stiffness * settleSpring.mass));
    expect(dampingRatio).toBeGreaterThanOrEqual(1);
  });
});

describe('rubberBand', () => {
  it('passes values inside the range straight through', () => {
    expect(rubberBand(0, -100, 100, 72)).toBe(0);
    expect(rubberBand(100, -100, 100, 72)).toBe(100);
    expect(rubberBand(-100, -100, 100, 72)).toBe(-100);
  });

  it('resists movement past either edge without reaching the asymptotic limit', () => {
    const overHigh = rubberBand(172, -100, 100, 72);
    expect(overHigh).toBeCloseTo(136);
    const overLow = rubberBand(-172, -100, 100, 72);
    expect(overLow).toBeCloseTo(-136);
    expect(rubberBand(0.5, 1, 5, 0.25, 1)).toBeCloseTo(1 - 0.5 / 3);
    expect(rubberBand(6, 1, 5, 0.25, 1)).toBeCloseTo(5.5);
  });
});
