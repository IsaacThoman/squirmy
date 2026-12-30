import { createInitialSession } from '@squirmy/client-core';
import type { QueueEntry } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { backgroundHoldState, canCarPlayPlay } from './backgroundHold';

function entry(overrides: Partial<QueueEntry> = {}): QueueEntry {
  return {
    id: 'e1',
    trackId: '00000000-0000-4000-8000-000000000001',
    albumId: null,
    durationMs: 200_000,
    state: 'ready',
    ...overrides,
  };
}

describe('backgroundHoldState', () => {
  it('holds both audioSession and backgroundTime while preparing and across the ready->load gap', () => {
    const base = createInitialSession();
    const preparing = {
      isActiveDevice: true,
      session: { ...base, playing: true, activeDeviceId: 'phone', current: entry({ state: 'preparing' }) },
    };
    expect(backgroundHoldState(preparing, { entryId: null, state: 'idle' })).toEqual({
      entryId: 'e1',
      audioSession: true,
      backgroundTime: true,
    });

    // When the track transitions preparing -> ready before resolvePlayback/load finishes,
    // AVAudioSession must remain held so iOS cannot suspend the backgrounded app.
    const readyBeforeLoad = {
      isActiveDevice: true,
      session: { ...base, playing: true, activeDeviceId: 'phone', current: entry({ state: 'ready' }) },
    };
    expect(backgroundHoldState(readyBeforeLoad, { entryId: null, state: 'idle' })).toEqual({
      entryId: 'e1',
      audioSession: true,
      backgroundTime: true,
    });
  });

  it('releases backgroundTime once the current entry is actively playing, while keeping audioSession held', () => {
    const base = createInitialSession();
    const snapshot = {
      isActiveDevice: true,
      session: { ...base, playing: true, activeDeviceId: 'phone', current: entry({ state: 'ready' }) },
    };
    expect(backgroundHoldState(snapshot, { entryId: 'e1', state: 'playing' })).toEqual({
      entryId: 'e1',
      audioSession: true,
      backgroundTime: false,
    });
  });

  it('releases everything when paused, inactive, blocked, or failed', () => {
    const base = createInitialSession();
    expect(backgroundHoldState(
      { isActiveDevice: true, session: { ...base, playing: false, activeDeviceId: 'phone', current: entry() } },
      { entryId: 'e1', state: 'paused' },
    )).toEqual({ entryId: null, audioSession: false, backgroundTime: false });

    expect(backgroundHoldState(
      { isActiveDevice: false, session: { ...base, playing: true, activeDeviceId: 'web', current: entry() } },
      { entryId: null, state: 'idle' },
    )).toEqual({ entryId: null, audioSession: false, backgroundTime: false });

    expect(backgroundHoldState(
      { isActiveDevice: true, session: { ...base, playing: true, activeDeviceId: 'phone', current: entry({ state: 'failed' }) } },
      { entryId: null, state: 'idle' },
    )).toEqual({ entryId: null, audioSession: false, backgroundTime: false });

    expect(backgroundHoldState(
      { isActiveDevice: true, session: { ...base, playing: true, activeDeviceId: 'phone', current: entry({ blocked: true }) } },
      { entryId: null, state: 'idle' },
    )).toEqual({ entryId: null, audioSession: false, backgroundTime: false });
  });
});

describe('canCarPlayPlay', () => {
  const session = { ...createInitialSession(), current: entry() };

  it.each(['phone', 'web', null])('waits for confirmation even if the saved owner was %s', activeDeviceId => {
    const saved = { ...session, activeDeviceId };
    expect(canCarPlayPlay({ session: saved, connection: 'connecting' }, false)).toBe(false);
    expect(canCarPlayPlay({ session: saved, connection: 'connecting' }, true)).toBe(false);
    expect(canCarPlayPlay({ session: saved, connection: 'offline' }, false)).toBe(false);
    expect(canCarPlayPlay({ session: saved, connection: 'offline' }, true)).toBe(true);
    expect(canCarPlayPlay({ session: saved, connection: 'online' }, false)).toBe(true);
  });

  it('leaves a running session alone, and does not advance failed or blocked songs', () => {
    const running = { ...session, playing: true, activeDeviceId: 'web' };
    expect(canCarPlayPlay({ session: running, connection: 'online' }, false)).toBe(false);
    expect(canCarPlayPlay({ session: running, connection: 'offline' }, true)).toBe(false);
    for (const current of [null, entry({ blocked: true }), entry({ state: 'failed' })]) {
      expect(canCarPlayPlay({ session: { ...session, current }, connection: 'online' }, false)).toBe(false);
    }
  });
});
