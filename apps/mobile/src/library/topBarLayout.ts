/**
 * Where an iOS page's top bar goes and when it shows (`TopBar`, `topBar.tsx`). Pure numbers, so
 * they are tested on their own.
 *
 * The bar is the page's own colour from the top of the screen to just under its row of buttons,
 * with the page's name in the middle of that row. It shows once the page scrolls: what scrolls
 * up then disappears under the bar's edge instead of passing under the clock and the buttons.
 * Scroll edge effects stay off (no blur, no fade): the bar is opaque and its edge is hard.
 */

/** A row of top-bar buttons, and Apple's inline title row: 44 points. */
export const barRowHeight = 44;
/** Room the bar keeps under a pushed page's floating buttons. */
export const barRowGap = 6;
/** How far a page scrolls while its bar or title fades in: short, as UIKit's bar appearance changes. */
export const barFade = 12;

/** A pushed page's bar: down to just under the floating buttons, whose row starts at `rowTop`. */
export function pushedBarHeight(rowTop: number): number {
  return rowTop + barRowHeight + barRowGap;
}

/** A tab's own page's bar: the status bar, then one inline title row, as a navigation bar's. */
export function rootBarHeight(top: number): number {
  return top + barRowHeight;
}

/**
 * The scroll offsets over which the bar fades in: fully in by the offset at which content that
 * starts at `contentTop` at rest reaches the bar's foot. Until then nothing but the page's own
 * colour is under the bar, and the bar is that colour, so it may already be in at rest. Content
 * that starts under the bar (an artist's banner) brings it in by `under`, the offset its text
 * reaches the foot at.
 */
export function bandReveal(contentTop: number, barHeight: number, under?: number): [number, number] {
  const contact = under ?? contentTop - barHeight;
  return [contact - barFade, contact];
}

/**
 * The scroll offsets over which the inline title fades in: as the top of the page's own title,
 * at `titleTop` at rest, reaches the bar's foot. Once the bar cuts into that title the bar names
 * the page, so a half-hidden title never sits under an empty bar (a navigation bar's large title
 * never goes under it). Never before the bar itself shows, and never at rest: a title that starts
 * right under the bar (a grid page's) fades in over the first of the scroll, not before it.
 */
export function titleReveal(titleTop: number, barHeight: number, band: readonly [number, number]): [number, number] {
  const end = Math.max(band[1], titleTop - barHeight + barFade / 2, barFade);
  return [Math.max(band[0], end - barFade), end];
}

/**
 * Where the inline title goes between the buttons at either end (`leading` and `trailing` wide, 0
 * for none) in a bar `width` wide: centred on the screen when it fits, as a navigation bar's
 * title is, or else across all the room between them. `textWidth` is the title's, estimated.
 */
export function titleSides(width: number, gutter: number, leading: number, trailing: number, textWidth: number): { left: number; right: number } {
  const side = (buttons: number) => buttons > 0 ? gutter + buttons + 8 : gutter;
  const left = side(leading);
  const right = side(trailing);
  const centred = Math.max(left, right);
  return textWidth <= width - centred * 2 ? { left: centred, right: centred } : { left, right };
}

/** About how wide `text` is in the inline title's 17-point semibold: wide (CJK) characters about a square each. */
export function estimateTitleWidth(text: string, fontScale: number): number {
  let width = 0;
  for (const char of text) width += (char.codePointAt(0) ?? 0) >= 0x2e80 ? 17 : 9.6;
  return width * fontScale;
}
