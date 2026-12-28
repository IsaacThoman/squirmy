import type { PlayerEngine } from '@squirmy/client-core';
import { Platform } from 'react-native';
import NativeAudio, { type NativeEqualizer } from '../../../modules/audio-engine';
import NowPlaying, { type AudioOutput } from '../../../modules/now-playing';
import { playbackRequestFor, type PlaybackRequest } from '../session';
import { NativeEngine, type NativeEngineOptions } from './NativeEngine';

export { NativeEngine } from './NativeEngine';
export { connectNowPlaying, type NowPlayingItem, type RemoteControls } from './nowPlaying';

/** What the app asks of the engine beyond the `PlayerEngine` contract. */
export type AppEngine = PlayerEngine & {
  /** Its gain can turn a song up (`SessionPlayer.canBoost`). */
  readonly canBoost: boolean;
  /** It limits true peaks after the gain (`SessionPlayer.limiter`). */
  readonly limiter: boolean;
  readonly androidNowPlaying?: NativeEngine['androidNowPlaying'];
  holdAudioSession(hold: boolean): void;
  isTryingToPlay(): boolean;
  dispose?(): void;
  readonly equalizer?: boolean;
  setEqualizer?(curve: NativeEqualizer | null): void;
  readonly crossfade?: boolean;
  setCrossfade?(seconds: number): void;
  setSmartTransitions?(on: boolean): void;
};

let started: Promise<boolean> | undefined;
/** `startEngine` has settled. */
let settled = false;

/**
 * Starts the native audio engine once, off the JavaScript thread: making it sets up the
 * audio output and asks iOS for the route, which held up JavaScript for 50 to 135 ms at
 * sign-in when it was made there. Resolves to `true` when the engine started.
 */
export function startEngine(): Promise<boolean> {
  started ??= start();
  return started;
}

function start(): Promise<boolean> {
  const native = NativeAudio;
  if (!native) {
    console.info('[engine] this build has no native engine');
    settled = true;
    return Promise.resolve(false);
  }
  return new Promise<void>(resolve => resolve(native.start())).then(() => true, (error: unknown) => {
    console.warn('[engine] the native engine didn’t start', error);
    return false;
  }).finally(() => {
    settled = true;
  });
}

let request: PlaybackRequest | undefined;
let codecs: ReadonlySet<string> | undefined;

/**
 * What `/tracks/:id/playback` asks for (`playbackRequestFor`), cached once `startEngine`
 * has settled so the native codec probe has run.
 */
export function playbackRequest(): PlaybackRequest {
  if (request) return request;
  const native = NativeAudio;
  const next = playbackRequestFor(Platform.OS, native ? () => native.probeCodecs() : undefined);
  if (settled) {
    request = next;
    codecs = parseSupportedCodecs(next.codecs);
  }
  return next;
}

/** The codecs this device currently advertises to `/tracks/:id/playback`, lowercased. */
export function supportedCodecs(): ReadonlySet<string> {
  if (codecs) return codecs;
  const next = playbackRequest();
  return codecs ?? parseSupportedCodecs(next.codecs);
}

function parseSupportedCodecs(list: string | undefined): ReadonlySet<string> {
  return new Set(list?.split(',').map(codec => codec.trim().toLowerCase()).filter(Boolean) ?? []);
}

/** Creates the native `PlayerEngine` (Core Audio on iOS/tvOS, Media3 on Android). */
export function createPlayerEngine(options: Pick<NativeEngineOptions, 'onInterrupted' | 'onResumed'> = {}): AppEngine {
  if (!NativeAudio) throw new Error('The native audio engine is not available in this build.');
  const log = (message: string) => console.info(`[engine] ${message}`);
  log('playing with the native engine');
  return new NativeEngine({ native: NativeAudio, ...options, log });
}

/**
 * Logs audio route changes from iOS/tvOS (`NowPlaying`); interruptions and route losses are
 * handled directly by the native engine (which also logs the new output on its audio queue,
 * avoiding a synchronous CoreAudio XPC call on the JS thread here). Returns a function that stops.
 */
export function connectAudioSession(): () => void {
  const native = NowPlaying;
  if (!native) return () => undefined;
  const routes = native.addListener('onRouteChange', ({ reason }) => {
    console.info(`[audio] route changed (${reason})`);
  });
  return () => {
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
