// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '../test/render';
import { entry, Playback, setOffline, song } from '../test/playback';
import * as nowPlaying from '../modules/now-playing';
import * as core from '@squirmy/client-core';
import * as socket from '@squirmy/client-core/socket';
import type { PlaybackDescriptor, SessionQueue, SessionState, TrackSummary } from '@squirmy/contracts';
import { useRealtime } from './data/realtime';
import * as downloads from './downloads/DownloadsProvider';
import { canPlay } from './downloads/model';
import { usePlaybackActions, useSessionRuntime } from './playback';
import * as audio from './player/engine';
import { playbackStatus } from './player/usePlaybackStatus';
import * as streaming from './streamingCache/context';

afterEach(() => vi.restoreAllMocks());

const download: TrackSummary = { ...song, album: null, id: '00000000-0000-4000-8000-000000000001', availability: 'remote' };
const cached: TrackSummary = { ...song, album: null, id: '00000000-0000-4000-8000-000000000002', availability: 'on_demand' };

function file(trackId: string, url: string): PlaybackDescriptor {
  return {
    trackId, albumId: null, fileId: trackId, url, expiresAt: '2100-01-01T00:00:00.000Z', durationMs: song.durationMs,
    profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100,
    bitDepth: 16, bytes: 1000, normalization: null, transcodeReason: null, timing: null,
    source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 1000, versionId: null },
  };
}

async function player(initial: Partial<SessionState & SessionQueue> = {}, allowed = (_id: string, _viewer: core.Viewer) => true, connecting = false) {
  // Exercise the real client and resolver before hello, with in-memory audio.
  const { SessionClient } = await vi.importActual<typeof core>('@squirmy/client-core');
  let session!: core.SessionClient;
  let output!: core.SessionPlayer;
  vi.spyOn(core, 'SessionClient').mockImplementation(function (options: core.SessionClientOptions) {
    const snapshot = core.splitSession({ ...core.createInitialSession(), ...initial });
    output = options.player!;
    session = new SessionClient({ ...options, restore: { ...snapshot, pending: [], version: 1, savedAt: Date.now() } });
    return session;
  });
  const unsubscribe = () => () => {};
  vi.spyOn(socket, 'createSocketTransport').mockReturnValue({
    isConnected: () => connecting, on: unsubscribe, onConnectionChange: unsubscribe, request: vi.fn(), report: vi.fn(), signal: vi.fn(),
  });
  const engine = Object.assign(new core.FakeEngine(), {
    canBoost: true, limiter: true, holdAudioSession: vi.fn(), isTryingToPlay: () => false,
  });
  vi.spyOn(audio, 'createPlayerEngine').mockReturnValue(engine);
  const isDownloaded = (id: string) => id === download.id;
  const has = (id: string) => id === cached.id;
  vi.mocked(vi.spyOn(downloads, 'useDownloadManager'), { partial: true }).mockReturnValue({
    isDownloaded, onFilesChanged: unsubscribe,
    playback: (id: string) => isDownloaded(id) ? file(id, 'file:///download.flac') : null,
  });
  vi.mocked(vi.spyOn(streaming, 'useStreamingCache'), { partial: true }).mockReturnValue({
    has, onFilesChanged: unsubscribe, setOutlook: vi.fn(),
    // Before hello the cached copy is below the requested streaming quality.
    playback: (id: string, _quality, any) => has(id) && (!connecting || any) ? file(id, 'file:///cache.flac') : null,
  });
  let viewer: core.Viewer = { role: 'member', canAcquire: false, allowsExplicit: false, blockedArtistIds: ['blocked'] };
  const fileAllowed = (id: string) => allowed(id, viewer);
  const onDevice = (id: string) => (isDownloaded(id) || has(id)) && fileAllowed(id);
  setOffline(true);
  vi.spyOn(downloads, 'useAvailabilityNow').mockImplementation(function useAvailability() {
    const { offline } = useRealtime();
    return { offline, viewer, fileAllowed, downloaded: isDownloaded, canPlay: track => canPlay(track, { offline, onDevice, viewer }) };
  });
  const { result, rerender } = await act(async () => renderHook(() => ({
    actions: usePlaybackActions(), runtime: useSessionRuntime(),
  }), { wrapper: Playback }));
  const updateViewer = async (change: Partial<core.Viewer>) => {
    viewer = { ...viewer, ...change };
    await act(async () => rerender());
  };
  return { engine, actions: result.current.actions, snapshot: result.current.runtime!.snapshot, session, output, updateViewer };
}

it.each([true, false])('restores a download with the current route’s gain before the first volume event (controllable = %s)', async controllable => {
  let available = !controllable;
  const volume = {
    refreshAvailability: async () => { await Promise.resolve(); available = controllable; },
    isAvailable: () => available,
    getVolume: () => 0.625,
    setVolume: vi.fn(),
    addListener: () => ({ remove: vi.fn() }),
  };
  vi.spyOn(nowPlaying, 'SystemVolume', 'get').mockReturnValue(volume);
  const { engine, snapshot } = await player({ current: entry(download), activeDeviceId: 'phone', volumes: { phone: 0.5 } });
  expect(engine.loaded?.gain).toBe(controllable ? 1 : 0.5);
  expect(snapshot().session.volumes.phone).toBe(controllable ? 0.625 : 0.5);
  expect(volume.setVolume).not.toHaveBeenCalled();
});

it('starts a downloaded provider holding and advances to cached on-demand audio without a server', async () => {
  const { actions, engine, snapshot } = await player();
  await act(async () => actions.playTracks([song, download, cached]));
  expect(snapshot().session.current).toMatchObject({ trackId: download.id, state: 'ready' });
  expect(engine.loaded?.url).toBe('file:///download.flac');
  expect(engine.getStatus().state).toBe('playing');
  await act(async () => engine.finish());
  expect(engine.loaded?.url).toBe('file:///cache.flac');
  expect(engine.getStatus().state).toBe('playing');
});

it('keeps local files ready when continuing a list, playing next or adding to the queue', async () => {
  const { actions, snapshot, engine } = await player();
  await act(async () => actions.playTracks([download]));
  actions.continueFrom([download, song, cached], 0, { type: 'liked', id: null, title: 'Liked Songs' });
  const [next] = snapshot().queue.queue;
  expect(next).toMatchObject({ trackId: cached.id, state: 'ready' });
  actions.promote(next!, cached, true);
  actions.enqueue([download], 'last');
  expect(snapshot().queue.manual.map(entry => [entry.trackId, entry.state])).toEqual([[cached.id, 'ready'], [download.id, 'ready']]);
  await act(async () => engine.finish());
  expect(engine.loaded?.url).toBe('file:///cache.flac');
});

it('skips blocked, explicit and absent tracks while playing local files', async () => {
  const { actions, engine, snapshot } = await player();
  const blocked = { ...download, blocked: true };
  const byBlockedArtist = { ...download, artists: [{ id: 'blocked', name: 'Artist' }] };
  const explicit = { ...download, explicit: true };
  const excluded = [blocked, byBlockedArtist, explicit, song];
  for (const track of excluded) expect(actions.playNow(track)).toBeNull();
  await act(async () => actions.playTracks([cached, ...excluded, cached]));
  expect(snapshot().queue.queue.map(entry => [entry.trackId, entry.blocked])).toEqual([
    [blocked.id, true], [byBlockedArtist.id, true], [cached.id, undefined],
  ]);
  await act(async () => engine.finish());
  expect(engine.loaded?.url).toBe('file:///cache.flac');
});

it.each(['artist', 'explicit'])('disarms a buffered file when the %s restriction changes before the queue refreshes', async reason => {
  const next = { ...cached, artists: [{ id: 'next-artist', name: 'Next' }], explicit: reason === 'explicit' };
  const { actions, engine, updateViewer } = await player({}, (id, viewer) =>
    id !== next.id || (!core.isTrackBlocked(next, viewer) && !core.explicitBlocked(next, viewer)));
  await updateViewer({ allowsExplicit: true });
  await act(async () => actions.playTracks([download, next]));
  expect(engine.preloaded?.url).toBe('file:///cache.flac');
  await updateViewer(reason === 'artist' ? { blockedArtistIds: ['next-artist'] } : { allowsExplicit: false });
  expect(engine.preloaded).toBeNull();
  expect(engine.loaded?.url).toBe('file:///download.flac');
  expect(engine.getStatus().state).toBe('playing');
  await updateViewer({ blockedArtistIds: [], allowsExplicit: true });
  expect(engine.preloaded?.url).toBe('file:///cache.flac');
});

it('keeps provider and format preparation when the app comes back online', async () => {
  const { actions, snapshot, engine } = await player();
  await act(async () => setOffline(false));
  actions.playTracks([download, cached]);
  expect(snapshot().session.current?.state).toBe('preparing');
  expect(snapshot().queue.queue[0]?.state).toBe('preparing');
  const available = { ...download, availability: 'server' } as const;
  actions.playTracks([available], { prepare: true });
  expect(snapshot().session.current?.state).toBe('preparing');
  expect(engine.loaded).toBeNull();
  await act(async () => actions.playTracks([available]));
  expect(engine.loaded?.url).toBe('file:///download.flac');
});

it('opens the current file without another tap when the connection drops during preparation', async () => {
  const { actions, snapshot, engine } = await player();
  await act(async () => setOffline(false));
  actions.playTracks([download]);
  expect(snapshot().session.current?.state).toBe('preparing');
  const before = snapshot().session.current!.id;
  await act(async () => setOffline(true));
  expect(snapshot().session).toMatchObject({ playing: true, stalled: false, current: { id: before, state: 'ready' } });
  expect(engine.loaded?.url).toBe('file:///download.flac');
  expect(actions.restartIfCurrent(download.id)).toBe(true);
});

it.each([true, false])('plays preparing queue entries and resumes on-device audio before hello (offline: %s)', async offline => {
  const target = entry(cached, 'preparing');
  const { actions, snapshot, engine, session } = await player({
    activeDeviceId: 'laptop-01', current: entry(download, 'preparing'), queue: [target, entry(song)], stalled: true,
  }, undefined, !offline);
  await act(async () => setOffline(offline));
  expect(snapshot().connection).toBe(offline ? 'offline' : 'connecting');
  await act(async () => { expect(actions.resumeHere()).toBe(true); });
  expect(engine.getStatus()).toMatchObject({ state: 'playing', entryId: entry(download).id });
  await act(async () => { expect(actions.playQueueEntryHere(target.id, cached)).toBe(true); });
  expect(engine.getStatus()).toMatchObject({ state: 'playing', entryId: target.id });
  expect(engine.loaded?.url).toBe('file:///cache.flac');
  expect(snapshot().queue.queue).toEqual([entry(song)]);
  expect(session.save().queue.queue[0]?.state).toBe('preparing');
  expect(session.save().pending.map(item => item.command.type)).toEqual(['play', 'playQueueEntry']);
});

it('opens the file for a new local selection before offline mode has engaged', async () => {
  const { actions, engine } = await player({}, undefined, true);
  await act(async () => setOffline(false));
  await act(async () => { expect(actions.playHere([download], { prepare: true })).toBe(true); });
  expect(engine.loaded?.url).toBe('file:///download.flac');
  expect(engine.getStatus().state).toBe('playing');
});

it.each(['blocked', 'failed', 'disallowed', 'missing'])('refuses a %s queue entry and an unusable resume without sending a command', async reason => {
  const track = reason === 'missing' ? song : download;
  const target = { ...entry(track, reason === 'failed' ? 'failed' : 'preparing'), blocked: reason === 'blocked' };
  const { actions, session, engine } = await player({
    current: { ...target, id: 'current' }, queue: [target], activeDeviceId: 'laptop-01',
  }, () => reason !== 'disallowed');
  expect(actions.playQueueEntryHere(target.id, track)).toBe(false);
  expect(actions.resumeHere()).toBe(false);
  expect(session.save().pending).toEqual([]);
  expect(engine.loaded).toBeNull();
});

it('skips a forbidden file, then wraps to a cached entry in repeat all ahead of autoplay', async () => {
  const target = entry(cached, 'preparing');
  const { actions, snapshot, engine } = await player({
    current: entry(song), activeDeviceId: 'phone', repeat: 'all', playedInCycle: [target],
    queue: [entry(download, 'preparing')], autoplayQueue: [{ ...entry(cached), id: 'autoplay' }],
  }, id => id !== download.id);
  await act(async () => { actions.play(); actions.next(); });
  expect(snapshot().session.current?.id).toBe(target.id);
  expect(engine.getStatus()).toMatchObject({ state: 'playing', entryId: target.id });
});

it('leaves the source playing when a silent receiver fails to decode the same entry', async () => {
  const current = entry(download);
  const { engine, session, snapshot, output } = await player({
    current, activeDeviceId: 'laptop-01', playing: true, queue: [entry(cached)],
  });
  const report = vi.spyOn(playbackStatus, 'report');
  engine.load({ entryId: current.id, startMs: 0, url: 'file:///download.flac', autoplay: false, gain: 0 });
  engine.fail('decode failure');
  output.onLoadError?.(current, new Error('refusal'), false);
  expect(snapshot().session).toMatchObject({ current, playing: true, activeDeviceId: 'laptop-01' });
  expect(session.save().pending).toEqual([]);
  expect(report).not.toHaveBeenCalled();
});

it('still pauses a local output that cannot decode its own download', async () => {
  const { actions, engine, snapshot } = await player();
  await act(async () => { actions.playHere([download]); });
  expect(engine.getStatus().state).toBe('playing');
  await act(async () => engine.fail('decode failure'));
  expect(snapshot().session.playing).toBe(false);
  expect(playbackStatus.current()?.message).toBe('decode failure');
});

it('does not suppress the next offline notice after a transient network skip', async () => {
  const current = entry(song);
  const { output, actions, snapshot } = await player({
    activeDeviceId: 'phone', current, queue: [entry(download), { ...entry(song, 'preparing'), id: 'lost' }, entry(cached)],
  });
  await act(async () => setOffline(false));
  const report = vi.spyOn(playbackStatus, 'report');
  await act(async () => {
    actions.play();
    output.onLoadError?.(current, new core.ApiError(0, 'network_error', 'unreachable'), true);
  });
  expect(snapshot().session.current?.trackId).toBe(download.id);
  await act(async () => setOffline(true));
  await act(async () => actions.next());
  expect(snapshot().session.current?.trackId).toBe(cached.id);
  expect(report.mock.calls.filter(([notice]) => notice.message.startsWith('Skipped songs'))).toHaveLength(2);
});

it('does not offer a local file to another output, but can start it explicitly on this phone', async () => {
  const { actions, snapshot, engine } = await player({ activeDeviceId: 'laptop-01' });
  actions.playTracks([download]);
  expect(snapshot().session.current?.state).toBe('preparing');
  expect(engine.loaded).toBeNull();
  await act(async () => { actions.playHere([download]); });
  expect(engine.loaded?.url).toBe('file:///download.flac');
});
