import { describe, expect, it } from 'vitest';
import { explicitMarkLift, inlineViewDescender } from './explicitMark';

// San Francisco Bold's metrics as fractions of its size (UIFont on iOS 27: 24 pt has ascender
// 22.852, descender -5.789 and cap height 16.910).
const ascender = 22.852 / 24;
const descender = 5.789 / 24;
const capHeight = 16.91 / 24;

/**
 * Where React Native (iOS) draws a line of text and an inline view `side` tall on it: the font's
 * height centred in `lineHeight`, and the view's bottom `inlineViewDescender` above the line's.
 */
function line(size: number, lineHeight: number, side: number) {
  const baseline = (lineHeight + (ascender - descender) * size) / 2;
  return { capMiddle: baseline - capHeight * size / 2, markMiddle: lineHeight - inlineViewDescender - side / 2 };
}

describe('explicitMarkLift', () => {
  // The collection header's titles: beside the cover (24 on 29) and centred under it (28 on 34),
  // at the smallest text size and up to the header's largest scale.
  const titles = [{ size: 24, lineHeight: 29 }, { size: 28, lineHeight: 34 }];
  const scales = [0.823, 0.941, 1, 1.118, 1.235, 1.3];

  it('centres the mark on the capitals at every text size', () => {
    for (const { size, lineHeight } of titles) {
      for (const scale of scales) {
        const side = Math.round(size * 0.68 * scale);
        const { capMiddle, markMiddle } = line(size * scale, lineHeight * scale, side);
        expect(Math.abs(markMiddle - explicitMarkLift(lineHeight * scale, side) - capMiddle)).toBeLessThan(0.15);
      }
    }
  });

  it('raises a mark that would otherwise sit low', () => {
    const { capMiddle, markMiddle } = line(24, 29, 16);
    expect(markMiddle - capMiddle).toBeGreaterThan(3.5);
    expect(explicitMarkLift(29, 16)).toBeCloseTo(3.74, 2);
  });
});
