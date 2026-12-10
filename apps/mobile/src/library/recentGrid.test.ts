import { describe, expect, it } from 'vitest';
import { recentGrid } from './recentGrid';

describe('recentGrid', () => {
  it('fills a phone with two rows of three', () => {
    expect(recentGrid(393, 1)).toEqual({ columns: 3, size: 108, limit: 6 });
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
    expect(recentGrid(1032, 1)).toEqual({ columns: 8, size: 113, limit: 8 });
    expect(recentGrid(1376, 1)).toEqual({ columns: 8, size: 156, limit: 8 });
    expect(recentGrid(744, 1)).toEqual({ columns: 5, size: 130, limit: 5 });
  });
});
