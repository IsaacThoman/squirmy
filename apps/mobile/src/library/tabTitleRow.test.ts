import { describe, expect, it } from 'vitest';
import { tabRowButtonsWidth, tabRowClearance, tabRowTitleWidth } from './tabTitleRow';

/** `useFloatingNav`'s width either side of the tabs (`tabBarWidth`, 300 points) in a full-screen window. */
const side = (width: number) => (width - 300) / 2;
const gutter = 22;
const place = (width: number, overrides: Partial<Parameters<typeof tabRowTitleWidth>[0]> = {}) =>
  tabRowTitleWidth({ inTabBar: true, side: side(width), gutter, accessibilitySize: false, ...overrides });

describe('tabRowTitleWidth', () => {
  it('puts the title beside the tabs on every iPad held either way', () => {
    // iPad mini upright and on its side, an 11-inch upright, a 13-inch either way.
    for (const width of [744, 1133, 834, 1032, 1376]) {
      const room = place(width);
      expect(room).not.toBeNull();
      // The title, and the Library's four buttons at the other end, stay clear of the tabs.
      expect(room!).toBeGreaterThanOrEqual(tabRowButtonsWidth);
      expect(gutter + room! + tabRowClearance).toBeLessThanOrEqual(side(width));
    }
  });

  it('gives the title the side of the tabs, less the gutter and the clearance', () => {
    expect(place(744)).toBe(188);
    expect(place(1133)).toBe(382);
  });

  it('keeps the title under the tabs where they are not at the top', () => {
    expect(place(744, { inTabBar: false })).toBeNull();
  });

  it('keeps the title under the tabs at the accessibility text sizes', () => {
    expect(place(1133, { accessibilitySize: true })).toBeNull();
  });

  it('keeps the title under the tabs where the buttons would not fit beside them', () => {
    expect(place(680)).toBeNull();
  });
});
