import type { SavedSession } from '@squirmy/client-core';
import type { SessionQueue } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { joinSaved, SAVED_FORMAT, sameQueue, splitSaved } from './sessionHalves';

const queue = (): SessionQueue => ({ manual: [], queue: [], history: [], autoplayQueue: [], playOrder: [], playedInCycle: [] });
const saved = (q = queue()) => ({ version: 3, state: {}, queue: q, pending: [], savedAt: 10 }) as unknown as SavedSession;

describe('saved session halves', () => {
  it('joins what it split', () => {
    const session = saved();
    const { state, queue: half } = splitSaved(session);
    expect(state).not.toHaveProperty('queue');
    expect(joinSaved({ format: SAVED_FORMAT, session: state }, { format: SAVED_FORMAT, queue: half, tracks: [] })).toEqual({ session, tracks: [] });
  });

  it('has nothing to restore without both halves', () => {
    expect(joinSaved(null, { format: SAVED_FORMAT, queue: queue(), tracks: [] })).toBeNull();
    expect(joinSaved({ format: SAVED_FORMAT, session: splitSaved(saved()).state }, null)).toBeNull();
  });

  it('drops a save from a build with another shape, which would fail at launch', () => {
    const { state, queue: half } = splitSaved(saved());
    // Saved before halves had a format (and before Next in queue): no `manual`.
    const old = { session: state } as unknown as Parameters<typeof joinSaved>[0];
    const { manual: _manual, ...oldQueue } = half;
    expect(joinSaved(old, { queue: oldQueue, tracks: [] } as unknown as Parameters<typeof joinSaved>[1])).toBeNull();
    expect(joinSaved({ format: SAVED_FORMAT, session: state }, { format: SAVED_FORMAT - 1, queue: half, tracks: [] })).toBeNull();
  });
});

describe('sameQueue', () => {
  it('compares the lists by identity', () => {
    const a = queue();
    expect(sameQueue(a, { ...a })).toBe(true);
    expect(sameQueue(a, { ...a, history: [] })).toBe(false);
    expect(sameQueue(null, a)).toBe(false);
  });
});
