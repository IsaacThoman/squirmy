// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '../test/render';
import { entry, Playback, song, unavailable } from '../test/playback';
import { SessionClient } from '@squirmy/client-core';
import { COMMAND_TRACK_LIMIT, QUEUE_LIMIT } from '@squirmy/contracts';
import * as account from './account/AccountProvider';
import { beginPendingPlay } from './library/pending';
import * as downloads from './downloads/DownloadsProvider';
import { usePlaybackActions, useSessionRuntime } from './playback';
import * as audio from './player/engine';
import { playbackStatus } from './player/usePlaybackStatus';

afterEach(() => vi.restoreAllMocks());

async function player() {
  vi.spyOn(downloads, 'useAvailabilityNow').mockReturnValue({
    offline: false, viewer: null, fileAllowed: () => true, downloaded: () => false, canPlay: track => track.availability !== 'none',
  });
  const dispatch = vi.spyOn(SessionClient.prototype, 'dispatch').mockReturnValue('command-id');
  const report = vi.spyOn(playbackStatus, 'report').mockReturnValue(1);
  const { result } = await act(async () => renderHook(() => ({
    actions: usePlaybackActions(), runtime: useSessionRuntime(),
  }), { wrapper: Playback }));
  return { actions: result.current.actions, snapshot: result.current.runtime!.snapshot(), dispatch, report };
}

describe('mobile queue capacity', () => {
  it.each(['onPlay', 'onPause', 'onNext', 'onPrevious'] as const)('honors %s from system controls over an earlier pending selection', async action => {
    const api = {} as account.Api;
    vi.spyOn(account, 'useSignedInApi').mockReturnValue(api);
    const connect = vi.spyOn(audio, 'connectNowPlaying');
    const { dispatch } = await player();
    const waiting = beginPendingPlay(api);
    connect.mock.calls[0]![2][action]();
    expect(dispatch).toHaveBeenCalled();
    expect(waiting.aborted).toBe(true);
  });

  it('lets a queue edit coexist with a pending start while an explicit selection supersedes it', async () => {
    const api = {} as account.Api;
    vi.spyOn(account, 'useSignedInApi').mockReturnValue(api);
    const { actions } = await player();
    const waiting = beginPendingPlay(api);
    actions.enqueue([song], 'next');
    expect(waiting.aborted).toBe(false);
    actions.playTracks([song], { start: 0 });
    expect(waiting.aborted).toBe(true);
  });

  it.each(['local', 'remote', 'detached'])('checks the current %s queue at the time of the edit, after filtering unavailable songs', async mode => {
    const { actions, snapshot, dispatch, report } = await player();
    snapshot.isActiveDevice = mode !== 'remote';
    snapshot.session.activeDeviceId = mode === 'remote' ? 'laptop' : 'phone';
    snapshot.detached = mode === 'detached';
    snapshot.queue.manual = [entry(song)];
    snapshot.queue.queue = Array(QUEUE_LIMIT - 2).fill(entry(song));
    snapshot.queue.autoplayQueue = [entry(song)];
    snapshot.queue.history = [entry(song)];

    expect(actions.enqueue([unavailable], 'last')).toBeNull();
    expect(actions.enqueue([song, unavailable], 'last')).toBe('command-id');
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'enqueue', placement: 'last', tracks: [expect.objectContaining({ trackId: song.id })] }));
    expect(report).not.toHaveBeenCalled();

    // Adding the pair would exceed the cap by one. Don't send even a partial command.
    expect(actions.enqueue([song, song], 'next')).toBeNull();
    expect(dispatch).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Not enough room in the queue' }));
  });

  it('never advances or removes a different entry when the first step cannot fit', async () => {
    const { actions, snapshot, dispatch } = await player();
    snapshot.queue.queue = Array(QUEUE_LIMIT).fill(entry(song));
    expect(actions.playNow(song)).toBeNull();
    expect(actions.promote(entry(song), song, true)).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('rejects a single oversized command before parsing, even in an empty queue', async () => {
    const { actions, dispatch, report } = await player();
    expect(actions.enqueue(Array(COMMAND_TRACK_LIMIT + 1).fill(song), 'last')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'Too many songs to queue at once' }));
  });

  it.each([false, true])('limits a collection after filtering unavailable songs (shuffle %s)', async shuffle => {
    const { actions, dispatch } = await player();
    const last = { ...song, id: 'last-eligible' };
    actions.playTracks([unavailable, ...Array(COMMAND_TRACK_LIMIT - 1).fill(song), last, song], { shuffle });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: 'playTracks', shuffle, startIndex: shuffle ? undefined : 0,
      tracks: expect.arrayContaining([expect.objectContaining({ trackId: last.id })]),
    }));
    const command = dispatch.mock.calls[0]![0];
    if (command.type === 'playTracks') expect(command.tracks).toHaveLength(COMMAND_TRACK_LIMIT);
  });

  it('keeps the selected song when a long collection needs a shorter play command', async () => {
    const { actions, dispatch } = await player();
    const selected = { ...song, id: 'selected' };
    actions.playTracks([...Array(COMMAND_TRACK_LIMIT).fill(song), selected, song], { start: COMMAND_TRACK_LIMIT });
    const command = dispatch.mock.calls[0]![0];
    expect(command.type).toBe('playTracks');
    if (command.type !== 'playTracks') return;
    expect(command.tracks).toHaveLength(COMMAND_TRACK_LIMIT);
    expect(command.tracks[command.startIndex!]?.trackId).toBe(selected.id);
    expect(command.tracks.at(-1)?.trackId).toBe(song.id);
  });

  it('continues the selected song at the end of a long list without sending an oversized command', async () => {
    const { actions, dispatch, snapshot } = await player();
    snapshot.session.current = entry(song);
    const other = { ...song, id: 'other' };
    const tracks = [...Array(COMMAND_TRACK_LIMIT).fill(other), song, unavailable, other];
    actions.continueFrom(tracks, COMMAND_TRACK_LIMIT, { type: 'liked', id: null, title: 'Liked Songs' });
    const command = dispatch.mock.calls[0]![0];
    expect(command.type).toBe('continueFrom');
    if (command.type !== 'continueFrom') return;
    expect(command.tracks).toHaveLength(COMMAND_TRACK_LIMIT);
    expect(command.tracks[command.index]?.trackId).toBe(song.id);
    expect(command.tracks.at(-1)?.trackId).toBe(other.id);
  });

  it('keeps the host permission restriction ahead of capacity feedback', async () => {
    const { actions, snapshot, dispatch, report } = await player();
    snapshot.session.jam = { role: 'member', queuePolicy: 'host', members: [], startedAt: 0, hostUserId: 'host', id: 'listening-together' };
    snapshot.queue.manual = Array(QUEUE_LIMIT).fill(entry(song));
    expect(actions.enqueue([song], 'last')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });
});
