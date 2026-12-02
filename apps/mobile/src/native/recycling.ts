/**
 * The window of a recycled list: which items the pool of `capacity` slots holds when the native
 * list shows `first`…`last` of `count` items, with `overscan` more on each side. As Expo UI's
 * recycler: item `index` always goes in slot `index % capacity`, so moving the window redraws
 * only the slots whose item changed, and the pool grows (with headroom, since a new capacity
 * moves every item to another slot) but never shrinks.
 */
export function recycledWindow(count: number, first: number, last: number, overscan: number, minCapacity = 0) {
  if (count === 0) return { start: 0, capacity: 0 };
  first = Math.max(0, Math.min(first, count - 1));
  last = Math.max(first, Math.min(last, count - 1));
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, last + 1 + overscan);
  const needed = end - start;
  let capacity = minCapacity;
  if (needed > capacity) capacity = capacity === 0 ? needed : needed + overscan;
  capacity = Math.min(count, capacity);
  return { start: Math.min(start, count - capacity), capacity };
}

/** The item each slot holds, for a window starting at `start`: slot `index % capacity` holds item `index`. */
export function slotItems(start: number, capacity: number): number[] {
  return Array.from({ length: capacity }, (_, slot) => start + ((slot - (start % capacity) + capacity) % capacity));
}
