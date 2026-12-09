/**
 * The arithmetic of dragging a row to reorder a list of equal rows, kept apart from the gestures
 * so it can be tested. Each function is a worklet: the drag runs on the UI thread.
 */

/** Where a row held at `index` sits after the finger `moved` (dp), kept within the list, and the place it would drop into. */
export function heldRow(index: number, moved: number, lastIndex: number, rowHeight: number) {
  'worklet';
  const offset = Math.max(0 - index * rowHeight, Math.min((lastIndex - index) * rowHeight, moved));
  const destination = Math.max(0, Math.min(lastIndex, index + Math.round(offset / rowHeight)));
  return { offset, destination };
}

/** How far the row at `index` moves aside while the row from `from` is held over `destination`: a row's height, up or down, or not at all. */
export function rowShift(index: number, from: number, destination: number, rowHeight: number) {
  'worklet';
  if (from < 0 || index === from) return 0;
  if (index > from && index <= destination) return -rowHeight;
  if (index < from && index >= destination) return rowHeight;
  return 0;
}

/**
 * How far to scroll this frame while a row is held at `y` in the list's viewport: towards the
 * top within `zone` of `start`, towards the bottom within `zone` of `end`, faster nearer the edge,
 * up to `speed`. Zero in between, and zero once the row is let go (`y` is NaN).
 */
export function edgeScrollStep(y: number, start: number, end: number, zone: number, speed: number) {
  'worklet';
  if (y < start) return -speed * Math.min(1, (start - y) / zone);
  if (y > end) return speed * Math.min(1, (y - end) / zone);
  return 0;
}

/** One move of a playlist's item: to `toIndex`, just before `anchor` (the server's anchor, so it lands right whatever else moved). */
export type RestoreMove = { itemId: string; toIndex: number; anchor: { itemId: string; side: 'before' } };

/**
 * The moves that put `current` back in `original`'s order, to be made one after the other:
 * reordering's ✕ undoes the drags it made. Items removed meanwhile stay removed; items not in
 * `original` keep their place after the rest.
 */
export function restoreMoves(original: readonly string[], current: readonly string[]): RestoreMove[] {
  const order = [...current];
  const wanted = original.filter(itemId => order.includes(itemId));
  const moves: RestoreMove[] = [];
  wanted.forEach((itemId, index) => {
    if (order[index] === itemId) return;
    const anchor = order[index]!;
    order.splice(order.indexOf(itemId), 1);
    order.splice(index, 0, itemId);
    moves.push({ itemId, toIndex: index, anchor: { itemId: anchor, side: 'before' } });
  });
  return moves;
}
