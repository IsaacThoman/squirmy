/**
 * How many lines a collection tile gives its title and subtitle under the cover: two of title
 * and one of subtitle, so a long title doesn't make its row of a grid or rail taller than the
 * rest, and one more of each at accessibility text sizes (`isAccessibilitySize`), as tiles and
 * song rows give their text more room there. The title is cut in the middle of its last line,
 * where editions of one release differ ("… (Deluxe)"); a screen reader still says all of it.
 * Shared by both platforms' `BrowseControls`; the native list's tiles take the same numbers
 * (`BrowseMetrics.titleLines` and `subtitleLines`).
 */
export function tileLines(large: boolean): { title: number; subtitle: number } {
  return large ? { title: 3, subtitle: 2 } : { title: 2, subtitle: 1 };
}
