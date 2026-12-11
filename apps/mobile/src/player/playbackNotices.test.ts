import { createInitialSession, splitSession, type SessionOutage } from '@squirmy/client-core';
import type { EntryFailure, JamInfo, QueueEntry } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createNoticeReporter } from './playbackNotices';
import { PlaybackStatusStore } from './playbackStatus';

const entry = (n: number, state: QueueEntry['state'] = 'preparing'): QueueEntry => ({ id: `e.${n}`, trackId: `t.${n}`, albumId: null, durationMs: 1000, state });

type Shape = { current?: QueueEntry | null; queue?: QueueEntry[]; playing?: boolean; outage?: SessionOutage | null; jam?: JamInfo };

function snapshot({ current = null, queue = [], playing = true, outage = null, jam }: Shape) {
  const { state, queue: half } = splitSession({ ...createInitialSession(), current, queue, playing, ...(jam ? { jam } : {}) });
  return { session: state, queue: half, connection: 'online' as const, outage };
}

function reporter(failures: Record<string, EntryFailure> = {}) {
  const status = { report: vi.fn(), resume: vi.fn() };
  const notices = createNoticeReporter({ failureOf: trackId => failures[trackId], titleOf: trackId => `Song ${trackId.slice(2)}`, status });
  return { status, update: (shape: Shape) => notices(snapshot(shape)) };
}

describe('createNoticeReporter', () => {
  it('says a picked song that couldn’t play couldn’t play, not that it was skipped, and keeps saying it', () => {
    const { status, update } = reporter({ 't.1': 'unavailable' });
    update({ current: entry(1), queue: [entry(2)], playing: true });
    update({ current: entry(1, 'failed'), queue: [entry(2)], playing: false });
    expect(status.report).toHaveBeenCalledTimes(1);
    expect(status.report).toHaveBeenCalledWith({ message: 'Couldn’t play “Song 1”', detail: 'It isn’t available.' }, { lasting: true, entryId: 'e.1' });
  });

  it('tells a skipped song for a few seconds', () => {
    const { status, update } = reporter({ 't.1': 'error' });
    update({ current: entry(1), queue: [entry(2)] });
    update({ current: entry(2) });
    expect(status.report).toHaveBeenCalledWith({ message: 'Couldn’t play “Song 1”', detail: 'Skipped.' });
  });

  it('lets go of a held song’s notice when playback moves to another song, though it stays paused', () => {
    const { status, update } = reporter({ 't.1': 'error' });
    update({ current: entry(1), queue: [entry(2)] });
    update({ current: entry(1, 'failed'), queue: [entry(2)], playing: false });
    status.resume.mockClear();
    update({ current: entry(1, 'failed'), queue: [entry(2)], playing: false });
    expect(status.resume).not.toHaveBeenCalled();
    update({ current: entry(2), playing: false });
    expect(status.resume).toHaveBeenCalledTimes(1);
  });

  it('keeps a stop’s notice until playback resumes', () => {
    const { status, update } = reporter();
    update({ current: entry(1), queue: [entry(2)] });
    update({ current: entry(1, 'failed'), queue: [entry(2)], playing: false, outage: { kind: 'outage', reason: null, trackId: 't.1' } });
    expect(status.report).toHaveBeenCalledWith({ message: 'Can’t load music right now', detail: 'Playback is paused.' }, { lasting: true, entryId: 'e.1' });
    status.resume.mockClear();
    update({ current: entry(1, 'failed'), queue: [entry(2)], playing: true, outage: { kind: 'outage', reason: null, trackId: 't.1' } });
    expect(status.resume).toHaveBeenCalled();
  });

  it('clears an externally reported lasting error when the current entry changes while paused', () => {
    const store = new PlaybackStatusStore();
    const notices = createNoticeReporter({ failureOf: () => undefined, titleOf: () => undefined, status: store });
    notices(snapshot({ current: entry(1, 'ready'), playing: false }));
    store.report({ message: 'Couldn’t play “Song 1”', detail: 'Stream failed' }, { lasting: true, entryId: 'e.1' });
    notices(snapshot({ current: entry(1, 'ready'), playing: false }));
    expect(store.current()?.message).toBe('Couldn’t play “Song 1”');
    notices(snapshot({ current: entry(2, 'ready'), playing: false }));
    expect(store.current()).toBeNull();
  });

  it('keeps a sit-out notice until the jam moves to another entry or ends', () => {
    const jam: JamInfo = { id: 'abcdefghijklmnopqrstuv', hostUserId: 'host', members: [], queuePolicy: 'everyone', startedAt: 1, role: 'member' };
    const store = new PlaybackStatusStore();
    const notices = createNoticeReporter({ failureOf: () => undefined, titleOf: () => undefined, status: store });
    notices(snapshot({ current: entry(1, 'ready'), playing: true, jam }));
    store.report({ message: '“Song 1” isn’t playing for you' }, { lasting: true, entryId: 'e.1', sitOut: true });
    notices(snapshot({ current: entry(1, 'ready'), playing: true, jam }));
    expect(store.current()?.message).toBe('“Song 1” isn’t playing for you');
    notices(snapshot({ current: entry(2, 'ready'), playing: true, jam }));
    expect(store.current()).toBeNull();
  });
});
