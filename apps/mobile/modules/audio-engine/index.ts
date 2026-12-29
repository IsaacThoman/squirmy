import { requireNativeView, requireOptionalNativeModule, type EventSubscription } from 'expo';
import type { EngineState, VisualizerModeId } from '@squirmy/client-core';
import { createElement, type ComponentType } from 'react';
import { Platform, type ColorValue, type StyleProp, type ViewStyle } from 'react-native';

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
  /** Enable only on the playing device while another screen is subscribed. */
  setVisualizerPublishing?(enabled: boolean): void;
  /** 32 normalized bands, bass, mid, high, onset, L/R RMS, width and centroid. Never sends PCM. */
  readVisualizer?(): number[] | null;
  setRemoteVisualizer?(values: number[] | null): void;
  /** Binary `SVIS` v1 feature timeline for zero-latency native 60/120 fps remote playback. */
  setRemoteEnvelope?(bytes: Uint8Array | null): void;
  /** Precision heard-position anchor for the remote envelope timeline (local epoch ms). */
  setRemoteSync?(sync: { positionMs: number; anchorMs: number; rate: number } | null): void;
  /** Android drops the system browser's local snapshot when the signed-in account leaves. */
  forgetMediaSession?(): void;
  startMediaResumeTask?(): void;
  clearPendingMediaResume?(requestId: string): void;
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
  addListener(event: 'status', listener: (status: NativeStatus) => void): EventSubscription;
  addListener(event: 'ended' | 'interrupted' | 'resumed', listener: (event: { entryId: string }) => void): EventSubscription;
  addListener(event: 'error', listener: (event: { entryId: string; message: string }) => void): EventSubscription;
  addListener(event: 'log', listener: (event: { message: string }) => void): EventSubscription;
  /** A keyed stream is whole in the file at `uri`, which is the app’s now: the engine neither moves nor deletes it. */
  addListener(event: 'cacheComplete', listener: (event: NativeCacheComplete) => void): EventSubscription;
  /** A keyed stream was given up before it was whole (skipped, cancelled or failed); there is no file. */
  addListener(event: 'cacheDropped', listener: (event: { cacheKey: string; message: string }) => void): EventSubscription;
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

export type VisualizerProps = {
  style?: StyleProp<ViewStyle>;
  /** Four RGB triples, 0 to 1. */
  palette: number[];
  dim: number;
  playing: boolean;
  remote: boolean;
  keepAwake?: boolean;
  /** Epoch milliseconds at positionMs. */
  anchorMs?: number;
  positionMs: number;
  rate: number;
  energy?: number;
  introEndMs?: number;
  outroStartMs?: number;
  bpm?: number;
  beatOffsetMs?: number;
  /** Per-device sync trim in ms (-250..+250) applied on top of remote playhead beacons. */
  syncOffsetMs?: number;
  mode?: VisualizerModeId;
  presetId?: string;
  blendSeconds?: number;
};

type VisualizerViewProps = Pick<VisualizerProps, 'style'> & { scene: Omit<VisualizerProps, 'style'> };

let visualizer: ComponentType<VisualizerProps> | null | undefined;

/** The player sends a clock anchor and palette. The GPU view reads the local meter on its own. */
export function nativeVisualizer(): ComponentType<VisualizerProps> | null {
  // Only Apple TV offers Liquid. Phones can still supply levels to a remote viewer.
  if (!Platform.isTV) return null;
  if (visualizer === undefined) {
    try {
      if (!NativeAudio?.readVisualizer) return null;
      const Surface = requireNativeView<VisualizerViewProps>('SquirmyAudioEngine', 'VisualizerView');
      visualizer = ({ style, ...scene }) => createElement(Surface, { style, scene });
    } catch {
      visualizer = null;
    }
  }
  return visualizer;
}
