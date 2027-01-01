import { describe, expect, it } from 'vitest';
import { gutter } from './gridLayout';
import { recentGrid } from './recentGrid';

describe('recentGrid', () => {
  it('fills a phone with two rows of three', () => {
    expect(recentGrid(393, 1)).toEqual({ columns: 3, size: 108, gap: 12.5, limit: 6 });
    expect(recentGrid(402, 1)).toEqual({ columns: 3, size: 111, gap: 12.5, limit: 6 });
  });

  it('keeps whole-point covers flush with both gutters across window and text sizes', () => {
    for (const width of [320, 375, 382, 390, 402, 430, 744, 834, 867, 1024, 1032, 1376]) {
      for (const scale of [1, 1.353]) {
        const { columns, size, gap } = recentGrid(width, scale);
        expect(Number.isInteger(size)).toBe(true);
        expect(gap).toBeGreaterThanOrEqual(12);
        expect(columns * size + (columns - 1) * gap).toBeCloseTo(width - gutter * 2);
      }
    }
  });

  it('fits more large-text tiles after unfolding without squeezing them into a standard-size row', () => {
    expect(recentGrid(382, 1.786)).toMatchObject({ columns: 2, limit: 4 });
    expect(recentGrid(867, 1.786)).toMatchObject({ columns: 4, size: 196, limit: 8 });
    expect(recentGrid(1032, 1.353)).toMatchObject({ columns: 5, limit: 5 });
  });

  it('shows two wider columns from xxxLarge, so titles wrap', () => {
    expect(recentGrid(393, 1.24)).toMatchObject({ columns: 3 });
    expect(recentGrid(393, 1.353)).toMatchObject({ columns: 2, limit: 4 });
    expect(recentGrid(393, 1.8)).toMatchObject({ columns: 2, limit: 4 });
  });

  it('fits more columns on a wide window, in one row past four', () => {
    const wide = recentGrid(1024, 1);
    expect(wide.columns).toBeGreaterThan(4);
    expect(wide.limit).toBe(Math.min(8, wide.columns));
  });

  it('shows all eight in one row wherever they stay a readable size', () => {
    expect(recentGrid(1032, 1)).toEqual({ columns: 8, size: 113, gap: 12, limit: 8 });
    expect(recentGrid(1376, 1)).toEqual({ columns: 8, size: 156, gap: 12, limit: 8 });
    expect(recentGrid(744, 1)).toEqual({ columns: 5, size: 130, gap: 12.5, limit: 5 });
  });
});
