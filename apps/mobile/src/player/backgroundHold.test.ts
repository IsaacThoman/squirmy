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
  const base = createInitialSession();

  it('allows CarPlay Play when unowned even if the socket is briefly reconnecting', () => {
    expect(canCarPlayPlay(
      { connection: 'connecting', isActiveDevice: false, session: { ...base, activeDeviceId: null } },
      false,
    )).toBe(true);
  });

  it('allows CarPlay Play when this phone is active, online, or offline, and blocks stealing another device while reconnecting', () => {
    expect(canCarPlayPlay(
      { connection: 'connecting', isActiveDevice: true, session: { ...base, activeDeviceId: 'phone' } },
      false,
    )).toBe(true);
    expect(canCarPlayPlay(
      { connection: 'online', isActiveDevice: false, session: { ...base, activeDeviceId: 'web' } },
      false,
    )).toBe(true);
    expect(canCarPlayPlay(
      { connection: 'offline', isActiveDevice: false, session: { ...base, activeDeviceId: 'web' } },
      true,
    )).toBe(true);
    expect(canCarPlayPlay(
      { connection: 'connecting', isActiveDevice: false, session: { ...base, activeDeviceId: 'web' } },
      false,
    )).toBe(false);
  });
});
