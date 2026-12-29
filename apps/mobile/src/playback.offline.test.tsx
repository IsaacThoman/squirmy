// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '../test/render';
import { entry, Playback, setOffline, song } from '../test/playback';
import * as nowPlaying from '../modules/now-playing';
import * as core from '@squirmy/client-core';
import * as socket from '@squirmy/client-core/socket';
import type { PlaybackDescriptor, SessionState, TrackSummary } from '@squirmy/contracts';
import { useRealtime } from './data/realtime';
import * as downloads from './downloads/DownloadsProvider';
import { canPlay } from './downloads/model';
import { usePlaybackActions, useSessionRuntime } from './playback';
import * as audio from './player/engine';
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

async function player(initial: Partial<SessionState> = {}) {
  // Exercise the real client and resolver with a disconnected transport and in-memory audio.
  const { SessionClient } = await vi.importActual<typeof core>('@squirmy/client-core');
  vi.spyOn(core, 'SessionClient').mockImplementation(function (options: core.SessionClientOptions) {
    const snapshot = core.splitSession({ ...core.createInitialSession(), ...initial });
    return new SessionClient({ ...options, restore: { ...snapshot, pending: [], version: 1, savedAt: Date.now() } });
  });
  const unsubscribe = () => () => {};
  vi.spyOn(socket, 'createSocketTransport').mockReturnValue({
    isConnected: () => false, on: unsubscribe, onConnectionChange: unsubscribe, request: vi.fn(), report: vi.fn(), signal: vi.fn(),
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
    playback: (id: string) => has(id) ? file(id, 'file:///cache.flac') : null,
  });
  const viewer: core.Viewer = { role: 'member', canAcquire: false, allowsExplicit: false, blockedArtistIds: ['blocked'] };
  const onDevice = (id: string) => isDownloaded(id) || has(id);
  setOffline(true);
  vi.spyOn(downloads, 'useAvailabilityNow').mockImplementation(function useAvailability() {
    const { offline } = useRealtime();
    return { offline, viewer, fileAllowed: () => true, downloaded: isDownloaded, canPlay: track => canPlay(track, { offline, onDevice, viewer }) };
  });
  const { result } = await act(async () => renderHook(() => ({
    actions: usePlaybackActions(), runtime: useSessionRuntime(),
  }), { wrapper: Playback }));
  return { engine, actions: result.current.actions, snapshot: result.current.runtime!.snapshot };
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

it('reopens the local file when a song is tapped after losing connection during preparation', async () => {
  const { actions, snapshot, engine } = await player();
  await act(async () => setOffline(false));
  actions.playTracks([download]);
  expect(snapshot().session.current?.state).toBe('preparing');
  await act(async () => setOffline(true));
  expect(actions.restartIfCurrent(download.id)).toBe(false);
  await act(async () => actions.playTracks([download]));
  expect(engine.loaded?.url).toBe('file:///download.flac');
  expect(actions.restartIfCurrent(download.id)).toBe(true);
});

it('does not offer a local file to another output, but can start it explicitly on this phone', async () => {
  const { actions, snapshot, engine } = await player({ activeDeviceId: 'laptop-01' });
  actions.playTracks([download]);
  expect(snapshot().session.current?.state).toBe('preparing');
  expect(engine.loaded).toBeNull();
  await act(async () => { actions.playHere([download]); });
  expect(engine.loaded?.url).toBe('file:///download.flac');
});
