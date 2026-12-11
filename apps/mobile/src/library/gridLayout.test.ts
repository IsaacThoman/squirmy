import { describe, expect, it } from 'vitest';
import { chooseLibraryView, gridLayout, gridSizes, gridSizesFor, largeTextScale, libraryViewOption, savedLibraryView, wrapGridScale } from './gridLayout';

/** The widths of iPhones' screens, in points. */
const iPhones = { mini: 375, e: 390, standard: 402, air: 420, proMax: 440 };
/** The widths of iPads' windows at full screen, in points. */
const iPads = { miniPortrait: 744, elevenPortrait: 834, thirteenPortrait: 1032, elevenLandscape: 1210, thirteenLandscape: 1376 };
const layouts = (width: number, fontScale = 1) => gridSizes.map(size => gridLayout(width, fontScale, size));

describe('grid layout', () => {
  it('gives a phone three medium tiles to a row, or two large ones', () => {
    expect(Object.fromEntries(Object.entries(iPhones).map(([name, width]) =>
      [name, layouts(width).map(({ columns, tileSize }) => `${columns} × ${tileSize}`)]))).toEqual({
      mini: ['2 × 159', '3 × 102', '3 × 102'],
      e: ['2 × 167', '3 × 107', '3 × 107'],
      standard: ['2 × 173', '3 × 111', '3 × 111'],
      air: ['2 × 182', '3 × 117', '3 × 117'],
      proMax: ['2 × 192', '3 × 124', '3 × 124'],
    });
  });

  it('gives a phone two columns at accessibility text sizes, and one at the largest', () => {
    for (const layout of layouts(402, 1.8)) expect(layout.columns).toBe(2);
    for (const layout of layouts(402, 2.8)) expect(layout.columns).toBe(1);
  });

  it('fits a wide window with more tiles rather than larger ones', () => {
    expect(Object.fromEntries(Object.entries(iPads).map(([name, width]) =>
      [name, layouts(width).map(({ columns, tileSize }) => `${columns} × ${tileSize}`)]))).toEqual({
      miniPortrait: ['3 × 225', '4 × 166', '5 × 130'],
      elevenPortrait: ['3 × 255', '4 × 188', '5 × 148'],
      thirteenPortrait: ['4 × 238', '5 × 188', '7 × 130'],
      elevenLandscape: ['5 × 223', '6 × 184', '8 × 135'],
      thirteenLandscape: ['5 × 256', '7 × 180', '9 × 137'],
    });
  });

  it('gives a wide window fewer, wider tiles at accessibility text sizes', () => {
    for (const width of Object.values(iPads)) {
      for (const size of gridSizes) {
        const large = gridLayout(width, 1.8, size);
        expect(large.columns).toBeGreaterThanOrEqual(3);
        expect(large.columns).toBeLessThanOrEqual(gridLayout(width, 1, size).columns);
      }
    }
    expect(gridLayout(iPads.thirteenLandscape, 1.8, 'medium').columns).toBe(5);
  });

  it('keeps the tiles and their gaps inside the gutters', () => {
    for (let width = 320; width <= 1600; width += 7) {
      for (const { columns, tileSize } of layouts(width)) {
        const used = columns * tileSize + (columns - 1) * 12 + 44;
        expect(used).toBeLessThanOrEqual(width);
        expect(used).toBeGreaterThan(width - columns);
      }
    }
  });

  it('ends the last column on the gutter, the gaps taking up what whole-point tiles leave', () => {
    for (let width = 320; width <= 1600; width += 7) {
      for (const { columns, tileSize, gap } of layouts(width)) {
        expect(gap).toBeGreaterThanOrEqual(12);
        expect(gap).toBeLessThanOrEqual(13);
        expect(columns * tileSize + (columns - 1) * gap + 44).toBeCloseTo(width, 6);
      }
    }
    // Large tiles in a 13-inch iPad's landscape window: 256 points, 4 left over over 4 gaps.
    expect(gridLayout(1376, 1, 'large')).toEqual({ columns: 5, tileSize: 256, gap: 13 });
    expect(gridLayout(402, 1, 'large')).toEqual({ columns: 2, tileSize: 173, gap: 12 });
  });
});

describe('library view', () => {
  it('opens as a grid of medium tiles', () => {
    expect(savedLibraryView(null)).toEqual({ list: false, size: 'medium' });
    expect(savedLibraryView({ list: 'yes', size: 'huge' })).toEqual({ list: false, size: 'medium' });
  });

  it('opens as it was kept', () => {
    expect(savedLibraryView({ list: true, size: 'small' })).toEqual({ list: true, size: 'small' });
  });

  it('keeps the grid’s size while it is a list', () => {
    const list = chooseLibraryView({ list: false, size: 'large' }, 'list');
    expect(list).toEqual({ list: true, size: 'large' });
    expect(libraryViewOption(list, iPads.elevenPortrait)).toBe('list');
    expect(libraryViewOption(chooseLibraryView(list, 'small'), iPads.elevenPortrait)).toBe('small');
  });

  it('offers a phone large and medium only', () => {
    expect(gridSizesFor(iPhones.proMax)).toEqual(['large', 'medium']);
    expect(gridSizesFor(iPads.miniPortrait)).toEqual(gridSizes);
  });

  it('reads small as medium in a narrow window', () => {
    expect(libraryViewOption({ list: false, size: 'small' }, iPhones.standard)).toBe('medium');
    expect(libraryViewOption({ list: false, size: 'large' }, iPhones.standard)).toBe('large');
  });
});

describe('wrapGridScale', () => {
  it('keeps the standard sizes up to xLarge as they are', () => {
    expect(wrapGridScale(1)).toBe(1);
    expect(wrapGridScale(1.24)).toBe(1.24);
  });

  it('lays a grid out as at accessibility sizes from xxxLarge, two columns on a phone', () => {
    expect(wrapGridScale(1.353)).toBe(largeTextScale);
    expect(gridLayout(393, wrapGridScale(1.353), 'medium').columns).toBe(2);
    expect(wrapGridScale(2)).toBe(2);
  });
});
