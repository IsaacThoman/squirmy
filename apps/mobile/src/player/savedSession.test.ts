import { TrackStore, type SavedSession, type SessionClient } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import { loadSession, sessionSaver } from './savedSession';

const storage = vi.hoisted(() => new Map<string, unknown>());
const writeSync = vi.hoisted(() => vi.fn((key: string, value: unknown) => storage.set(key, structuredClone(value))));
const write = vi.hoisted(() => vi.fn((key: string, value: unknown) => storage.set(key, structuredClone(value))));
vi.mock('../data/accountStorage', () => ({
  accountItem: (name: string, account: string) => ({
    read: () => storage.get(name + account),
    write: (value: unknown) => writeSync(name + account, value),
    writeAsync: (value: unknown) => write(name + account, value),
  }),
}));

describe('offline queue summaries', () => {
  it('saves a changed favorite without a queue edit and avoids rewriting an unchanged queue', () => {
    const queue = { manual: [], queue: [], history: [], autoplayQueue: [], playOrder: [], playedInCycle: [] };
    const state = { current: { trackId: 'song', albumId: null } };
    const client = {
      save: () => ({ version: 1, state, queue, pending: [], savedAt: 10 }) as unknown as SavedSession,
      getSnapshot: () => ({ session: state, queue }),
    } as unknown as SessionClient;
    const tracks = new TrackStore(vi.fn());
    const song = { id: 'song', title: 'Night', album: null, liked: false } as TrackSummary;
    tracks.prime([song]);
    const save = sessionSaver('profile', client, tracks);
    save();
    expect(loadSession('profile')?.tracks[0]?.liked).toBe(false);
    tracks.prime([{ ...song, liked: true }]);
    save();
    expect(loadSession('profile')?.tracks[0]?.liked).toBe(true);
    save();
    expect(write.mock.calls.filter(([key]) => key === 'sessionQueueprofile')).toHaveLength(2);
    save(true);
    expect(writeSync.mock.calls.filter(([key]) => key === 'sessionprofile')).toHaveLength(1);
  });
});
