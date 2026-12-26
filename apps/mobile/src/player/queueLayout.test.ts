import type { QueueEntry } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  moveQueueRow, queueDragParts, queueDropSlot, queueEdgeScroll, queueItemHeights, queueItemOffsets, queuePageItems, queueSlotTop, queueSwipeOutcome, toggleLabelScale,
  type QueueDragPart, type QueuePageInput,
} from './queueLayout';

const entry = (id: string) => ({ id, trackId: `t-${id}`, albumId: null, state: 'ready' }) as unknown as QueueEntry;
const queue = (parts: Partial<QueuePageInput['queue']> = {}): QueuePageInput['queue'] =>
  ({ history: [], playedInCycle: [], manual: [], queue: [], autoplayQueue: [], ...parts });
const kinds = (input: QueuePageInput) => queuePageItems(input).items.map(item => item.kind === 'row' ? `${item.part}:${item.entry.id}` : item.key);

describe('queuePageItems', () => {
  it('lays out history above where the page rests, and what plays next below it', () => {
    const input: QueuePageInput = {
      queue: queue({ history: [entry('h1')], manual: [entry('m1'), entry('m2')], queue: [entry('q1')], autoplayQueue: [entry('a1')] }),
      autoplay: true,
      context: null,
    };
    expect(kinds(input)).toEqual([
      'heading:history', 'history:h1', 'heading:manual', 'manual:m1', 'manual:m2', 'heading:upNext', 'upNext:q1', 'autoplay', 'autoplay:a1',
    ]);
    expect(queuePageItems(input).home).toBe(2);
    expect(queuePageItems(input).items[0]).toMatchObject({ title: 'History', action: 'clearHistory' });
  });

  it('shows what was played in this cycle under Previous, out of the history', () => {
    const played = entry('p1');
    const { items } = queuePageItems({ queue: queue({ history: [entry('h1'), played], playedInCycle: [played] }), autoplay: false, context: null });
    expect(items.map(item => item.key)).toEqual(['heading:history', 'h:h1', 'heading:previous', 'p:p1', 'empty', 'autoplay']);
  });

  it('leaves out of the history the songs Previous from lists or that play now, as an album played again', () => {
    // Earlier plays of the tracks Previous from lists (t-p1) and that plays now (t-now).
    const earlier = (id: string, trackId: string) => ({ ...entry(id), trackId });
    const again = entry('p1');
    const { items } = queuePageItems({
      queue: queue({ history: [earlier('old1', 't-p1'), entry('h1'), earlier('old2', 't-now'), again], playedInCycle: [again] }),
      autoplay: false,
      context: null,
      currentTrackId: 't-now',
    });
    expect(items.map(item => item.key)).toEqual(['heading:history', 'h:h1', 'heading:previous', 'p:p1', 'empty', 'autoplay']);
  });

  it('rests at the top when there is no history, the toggles pinned over the list rather than in it', () => {
    expect(queuePageItems({ queue: queue(), autoplay: false, context: null }).home).toBe(0);
    const { items } = queuePageItems({ queue: queue({ history: [entry('h1')], queue: [entry('q1')] }), autoplay: true, context: null });
    expect(items.some(item => (item.kind as string) === 'toggles')).toBe(false);
  });

  it('shows the empty state only when nothing is queued and Autoplay has not taken over', () => {
    expect(kinds({ queue: queue({ autoplayQueue: [entry('a1')] }), autoplay: false, context: null })).toEqual(['empty', 'autoplay']);
    expect(kinds({ queue: queue({ autoplayQueue: [entry('a1')] }), autoplay: true, context: null })).toEqual(['autoplay', 'autoplay:a1']);
    expect(kinds({ queue: queue(), autoplay: true, context: null, currentFromAutoplay: true })).toEqual(['autoplay']);
    expect(kinds({ queue: queue({ manual: [entry('m1')] }), autoplay: true, context: null })).toEqual(['heading:manual', 'manual:m1', 'autoplay']);
  });

  it('counts the songs of each list and numbers its rows', () => {
    const { items } = queuePageItems({ queue: queue({ queue: [entry('q1'), entry('q2')] }), autoplay: false, context: null });
    expect(items[0]).toMatchObject({ kind: 'heading', title: 'Next up', detail: '2 songs' });
    expect(items[2]).toMatchObject({ kind: 'row', index: 1, total: 2 });
  });

  it('offers Clear history and Clear queue on their own headings', () => {
    const { items } = queuePageItems({
      queue: queue({ history: [entry('h1')], manual: [entry('m1')] }),
      autoplay: false,
      context: null,
    });
    expect(items.find(item => item.key === 'heading:history')).toHaveProperty('action', 'clearHistory');
    expect(items.find(item => item.key === 'heading:manual')).toHaveProperty('action', 'clearQueue');
  });
});

describe('toggleLabelScale', () => {
  it('lets the labels grow until the longest fills its button, and never shrinks them', () => {
    // "Autoplay" (60 dp) with its icon and room at the ends, in a third of the row.
    for (const width of [360, 411, 480]) expect(60 * toggleLabelScale(width) + 36).toBeCloseTo((width - 36) / 3);
    expect(toggleLabelScale(411)).toBeGreaterThan(1.4);
    expect(toggleLabelScale(280)).toBe(1);
  });
});

describe('queueItemOffsets', () => {
  it('stacks the fixed heights, which grow with the font scale', () => {
    const heights = queueItemHeights(1);
    const { items } = queuePageItems({ queue: queue({ history: [entry('h1')], queue: [entry('q1')] }), autoplay: false, context: null });
    const offsets = queueItemOffsets(items, heights);
    expect(offsets[2]).toBe(heights.heading + heights.row);
    expect(offsets[items.length]).toBe(2 * heights.heading + 2 * heights.row + heights.autoplay);
    expect(heights.row).toBe(64);
    expect(queueItemHeights(2).row).toBeGreaterThan(64);
  });
});

describe('queueDropSlot', () => {
  // Next in queue with one song at 100, its heading 64 tall, then Next from (3 songs), its heading, then Autoplay (2).
  const parts: QueueDragPart[] = [
    { part: 'manual', top: 100, count: 1 },
    { part: 'upNext', top: 236, count: 3 },
    { part: 'autoplay', top: 516, count: 2 },
  ];

  it('moves a slot per row travelled, within the list', () => {
    const one: QueueDragPart[] = [{ part: 'upNext', top: 0, count: 5 }];
    expect(queueDropSlot(one, 'upNext', 2, 0, 72)).toEqual({ part: 'upNext', index: 2 });
    expect(queueDropSlot(one, 'upNext', 2, 40, 72)).toEqual({ part: 'upNext', index: 3 });
    expect(queueDropSlot(one, 'upNext', 2, -150, 72)).toEqual({ part: 'upNext', index: 0 });
    expect(queueDropSlot(one, 'upNext', 2, 1000, 72)).toEqual({ part: 'upNext', index: 4 });
  });

  it('takes the only song of Next in queue down into Next from', () => {
    expect(queueDropSlot(parts, 'manual', 0, 30, 72)).toEqual({ part: 'manual', index: 0 });
    expect(queueDropSlot(parts, 'manual', 0, 136, 72)).toEqual({ part: 'upNext', index: 0 });
    expect(queueDropSlot(parts, 'manual', 0, 136 + 72, 72)).toEqual({ part: 'upNext', index: 1 });
    // After the last song of Next from rather than into Autoplay, while that is nearer.
    expect(queueDropSlot(parts, 'manual', 0, 236 - 100 + 3 * 72, 72)).toEqual({ part: 'upNext', index: 3 });
  });

  it('takes songs of Next from and Autoplay up into Next in queue', () => {
    expect(queueDropSlot(parts, 'upNext', 0, -136, 72)).toEqual({ part: 'manual', index: 0 });
    // Just above Next from's heading: after the song of Next in queue.
    expect(queueDropSlot(parts, 'upNext', 1, -72 - 64, 72)).toEqual({ part: 'manual', index: 1 });
    expect(queueDropSlot(parts, 'autoplay', 0, -416, 72)).toEqual({ part: 'manual', index: 0 });
    expect(queueDropSlot(parts, 'autoplay', 1, (236 + 72) - (516 + 72), 72)).toEqual({ part: 'upNext', index: 1 });
  });

  it('keeps the row in its own part when another is as near', () => {
    // Half way between Next in queue's song and Next from's first: its own place wins.
    expect(queueDropSlot(parts, 'manual', 0, 68, 72)).toEqual({ part: 'manual', index: 0 });
  });

  it('lands the row where its slot starts', () => {
    expect(queueSlotTop(parts, 'upNext', 2, 72)).toBe(236 + 144);
    expect(queueSlotTop(parts, 'manual', 1, 72) - queueSlotTop(parts, 'upNext', 0, 72)).toBe(-64);
  });

  it('finds where each part of what plays next starts', () => {
    const { items } = queuePageItems({ queue: queue({ manual: [entry('m1')], queue: [entry('q1'), entry('q2')], autoplayQueue: [entry('a1')] }), autoplay: true, context: null });
    const offsets = queueItemOffsets(items, { row: 72, heading: 64, autoplay: 68, toggles: 44, empty: 200 });
    expect(queueDragParts(items, offsets)).toEqual([
      { part: 'manual', top: 64, count: 1 },
      { part: 'upNext', top: 64 + 72 + 64, count: 2 },
      { part: 'autoplay', top: 64 + 72 + 64 + 144 + 68, count: 1 },
    ]);
  });
});

describe('queueSwipeOutcome', () => {
  it('removes past the threshold to the left and adds to the queue past it to the right', () => {
    expect(queueSwipeOutcome(-150, 0, 400)).toBe('remove');
    expect(queueSwipeOutcome(150, 0, 400)).toBe('queue');
    expect(queueSwipeOutcome(-60, 0, 400)).toBe('none');
  });

  it('does nothing towards an edge the row has no action on', () => {
    expect(queueSwipeOutcome(150, 0, 400, { start: false, end: true })).toBe('none');
    expect(queueSwipeOutcome(-150, 0, 400, { start: true, end: false })).toBe('none');
    expect(queueSwipeOutcome(-50, -1500, 400, { start: true, end: false })).toBe('none');
  });

  it('takes a fast fling short of the threshold, but not one back the other way', () => {
    expect(queueSwipeOutcome(-50, -1500, 400)).toBe('remove');
    expect(queueSwipeOutcome(-50, 1500, 400)).toBe('none');
    expect(queueSwipeOutcome(-20, -1500, 400)).toBe('none');
  });
});

describe('queueEdgeScroll', () => {
  it('scrolls only near the edges, faster closer in', () => {
    expect(queueEdgeScroll(300, 100, 400)).toBe(0);
    expect(queueEdgeScroll(100, 100, 400)).toBe(-14);
    expect(queueEdgeScroll(132, 100, 400)).toBe(-7);
    expect(queueEdgeScroll(500, 100, 400)).toBe(14);
  });
});

describe('moveQueueRow', () => {
  const entries = [entry('a'), entry('b'), entry('c')];
  const title = () => 'Thin Walls';

  it('announces the one-based position within the moved song’s section', () => {
    const dispatch = vi.fn(() => 'command-id');
    expect(moveQueueRow(entries, 'b', 0, dispatch, title)).toBe('Thin Walls moved to position 1 of 3');
    expect(dispatch).toHaveBeenCalledWith('b', 0);
    expect(moveQueueRow(entries, 'b', 2, dispatch, title)).toBe('Thin Walls moved to position 3 of 3');
  });

  it('stays silent for stale rows, boundaries, unchanged positions and refused edits', () => {
    const dispatch = vi.fn(() => null);
    for (const [id, to] of [['gone', 0], ['a', -1], ['c', 3], ['b', 1]] as const) {
      expect(moveQueueRow(entries, id, to, dispatch, title)).toBeNull();
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(moveQueueRow(entries, 'b', 0, dispatch, title)).toBeNull();
    expect(dispatch).toHaveBeenCalledOnce();
  });
});
