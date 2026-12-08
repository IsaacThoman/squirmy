import { describe, expect, it } from 'vitest';
import { headerTitleLayout, wrappedLines } from './headerTitle';

// A Pixel 7 (412 dp): a 148 dp cover, so a 216 dp column beside it and 380 dp across.
const phone = { column: 216, full: 380, titleScale: 1, artistScale: 1 };
const longTitle = 'An Exhaustively Detailed Map of Every Place We Ever Meant to Visit Together';
const longArtist = 'Theodora Vance and the Midnight Cartography Society';

describe('wrappedLines', () => {
  it('packs words onto lines as Android breaks them', () => {
    expect(wrappedLines('Pale Fruit', 28, 216)).toBe(1);
    expect(wrappedLines(longTitle, 22, 216)).toBeGreaterThan(3);
  });

  it('breaks a word wider than the line inside itself', () => {
    expect(wrappedLines('x'.repeat(60), 20, 200)).toBe(4);
  });
});

describe('headerTitleLayout', () => {
  it('keeps a short title beside the cover at headlineMedium', () => {
    expect(headerTitleLayout({ title: 'Pale Fruit', artist: 'Glass Orchard', ...phone })).toEqual({ stacked: false, variant: 'headlineMediumEmphasized', artistSize: null });
  });

  it('steps a longer title down a size beside the cover', () => {
    expect(headerTitleLayout({ title: 'Squirmy Sessions, Vol. 1', artist: 'Various Artists', ...phone }))
      .toEqual({ stacked: false, variant: 'headlineSmallEmphasized', artistSize: null });
  });

  it('stacks a title that would not fit three lines beside the cover, at headlineSmall across the width', () => {
    expect(headerTitleLayout({ title: longTitle, artist: longArtist, ...phone })).toEqual({ stacked: true, variant: 'headlineSmallEmphasized', artistSize: 12.5 });
  });

  it('stacks a title that fits at 1.0× but not at a larger text size', () => {
    const title = 'A Small Argument About North and South';
    expect(headerTitleLayout({ title, artist: 'Glass Orchard', ...phone }).stacked).toBe(false);
    expect(headerTitleLayout({ title, artist: 'Glass Orchard', ...phone, titleScale: 1.3, artistScale: 1.3 }).stacked).toBe(true);
  });

  it('stacks when the artist would take more than two lines beside the cover', () => {
    expect(headerTitleLayout({ title: 'Atlas', artist: `${longArtist} featuring the Lisbon Postal Orchestra`, ...phone }).stacked).toBe(true);
  });

  it('shrinks a stacked artist to fit one line, no smaller than 12 sp', () => {
    expect(headerTitleLayout({ title: longTitle, artist: 'Glass Orchard', ...phone }).artistSize).toBeNull();
    expect(headerTitleLayout({ title: longTitle, artist: `${longArtist} featuring the Lisbon Postal Orchestra`, ...phone }).artistSize).toBe(12);
  });

  it('steps a very long stacked title down to titleLarge', () => {
    const title = `${longTitle}, Volume Two: The Return Journey by Night Train`;
    expect(headerTitleLayout({ title, ...phone })).toEqual({ stacked: true, variant: 'titleLargeEmphasized', artistSize: null });
  });
});
