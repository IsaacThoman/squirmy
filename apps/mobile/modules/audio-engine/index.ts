import { requireNativeView, requireOptionalNativeModule, type EventSubscription } from 'expo';
import type { EngineState } from '@squirmy/client-core';
import type { ComponentType } from 'react';
import type { ColorValue, StyleProp, ViewStyle } from 'react-native';

/** The exact numbers of a delivered stream, from the playback descriptor. */
export type NativeGapless = { sampleRate: number; primingFrames: number; frames: number };

export type NativeItem = {
  entryId: string;
  /** Absolute and signed, or a `file://` URL for a download. */
  url: string;
  startMs: number;
  /** Linear; may exceed 1. */
  gain: number;
  /**
   * Names the stream in the app's streaming cache: a load, the preload and a prefetch with
   * the same key read one download, and its file is reported in `cacheComplete` once whole.
   * Without one, the engine deletes what it downloaded once done with it.
   */
  cacheKey: string | null;
  /** For `stream`; the file reader reads a file's own instead. */
  gapless: NativeGapless | null;
  /** `stream` for server transcodes, `file` for originals and downloads. */
  decoder: 'file' | 'stream';
  /** For a preload: it continues the loaded item's album in album order, so it is never crossfaded into. */
  albumRun: boolean;
  /** Its timing, for crossfades; null when the server has not analysed it. */
  timing: NativeTiming | null;
};

/**
 * Where an item's music starts and ends (the playback descriptor's `timing`), in milliseconds
 * of the file, for crossfades: the engine skips the silence and, with Smart transitions, mixes
 * over the outro and intro. Each is null when unknown.
 */
export type NativeTiming = { bpm: number | null; beatOffsetMs: number | null; audibleStartMs: number | null; audibleEndMs: number | null; introEndMs: number | null; outroStartMs: number | null };

/** One biquad section of a parametric equalizer curve (Equalizer APO / AutoEq). */
export type NativeParametricFilter = {
  type: 'peaking' | 'lowshelf' | 'highshelf';
  frequencyHz: number;
  gainDb: number;
  q: number;
};

/** The equalizer's curve: ten graphic bands or parametric filters, plus the preamp in dB. */
export type NativeEqualizer = {
  bandsDb: number[];
  preampDb: number;
  filters?: NativeParametricFilter[];
};

export type NativeStatus = {
  entryId: string | null;
  state: EngineState;
  positionMs: number;
  /** Asked to play and not paused since, which includes loading and buffering to play. */
  playing: boolean;
  /** The sound goes to AirPlay. iOS and tvOS only. */
  airPlay?: boolean;
  /** Effective playback speed when playing (1 on AirPlay). iOS and tvOS only. */
  rate?: number;
};

export type SquirmyAudio = {
  /**
   * Makes the engine, off the JavaScript thread, if it is not made yet; every other command
   * makes it too, on the JavaScript thread. Rejects when it cannot be made.
   */
  start(): Promise<void>;
  /** Android drops the system browser's local snapshot when the signed-in account leaves. */
  forgetMediaSession?(): void;
  startMediaResumeTask?(): void;
  takeActivityResume?(): { account: string; entryId: string } | null;
  load(item: NativeItem & { autoplay: boolean }): void;
  preload(item: NativeItem | null): void;
  play(): void;
  pause(): void;
  seek(positionMs: number): void;
  setGain(gain: number): void;
  setRate(rate: number): void;
  stop(): void;
  /** While true and nothing is loaded, plays silence so iOS keeps the app running. */
  holdAudioSession(hold: boolean): void;
  /** The equalizer's curve, or null for none; heard after the lead. */
  setEqualizer(curve: NativeEqualizer | null): void;
  /** How long the next item overlaps the loaded one's end, in seconds; 0 for none. */
  setCrossfade(seconds: number): void;
  /** Crossfades follow the items' outro and intro (Smart transitions). */
  setSmartTransitions(on: boolean): void;
  /** A level from 0 to 1 over everything that plays (the sleep timer's fade). */
  setFade(level: number): void;
  /** Synchronous, with the position read from the clock now. */
  getStatus(): NativeStatus;
  /**
   * The codecs to send in `/tracks/:id/playback`, such as `['flac', 'alac', 'aac', 'mp3', 'wav',
   * 'aiff', 'opus']`: Opus only when this device decodes it, decided once per run.
   */
  probeCodecs(): string[];
  /** A TestFlight build, which shows the engine setting as development builds do. iOS and tvOS only. */
  readonly isTestFlight?: boolean;
  /** Opened by CI's launch smoke test (`-SquirmyLaunchCheck`), which `runLaunchCheck` answers. iOS and tvOS only. */
  readonly launchCheck?: boolean;
  /**
   * Downloads `url` under `cacheKey` without playing it, unless it is downloading already; an
   * item loaded with the same key reads the same download. Ends in `cacheComplete` or
   * `cacheDropped`.
   */
  prefetch(cacheKey: string, url: string): void;
  /** Stops a prefetch; its download goes on while an item reads it. */
  cancelPrefetch(cacheKey: string): void;
  /** Removes cached streams on Android (matching `prefix`, or all when omitted/null). */
  clearCache?(prefix?: string | null): void;
  /** Starts or stops 25 Hz 48-byte binary telemetry capture while remote watchers demand live visualizer frames. */
  setVisualizerTelemetryDemand?(active: boolean, serverOffsetMs?: number): void;
  /** Feeds an incoming 48-byte binary telemetry frame (base64 encoded) into the native visualizer jitter buffer. */
  pushRemoteVisualizerFrame?(base64: string): void;
  /** Watches physical device orientation (landscape/portrait) for auto-landscape visualizer on phones. */
  setOrientationWatchEnabled?(enabled: boolean): void;
  /** Android only: unlocks landscape orientation while the full-screen visualizer is open on phones. */
  setLandscapeUnlocked?(unlocked: boolean): void;
  addListener(event: 'status', listener: (status: NativeStatus) => void): EventSubscription;
  addListener(event: 'ended' | 'interrupted' | 'resumed', listener: (event: { entryId: string }) => void): EventSubscription;
  addListener(event: 'error', listener: (event: { entryId: string; message: string }) => void): EventSubscription;
  addListener(event: 'log', listener: (event: { message: string }) => void): EventSubscription;
  /** A keyed stream is whole in the file at `uri`, which is the app’s now: the engine neither moves nor deletes it. */
  addListener(event: 'cacheComplete', listener: (event: NativeCacheComplete) => void): EventSubscription;
  /** A keyed stream was given up before it was whole (skipped, cancelled or failed); there is no file. */
  addListener(event: 'cacheDropped', listener: (event: { cacheKey: string; message: string }) => void): EventSubscription;
  /** Live 48-byte binary visualizer frame (base64) emitted at ~25 Hz when demanded by remote watchers. */
  addListener(event: 'onVisualizerFrame', listener: (event: { data: string }) => void): EventSubscription;
  /** Device orientation transitions (`'landscape'` | `'portrait'`) while orientation watch is active. */
  addListener(event: 'onDeviceOrientation', listener: (event: { orientation: 'landscape' | 'portrait' }) => void): EventSubscription;
};

export type NativeCacheComplete = { cacheKey: string; uri: string; bytes: number };

const NativeAudio = requireOptionalNativeModule<SquirmyAudio>('SquirmyAudioEngine');

/** iOS, tvOS and Android; `null` elsewhere and where the app runs without its native modules (Expo Go). */
export default NativeAudio;

export type PlayingBarsProps = {
  /** Moving, or settled at rest. */
  playing: boolean;
  color: ColorValue;
  /** 1 at the phone's body size, 25 by 14 points; the TV's are larger. */
  scale?: number;
  /** Now Playing covers the screen: the bars hold still where they are, drawing nothing, until it moves away. */
  covered?: boolean;
  /** Android only: its native view is as large as its style says (25 by 14 times `scale`). */
  style?: ViewStyle;
};

let playingBars: ComponentType<PlayingBarsProps> | null | undefined;

/**
 * The bars beside the song playing, which dance to what the engine plays (`PlayingBarsView`):
 * a SwiftUI view, for an `@expo/ui` tree. Null in a build without it.
 */
export function nativePlayingBars(): ComponentType<PlayingBarsProps> | null {
  if (playingBars === undefined) {
    try {
      playingBars = NativeAudio ? requireNativeView<PlayingBarsProps>('SquirmyAudioEngine', 'PlayingBarsView') : null;
    } catch {
      playingBars = null;
    }
  }
  return playingBars;
}

export type PlotProps = { bands?: number[]; points?: number[]; rangeDb?: number; color: string; compact?: boolean };

/** SwiftUI preview in the iOS equalizer. Absent in older development builds. */
export function nativeEqualizerPlot(): ComponentType<PlotProps> | null {
  try {
    return NativeAudio ? requireNativeView<PlotProps>('SquirmyAudioEngine', 'EqualizerPlot') : null;
  } catch {
    return null;
  }
}

export type VisualizerViewProps = {
  mode: string;
  playing: boolean;
  overlayDim?: number;
  reducedMotion?: boolean;
  ambient?: boolean;
  lightMode?: boolean;
  palette?: string[];
  thumbhash?: string | null;
  coverUri?: string | null;
  bpm?: number | null;
  beatOffsetMs?: number | null;
  energy?: number | null;
  danceability?: number | null;
  introEndMs?: number | null;
  outroStartMs?: number | null;
  keyIndex?: number | null;
  positionMs?: number;
  positionAt?: number;
  playbackRate?: number;
  remote?: boolean;
  covered?: boolean;
  serverOffsetMs?: number;
  style?: StyleProp<ViewStyle>;
};

let visualizerView: ComponentType<VisualizerViewProps> | null | undefined;

/**
 * Native GPU visualizer view (Metal `MTKView` on iOS/tvOS, OpenGL ES 3.0 `TextureView` on Android)
 * reading directly from the clock-synced audio engine spectrum or remote jitter buffer.
 */
export function nativeVisualizerView(): ComponentType<VisualizerViewProps> | null {
  if (visualizerView === undefined) {
    try {
      visualizerView = NativeAudio ? requireNativeView<VisualizerViewProps>('SquirmyAudioEngine', 'VisualizerView') : null;
    } catch {
      visualizerView = null;
    }
  }
  return visualizerView;
}
