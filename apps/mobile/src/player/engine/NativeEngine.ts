import type { EngineEvent, EngineLoad, EnginePreload, EngineStatus, PlayerEngine } from '@squirmy/client-core';
import type { PlaybackTiming } from '@squirmy/contracts';
import type { NativeEqualizer, NativeItem, NativeStatus, NativeTiming, SquirmyAudio } from '../../../modules/audio-engine';
import type { NowPlayingItem, RemoteCommand } from '../../../modules/now-playing';
import type { AndroidResumption } from './androidResumption';
import { playbackErrorMessage, redactMediaUrls } from './state';

/** Android's Media3 player owns position and play state for its MediaSession. */
export type AndroidNowPlaying = AndroidResumption & {
  attachMediaSession(account: string): void;
  detachMediaSession(): void;
  setNowPlayingItem(entryId: string, item: NowPlayingItem): Promise<void>;
  setNowPlayingFavorite(entryId: string, available: boolean, active: boolean, label: string): Promise<void>;
  clearNowPlaying(): Promise<void>;
  addListener(event: 'onRemoteCommand', callback: (command: RemoteCommand) => void): { remove(): void };
};

export type NativeEngineOptions = {
  native: SquirmyAudio;
  /**
   * The system paused playback (a call, Siri, another app, unplugged headphones). The engine
   * reports `paused`; the caller dispatches a session `pause`.
   */
  onInterrupted?: (entryId: string) => void;
  /** An interruption of `entryId` ended and iOS says to carry on; the caller dispatches `play`. */
  onResumed?: (entryId: string) => void;
  log?: (message: string) => void;
};

/**
 * `PlayerEngine` on the native engine (`modules/audio-engine`). Native playback owns the
 * clock, decoder queue, signal processing, and system audio focus. It reports transitions
 * and interruptions so the client can keep Squirmy's shared session in sync.
 *
 * Gain is linear and may boost: a true-peak limiter at the end of the engine's chain keeps
 * what it turns up under -1 dBTP, so normalization is not held back to a song's peak.
 */
export class NativeEngine implements PlayerEngine {
  readonly canBoost = true;
  readonly limiter = true;
  /** It has the equalizer. */
  readonly equalizer = true;
  /** It crossfades, and its crossfades can follow the songs' outro and intro. */
  readonly crossfade = true;
  private readonly native: SquirmyAudio;
  private readonly listeners = new Set<(event: EngineEvent) => void>();
  private readonly subscriptions: { remove(): void }[];
  /** Whether the sound goes to AirPlay, as the engine last said: `load` reports it without asking. */
  private airPlay: boolean | undefined;
  /** Effective playback speed, as the engine last said: `load` reports it without asking. */
  private rate: number | undefined;
  /** What the engine last said, read or reported: the answer while it cannot be asked (`read`). */
  private last: NativeStatus = { entryId: null, state: 'idle', positionMs: 0, playing: false };
  /**
   * Snapshot reused across synchronous listeners of one engine event so each event reads
   * synchronous native `getStatus()` at most once instead of once per subscriber. Cleared as
   * soon as a command changes engine state or once the event finishes dispatching.
   */
  private eventStatus: NativeStatus | null = null;
  private cacheEventStatus = false;
  private emitToken: object | null = null;
  readonly androidNowPlaying?: AndroidNowPlaying;
  private mediaItemVersion = 0;

  /** Each explicit load replaces the Media3 item, even when retrying the same entry. */
  get androidMediaItemVersion(): number {
    return this.mediaItemVersion;
  }

  constructor(private readonly options: NativeEngineOptions) {
    this.native = options.native;
    const native = this.native;
    const mediaSession = native as SquirmyAudio & Partial<AndroidNowPlaying>;
    if (mediaSession.setNowPlayingItem && mediaSession.setNowPlayingFavorite && mediaSession.clearNowPlaying) {
      this.androidNowPlaying = mediaSession as SquirmyAudio & AndroidNowPlaying;
    }
    this.subscriptions = [
      // Each one as it happened, so the client sees every state, but none for an entry that is
      // no longer loaded: it crossed a newer `load` on its way here.
      this.native.addListener('status', status => {
        this.invalidateEventStatus();
        const { entryId, state, positionMs, airPlay, rate } = status;
        this.airPlay = airPlay;
        this.rate = rate;
        const current = this.read(status);
        if (entryId === current.entryId) {
          this.emit({
            type: 'status',
            status: {
              entryId,
              state,
              positionMs,
              ...(airPlay === undefined ? {} : { airPlay }),
              ...(rate === undefined ? {} : { rate }),
            },
          }, current);
        }
      }),
      this.native.addListener('ended', ({ entryId }) => {
        this.invalidateEventStatus();
        this.emit({ type: 'ended', entryId });
      }),
      this.native.addListener('error', ({ entryId, message }) => {
        // The bridge can also deliver unrelated errors while editing text. Only a failure
        // for an actual queue entry belongs in the playback session.
        if (entryId && typeof message === 'string') {
          this.invalidateEventStatus();
          this.emit({ type: 'error', entryId, message: playbackErrorMessage(message) });
        }
      }),
      this.native.addListener('interrupted', ({ entryId }) => options.onInterrupted?.(entryId)),
      this.native.addListener('resumed', ({ entryId }) => options.onResumed?.(entryId)),
      this.native.addListener('log', ({ message }) => options.log?.(redactMediaUrls(message))),
    ];
  }

  load(request: EngineLoad): void {
    this.invalidateEventStatus();
    const startMs = Math.max(0, request.startMs);
    this.native.load({ ...item(request), startMs, autoplay: request.autoplay });
    if (this.androidNowPlaying) this.mediaItemVersion += 1;
    this.last = {
      entryId: request.entryId,
      state: 'loading',
      positionMs: startMs,
      playing: request.autoplay,
      ...(this.airPlay === undefined ? {} : { airPlay: this.airPlay }),
      ...(this.rate === undefined ? {} : { rate: this.rate }),
    };
    // At once, as the contract has it: the client follows `loading` to know when to look again.
    // It is what the engine reports once it has the load, said without asking: asked now, the
    // engine would hold JavaScript until its feed queue has done the load (up to 60 ms a skip).
    const { airPlay, rate } = this;
    this.emit({
      type: 'status',
      status: {
        entryId: request.entryId,
        state: 'loading',
        positionMs: startMs,
        ...(airPlay === undefined ? {} : { airPlay }),
        ...(rate === undefined ? {} : { rate }),
      },
    }, this.last);
  }

  preload(request: EnginePreload | null): void {
    this.native.preload(request && item({ ...request, startMs: 0 }));
  }

  play(): void {
    this.invalidateEventStatus();
    this.native.play();
  }

  pause(): void {
    this.invalidateEventStatus();
    this.native.pause();
  }

  seek(positionMs: number): void {
    this.invalidateEventStatus();
    this.native.seek(positionMs);
  }

  setGain(gain: number): void {
    this.native.setGain(Number.isFinite(gain) ? Math.max(0, gain) : 1);
  }

  setRate(rate: number): void {
    this.invalidateEventStatus();
    this.native.setRate(rate);
  }

  /**
   * The sleep timer's fade, over both entries of a crossfade: the client hands it here and
   * leaves it out of the gains.
   */
  setFade(level: number): void {
    this.native.setFade(Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 1);
  }

  stop(): void {
    this.invalidateEventStatus();
    this.native.stop();
  }

  getStatus(): EngineStatus {
    const { entryId, state, positionMs, airPlay, rate } = this.read();
    this.airPlay = airPlay;
    this.rate = rate;
    return {
      entryId,
      state,
      positionMs,
      ...(airPlay === undefined ? {} : { airPlay }),
      ...(rate === undefined ? {} : { rate }),
    };
  }

  subscribe(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * While `hold` and nothing is loaded, the engine plays silence: iOS suspends a backgrounded
   * app that plays nothing, so without it the app would be asleep by the time a track it
   * waits for (one the server is still fetching) can play.
   */
  holdAudioSession(hold: boolean): void {
    this.native.holdAudioSession(hold);
  }

  /** It was told to play an entry that makes no sound yet: loading, or buffering mid-song. */
  isTryingToPlay(): boolean {
    const { playing, state } = this.read();
    return playing && (state === 'loading' || state === 'buffering');
  }

  /** The device's equalizer curve, or null for none. Heard after the engine's lead, without a click. */
  setEqualizer(curve: NativeEqualizer | null): void {
    this.native.setEqualizer(curve);
  }

  /** How long the next entry overlaps the loaded one's end, in seconds; 0 for none. */
  setCrossfade(seconds: number): void {
    this.native.setCrossfade(seconds);
  }

  /** Crossfades follow the songs' outro and intro, from the next one on. */
  setSmartTransitions(on: boolean): void {
    this.native.setSmartTransitions(on);
  }

  /** Stops listening to the native engine, which carries on as the process's one engine. */
  dispose(): void {
    this.invalidateEventStatus();
    for (const subscription of this.subscriptions) subscription.remove();
    this.listeners.clear();
  }

  private invalidateEventStatus(): void {
    this.emitToken = null;
    this.eventStatus = null;
    this.cacheEventStatus = false;
  }

  /**
   * The engine's status, asked synchronously. Android answers from its main thread and gives
   * up after 4 seconds when that thread is busy (a cold start, a long frame), throwing a timeout
   * into whichever caller asked: an event listener, the lock screen's commands, the session's
   * background hold, none of which can do anything about it. They get what the engine last said
   * instead, and the next read asks again.
   */
  private read(fallback?: NativeStatus): NativeStatus {
    if (this.eventStatus) return this.eventStatus;
    try {
      this.last = this.native.getStatus();
    } catch (error) {
      if (fallback && fallback.entryId === this.last.entryId && (fallback.state !== 'loading' || this.last.state === 'loading')) {
        this.last = fallback;
      }
      this.options.log?.(`getStatus failed, using the last status: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (this.cacheEventStatus) this.eventStatus = this.last;
    return this.last;
  }

  private emit(event: EngineEvent, snapshot?: NativeStatus): void {
    const token = {};
    this.emitToken = token;
    this.eventStatus = snapshot ?? null;
    this.cacheEventStatus = true;
    try {
      for (const listener of [...this.listeners]) listener(event);
    } finally {
      if (this.emitToken === token) this.invalidateEventStatus();
    }
  }
}

function item(request: Omit<EngineLoad, 'autoplay'> & { continuesAlbum?: boolean }): NativeItem {
  return {
    entryId: request.entryId,
    url: request.url,
    startMs: request.startMs,
    gain: Number.isFinite(request.gain) ? Math.max(0, request.gain) : 1,
    cacheKey: request.media?.cacheKey ?? null,
    gapless: request.media?.gapless ?? null,
    // Every server transcode goes through the stream decoder and every original through the
    // file reader, so a format never alternates between two decoders.
    decoder: request.media?.transcoded ? 'stream' : 'file',
    albumRun: request.continuesAlbum ?? false,
    timing: timingOf(request.media?.timing),
  };
}

/** The descriptor's timing as the native engine takes it: the part crossfades use. */
function timingOf(timing: PlaybackTiming | null | undefined): NativeTiming | null {
  if (!timing) return null;
  return timing;
}
