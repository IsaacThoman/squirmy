// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook } from '../test/render';
import * as Native from 'react-native';
import { useBrowseFrame, useContentWidth } from './library/contentWidth';
import { gridLayout, gutter } from './library/gridLayout';
import { genreColumns } from './library/regularLayout';
import { TabWindowInsets, useTabChrome } from './tabChrome';

vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => true }));
vi.mock('react-native-safe-area-context', () => ({
  // The tab controller's bottom inset already includes its accessory.
  useSafeAreaInsets: () => ({ top: 0, bottom: 82, left: 0, right: 84 }),
}));

afterEach(() => { vi.restoreAllMocks(); });

it('fits the same mounted grid and controls between the live window edges across folds', () => {
  const dimensions = vi.spyOn(Native, 'useWindowDimensions');
  let insets = { top: 0, bottom: 34, left: 0, right: 84 };
  dimensions.mockReturnValue({ width: 466, height: 678, scale: 3, fontScale: 1 });
  const { result, rerender } = renderHook(() => ({
    frame: useBrowseFrame(), width: useContentWidth(), ...useTabChrome(),
  }), { wrapper: ({ children }: PropsWithChildren) => <TabWindowInsets value={insets}>{children}</TabWindowInsets> });

  function check(width: number, columns: number, genres: number) {
    const { frame, width: listWidth } = result.current;
    expect(frame.width).toBe(listWidth);
    expect(frame.margins).toEqual({ marginLeft: insets.left, marginRight: insets.right });
    const grid = gridLayout(listWidth, 1, 'medium');
    expect(grid.columns).toBe(columns);
    expect(genreColumns(listWidth, 1, 6)).toBe(genres);
    const row = 2 * gutter + columns * grid.tileSize + (columns - 1) * grid.gap;
    expect(row + insets.left + insets.right).toBeCloseTo(width);
  }

  check(466, 3, 2);
  expect(result.current.contentInset).toBe(34 + 64 + 16);
  dimensions.mockReturnValue({ width: 951, height: 669, scale: 3, fontScale: 1 });
  rerender();
  check(951, 4, 3);
  insets = { ...insets, left: 84, right: 0 };
  rerender();
  check(951, 4, 3);
  // A regular phone has no side controls and needs the full bar below the player.
  dimensions.mockReturnValue({ width: 402, height: 874, scale: 3, fontScale: 1 });
  insets = { ...insets, left: 0, top: 59 };
  rerender();
  check(402, 3, 2);
  expect(result.current.contentInset).toBe(34 + 105 + 16);
});
