import type { QueueEntry } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  moveQueueRow, queueDragTarget, queueEdgeScroll, queueItemHeights, queueItemOffsets, queuePageItems, queueSwipeOutcome, type QueuePageInput,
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

  it('shows the empty state only when nothing is queued, and the suggestions only with Autoplay on', () => {
    expect(kinds({ queue: queue({ autoplayQueue: [entry('a1')] }), autoplay: false, context: null })).toEqual(['empty', 'autoplay']);
    expect(kinds({ queue: queue({ manual: [entry('m1')] }), autoplay: true, context: null })).toEqual(['heading:manual', 'manual:m1', 'autoplay']);
  });

  it('counts the songs of each list and numbers its rows', () => {
    const { items } = queuePageItems({ queue: queue({ queue: [entry('q1'), entry('q2')] }), autoplay: false, context: null });
    expect(items[0]).toMatchObject({ kind: 'heading', title: 'Next up', detail: '2 songs' });
    expect(items[2]).toMatchObject({ kind: 'row', index: 1, total: 2 });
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

describe('queueDragTarget', () => {
  it('moves a slot per row travelled, within the list', () => {
    expect(queueDragTarget(2, 0, 72, 5)).toBe(2);
    expect(queueDragTarget(2, 40, 72, 5)).toBe(3);
    expect(queueDragTarget(2, -150, 72, 5)).toBe(0);
    expect(queueDragTarget(2, 1000, 72, 5)).toBe(4);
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
