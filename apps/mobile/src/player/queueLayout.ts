import { MANUAL_QUEUE_TITLE, nextFromTitle, plural, previousFromTitle, queueBehind } from '@squirmy/client-core';
import type { PlaybackContext, QueueEntry } from '@squirmy/contracts';
import { gutter } from '../material/tokens';
import type { QueuePart } from './queueList';

/**
 * The Android queue page as one flat, virtualized list (`QueuePage.tsx`): what each item is,
 * how tall it is, and the arithmetic its drag to reorder and swipe to remove run on the UI
 * thread. Plain data, so tests read it.
 */
export type QueuePageItem =
  | { kind: 'heading'; key: string; title: string; detail?: string; action?: 'clearHistory' | 'clearQueue' }
  | { kind: 'autoplay'; key: 'autoplay'; on: boolean }
  | { kind: 'empty'; key: 'empty'; autoplay: boolean }
  | { kind: 'row'; key: string; part: QueuePart; entry: QueueEntry; index: number; total: number };

export type QueuePageInput = {
  queue: {
    history: readonly QueueEntry[];
    playedInCycle?: readonly QueueEntry[];
    manual: readonly QueueEntry[];
    queue: readonly QueueEntry[];
    autoplayQueue: readonly QueueEntry[];
  };
  autoplay: boolean;
  context: PlaybackContext | null | undefined;
  /** The track playing now, which the player above the page shows. */
  currentTrackId?: string | null;
  /** Whether the track playing now came from Autoplay. */
  currentFromAutoplay?: boolean;
};

const rowPrefix: Record<QueuePart, string> = { history: 'h:', previous: 'p:', manual: 'm:', upNext: 'q:', autoplay: 'a:' };

/** Dispatch one move within its section. Only an accepted edit has a new position to announce. */
export function moveQueueRow(
  entries: readonly QueueEntry[], id: string, to: number,
  dispatch: (id: string, to: number) => string | null | undefined,
  titleOf: (entry: QueueEntry) => string | undefined,
): string | null {
  const entry = entries.find(candidate => candidate.id === id);
  const target = entries[to];
  if (!entry || !target || target.id === id) return null;
  if (!dispatch(id, to)) return null;
  return `${titleOf(entry) ?? 'Song'} moved to position ${to + 1} of ${entries.length}`;
}

/** Parts whose rows move: within their list and between them. Every part's rows swipe (`queueRowSwipes`). */
export const movableParts: readonly QueuePart[] = ['manual', 'upNext', 'autoplay'];

/**
 * The list top to bottom: History (less the songs Previous from lists or that play now)
 * and Previous from (above, out of view at rest), then
 * where the page rests (`home` is its index): Next in queue, Next from, or the empty state when
 * nothing is up next, then Autoplay and its suggestions. The Shuffle / Repeat / Autoplay toggles
 * are pinned over the list, never in it, so scrolling into the history never carries them along.
 */
export function queuePageItems({ queue, autoplay, context, currentTrackId, currentFromAutoplay }: QueuePageInput): { items: QueuePageItem[]; home: number } {
  const behind = queueBehind(queue.history, queue.playedInCycle ?? []);
  // An album played again lists its songs once: under Previous from, or as the song playing,
  // not again from the earlier play in the history.
  const shown = new Set(behind.previous.map(entry => entry.trackId));
  if (currentTrackId) shown.add(currentTrackId);
  behind.history = behind.history.filter(entry => !shown.has(entry.trackId));
  const items: QueuePageItem[] = [];
  const rows = (part: QueuePart, entries: readonly QueueEntry[]) => entries.forEach((entry, index) => {
    items.push({ kind: 'row', key: rowPrefix[part] + entry.id, part, entry, index, total: entries.length });
  });

  if (behind.history.length) {
    items.push({ kind: 'heading', key: 'heading:history', title: 'History', action: 'clearHistory' });
    rows('history', behind.history);
  }
  if (behind.previous.length) {
    items.push({ kind: 'heading', key: 'heading:previous', title: previousFromTitle(context) });
    rows('previous', behind.previous);
  }
  const home = items.length;

  const autoplayActive = autoplay && Boolean(currentFromAutoplay || queue.autoplayQueue.length);
  if (queue.manual.length) {
    items.push({ kind: 'heading', key: 'heading:manual', title: MANUAL_QUEUE_TITLE, detail: plural(queue.manual.length, 'song'), action: 'clearQueue' });
    rows('manual', queue.manual);
  }
  if (queue.queue.length) {
    items.push({ kind: 'heading', key: 'heading:upNext', title: nextFromTitle(context), detail: plural(queue.queue.length, 'song') });
    rows('upNext', queue.queue);
  } else if (!queue.manual.length && !autoplayActive) {
    items.push({ kind: 'empty', key: 'empty', autoplay });
  }

  items.push({ kind: 'autoplay', key: 'autoplay', on: autoplay });
  if (autoplay) rows('autoplay', queue.autoplayQueue);
  return { items, home };
}

export type QueueItemHeights = { row: number; heading: number; autoplay: number; toggles: number; empty: number };

/**
 * Every item's height in dp at a system font scale. The page sets these as the items' fixed
 * heights, so the list's geometry (`getItemLayout`, where the page rests, where a dragged row
 * lands) is exact rather than estimated. Lines grow with the font scale as Text's do.
 */
export function queueItemHeights(fontScale: number): QueueItemHeights {
  const line = (height: number) => Math.ceil(height * fontScale);
  return {
    // A 48 dp cover beside bodyLarge (24) and bodyMedium (20) lines, 8 dp above and below: 64 dp, as the app's song rows.
    row: Math.max(64, line(24) + line(20) + 16),
    // titleMedium (24) over the count in bodyMedium (20), beside a text button, 12 dp above and 8 below.
    heading: 12 + Math.max(40, line(24) + line(20)) + 8,
    // titleMedium over a bodyMedium note.
    autoplay: 12 + Math.max(48, line(24) + line(20) + 8),
    // The extra small toggle group (32 dp, labelLarge), 4 dp above and 8 below (pinned over the list).
    toggles: 12 + toggleHeight(fontScale),
    // A 56 dp icon, titleMedium and three lines of bodyMedium.
    empty: 24 + 56 + 12 + line(24) + 4 + line(60) + 24,
  };
}

/** A toggle button's height: 32 dp (extra small), or its label's line and 6 dp either side at large text. */
export function toggleHeight(fontScale: number): number {
  return Math.max(32, Math.ceil(20 * fontScale) + 12);
}

/** "Autoplay", the longest of the toggles' labels, in dp in labelLarge at the default text size. */
const longestToggle = 60;

/**
 * How far the toggles' labels grow with the text size in a queue this wide: until the longest
 * fills its button (a third of the row, less its icon, the gap and 6 dp at either end), so none is cut.
 */
export function toggleLabelScale(width: number): number {
  const button = (width - gutter * 2 - 4) / 3;
  return Math.max(1, (button - 20 - 4 - 12) / longestToggle);
}

export function queueItemHeight(item: QueuePageItem, heights: QueueItemHeights): number {
  switch (item.kind) {
    case 'row': return heights.row;
    case 'heading': return heights.heading;
    case 'autoplay': return heights.autoplay;
    case 'empty': return heights.empty;
  }
}

/** Where each item starts; the last value is where the list ends. */
export function queueItemOffsets(items: readonly QueuePageItem[], heights: QueueItemHeights): number[] {
  const offsets = [0];
  for (const item of items) offsets.push(offsets[offsets.length - 1]! + queueItemHeight(item, heights));
  return offsets;
}

/** A part of what plays next as a dragged row sees it: where its first row starts in the list, and how many it has. */
export type QueueDragPart = { part: string; top: number; count: number };

/** Each part of what plays next whose rows show, top to bottom, for `queueDropSlot`. */
export function queueDragParts(items: readonly QueuePageItem[], offsets: readonly number[]): QueueDragPart[] {
  const parts: QueueDragPart[] = [];
  items.forEach((item, index) => {
    if (item.kind !== 'row' || !movableParts.includes(item.part)) return;
    const last = parts[parts.length - 1];
    if (last?.part === item.part) last.count += 1;
    else parts.push({ part: item.part, top: offsets[index]!, count: 1 });
  });
  return parts;
}

/**
 * The slot a dragged row is over: in its own part, where it started plus the rows it has
 * travelled; or in another part of what plays next, before any of its rows or after the last.
 * Whichever slot's top is nearest the row's wins, its own part when as near.
 */
export function queueDropSlot(
  parts: readonly QueueDragPart[], fromPart: string, from: number, travel: number, rowHeight: number,
): { part: string; index: number } {
  'worklet';
  let origin = -1;
  for (let i = 0; i < parts.length; i++) if (parts[i]!.part === fromPart) origin = i;
  if (origin < 0) return { part: fromPart, index: from };
  const y = parts[origin]!.top + from * rowHeight + travel;
  let best = { part: fromPart, index: from };
  let nearest = Infinity;
  for (let i = 0; i < parts.length; i++) {
    const { part, top, count } = parts[i]!;
    // In its own part the row takes one of its places; elsewhere it can also go after the last row.
    const last = part === fromPart ? count - 1 : count;
    const index = Math.max(0, Math.min(last, Math.round((y - top) / rowHeight)));
    const distance = Math.abs(y - (top + index * rowHeight));
    if (distance < nearest || (distance === nearest && part === fromPart)) {
      best = { part, index };
      nearest = distance;
    }
  }
  return best;
}

/** Where a slot of `queueDropSlot` starts in the list: a dragged row lands there. */
export function queueSlotTop(parts: readonly QueueDragPart[], part: string, index: number, rowHeight: number): number {
  'worklet';
  for (let i = 0; i < parts.length; i++) if (parts[i]!.part === part) return parts[i]!.top + index * rowHeight;
  return 0;
}

/** How far a row swipes before letting go acts: a third of its width, at least 96 dp. */
export function queueSwipeThreshold(width: number): number {
  'worklet';
  return Math.max(96, width * 0.33);
}

/**
 * What letting go of a swiped row does. End to start (left) removes it, start to end (right)
 * adds it to the queue: past the threshold, or flung that way fast enough from 32 dp out, and
 * only towards an edge the row has an action on (`edges`).
 */
export function queueSwipeOutcome(
  x: number, velocityX: number, width: number, edges: { start: boolean; end: boolean } = { start: true, end: true },
): 'remove' | 'queue' | 'none' {
  'worklet';
  const threshold = queueSwipeThreshold(width);
  const flung = Math.abs(velocityX) > 1000 && Math.abs(x) > 32 && Math.sign(velocityX) === Math.sign(x);
  if (edges.end && (x <= -threshold || (flung && x < 0))) return 'remove';
  if (edges.start && (x >= threshold || (flung && x > 0))) return 'queue';
  return 'none';
}

/**
 * How fast to scroll while a dragged row is held near the list's top or bottom edge, in dp per
 * frame: up to 14, ramping in over the last 64 dp. Negative scrolls up.
 */
export function queueEdgeScroll(fingerY: number, top: number, height: number): number {
  'worklet';
  const edge = Math.min(64, height / 4);
  const above = top + edge - fingerY;
  if (above > 0) return -14 * Math.min(1, above / edge);
  const below = fingerY - (top + height - edge);
  if (below > 0) return 14 * Math.min(1, below / edge);
  return 0;
}
