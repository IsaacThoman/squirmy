import type { QueueEntry } from '@squirmy/contracts';
import { expect, it } from 'vitest';
import type { QueuePageInput, QueuePageItem } from '../../player/queueLayout';
import { queueBarState, queuePaneItems, sameQueueBarState } from './queuePaneItems';

const entry = (id: string) => ({ id, trackId: 'track-' + id, albumId: null, state: 'ready' } as QueueEntry);
const keys = (items: QueuePageItem[]) => items.map(item => item.key);
const queue: QueuePageInput['queue'] = { history: [], playedInCycle: [], manual: [], queue: [], autoplayQueue: [] };

it('puts recent songs immediately above the first upcoming section', () => {
  const played = [entry('3'), entry('4')];
  const { items, home, pastCount, autoplayOnly } = queuePaneItems({
    queue: {
      history: [entry('1'), entry('2'), ...played], playedInCycle: played,
      manual: [entry('m')], queue: [entry('q')], autoplayQueue: [entry('a')],
    },
    context: null, autoplay: true,
  });
  expect(autoplayOnly).toBe(false);
  expect(pastCount).toBe(6);
  expect(keys(items.slice(0, home))).toEqual(['heading:history', 'h:1', 'h:2', 'heading:previous', 'p:3', 'p:4']);
  expect(keys(items.slice(home))).toEqual(['heading:manual', 'm:m', 'heading:upNext', 'q:q', 'autoplay', 'a:a']);
});

it('promotes Autoplay into the header bar once the source runs out', () => {
  const input = { queue: { ...queue, autoplayQueue: [entry('a')] }, context: null };
  const on = queuePaneItems({ ...input, autoplay: true });
  expect(on.autoplayOnly).toBe(true);
  expect(on.home).toBe(0);
  expect(keys(on.items)).toEqual(['a:a']);
  expect(queueBarState(on.items, on, 0)).toEqual({
    heading: { title: 'Autoplay', detail: 'Similar music will keep playing', autoplay: true },
    inPast: false,
  });
  expect(keys(queuePaneItems({ ...input, autoplay: false }).items)).toEqual(['empty']);
});

it('keeps an inline Autoplay divider above home when past songs sit above Autoplay', () => {
  const state = queuePaneItems({
    queue: { ...queue, history: [entry('h1')], autoplayQueue: [entry('a1'), entry('a2')] },
    context: null, autoplay: true,
  });
  expect(state.autoplayOnly).toBe(true);
  expect(state.pastCount).toBe(2);
  expect(state.home).toBe(3);
  expect(keys(state.items)).toEqual(['heading:history', 'h:h1', 'autoplay', 'a:a1', 'a:a2']);
  expect(queueBarState(state.items, state, state.home)).toEqual({
    heading: { title: 'Autoplay', detail: 'Similar music will keep playing', autoplay: true },
    inPast: false,
  });
  expect(queueBarState(state.items, state, 0)).toEqual({ heading: null, inPast: true });
  expect(queueBarState(state.items, state, 1)).toEqual({
    heading: { title: 'History', detail: undefined },
    inPast: true,
  });
});

it('updates the bar header to the scrolled section on a normal queue', () => {
  const state = queuePaneItems({
    queue: { ...queue, queue: [entry('q1'), entry('q2')], autoplayQueue: [entry('a1'), entry('a2')] },
    context: { type: 'album', id: 'alb', title: 'Night Drives' }, autoplay: true,
  });
  expect(queueBarState(state.items, state, 0)).toEqual({ heading: { title: 'Queue' }, inPast: false });
  expect(queueBarState(state.items, state, 1)).toEqual({
    heading: { title: 'Next from: Night Drives', detail: '2 songs' },
    inPast: false,
  });
  expect(queueBarState(state.items, state, 4)).toEqual({
    heading: { title: 'Autoplay', detail: 'Similar music will keep playing', autoplay: true },
    inPast: false,
  });
});

it('keeps a reachable boundary when there are only past songs', () => {
  const { items, home } = queuePaneItems({ queue: { ...queue, history: [entry('1')] }, autoplay: false, context: null });
  expect(keys(items)).toEqual(['heading:history', 'h:1', 'empty']);
  expect(home).toBe(2);
});

it('precomputes heading intervals matching full-scan queueBarState and detects unchanged bar states', () => {
  const state = queuePaneItems({
    queue: {
      history: [entry('h1'), entry('h2')],
      playedInCycle: [],
      manual: [entry('m1'), entry('m2'), entry('m3')],
      queue: [entry('q1'), entry('q2')],
      autoplayQueue: [entry('a1')],
    },
    context: { type: 'playlist', id: 'p1', title: 'Mix' },
    autoplay: true,
  });
  expect(state.headings).toHaveLength(4);
  for (let i = 0; i <= state.items.length; i += 0.5) {
    const fast = queueBarState(state.items, state, i);
    const full = queueBarState(state.items, { home: state.home, pastCount: state.pastCount, autoplayOnly: state.autoplayOnly }, i);
    expect(fast).toEqual(full);
  }
  const a = queueBarState(state.items, state, state.home + 1);
  const b = queueBarState(state.items, state, state.home + 2);
  const c = queueBarState(state.items, state, state.home + 5);
  expect(sameQueueBarState(a, b)).toBe(true);
  expect(sameQueueBarState(a, c)).toBe(false);
});
