import { contextLabel, formatSampleRate, streamFormat } from '@squirmy/client-core';
import type { QueueEntry, SessionQueue, SessionState, SignalPath } from '@squirmy/contracts';
import { STILL_LOADING_LABEL } from '../../player/loading';
import type { QueueList } from '../../player/session';

export type UpcomingSection = { key: QueueList; title: string; data: QueueEntry[] };

/** Keep the original entries and section identity, even for repeated copies of a song. */
export function upcomingSections(
  queue: Pick<SessionQueue, 'manual' | 'queue' | 'autoplayQueue'>,
  modes: Pick<SessionState, 'autoplay' | 'context'>,
): UpcomingSection[] {
  const source = contextLabel(modes.context)?.title;
  const sections: UpcomingSection[] = [
    { key: 'manual', title: 'Next in Queue', data: queue.manual },
    { key: 'context', title: source ? `Next from ${source}` : 'Next in Playback Order', data: queue.queue },
    { key: 'autoplay', title: 'Autoplay', data: modes.autoplay ? queue.autoplayQueue : [] },
  ];
  return sections.filter(section => section.data.length);
}

/** A delivery report describes what reaches the listener, even for a transcoded master. */
export function formatLine(signal: SignalPath | null, compact = false): string {
  const format = streamFormat(signal);
  if (!format || !signal) return '';
  const { lossless, bitDepth, sampleRate } = signal.delivery;
  if (!lossless || format.label === 'Dolby Atmos') return format.label;
  if (compact) return bitDepth && sampleRate ? `${format.label} ${bitDepth}/${sampleRate / 1000}` : format.label;
  const resolution = [bitDepth && `${bitDepth}-bit`, sampleRate && formatSampleRate(sampleRate)].filter(Boolean).join(' / ');
  return [format.label, resolution].filter(Boolean).join(' · ');
}

export function deviceSummary(title: string | undefined, hasCurrent: boolean, where: string | null) {
  if (title === undefined && !hasCurrent) return { summary: 'Nothing playing', hint: null };
  if (where) return { summary: where, hint: null };
  return { summary: title ? `${title} · Paused` : 'Paused on this queue', hint: 'Choose a device to resume' };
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

export type Chrome = 'shown' | 'menu' | 'idle';
export type Panel = 'artwork' | 'lyrics' | 'queue';

export function togglePanel(open: Panel, pressed: Exclude<Panel, 'artwork'>): Panel {
  return open === pressed ? 'artwork' : pressed;
}

/** Whether the controls may fade by themselves: only while music plays and nothing is wrong. */
export function canIdle({ playing, failed }: { playing: boolean; failed: boolean }): boolean {
  return playing && !failed;
}
