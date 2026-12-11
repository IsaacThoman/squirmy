import type { EngineStatus, SessionClientSnapshot } from '@squirmy/client-core';
import { createInitialSession, splitSession } from '@squirmy/client-core';
import type { QueueEntry } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { loadingDelayMs, slowLoadingMs, waitsForAudio, watchLoading } from './loading';

const entry = (id: string, state: QueueEntry['state'] = 'ready'): QueueEntry => ({ id, trackId: `track-${id}`, albumId: null, durationMs: 1000, state });

function fakeSession() {
  const { state, queue } = splitSession(createInitialSession());
  let snapshot: SessionClientSnapshot = { session: state, queue, devices: [], connection: 'online', isActiveDevice: true, detached: false, canDetach: false, canSetSleepTimer: false, canSetRate: false, canUndo: false, canJam: false, outage: null, away: null, signal: null };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (session: Partial<SessionClientSnapshot['session']>, extra?: Partial<Pick<SessionClientSnapshot, 'isActiveDevice'>>) => {
      snapshot = { ...snapshot, ...extra, session: { ...snapshot.session, ...session } };
      for (const listener of [...listeners]) listener();
    },
  };
}

function fakeEngine(initial: Pick<EngineStatus, 'entryId' | 'state'> = { entryId: null, state: 'idle' }) {
  let status = initial;
  const listeners = new Set<() => void>();
  return {
    getStatus: () => status,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next: Pick<EngineStatus, 'entryId' | 'state'>) => {
      status = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function fakeTimers() {
  let now = 0;
  let pending: { at: number; run: () => void; id: number }[] = [];
  let serial = 0;
  return {
    now: () => now,
    setTimeout: (run: () => void, ms: number) => {
      const id = ++serial;
      pending.push({ at: now + ms, run, id });
      return id;
    },
    clearTimeout: (id: unknown) => {
      pending = pending.filter(timer => timer.id !== id);
    },
    advance: (ms: number) => {
      const until = now + ms;
      for (;;) {
        const due = pending.filter(timer => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        pending = pending.filter(timer => timer !== due);
        now = due.at;
        due.run();
      }
      now = until;
    },
  };
}

describe('waitsForAudio', () => {
  it('is true while playing a preparing or stalled entry, and never while paused', () => {
    expect(waitsForAudio({ playing: true, stalled: false, current: entry('a', 'preparing') })).toBe(true);
    expect(waitsForAudio({ playing: true, stalled: true, current: entry('a') })).toBe(true);
    expect(waitsForAudio({ playing: true, stalled: false, current: entry('a') })).toBe(false);
    expect(waitsForAudio({ playing: false, stalled: true, current: entry('a', 'preparing') })).toBe(false);
    expect(waitsForAudio({ playing: true, stalled: true, current: null })).toBe(false);
  });

  it('trusts the local engine on the active device when it holds the current entry', () => {
    // Playing locally clears a stale server stall at once.
    expect(waitsForAudio(
      { playing: true, stalled: true, current: entry('a') },
      { isActiveDevice: true, engine: { entryId: 'a', state: 'playing' } },
    )).toBe(false);
    // Loading or buffering locally still waits even if the session has not marked it stalled yet.
    expect(waitsForAudio(
      { playing: true, stalled: false, current: entry('a') },
      { isActiveDevice: true, engine: { entryId: 'a', state: 'loading' } },
    )).toBe(true);
    expect(waitsForAudio(
      { playing: true, stalled: false, current: entry('a') },
      { isActiveDevice: true, engine: { entryId: 'a', state: 'buffering' } },
    )).toBe(true);
    // Remote devices still follow session.stalled.
    expect(waitsForAudio(
      { playing: true, stalled: true, current: entry('a') },
      { isActiveDevice: false, engine: { entryId: 'a', state: 'playing' } },
    )).toBe(true);
    // An entry still being fetched on the server always waits.
    expect(waitsForAudio(
      { playing: true, stalled: false, current: entry('a', 'preparing') },
      { isActiveDevice: true, engine: { entryId: 'a', state: 'playing' } },
    )).toBe(true);
  });
});

describe('watchLoading', () => {
  it('shows nothing for a wait under 3 seconds, then the spinner, then "Still loading" after 8 seconds', () => {
    expect(loadingDelayMs).toBe(3000);
    expect(slowLoadingMs).toBe(8000);
    const session = fakeSession();
    const timers = fakeTimers();
    const watch = watchLoading(session, undefined, timers);
    session.set({ playing: true, current: entry('a', 'preparing'), stalled: true });
    expect(watch.getSnapshot().phase).toBe('none');
    timers.advance(loadingDelayMs - 1);
    expect(watch.getSnapshot().phase).toBe('none');
    timers.advance(1);
    expect(watch.getSnapshot()).toEqual({ trackId: 'track-a', phase: 'loading' });
    timers.advance(slowLoadingMs - loadingDelayMs - 1);
    expect(watch.getSnapshot().phase).toBe('loading');
    timers.advance(1);
    expect(watch.getSnapshot()).toEqual({ trackId: 'track-a', phase: 'slow' });
  });

  it('starts over for the next entry and clears once audio plays or playback pauses', () => {
    const session = fakeSession();
    const timers = fakeTimers();
    const watch = watchLoading(session, undefined, timers);
    session.set({ playing: true, current: entry('a', 'preparing'), stalled: true });
    timers.advance(slowLoadingMs);
    expect(watch.getSnapshot().phase).toBe('slow');
    session.set({ current: entry('b', 'preparing') });
    expect(watch.getSnapshot().phase).toBe('none');
    timers.advance(loadingDelayMs);
    expect(watch.getSnapshot()).toEqual({ trackId: 'track-b', phase: 'loading' });
    session.set({ current: entry('b'), stalled: false });
    expect(watch.getSnapshot().phase).toBe('none');
    session.set({ stalled: true });
    timers.advance(loadingDelayMs);
    expect(watch.getSnapshot().phase).toBe('loading');
    session.set({ playing: false });
    expect(watch.getSnapshot().phase).toBe('none');
  });

  it('clears immediately when the active local engine starts playing even before session.stalled clears', () => {
    const session = fakeSession();
    const engine = fakeEngine({ entryId: 'a', state: 'loading' });
    const timers = fakeTimers();
    const watch = watchLoading(session, engine, timers);
    session.set({ playing: true, current: entry('a'), stalled: true });
    timers.advance(loadingDelayMs);
    expect(watch.getSnapshot()).toEqual({ trackId: 'track-a', phase: 'loading' });
    // Local audio starts while the server's session snapshot still says stalled.
    engine.set({ entryId: 'a', state: 'playing' });
    expect(watch.getSnapshot().phase).toBe('none');
    // A real mid-song buffer still shows the spinner after the delay.
    engine.set({ entryId: 'a', state: 'buffering' });
    expect(watch.getSnapshot().phase).toBe('none');
    timers.advance(loadingDelayMs);
    expect(watch.getSnapshot()).toEqual({ trackId: 'track-a', phase: 'loading' });
    watch.dispose();
  });

  it('tells its listeners only when the phase changes', () => {
    const session = fakeSession();
    const timers = fakeTimers();
    const watch = watchLoading(session, undefined, timers);
    let calls = 0;
    watch.subscribe(() => { calls += 1; });
    session.set({ playing: true, current: entry('a', 'preparing'), stalled: true });
    session.set({ positionMs: 0 });
    timers.advance(loadingDelayMs);
    session.set({ anchorAt: 5 });
    timers.advance(slowLoadingMs);
    expect(calls).toBe(2);
    watch.dispose();
    session.set({ playing: false });
    expect(calls).toBe(2);
  });
});
