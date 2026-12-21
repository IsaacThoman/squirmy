import { contextLabel } from '@squirmy/client-core';
import type { PlaybackContext } from '@squirmy/contracts';
import { STILL_LOADING_LABEL } from '../../player/loading';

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

export type PanelButton = 'lyrics' | 'queue';
export type Panel = 'none' | PanelButton | 'both';
export type Art = 'center' | 'compact' | 'hidden';
export type PlayerView = { panel: Panel; artwork?: Art };

export function displayView(view: PlayerView, liquid: boolean) {
  const artwork = view.artwork ?? (liquid ? 'hidden' : 'center');
  const panel = artwork === 'center' && view.panel === 'both' ? 'lyrics' : view.panel;
  return {
    artwork, panel,
    lyrics: panel === 'lyrics' || panel === 'both',
    queue: panel === 'queue' || panel === 'both',
  };
}

/** A full cover occupies one column. Smaller layouts leave both columns available. */
export function togglePanel(view: PlayerView, liquid: boolean, pressed: PanelButton): PlayerView {
  const { artwork, panel } = displayView(view, liquid);
  if (panel === 'both') return { ...view, panel: pressed === 'lyrics' ? 'queue' : 'lyrics' };
  if (panel === pressed) return { ...view, panel: 'none' };
  return { ...view, panel: artwork !== 'center' && panel !== 'none' ? 'both' : pressed };
}

/** Whether the controls may fade by themselves: only while music plays and nothing is wrong. */
export function canIdle({ playing, failed }: { playing: boolean; failed: boolean }): boolean {
  return playing && !failed;
}
