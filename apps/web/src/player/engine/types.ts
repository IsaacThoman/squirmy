import type { PlayerEngine } from '@squirmy/client-core'
import type { PlaybackQuery } from '@squirmy/contracts'
import type { EqGains, EqualizerCurve } from './equalizer'

/** What the page needs of its audio engine on top of the client-core contract. */
export interface BrowserEngine extends PlayerEngine {
  /**
   * A true-peak limiter ends the audio graph (an AudioWorklet, which needs a secure context),
   * so normalization is not held back to a song's peak (`SessionPlayer.limiter`).
   */
  readonly limiter: boolean
  /** Normalization may boost above unity: only with the limiter, which keeps the boost from clipping. */
  readonly canBoost: boolean
  /** The part of `GET /tracks/:id/playback`'s query that makes the server pick streams this engine plays. */
  playbackQuery(): Pick<PlaybackQuery, 'codecs' | 'containers' | 'engine'>
  /** The browser refused to start audio; `unlock()` from a click or key press fixes it. */
  isBlocked(): boolean
  /** Call from a user gesture: resumes the output and starts a play the browser held back. */
  unlock(): void
  /** Call from a user gesture: opens the output before the first play. Resolves with whether the context is running when known. */
  warm(): void | Promise<boolean>
  /** Fires when the browser or OS pauses playback externally (e.g. headphones unplugged or another app taking audio). */
  onInterrupted?(listener: (entryId: string) => void): () => void
  /** This browser's equalizer curve or graphic bands in dB (see `EQ_BANDS`); null preamp follows the largest boost. */
  setEqualizer(gains: EqGains | EqualizerCurve | null, preamp?: number | null): void
  /** Plays through the output device `sinkId` ('' for the system's default). Rejects on failure, or calls unavailable if the context only opens later. */
  setOutputDevice(sinkId: string, unavailable?: () => void): Promise<void>
  /** Crossfades between songs over `seconds` (0 is off), where the engine can (`CrossfadeEngine`). */
  setCrossfade?(seconds: number): void
  /** Fits each crossfade to the songs' outro and intro, where the engine can (`CrossfadeEngine`). */
  setSmartTransitions?(on: boolean): void
  /**
   * What this page hears, for the playing bars: the output's analyser, or null before the first
   * play (the context is made then) and for an engine that plays into another's graph.
   */
  analyser?(): AnalyserNode | null
  /** Hardware + Web Audio output latency in milliseconds, for subtracting from heard playhead beacons. */
  outputLatencyMs?(): number
  /** Stops playback and releases the elements and the audio context. */
  dispose(): void
}
