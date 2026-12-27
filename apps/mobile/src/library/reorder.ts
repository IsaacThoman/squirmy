import type { MovePlaylistItemRequest } from '@squirmy/contracts';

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

/** Track what our own drops would have produced separately from updates arriving from other listeners. */
export class PlaylistReorder {
  private original: readonly string[];
  private expected: readonly string[];

  constructor(items: readonly string[]) {
    this.original = items;
    this.expected = items;
  }

  /** Reconcile a change made elsewhere before recording the next local drag. */
  drop(before: readonly string[], after: readonly string[]) {
    if (!sameOrder(this.expected, before)) {
      this.original = sameOrder(this.original, this.expected) ? before : planRestore(this.stableItems(before), before).order;
    }
    this.expected = after;
  }

  restores(current: readonly string[]) {
    if (sameOrder(this.original, this.expected)) return [];
    return restoreMoves(sameOrder(this.expected, current) ? this.original : this.stableItems(current), current);
  }

  private stableItems(current: readonly string[]) {
    // Like the Clip, leave other listeners' changes alone. An adjacent swap
    // is ambiguous, so only undo among rows in order in both directions.
    const before = inOrder(this.expected, current);
    const after = inOrder(current, this.expected);
    return this.original.filter(id => before.has(id) && after.has(id));
  }
}

function sameOrder(a: readonly string[], b: readonly string[]) {
  return a === b || (a.length === b.length && a.every((item, index) => item === b[index]));
}

export type RestoreMove = Required<MovePlaylistItemRequest>;

/**
 * The fewest moves that put `current` back in `original`'s order, to be made one after the other:
 * reordering's ✕ undoes the drags it made, so undoing one drag is one move. The longest run of
 * items already in order stays put (a longest increasing subsequence); each other item goes just
 * after the one before it in `original`, or the first just before the first that stays. Items
 * removed meanwhile stay removed; items not in `original` keep their place.
 */
export function restoreMoves(original: readonly string[], current: readonly string[]): RestoreMove[] {
  return planRestore(original, current).moves;
}

function planRestore(original: readonly string[], current: readonly string[]) {
  const present = new Set(current);
  const wanted = original.filter(itemId => present.has(itemId));
  const stays = inOrder(current, original);
  const order = [...current];
  const moves: RestoreMove[] = [];
  wanted.forEach((itemId, index) => {
    if (stays.has(itemId)) return;
    const previous = wanted[index - 1];
    const anchor: RestoreMove['anchor'] = previous === undefined
      ? { itemId: wanted.find(other => stays.has(other))!, side: 'before' }
      : { itemId: previous, side: 'after' };
    const from = order.indexOf(itemId);
    const expectedSource = { previousId: order[from - 1], nextId: order[from + 1] };
    order.splice(from, 1);
    const toIndex = order.indexOf(anchor.itemId) + Number(anchor.side === 'after');
    order.splice(toIndex, 0, itemId);
    moves.push({ itemId, toIndex, anchor, expectedSource });
    // Placed, it is in order now: the next one can go after it.
    stays.add(itemId);
  });
  return { order, moves };
}

/** The longest run of shared items in the same order (patience sorting, O(n log n)). */
function inOrder(source: readonly string[], reference: readonly string[]): Set<string> {
  const ranks = new Map(reference.map((item, index) => [item, index]));
  const items = source.filter(item => ranks.has(item));
  const rank = (item: string) => ranks.get(item)!;
  // tails[k]: the index in `items` of the smallest last rank of an increasing run of length k + 1.
  const tails: number[] = [];
  const before = new Array<number>(items.length).fill(-1);
  items.forEach((item, index) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (rank(items[tails[middle]!]!) < rank(item)) low = middle + 1;
      else high = middle;
    }
    if (low > 0) before[index] = tails[low - 1]!;
    tails[low] = index;
  });
  const run = new Set<string>();
  for (let index = tails.at(-1) ?? -1; index >= 0; index = before[index]!) run.add(items[index]!);
  return run;
}

/**
 * Makes `moves` one at a time with `send`, each once the one before has been made. Stops at the
 * first refusal, so the refusal stays shown and no later move goes out on an order that isn't
 * there, and before any move once `stop` says so (reordering started again). Resolves whether
 * every move was made.
 */
export async function moveInTurn<T>(moves: readonly T[], send: (move: T) => Promise<unknown>, stop: () => boolean = () => false): Promise<boolean> {
  for (const move of moves) {
    if (stop()) return false;
    try {
      await send(move);
    } catch {
      return false;
    }
  }
  return true;
}
