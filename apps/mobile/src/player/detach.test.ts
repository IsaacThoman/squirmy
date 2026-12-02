import type { DeviceInfo, QueueEntry } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { detachedHeader, hasQueueToBring, moveFailure, separateRows } from './detach';

const entry: QueueEntry = { id: 'e1', trackId: 't1', albumId: null, durationMs: 1, state: 'ready' };

describe('moveFailure', () => {
  it('words each refusal as the spec does', () => {
    expect(moveFailure('detach', 'offline')).toBe('Can’t do that while offline.');
    expect(moveFailure('detach', 'too_many_detached')).toBe('Eight devices are already playing separately. Re-attach one first.');
    expect(moveFailure('detach', 'timeout')).toBe('Couldn’t play separately. Try again.');
    expect(moveFailure('detach', 'cannot_play')).toBe('Couldn’t play separately.');
    expect(moveFailure('attach', 'disconnected')).toBe('Couldn’t rejoin. Try again.');
    expect(moveFailure('attach', 'offline')).toBe('Can’t do that while offline.');
  });
});

describe('detachedHeader', () => {
  const song = { title: 'Roygbiv', artistCredit: 'Boards of Canada' };

  it('says the phone plays on its own without claiming it is playing', () => {
    expect(detachedHeader(song, true)).toEqual({ title: 'Only on this device', subtitle: 'Roygbiv · Boards of Canada' });
    expect(detachedHeader(song, false)).toEqual({ title: 'Only on this device', subtitle: 'Paused · Roygbiv · Boards of Canada' });
    expect(detachedHeader(undefined, false)).toEqual({ title: 'Only on this device', subtitle: 'Nothing playing' });
  });
});

describe('hasQueueToBring', () => {
  it('is false only with no current entry and an empty queue', () => {
    expect(hasQueueToBring({ current: null }, { manual: [], queue: [] })).toBe(false);
    expect(hasQueueToBring({ current: entry }, { manual: [], queue: [] })).toBe(true);
    expect(hasQueueToBring({ current: null }, { manual: [], queue: [entry] })).toBe(true);
    expect(hasQueueToBring({ current: null }, { manual: [entry], queue: [] })).toBe(true);
  });
});

describe('separateRows', () => {
  const devices: DeviceInfo[] = [
    { id: 'phone', name: 'This phone', kind: 'ios', canPlay: false, isActive: false, isCurrent: false, lastSeenAt: 0, detached: { playing: true, trackId: 't1', albumId: null } },
    { id: 'kitchen', name: 'Kitchen', kind: 'web', canPlay: false, isActive: false, isCurrent: false, lastSeenAt: 0, detached: { playing: false, trackId: 't2', albumId: 'a2' } },
    { id: 'tablet', name: 'Tablet', kind: 'ios', canPlay: false, isActive: false, isCurrent: false, lastSeenAt: 0, detached: { playing: false, trackId: null, albumId: null } },
    { id: 'laptop', name: 'Laptop', kind: 'web', canPlay: true, isActive: true, isCurrent: false, lastSeenAt: 0 },
  ];
  const titles: Record<string, string> = { t1: 'One', t2: 'Two' };

  it('lists the other detached devices with what they play', () => {
    expect(separateRows(devices, 'phone', trackId => titles[trackId])).toEqual([
      { id: 'kitchen', name: 'Kitchen', icon: 'laptopcomputer', subtitle: 'Two · Paused' },
      { id: 'tablet', name: 'Tablet', icon: 'iphone', subtitle: 'Nothing playing' },
    ]);
  });

  it('includes this phone’s group on a device that is not detached', () => {
    expect(separateRows(devices, 'laptop', trackId => titles[trackId]).map(row => row.subtitle)).toEqual(['One', 'Two · Paused', 'Nothing playing']);
  });
});
