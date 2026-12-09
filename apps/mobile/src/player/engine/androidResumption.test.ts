import { createInitialSession, type SessionClientSnapshot } from '@squirmy/client-core';
import { expect, it, vi } from 'vitest';
import { track } from '../../library-store/testRows';
import { followRecentSession } from './androidResumption';

it('publishes the first restored clock with its song, follows seeks and removes a transferred session', () => {
  const song = track('1', null);
  const entry = { id: 'entry', trackId: song.id, albumId: null, durationMs: song.durationMs, state: 'ready' as const };
  const snapshot: Pick<SessionClientSnapshot, 'connection' | 'session' | 'isActiveDevice'> = {
    connection: 'connecting', session: createInitialSession(), isActiveDevice: false,
  };
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const publish = () => listeners.forEach(listener => listener());
  const get = vi.fn((): typeof song | undefined => undefined);
  const setRecentItem = vi.fn();
  const stop = followRecentSession({ setRecentItem }, 'account', { getSnapshot: () => snapshot, subscribe }, { subscribe, get },
    (_, track) => ({ title: track.title, durationMs: track.durationMs }));
  expect(setRecentItem).not.toHaveBeenCalled();
  snapshot.session = { ...snapshot.session, current: entry, positionMs: 2300 };
  publish();
  expect(setRecentItem).not.toHaveBeenCalled();
  get.mockReturnValue(song);
  publish();
  expect(setRecentItem).toHaveBeenCalledExactlyOnceWith('account', entry.id, { title: song.title, durationMs: song.durationMs }, 2300);
  publish();
  expect(setRecentItem).toHaveBeenCalledTimes(1);
  snapshot.session.positionMs = 100;
  publish();
  expect(setRecentItem.mock.lastCall?.at(-1)).toBe(100);
  snapshot.connection = 'online';
  snapshot.session.current = { ...entry, id: 'new entry', trackId: 'unfetched' };
  get.mockReturnValue(undefined);
  publish();
  expect(setRecentItem).toHaveBeenLastCalledWith('account', 'new entry', null, 100);
  snapshot.session.activeDeviceId = 'another phone';
  publish();
  expect(setRecentItem).toHaveBeenLastCalledWith('account', null, null, 0);
  stop();
  expect(listeners.size).toBe(0);
});
