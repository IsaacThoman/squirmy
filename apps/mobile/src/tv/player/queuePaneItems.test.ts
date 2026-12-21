import type { QueueEntry } from '@squirmy/contracts';
import { expect, it } from 'vitest';
import type { QueuePageInput, QueuePageItem } from '../../player/queueLayout';
import { queuePaneItems } from './queuePaneItems';

const entry = (id: string) => ({ id, trackId: 'track-' + id, albumId: null, state: 'ready' } as QueueEntry);
const keys = (items: QueuePageItem[]) => items.map(item => item.key);
const queue: QueuePageInput['queue'] = { history: [], playedInCycle: [], manual: [], queue: [], autoplayQueue: [] };

it('puts recent songs immediately above the first upcoming section', () => {
  const played = [entry('3'), entry('4')];
  const { items, home } = queuePaneItems({
    queue: {
      history: [entry('1'), entry('2'), ...played], playedInCycle: played,
      manual: [entry('m')], queue: [entry('q')], autoplayQueue: [entry('a')],
    },
    context: null, autoplay: true,
  });
  expect(keys(items.slice(0, home))).toEqual(['heading:history', 'h:1', 'h:2', 'heading:previous', 'p:3', 'p:4']);
  expect(keys(items.slice(home))).toEqual(['heading:manual', 'm:m', 'heading:upNext', 'q:q', 'autoplay', 'a:a']);
});

it('shows only Autoplay and its suggestions once the source runs out', () => {
  const input = { queue: { ...queue, autoplayQueue: [entry('a')] }, context: null };
  expect(keys(queuePaneItems({ ...input, autoplay: true }).items)).toEqual(['autoplay', 'a:a']);
  expect(keys(queuePaneItems({ ...input, autoplay: false }).items)).toEqual(['empty']);
});

it('keeps a reachable boundary when there are only past songs', () => {
  const { items, home } = queuePaneItems({ queue: { ...queue, history: [entry('1')] }, autoplay: false, context: null });
  expect(keys(items)).toEqual(['heading:history', 'h:1', 'empty']);
  expect(home).toBe(2);
});
