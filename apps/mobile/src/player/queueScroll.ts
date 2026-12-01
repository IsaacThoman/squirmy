/**
 * The arithmetic of the iOS queue's scrolling, as Apple Music's queue scrolls: the heading of
 * the part in view sticks to the top until the next part pushes it off, and the page rests on
 * the song playing with the history above it, out of view.
 *
 * Positions are in the scroll view's content, measured from its top; `scrollY` is how far it
 * is scrolled. They run on the UI thread as the page scrolls, so each is a worklet.
 */

/** Where something was laid out in the scroll view's content. */
export type Band = { y: number; height: number };

/**
 * How far a sticky heading moves down from where it was laid out: enough to stay `pinAt`
 * below the top of the view, but never past `limit`, where its part of the page ends and the
 * next one pushes it off. Zero while it is in view where it was laid out.
 */
export function stickyShift(scrollY: number, band: Band, pinAt: number, limit = Infinity): number {
  'worklet';
  const pinned = scrollY + pinAt - band.y;
  const most = limit - band.height - band.y;
  return Math.max(0, Math.min(pinned, most));
}

/**
 * A pinned heading's opacity while the next one pushes it up under what is pinned above it
 * (`pinAt` from the top): it fades out over the first half of its height, so the two are never
 * read over each other.
 */
export function pushedOpacity(scrollY: number, band: Band, shift: number, pinAt: number): number {
  'worklet';
  const pushed = pinAt - (band.y + shift - scrollY);
  if (pushed <= 0 || band.height <= 0) return 1;
  return Math.max(0, 1 - pushed / (band.height / 2));
}

/**
 * How much of the top of `block` is cut away so that it ends at `line`, the bottom of the
 * heading pinned over it: rows go under a heading rather than show through it, since the
 * headings have no background of their own.
 */
export function clipInset(line: number, block: Band): number {
  'worklet';
  return Math.max(0, Math.min(block.height, line - block.y));
}

/**
 * Where the page rests: the song playing at the top (`home`, below the history), or scrolled
 * a full screen up into the history. Let go between the two, the page settles on one of them;
 * past them it scrolls freely. None without a history above the song.
 */
export function snapStops(home: number, viewport: number): number[] {
  if (home <= 0 || viewport <= 0) return [];
  return [Math.max(0, home - viewport), home];
}

/**
 * Where a page left at rest at `offset` settles, for when it jumps there rather than glides
 * (Reduce Motion): the nearer stop while it is between them, otherwise nowhere (null).
 */
export function restingStop(offset: number, stops: readonly number[]): number | null {
  if (stops.length < 2) return null;
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  if (offset <= first || offset >= last) return null;
  return offset - first < last - offset ? first : last;
}

/** The rows of a list that are laid out, and the room the rows before and after them take. */
export type RowWindow = { start: number; end: number; above: number; below: number };

/**
 * Which rows of a list to lay out: those within `margin` of the part of the page in view
 * (`viewTop` to `viewBottom`), for a list starting at `top` whose rows are `heights` tall. The
 * window is widened to whole `chunk`s of rows, so it changes only every so often as the page
 * scrolls. A list wholly out of reach lays out no rows; the room the others take keeps its
 * height, so the page around it does not move.
 */
export function rowWindow(heights: readonly number[], top: number, viewTop: number, viewBottom: number, margin: number, chunk = 8): RowWindow {
  const from = viewTop - margin;
  const to = viewBottom + margin;
  let start = heights.length;
  let end = 0;
  let y = top;
  for (let index = 0; index < heights.length; index++) {
    const bottom = y + heights[index]!;
    if (bottom > from && y < to) {
      start = Math.min(start, index);
      end = index + 1;
    }
    y = bottom;
  }
  if (end <= start) return { start: 0, end: 0, above: 0, below: y - top };
  start = Math.floor(start / chunk) * chunk;
  end = Math.min(heights.length, Math.ceil(end / chunk) * chunk);
  let above = 0;
  let below = 0;
  heights.forEach((height, index) => {
    if (index < start) above += height;
    else if (index >= end) below += height;
  });
  return { start, end, above, below };
}

/** The rows of a list on screen, from `start` up to `end`: those whose menus are filled. */
export type MenuRange = { start: number; end: number };

/**
 * The rows of a list starting at `top` that are on screen when the view, `view` tall, rests with
 * its top at `menuTop` (a multiple of `step`, so it may be up to a step above the real top: the
 * range takes a step more below). With `shown` false (another page up) no row is on screen.
 */
export function menuRange(heights: readonly number[], top: number, { menuTop, view, step, shown }: {
  menuTop: number; view: number; step: number; shown: boolean;
}): MenuRange {
  if (!shown) return { start: 0, end: 0 };
  const { start, end } = rowWindow(heights, top, menuTop, menuTop + view + step, 0, 1);
  return { start, end };
}

/** Whether the row at `index` of a list is in its `range` on screen. */
export function inMenuRange(range: MenuRange | undefined, index: number): boolean {
  return range !== undefined && index >= range.start && index < range.end;
}
