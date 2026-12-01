import type { PlayerEngine } from '@squirmy/client-core';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { Platform } from 'react-native';
import NativeAudio, { type NativeEqualizer } from '../../../modules/audio-engine';
import NowPlaying, { type AudioOutput } from '../../../modules/now-playing';
import { playbackRequestFor, type PlaybackRequest } from '../session';
import { ExpoAudioEngine, type ExpoAudioEngineOptions } from './ExpoAudioEngine';
import { NativeEngine } from './NativeEngine';
import { storedEngine, type PlaybackEngineKind } from './setting';

export { ExpoAudioEngine } from './ExpoAudioEngine';
export { NativeEngine } from './NativeEngine';
export { connectNowPlaying, type NowPlayingItem, type RemoteControls } from './nowPlaying';

/** What the app asks of either engine beyond the `PlayerEngine` contract. */
export type AppEngine = PlayerEngine & {
  /** Its gain can turn a song up (`SessionPlayer.canBoost`). */
  readonly canBoost: boolean;
  /** It limits true peaks after the gain (`SessionPlayer.limiter`). */
  readonly limiter: boolean;
  holdAudioSession(hold: boolean): void;
  isTryingToPlay(): boolean;
  dispose?(): void;
  /** The native engine's equalizer; the classic engine has none. */
  readonly equalizer?: boolean;
  setEqualizer?(curve: NativeEqualizer | null): void;
  /** The native engine's crossfade, which can follow the songs' outro and intro (Smart transitions); the classic engine has none. */
  readonly crossfade?: boolean;
  setCrossfade?(seconds: number): void;
  setSmartTransitions?(on: boolean): void;
};

/** Native playback reports position this often, in milliseconds. */
const updateIntervalMs = 250;

let audioMode: Promise<void> | undefined;

/**
 * Asks once for background playback in silent mode. A refusal (another app holding the
 * audio session at launch) is asked again with the next player, instead of leaving the
 * whole run without background audio.
 */
function ensureAudioMode(): void {
  audioMode ??= setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: true,
    interruptionMode: 'doNotMix',
    allowsRecording: false,
  }).catch((error: unknown) => {
    audioMode = undefined;
    console.warn('Couldn’t set the audio mode; trying again with the next track.', error);
  });
}

let running: PlaybackEngineKind | undefined;
let started: Promise<PlaybackEngineKind> | undefined;
/** `startEngine` has decided: `running` is final. */
let settled = false;

/**
 * The engine this run of the app plays with, decided once: the setting applies from the next
 * launch, and `native` only when this build has the native engine and it starts. Starts it
 * (`startEngine`); until that is done it says `native` for a native engine still starting. The
 * streaming cache follows it too, since the native engine keeps what it streams.
 */
export function runningEngine(): PlaybackEngineKind {
  void startEngine();
  return running ?? 'classic';
}

/**
 * Starts this run's engine, once, and resolves to the engine that plays: `classic` when the
 * build has no native engine or it does not start. The native engine is made off the
 * JavaScript thread (`start`): making it sets up the audio output and asks iOS for the route,
 * which held up JavaScript for 50 to 135 ms at sign-in (bench simulator) when it was made there.
 */
export function startEngine(): Promise<PlaybackEngineKind> {
  started ??= start();
  return started;
}

function start(): Promise<PlaybackEngineKind> {
  const native = storedEngine() === 'native' ? NativeAudio : null;
  if (!native) {
    if (storedEngine() === 'native') console.info('[engine] this build has no native engine; playing with the classic one');
    running = 'classic';
    settled = true;
    return Promise.resolve('classic');
  }
  running = 'native';
  return new Promise<void>(resolve => resolve(native.start())).then((): PlaybackEngineKind => 'native', (error: unknown) => {
    console.warn('[engine] the native engine didn’t start; playing with the classic one', error);
    running = 'classic';
    return running;
  }).finally(() => {
    settled = true;
  });
}

let request: PlaybackRequest | undefined;

/**
 * What `/tracks/:id/playback` asks for while this run's engine plays (`playbackRequestFor`),
 * decided once `startEngine` has decided the engine.
 */
export function playbackRequest(): PlaybackRequest {
  if (request) return request;
  const native = runningEngine() === 'native' ? NativeAudio : null;
  const next = playbackRequestFor(Platform.OS, native ? () => native.probeCodecs() : undefined);
  if (settled) request = next;
  return next;
}

/**
 * Android defaults to its Media3 player. The Apple builds select their engine on launch.
 * Without the native module (Expo Go), or when it fails to start (`startEngine`, which callers
 * wait for first), the classic player plays.
 */
export function createPlayerEngine(options: Pick<ExpoAudioEngineOptions, 'onInterrupted' | 'onResumed'> = {}, kind: PlaybackEngineKind = runningEngine()): AppEngine {
  const log = (message: string) => console.info(`[engine] ${message}`);
  if (kind === 'native') {
    if (NativeAudio) {
      log('playing with the native engine');
      return new NativeEngine({ native: NativeAudio, ...options, log });
    }
    console.info('[engine] this build has no native engine; playing with the classic one');
  }
  return createClassicEngine(options, log);
}

function createClassicEngine(options: Pick<ExpoAudioEngineOptions, 'onInterrupted' | 'onResumed'>, log: (message: string) => void) {
  ensureAudioMode();
  return new ExpoAudioEngine({
    ...options,
    log,
    describeOutput: currentOutput,
    isAirPlay: () => NowPlaying?.currentOutputs().some(output => output.type.toLowerCase() === 'airplay') ?? false,
    holdRunning: hold => void NowPlaying?.holdBackgroundTime(hold).catch(() => undefined),
    // Never AirPlay's external playback mode, in which iOS hands a player's URL to the
    // receiver to fetch and play itself: it cannot fetch the silence's local file. Decoded
    // here, the sound still goes to AirPlay through the audio route.
    createSilence: () => createAudioPlayer(require('./silence.m4a') as number, { keepAudioSessionActive: true, allowsExternalPlayback: false }),
    // A player keeps the session active from its first play() until it is removed, so the
    // next entry can start without a gap. Before that first play() it keeps nothing; the
    // engine covers that time with silence.
    createPlayer: url => {
      ensureAudioMode();
      return createAudioPlayer({ uri: url }, { updateInterval: updateIntervalMs, keepAudioSessionActive: true, allowsExternalPlayback: false });
    },
  });
}

/**
 * Tells the classic engine what the audio session reports: interruptions (calls, Siri) and
 * the output going away; the native engine hears those itself. Logs route changes for either.
 * Returns a function that stops. Android's Media3 player reports focus and noisy route
 * changes directly to the NativeEngine callbacks.
 */
export function connectAudioSession(engine: AppEngine): () => void {
  const native = NowPlaying;
  if (!native) return () => undefined;
  const classic = engine instanceof ExpoAudioEngine ? engine : null;
  const interruptions = native.addListener('onInterruption', event => {
    if (!classic) return;
    if (event.type === 'began') classic.interrupt();
    else classic.endInterruption(event.shouldResume);
  });
  const routes = native.addListener('onRouteChange', ({ reason }) => {
    console.info(`[audio] route changed (${reason}): ${currentOutput() ?? 'unknown'}`);
    classic?.routeChanged();
    if (reason === 'oldDeviceUnavailable') classic?.routeLost();
  });
  return () => {
    interruptions.remove();
    routes.remove();
  };
}

/** Where the sound goes now, such as `AirPlay “Kitchen”`, for the log; null where it cannot be told. */
export function currentOutput(): string | null {
  const outputs = NowPlaying?.currentOutputs();
  return outputs ? describeOutputs(outputs) : null;
}

function describeOutputs(outputs: readonly AudioOutput[]): string {
  return outputs.length ? outputs.map(output => `${output.type} “${output.name}”`).join(', ') : 'no output';
}
