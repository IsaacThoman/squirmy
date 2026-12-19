import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { edgeStops, scrollEdgeBlur, scrollEdgeFadeKind, scrollEdgeMask, scrollEdgeReveal } from './edgeStops';

const alpha = (stop: string) => parseInt(stop.slice(7), 16);

describe('edgeStops', () => {
  it('is fully on over the solid part and clear at the bottom', () => {
    const stops = edgeStops(54, 14);
    expect(stops).toHaveLength(16);
    expect(stops[0]).toBe('#FFFFFFFF');
    // 54 of 68 points: the first twelve of sixteen evenly spaced stops lie within it.
    expect(stops.slice(0, 12).every(stop => alpha(stop) === 255)).toBe(true);
    expect(stops.at(-1)).toBe('#FFFFFF00');
  });

  it('only fades out going down, with no step', () => {
    const alphas = edgeStops(0, 12).map(alpha);
    for (let index = 1; index < alphas.length; index++) {
      expect(alphas[index]!).toBeLessThanOrEqual(alphas[index - 1]!);
      expect(alphas[index - 1]! - alphas[index]!).toBeLessThan(40);
    }
  });
});

describe('scrollEdgeMask', () => {
  it.each([47, 62])('holds full blur behind the symbols and clears at the %i pt safe area', solid => {
    const height = scrollEdgeBlur(solid, 14);
    expect(height).toBe(solid);
    const alphas = scrollEdgeMask(solid, height).map(alpha);
    expect(alphas[Math.floor((alphas.length - 1) * 2 / 3)]).toBe(255);
    expect(alphas.at(-2)).toBeGreaterThan(0);
    expect(alphas.at(-1)).toBe(0);
  });
});

describe('scrollEdgeReveal', () => {
  it('reveals the blur over 12 points once content reaches the safe area', () => {
    expect(scrollEdgeReveal(62, 14, 12)).toEqual([12, 24]);
  });

  it('keeps the edge off content that starts inside the safe area until the page scrolls', () => {
    // A title row beside the iPad's tabs starts above the safe area's bottom.
    expect(scrollEdgeReveal(82, 14, -52)).toEqual([0, 12]);
  });

  it('measures an edge under a pinned header from two thirds of its fade', () => {
    expect(scrollEdgeBlur(0, 12)).toBe(8);
    expect(scrollEdgeMask(0, 8)).toEqual(edgeStops(0, 8));
    expect(scrollEdgeReveal(0, 12)).toEqual([-8, 4]);
  });
});

describe('scrollEdgeFadeKind', () => {
  it('leaves the blur alone under the status bar, whatever colour the page is', () => {
    expect(scrollEdgeFadeKind(true, false)).toBeNull();
  });

  it('fades into the page colour under a pinned header, and draws only the fade for Reduce Transparency', () => {
    expect(scrollEdgeFadeKind(false, false)).toBe('underHeader');
    expect(scrollEdgeFadeKind(true, true)).toBe('plain');
    expect(scrollEdgeFadeKind(false, true)).toBe('plain');
  });
});

describe('the expo-blur patch', () => {
  // UIKit finishes the paused animator that holds a partial blur when the view leaves its window,
  // and again just after it rejoins one in a push or pop; the edge then showed the full, dark material.
  it('builds the partial blur again when UIKit finishes its animator', () => {
    const patch = ts.sys.readFile(decodeURIComponent(new URL('../../../patches/expo-blur+58.0.6.patch', import.meta.url).pathname)) ?? '';
    const added = patch.split('\n').filter(line => line.startsWith('+')).join('\n');
    expect(added).toContain('addCompletion');
    expect(added).toMatch(/addCompletion[\s\S]*setUpEffect\(\)/);
  });
});
