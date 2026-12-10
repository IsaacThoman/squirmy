/**
 * TextKit's descender, below its baseline, for text with no font of its own: Helvetica's at 12
 * points, the default it gives an inline view's character, which React Native leaves without one.
 */
export const inlineViewDescender = 2.76;

/**
 * How far to raise an inline view `side` points tall to centre it on the capitals of a line of
 * San Francisco text `lineHeight` points tall: the explicit mark after a collection's title.
 *
 * React Native (iOS) sits an inline view's bottom on its line's bottom, raised by
 * `inlineViewDescender` (`RCTTextLayoutManager`'s attachment frames), which leaves a mark the
 * size of the capitals below them: 3.7 points at 24-point type. The line centres the font's own
 * height in `lineHeight`, and San Francisco's ascender less its descender is its cap height
 * (within 0.1 point), so the capitals' middle is the line's middle.
 */
export function explicitMarkLift(lineHeight: number, side: number): number {
  return lineHeight / 2 - inlineViewDescender - side / 2;
}
