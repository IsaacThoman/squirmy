import { contextLabel, formatGain, formatSampleRate, streamFormat } from '@squirmy/client-core';
import type { PlaybackContext, QueueEntry, SessionQueue, SessionState, SignalPath, TrackSonic } from '@squirmy/contracts';
import { getVisualizerMode, VISUALIZER_MODES, type VisualizerModeId } from '@squirmy/visualizers';
import { STILL_LOADING_LABEL } from '../../player/loading';
import type { QueuePosition } from '../../player/session';

/**
 * The arithmetic behind the TV's Now Playing: which songs the carousel shows, how the remote
 * moves the playhead, and what the line under the titles says. Kept apart from the views so
 * it can be tested.
 */

/** A song in the carousel, `offset` places from the one playing (negative: already played). */
export type Slot = { entry: QueueEntry; offset: number };

/**
 * The songs around the one playing, as the system's music app lines them up: everything played
 * before it to the left, what plays next to the right. After the queue come the autoplay
 * suggestions while autoplay is on, since they play next. Empty when nothing plays.
 */
export function carouselSlots(
  session: Pick<SessionState, 'current' | 'autoplay'>,
  queue: Pick<SessionQueue, 'manual' | 'queue' | 'history' | 'autoplayQueue'>,
): Slot[] {
  if (!session.current) return [];
  const { history } = queue;
  const before = history.map((entry, index) => ({ entry, offset: index - history.length }));
  const upcoming = [...queue.manual, ...queue.queue];
  const ahead = (session.autoplay ? [...upcoming, ...queue.autoplayQueue] : upcoming)
    .map((entry, index) => ({ entry, offset: index + 1 }));
  return [...before, { entry: session.current, offset: 0 }, ...ahead];
}

/**
 * How many covers either side of the one in the middle are drawn: the next one, the one that
 * peeks in at the screen's edge, and one more that slides in when focus moves.
 */
export const carouselReach = 3;

/**
 * The covers drawn while the one `centre` places from the song playing is in the middle of the
 * screen. The song playing is always among them, so focus can always go back to it.
 */
export function carouselWindow(slots: readonly Slot[], centre: number, reach = carouselReach): Slot[] {
  return slots.filter(slot => slot.offset === 0 || Math.abs(slot.offset - centre) <= reach);
}

/**
 * Where the cover focus is on sits from the song playing, which puts it in the middle of the
 * screen; 0 (the song playing) when nothing is browsed or the song browsed has left the queue.
 */
export function browsedOffset(slots: readonly Slot[], browsedId: string | null): number {
  if (!browsedId) return 0;
  return slots.find(slot => slot.entry.id === browsedId)?.offset ?? 0;
}

/**
 * Whether the cover `offset` places from the song playing can take focus. With the queue shown,
 * the one in the middle and its neighbours can, as the system's music app allows; the ones further
 * out are cut off by the screen's edges until focus moves on. With neither panel only the song
 * playing is shown; with the lyrics or the full-screen visualizer, the carousel hides or gives way.
 */
export function canFocusCover(offset: number, centre: number, view: Panel = 'queue'): boolean {
  if (view === 'lyrics' || view === 'visualizer') return false;
  if (view === 'none') return offset === 0;
  return Math.abs(offset - centre) <= 1;
}

/** After this long without a move among the covers, the carousel goes back to the song playing. */
export const carouselReturnMs = 5000;

/**
 * Where a cover ahead of the song playing sits in what plays next, for its menu's moves: among
 * the songs queued by hand (`manual` of them), the rest of the context (`context`), or the
 * autoplay suggestions that follow. Undefined for the song playing and the songs played.
 */
export function queuePlace(offset: number, manual: number, context: number, suggested: number): QueuePosition | undefined {
  if (offset <= 0) return undefined;
  if (offset <= manual) return { index: offset - 1, total: manual, list: 'manual' };
  if (offset <= manual + context) return { index: offset - 1 - manual, total: context, list: 'context' };
  return { index: offset - 1 - manual - context, total: suggested, list: 'autoplay' };
}

/** What selecting a cover does: play or pause the song playing, go back, or play another song now. */
export type CoverPick = 'playPause' | 'previous' | 'queueEntry' | 'again';

/**
 * The one playing plays and pauses; the one before goes back to it, as the remote's previous
 * does; a song further back is played again; a song ahead is played from the queue, skipping
 * those before it.
 */
export function coverPick(offset: number): CoverPick {
  if (offset === 0) return 'playPause';
  if (offset === -1) return 'previous';
  return offset < 0 ? 'again' : 'queueEntry';
}

/**
 * Where the song now playing sat in the carousel before it changed, so the strip can slide
 * from there: 1 when playback moved on to the next song, -1 when it went back. 0 when the
 * song was not in view (a jump from the queue), which fades in rather than slides.
 */
export function slideFrom(previous: readonly Slot[], currentId: string | undefined): number {
  return previous.find(slot => slot.entry.id === currentId)?.offset ?? 0;
}

/** One press of the remote's left or right moves the playhead this far, as the system's players do. */
export const seekStepMs = 10_000;
/** Holding left or right moves it this far. */
export const longSeekStepMs = 30_000;
/** After the last press the playhead waits this long before playback seeks to it, so presses add up. */
export const seekSettleMs = 700;

const seekSteps: Readonly<Record<string, number>> = {
  left: -seekStepMs,
  right: seekStepMs,
  longLeft: -longSeekStepMs,
  longRight: longSeekStepMs,
};

/** How far a remote event moves the playhead, or null for one that does not. */
export function seekStep(eventType: string): number | null {
  return seekSteps[eventType] ?? null;
}

/** `from` moved by `step`, kept inside the song. A song of unknown length cannot be moved. */
export function steppedPosition(from: number, step: number, durationMs: number): number {
  if (!(durationMs > 0)) return from;
  return Math.min(Math.max(0, from + step), durationMs);
}

/** The share of the song played, 0 to 1. */
export function progressOf(positionMs: number, durationMs: number): number {
  return durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;
}

/**
 * Where the elapsed time sits under the scrubber: centred under the playhead, as the system's
 * music app draws it, but never past the bar's start, nor over the time left at its end, which
 * is `endWidth` wide. `labelWidth` is the elapsed time's width.
 */
export function elapsedLeft(progress: number, barWidth: number, labelWidth: number, endWidth = 0): number {
  const centre = progress * barWidth - labelWidth / 2;
  return Math.min(Math.max(0, centre), Math.max(0, barWidth - labelWidth - endWidth));
}

/**
 * The quiet line at the top of the screen: where the music comes from (the album, playlist or
 * artist it was started from), or the song's album when it was started from nowhere in particular.
 */
export function containerTitle(context: PlaybackContext | null | undefined, albumTitle: string | undefined): string {
  return contextLabel(context)?.title ?? albumTitle ?? '';
}

export type StatusTone = 'notice' | 'quiet';
export type StatusLine = { text: string; detail?: string; tone: StatusTone } | null;

/**
 * What the line under the titles says, the most pressing first: what playback has to report
 * (a skipped song, a pause the server caused), a song that is slow to load, and where the music
 * plays when it is not this Apple TV. Nothing while all is well here.
 */
export function statusLine({ notice, slow, remote, where, detached }: {
  notice: { message: string; detail?: string } | null;
  slow: boolean;
  /** Another device plays; this Apple TV controls it. */
  remote: boolean;
  /** "Playing on Isaac’s iPhone", from `whereItPlays`. */
  where: string;
  detached: boolean;
}): StatusLine {
  if (notice) return { text: notice.message, ...notice.detail && { detail: notice.detail }, tone: 'notice' };
  if (slow) return { text: STILL_LOADING_LABEL, tone: 'quiet' };
  if (remote) return { text: where, tone: 'quiet' };
  if (detached) return { text: 'Only on this Apple TV', tone: 'quiet' };
  return null;
}

/** Without a press for this long while music plays, the controls fade away and leave the covers. */
export const idleAfterMs = 6000;

/**
 * What of Now Playing's controls is on screen: all of it, all but the scrubber (after Menu's
 * first press), or only the covers and titles (left alone while music plays).
 */
export type Chrome = 'shown' | 'menu' | 'idle';

/**
 * What Now Playing shows, chosen with the Visualizer, Lyrics and Queue buttons: the full-screen
 * Metal visualizer, the lyrics beside the cover, the queue as covers from left to right, or
 * neither (the song playing alone, in the middle).
 */
export type Panel = 'none' | 'lyrics' | 'queue' | 'visualizer';

/** The Visualizer, Lyrics and Queue buttons choose their view, and go back to neither when it is the one shown. */
export function togglePanel(open: Panel, pressed: Exclude<Panel, 'none'>): Panel {
  return open === pressed ? 'none' : pressed;
}

/** Whether the controls may fade by themselves: only while music plays and nothing is wrong. */
export function canIdle({ playing, failed }: { playing: boolean; failed: boolean }): boolean {
  return playing && !failed;
}

/** Smooth dimming behind overlays in visualizer mode so controls and lyrics stay legible. */
export function visualizerOverlayDim({ chrome, showLyrics }: { chrome: Chrome; showLyrics: boolean }): number {
  if (chrome === 'shown') return 0.42;
  return showLyrics ? 0.34 : 0;
}

const modeSteps: Readonly<Record<string, -1 | 1>> = {
  left: -1,
  swipeLeft: -1,
  right: 1,
  swipeRight: 1,
};

/** Direction a Siri Remote event cycles visualizer modes, or null for any other event. */
export function visualizerModeStep(eventType: string): -1 | 1 | null {
  return modeSteps[eventType] ?? null;
}

/** Mode banner heading, e.g. "Feedback Warp · 2/6". */
export function visualizerModeBannerTitle(mode: VisualizerModeId): string {
  const info = getVisualizerMode(mode);
  const index = Math.max(0, VISUALIZER_MODES.findIndex(item => item.id === mode));
  return `${info.name} · ${index + 1}/${VISUALIZER_MODES.length}`;
}

export type StudioScopeReadout = {
  /** Audio path pieces: codec, sample rate, bit depth, normalization. */
  format: string[];
  /** Sonic analysis pieces: BPM and musical key / Camelot. */
  sonic: string[];
  /** Output device name (when known) and DSP / telemetry source tag. */
  sourceLabel: string;
  deviceName: string | null;
  liveSync: boolean;
};

/**
 * Formatted monospace signal-path and sonic telemetry for the Studio Scope HUD.
 */
export function studioScopeReadout({ signal, sonic, deviceName, remote, liveTelemetry }: {
  signal: SignalPath | null;
  sonic: Pick<TrackSonic, 'bpm' | 'key' | 'camelot'> | null | undefined;
  deviceName?: string | null;
  remote: boolean;
  liveTelemetry: boolean;
}): StudioScopeReadout {
  const codec = streamFormat(signal)?.label ?? null;
  const sampleRate = signal?.delivery.sampleRate ?? (!signal?.delivery.transcoded ? signal?.source?.sampleRate : null) ?? null;
  const bitDepth = signal?.delivery.bitDepth ?? (!signal?.delivery.transcoded ? signal?.source?.bitDepth : null) ?? null;
  const norm = signal?.normalization;
  const normLabel = norm?.applied && norm.gainDb !== null ? `NORM ${formatGain(norm.gainDb)}` : null;

  const format = [
    codec,
    sampleRate ? formatSampleRate(sampleRate) : null,
    bitDepth ? `${bitDepth}-bit` : null,
    normLabel,
  ].filter((part): part is string => Boolean(part));

  const bpmLabel = sonic?.bpm != null ? `${Math.round(sonic.bpm)} BPM` : null;
  const keyLabel = sonic?.camelot
    ? (sonic.key ? `${sonic.camelot} · ${sonic.key}` : sonic.camelot)
    : sonic?.key ?? null;
  const sonicParts = [bpmLabel, keyLabel].filter((part): part is string => Boolean(part));

  const sourceLabel = liveTelemetry ? 'LIVE SYNC' : remote ? 'BEAT GRID' : 'LIVE DSP';
  return {
    format,
    sonic: sonicParts,
    sourceLabel,
    deviceName: deviceName?.trim() ? deviceName.trim() : null,
    liveSync: liveTelemetry,
  };
}
