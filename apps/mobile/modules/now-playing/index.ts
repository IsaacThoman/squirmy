import { requireNativeView, requireOptionalNativeModule, type EventSubscription } from 'expo';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

export type RemoteCommand =
  /** `favorite` is the star (the like command), which stands for the heart. */
  | { command: 'play' | 'pause' | 'togglePlayPause' | 'next' | 'previous' | 'favorite' }
  | { command: 'seek'; positionMs: number };

export type NowPlayingItem = {
  title: string;
  artist?: string;
  album?: string;
  /** Loaded by the system without headers. */
  artworkUrl?: string;
  durationMs: number;
};

export type AudioInterruption = { type: 'began' } | { type: 'ended'; shouldResume: boolean };

/** An output of the audio route: `type` is the port type, such as `AirPlay`, `Speaker` or `BluetoothA2DPOutput`. */
export type AudioOutput = { type: string; name: string };

/** `oldDeviceUnavailable`: the output went away, such as headphones unplugged. */
export type AudioRouteChange = { reason: 'oldDeviceUnavailable' | 'other' };

type NowPlayingModule = {
  setItem(item: NowPlayingItem): Promise<void>;
  setPlayback(playing: boolean, positionMs: number): Promise<void>;
  setQueuePosition(index: number | null, count: number | null): Promise<void>;
  setCarPlayConnected(connected: boolean): Promise<void>;
  /**
   * The star beside the transport controls: shown while `available`, filled while `active`.
   * `label` is what VoiceOver and the long-press menu call it. Leaves the elapsed time alone.
   */
  setFavorite(available: boolean, active: boolean, label: string): Promise<void>;
  clear(): Promise<void>;
  /** Opens the system's AirPlay and Bluetooth picker, which chooses where this device's own sound goes. */
  showRoutePicker(): Promise<void>;
  /** Asks iOS for background running time (about 30 s) while `hold`, or gives it back. */
  holdBackgroundTime(hold: boolean): Promise<void>;
  /** Where the sound goes now. */
  currentOutputs(): AudioOutput[];
  /** Whether this system has the SF Symbol. */
  hasSymbol(name: string): boolean;
  addListener(event: 'onRemoteCommand', listener: (command: RemoteCommand) => void): EventSubscription;
  addListener(event: 'onInterruption', listener: (interruption: AudioInterruption) => void): EventSubscription;
  addListener(event: 'onRouteChange', listener: (change: AudioRouteChange) => void): EventSubscription;
};

/** iOS and tvOS; `null` elsewhere and where the app runs without its native modules (Expo Go). */
export default requireOptionalNativeModule<NowPlayingModule>('SquirmyNowPlaying');

type ExpoGlobal = { expo?: { getViewConfig?: (moduleName: string, viewName?: string) => unknown } };

export type SliderBarProps = ViewProps & {
  /** From 0 to 1. */
  value?: number;
  /** From 0 to 1, shown in place of `value` while set; below 0 for none. `TransportSlider` gives it from the UI thread while a finger holds the bar. */
  held?: number;
  /** While a finger drags: the track thickens. */
  active?: boolean;
  /** How far the track is pulled past an end, in points on screen, negative to the left. Back to 0, it springs back. */
  stretch?: number;
  /** The filled part of the track. */
  tint?: string;
  /** The rest of the track. */
  trackTint?: string;
  /**
   * The playback clock, for the scrubber: the bar shows it in place of `value` and moves with
   * it by itself, and says the time played as its accessibility value.
   */
  clock?: PlaybackClock;
  /** False while nothing can see the bar (Now Playing closed): its clock waits. Defaults to true. */
  running?: boolean;
};

/** As `Clock` in src/player/clock.ts: `positionMs` at `at` (`Date.now()`), moving `rate` per millisecond, capped at `durationMs` when above 0. */
export type PlaybackClock = { positionMs: number; at: number; rate: number; durationMs: number };

/**
 * A thumbless `UISlider`, as Apple Music's scrubber, that only draws: it takes no touches and
 * is not an accessibility element, so the view around it owns both. iOS only; `null`
 * elsewhere, the TV included.
 */
export const SliderBar: ComponentType<SliderBarProps> | null = (globalThis as ExpoGlobal).expo?.getViewConfig?.('SquirmyNowPlaying')
  ? requireNativeView<SliderBarProps>('SquirmyNowPlaying')
  : null;

type SystemVolumeModule = {
  /** This device's output volume, 0 to 1. */
  getVolume(): number;
  /**
   * Whether the current audio route exposes controllable system output volume. Always true on
   * iOS; on Apple TV, true for HomePod, AirPlay and Bluetooth outputs and false for fixed-level
   * HDMI outputs (where Squirmy falls back to engine gain).
   */
  isAvailable(): boolean;
  /** Moves the output volume; the system shows its volume indicator. */
  setVolume(volume: number): Promise<void>;
  addListener(event: 'onVolumeChange', listener: (change: { volume: number }) => void): EventSubscription;
  addListener(event: 'onAvailabilityChange', listener: (change: { available: boolean }) => void): EventSubscription;
};

/**
 * This device's own output volume: the phone's side buttons and Control Center on iOS, and
 * controllable system outputs (HomePod, AirPlay, Bluetooth) on Apple TV. `null` on Android
 * and without native modules.
 */
export const SystemVolume = requireOptionalNativeModule<SystemVolumeModule>('SquirmySystemVolume');

export type SystemVolumeSliderProps = ViewProps & {
  /** The filled part of the track and the thumb. */
  tint?: string;
  /** The rest of the track. */
  trackTint?: string;
  /**
   * False while the slider is mounted but not on screen. iOS hides its own volume indicator
   * while a volume slider is in the window, so an unseen one is detached. Defaults to true.
   */
  onScreen?: boolean;
};

/** The system volume slider (`MPVolumeView`). It shows nothing in the iOS Simulator, which has no output volume. */
export const SystemVolumeSlider: ComponentType<SystemVolumeSliderProps> | null = SystemVolume
  && (globalThis as ExpoGlobal).expo?.getViewConfig?.('SquirmySystemVolume')
  ? requireNativeView<SystemVolumeSliderProps>('SquirmySystemVolume')
  : null;

export type ScrubberTimesProps = ViewProps & {
  clock: PlaybackClock;
  /** False while nothing can see the times (Now Playing closed): their clock waits. Defaults to true. */
  running?: boolean;
  /** The times' size in points, with the system text size already applied. */
  fontSize: number;
  color: string;
  /** The colour while a finger scrubs (`active`), when the times also grow a little. */
  activeColor: string;
  active?: boolean;
};

/**
 * The time played and the time left beside the scrubber, as text in Now Playing's style, kept
 * by `clock` natively so nothing re-renders as the song plays. iOS only; `null` elsewhere,
 * the TV included.
 */
export const ScrubberTimes: ComponentType<ScrubberTimesProps> | null = (globalThis as ExpoGlobal).expo?.getViewConfig?.('SquirmyScrubberTimes')
  ? requireNativeView<ScrubberTimesProps>('SquirmyScrubberTimes')
  : null;
