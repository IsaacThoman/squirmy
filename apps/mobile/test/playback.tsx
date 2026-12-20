import { createInitialSession, splitSession } from '@squirmy/client-core';
import type { JamAck, JamRequest, QueueEntry, SessionCommand, SessionState, TrackSummary } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, useSyncExternalStore, type PropsWithChildren } from 'react';
import { beforeEach, vi } from 'vitest';
import { canPlay } from '../src/downloads/model';
import { PlaybackProvider } from '../src/playback';

export const song: TrackSummary = {
  id: 'remote', title: 'Harbor Lights', artistCredit: 'Pale Fruit', artists: [{ id: 'artist', name: 'Pale Fruit' }],
  album: { id: 'album', title: 'Nightfall', artwork: null }, durationMs: 120000, mbid: null, disc: 1, position: 1,
  availability: 'server', liked: false, explicit: false, hasLyrics: false, inLibrary: true, rating: null, blocked: false,
};
export const downloaded = { ...song, id: 'downloaded', title: 'First Light' };
export const unavailable: TrackSummary = { ...song, id: 'unavailable', availability: 'none' };
function findTrack(id?: string) { return [song, downloaded, unavailable].find(track => track.id === id); }
export const entry = (track: TrackSummary, state: QueueEntry['state'] = 'ready'): QueueEntry => ({
  id: 'entry-' + track.id, trackId: track.id, albumId: track.album?.id ?? null, durationMs: track.durationMs, state,
});

function initial() {
  const { state, queue } = splitSession(createInitialSession());
  const session: SessionState = { ...state, current: entry(song) };
  return { session, queue, canSetSleepTimer: true, canSetRate: true, canJam: true, detached: false,
    isActiveDevice: true, connection: 'online', devices: [], outage: null, signal: null };
}
export const jamRequest = vi.fn<(request: JamRequest) => Promise<JamAck>>();
let snapshot = initial();
const sessionListeners = new Set<() => void>();
export function changeSession(patch: Partial<SessionState>) {
  snapshot = { ...snapshot, session: { ...snapshot.session, ...patch } };
  for (const listener of sessionListeners) listener();
}
const networkListeners = new Set<() => void>();
let offline = false;
export function setOffline(value: boolean) {
  offline = value;
  for (const listener of networkListeners) listener();
}
function subscribe(listeners: Set<() => void>, change: () => void) {
  listeners.add(change);
  return () => { listeners.delete(change); };
}
const followNetwork = (change: () => void) => subscribe(networkListeners, change);
const useOffline = () => useSyncExternalStore(followNetwork, () => offline);
const socket = {};
function nothing() {}
function unsubscribe() { return nothing; }

vi.mock('@squirmy/client-core', async original => ({
  ...await original<typeof import('@squirmy/client-core')>(),
  // Feed the provider session snapshots without starting a socket or an audio device.
  SessionClient: class {
    jam = jamRequest;
    getSnapshot = () => snapshot;
    subscribe = (change: () => void) => subscribe(sessionListeners, change);
    dispatch(command: SessionCommand) {
      if (command.type === 'pause') changeSession({ playing: false });
    }
    serverNow = () => Date.now();
    getPositionMs = () => 0;
    failureOf = () => undefined;
    start = nothing;
    dispose = nothing;
  },
}));
vi.mock('expo-network', () => ({
  useNetworkState: () => ({ type: 'wifi' }),
  getNetworkStateAsync: async () => ({ type: 'wifi' }),
  addNetworkStateListener: () => ({ remove() {} }),
  NetworkStateType: { WIFI: 'wifi', CELLULAR: 'cellular' },
}));
vi.mock('../src/data/realtime', () => ({ useRealtime: () => ({ socket, offline: useOffline(), setPlayingHere: nothing }) }));
vi.mock('../src/account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn' } }),
  useAccountKey: () => 'account', useServerUrl: () => 'https://music.example', useSignedInApi: () => ({}),
}));
vi.mock('../src/account/storage', () => ({ clientDevice: async () => ({ id: 'phone', kind: 'ios', name: 'Phone' }) }));
vi.mock('../src/data/library', () => ({
  useLibraryActions: () => ({}), useLikeChanges: () => null, useTrackStore: () => ({ get: findTrack, subscribe: unsubscribe }), useTrack: findTrack,
}));
vi.mock('../src/data/queries', () => ({ useUserSettings: () => ({}) }));
vi.mock('../src/downloads/DownloadsProvider', () => {
  const isDownloaded = (id: string) => id === downloaded.id;
  const downloads = { isDownloaded, onFilesChanged: unsubscribe };
  return {
    useDownloadManager: () => downloads, useAvailabilityNow: () => null,
    useCanPlay: (track?: TrackSummary) => {
      const offline = useOffline();
      return !!track && canPlay(track, { offline, onDevice: isDownloaded, viewer: null });
    },
  };
});
vi.mock('../src/player/engine', () => ({
  startEngine: async () => true, connectAudioSession: unsubscribe,
  createPlayerEngine: () => ({ getStatus: () => ({ state: 'idle' }), subscribe: unsubscribe, holdAudioSession: nothing, isTryingToPlay: () => false }),
  connectNowPlaying: () => ({ hold: nothing, disconnect: nothing }),
  supportedCodecs: () => new Set(['flac', 'aac', 'mp3']),
}));
vi.mock('../src/player/engine/launchCheck', () => ({ runLaunchCheck: () => {} }));
vi.mock('../src/data/accountStorage', () => ({ accountItem: () => ({ read: () => null, writeAsync: () => {} }) }));
vi.mock('../src/player/engine/output', () => ({ followOutputSettings: unsubscribe }));
vi.mock('../src/player/savedSession', () => ({ loadSession: () => null, sessionSaver: unsubscribe }));
vi.mock('../src/carplay/bridge', () => ({ getCarPlayState: () => ({ connected: false }), subscribeCarPlay: unsubscribe }));
vi.mock('../modules/audio-engine', () => ({ default: null }));
vi.mock('../modules/now-playing', () => ({ default: null, SystemVolume: null }));
vi.mock('../src/dialog', () => ({}));

beforeEach(() => {
  jamRequest.mockReset();
  snapshot = initial();
  offline = false;
});

export function Playback({ children }: PropsWithChildren) {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}><PlaybackProvider>{children}</PlaybackProvider></QueryClientProvider>;
}
