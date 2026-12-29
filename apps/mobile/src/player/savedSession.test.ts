import { TrackStore, type SavedSession, type SessionClient } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountItem, removeAccountItems } from '../data/accountStorage';
import { loadSession, sessionSaver } from './savedSession';

const disk = vi.hoisted(() => new Map<string, string>());
const write = vi.hoisted(() => vi.fn(async (key: string, value: string) => { disk.set(key, value); }));
const remove = vi.hoisted(() => vi.fn(async (key: string) => { disk.delete(key); }));
vi.mock('expo-sqlite/localStorage/install', () => ({}));
vi.mock('expo-sqlite/kv-store', () => ({ default: { setItemAsync: write, removeItemAsync: remove } }));

const syncWrite = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  disk.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: syncWrite,
    removeItem: (key: string) => disk.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

function player(account: string, trackId = 'song') {
  const queue = { manual: [], queue: [], history: [], autoplayQueue: [], playOrder: [], playedInCycle: [] };
  const state = { current: { trackId, albumId: null }, positionMs: 0 };
  const client = {
    save: () => ({ version: 1, state, queue, pending: [], savedAt: 10 }) as unknown as SavedSession,
    getSnapshot: () => ({ session: state, queue }),
  } as unknown as SessionClient;
  const tracks = new TrackStore(vi.fn());
  return { save: sessionSaver(account, client, tracks), tracks, state };
}

// Hold both halves of the first save. Later writes would overtake these without ordering.
function holdFirstSave() {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const hold = async (key: string, value: string) => { await gate; disk.set(key, value); };
  write.mockImplementationOnce(hold).mockImplementationOnce(hold);
  return async () => {
    release();
    await new Promise<void>(resolve => setImmediate(resolve));
  };
}

describe('offline queue summaries', () => {
  it('saves a changed favorite without a queue edit and avoids rewriting an unchanged queue', async () => {
    const { save, tracks } = player('profile');
    const song = { id: 'song', title: 'Night', album: null, liked: false } as TrackSummary;
    tracks.prime([song]);
    save();
    expect(loadSession('profile')?.tracks[0]?.liked).toBe(false);
    tracks.prime([{ ...song, liked: true }]);
    save();
    expect(loadSession('profile')?.tracks[0]?.liked).toBe(true);
    save();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(write.mock.calls.filter(([key]) => key === 'squirmy.sessionQueue.v1:profile')).toHaveLength(2);
  });

  it('hands off the latest save immediately and drains older writes in order', async () => {
    const release = holdFirstSave();
    const { save, state } = player('first');
    save();
    state.positionMs = 100;
    save();
    state.positionMs = 250;
    save();
    expect(syncWrite).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(2);
    expect(loadSession('first')?.session.state.positionMs).toBe(250);
    expect(loadSession('second')).toBeNull();
    accountItem('likes', 'first').writeAsync(['song']);
    expect(write).toHaveBeenCalledTimes(3);
    await release();
    expect(write).toHaveBeenCalledTimes(4);
    expect(loadSession('first')?.session.state.positionMs).toBe(250);
    disk.clear();
    expect(loadSession('first')).toBeNull();
  });

  it.each([true, false])('forgets pending saves on removal, even with immediate sign-in (%s)', async signIn => {
    const release = holdFirstSave();
    const old = player('deleted');
    old.save();
    old.state.positionMs = 100;
    old.save();
    removeAccountItems('deleted');
    old.save();
    expect(loadSession('deleted')).toBeNull();
    if (signIn) player('deleted', 'new').save();
    old.save();
    const expected = signIn ? 'new' : undefined;
    expect(loadSession('deleted')?.session.state.current?.trackId).toBe(expected);
    await release();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(disk.has('squirmy.session.v1:deleted')).toBe(signIn);
    expect(disk.has('squirmy.sessionQueue.v1:deleted')).toBe(signIn);
    expect(loadSession('deleted')?.session.state.current?.trackId).toBe(expected);
  });
});
