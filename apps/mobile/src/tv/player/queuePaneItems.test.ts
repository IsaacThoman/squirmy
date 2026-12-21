import type { QueueEntry } from '@squirmy/contracts';
import { expect, it } from 'vitest';
import type { QueuePageInput, QueuePageItem } from '../../player/queueLayout';
import { queuePaneItems } from './queuePaneItems';

const entry = (id: string) => ({ id, trackId: 'track-' + id, albumId: null, state: 'ready' } as QueueEntry);
const keys = (items: QueuePageItem[]) => items.map(item => item.key);
const queue: QueuePageInput['queue'] = { history: [], playedInCycle: [], manual: [], queue: [], autoplayQueue: [] };

it('keeps previous songs and history newest first, independently of what plays next', () => {
  const played = [entry('3'), entry('4')];
  const { history, upcoming } = queuePaneItems({
    queue: {
      history: [entry('1'), entry('2'), ...played], playedInCycle: played,
      manual: [entry('m')], queue: [entry('q')], autoplayQueue: [entry('a')],
    },
    context: null, autoplay: true,
  });
  expect(keys(history)).toEqual(['heading:previous', 'p:4', 'p:3', 'heading:history', 'h:2', 'h:1']);
  expect(keys(upcoming)).toEqual(['heading:manual', 'm:m', 'heading:upNext', 'q:q', 'autoplay', 'a:a']);
});

it('shows only Autoplay and its suggestions once the source runs out', () => {
  const input = { queue: { ...queue, autoplayQueue: [entry('a')] }, context: null };
  expect(keys(queuePaneItems({ ...input, autoplay: true }).upcoming)).toEqual(['autoplay', 'a:a']);
  expect(keys(queuePaneItems({ ...input, autoplay: false }).upcoming)).toEqual(['empty']);
});
