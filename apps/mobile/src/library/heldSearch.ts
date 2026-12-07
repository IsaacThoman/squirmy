import type { SearchItem } from '@squirmy/client-core';

/** What Search's list shows: results for what is typed (`active`), or the recently viewed ones and genres. */
export type SearchFrame = { items: readonly SearchItem[]; active: boolean };

/**
 * What Android's Search shows while an answer is on its way (`waiting`: something searchable is
 * typed, and neither an answer nor a failure has come for it under this filter): the last frame
 * it showed, faded (`held`), rather than an empty page. That is the recently viewed results and
 * genres for the first search, and the previous results when the query or the filter changes.
 * Results that were empty ("No results") are not worth holding: with nothing to hold, `frame` is
 * null and the page shows placeholder rows. Otherwise `next` is shown. `keep` is what to pass as
 * `previous` next time.
 */
export function heldSearch(previous: SearchFrame | null, next: SearchFrame, waiting: boolean): {
  frame: SearchFrame | null; held: boolean; keep: SearchFrame | null;
} {
  if (!waiting) return { frame: next, held: false, keep: next };
  const holdable = previous !== null && (previous.items.length > 0 || !previous.active);
  return holdable ? { frame: previous, held: true, keep: previous } : { frame: null, held: false, keep: previous };
}
