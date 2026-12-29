import { requireNativeView, requireOptionalNativeModule, type EventSubscription } from 'expo';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

export type RemoteCommand =
  /** `favorite` is the star (the like command), which stands for the heart. */
  | { command: 'play' | 'pause' | 'togglePlayPause' | 'next' | 'previous' | 'favorite' }
  | { command: 'shuffle'; value: boolean }
  | { command: 'repeat'; value: 'off' | 'one' | 'all' }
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
export type AudioOutput = { type: string; name: string; uid?: string };

/** A rectangle in window coordinates (`measureInWindow`), in points. */
export type WindowRect = { x: number; y: number; width: number; height: number };

/** `oldDeviceUnavailable`: the output went away, such as headphones unplugged. */
export type AudioRouteChange = { reason: 'oldDeviceUnavailable' | 'other' };

type NowPlayingModule = {
  setItem(item: NowPlayingItem & { entryId: string }): Promise<void>;
  setPlayback(playing: boolean, positionMs: number, rate?: number): Promise<void>;
  setQueue(index: number | null, count: number | null, shuffle: boolean, repeat: 'off' | 'one' | 'all'): Promise<void>;
  setCarPlayConnected(connected: boolean): Promise<void>;
  /**
   * The star beside the transport controls: shown while `available`, filled while `active`.
   * `label` is what VoiceOver and the long-press menu call it. Leaves the elapsed time alone.
   */
  setFavorite(available: boolean, active: boolean, label: string): Promise<void>;
  clear(): Promise<void>;
  /**
   * Opens the system's AirPlay and Bluetooth picker, which chooses where this device's own sound
   * goes. On iPad its popover points at `anchor`, the button that opened it; without one, at the
   * bottom middle of the screen.
   */
  showRoutePicker(anchor?: WindowRect | null): Promise<void>;
  /** Asks iOS for background running time (about 30 s) for a loading entry, or gives it back. */
  holdBackgroundTime(entryId: string | null): Promise<void>;
  addListener(event: 'onBackgroundTimeExpired', listener: (event: { entryId: string }) => void): EventSubscription;
  /** Idle Play and Toggle share a listener that outlives the engine connection. */
  addListener(event: 'onIdlePlay', listener: () => void): EventSubscription;
  /** Where the sound goes now. */
  currentOutputs(): AudioOutput[];
  /** Reads the audio route off the JS thread so cold launch does not block on AVAudioSession XPC. */
  currentOutputsAsync?(): Promise<AudioOutput[]>;
  /** Whether this system has the SF Symbol. */
  hasSymbol(name: string): boolean;
  /** Resigns first responder across every window so native iOS fields (including iPad's floating keyboard) dismiss. */
  dismissKeyboard?(): void;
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
  /** On iOS, sample the phone window and audio route before the session's first gain calculation. */
  refreshAvailability?(): Promise<void>;
  /** This device's output volume, 0 to 1. */
  getVolume(): number;
  /**
   * Whether this route and scene can control system volume. Headless iOS, car audio and
   * fixed-level HDMI on Apple TV use session gain instead.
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

export type WavyBarProps = ViewProps & {
  /** From 0 to 1, without a clock. */
  value?: number;
  /** From 0 to 1, shown in place of the clock while set; below 0 for none. Given from the UI thread while a finger holds the bar. */
  held?: number;
  /** While a finger drags: the handle grows. */
  active?: boolean;
  /** The song plays: the part played waves. */
  playing?: boolean;
  /** Draws the handle, the gap around it and the stop dot (the default); without, a plain line. */
  handle?: boolean;
  /** The line's thickness in dp; 4 by default. */
  thickness?: number;
  /** The playback clock: the bar moves with it by itself. */
  clock?: PlaybackClock;
  /** False while nothing can see the bar: it holds still. Defaults to true. */
  running?: boolean;
  /** The part played, the handle and the stop dot. */
  tint?: string;
  /** The track still to come. */
  trackTint?: string;
};

/**
 * Android's Now Playing scrubber: Material 3 Expressive's wavy progress with a handle, keeping
 * time with `clock` natively. It only draws: the view around it takes touches and owns
 * accessibility. Android only; `null` elsewhere.
 */
export const WavyBar: ComponentType<WavyBarProps> | null = (globalThis as ExpoGlobal).expo?.getViewConfig?.('SquirmyWavyBar')
  ? requireNativeView<WavyBarProps>('SquirmyWavyBar')
  : null;

export type BackGestureEvent = { nativeEvent: { progress: number; edge: number } };

export type PredictiveBackProps = ViewProps & {
  /** Takes the back gesture ahead of the app's own back handling while true. */
  enabled: boolean;
  onBackStart?: (event: BackGestureEvent) => void;
  /** As the finger moves: `progress` 0 to 1, `edge` 0 for a swipe from the left edge, 1 from the right. Android 14+. */
  onBackProgress?: (event: BackGestureEvent) => void;
  onBackCancel?: () => void;
  onBackInvoke?: () => void;
};

/** The system back gesture as a whole (Android only; `null` elsewhere). */
export const SystemBackModule = requireOptionalNativeModule<{
  /** Sends the app to the background, as Home does (back at the app's root: the music plays on). */
  moveTaskToBack(): Promise<void>;
}>('SquirmyPredictiveBack');

/** The system back gesture, followed as it moves (predictive back). Android only; `null` elsewhere. */
export const PredictiveBack: ComponentType<PredictiveBackProps> | null = (globalThis as ExpoGlobal).expo?.getViewConfig?.('SquirmyPredictiveBack')
  ? requireNativeView<PredictiveBackProps>('SquirmyPredictiveBack')
  : null;

type OutputSwitcherModule = {
  /** Whether this Android has the system's output switcher (14 and later). */
  isAvailable(): boolean;
  /** Shows it; resolves false when it could not. */
  show(): Promise<boolean>;
};

/**
 * Android's own output switcher: where this phone's sound plays (speaker, Bluetooth, cast), as
 * iOS's AirPlay picker (`showRoutePicker`). `null` elsewhere and without native modules.
 */
export const OutputSwitcher = requireOptionalNativeModule<OutputSwitcherModule>('SquirmyOutputSwitcher');

/**
 * Now Playing's stage: the native views it holds (glass buttons and the menus they open, the
 * queue's cells, the volume slider) are drawn in the dark appearance whatever the system's,
 * as Apple Music's player is. iOS only; `null` elsewhere, the TV included, and in builds without it.
 */
export const DarkStage: ComponentType<ViewProps> | null = (globalThis as ExpoGlobal).expo?.getViewConfig?.('SquirmyDarkStage')
  ? requireNativeView<ViewProps>('SquirmyDarkStage')
  : null;

type LyricBreaksModule = {
  /**
   * Where a lyric line of Japanese, Chinese or Korean should break to set as two lines of about
   * the same length, each ending where a phrase may, measured in the lyrics' type (Large Title,
   * bold, at the reader's text size: `fontScale` is React Native's) for a line `width` points wide:
   * UTF-16 offsets, empty for a line that fits on one, has no such text, or is too long for two.
   */
  balanced(text: string, width: number, fontScale: number): number[];
};

/** iOS only; `null` elsewhere, the TV included, and in builds without it. */
export const LyricBreaks = requireOptionalNativeModule<LyricBreaksModule>('SquirmyLyricBreaks');
