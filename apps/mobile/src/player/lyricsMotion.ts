import type { LyricWord } from '@squirmy/contracts';
import { lineLook, type LineLook } from './lyrics';

/** How long a newly sung word takes to light up, in milliseconds, however short or long the word is. */
export const wordFade = { min: 120, max: 600, fallback: 400 };

/**
 * How long the newest of `count` started words takes to light up: as long as it is sung (its
 * `endMs`), or else until the next word starts or, for the last word, `lineEndMs` (the next
 * line's start), kept between `wordFade.min` and `wordFade.max`. Zero before any word has started.
 */
export function wordFadeMs(words: readonly (Pick<LyricWord, 'startMs'> & Partial<Pick<LyricWord, 'endMs'>>)[], count: number, lineEndMs?: number | null): number {
  const word = words[count - 1];
  if (!word) return 0;
  const end = word.endMs !== undefined && word.endMs > word.startMs ? word.endMs : words[count]?.startMs ?? lineEndMs ?? null;
  const lasts = end === null ? wordFade.fallback : end - word.startMs;
  return Math.round(Math.min(wordFade.max, Math.max(wordFade.min, lasts)));
}

/**
 * Whether the sung line's words going from `before` started to `count` is the song moving on by
 * one word, which lights the new word up gradually. A seek, a new line, or anything while
 * paused shows the words as they are at once.
 */
export function wordLightsUp(before: number, count: number, playing: boolean): boolean {
  return playing && count === before + 1;
}

/**
 * Every look a line can have on a lyrics page, by its distance from the sung line, for the UI
 * thread to read without calling `followedLook`: entry `i` is the look `i - reach - 1` lines away.
 * Lines farther away than `reach + 1` look like the last entry on their side. Without `timed`
 * (plain lyrics) every line is bright and full size.
 */
export type LookTable = { reach: number; opacity: number[]; blur: number[]; browsedOpacity: number[]; scale: number[] };

/**
 * The line after the sung one, on Android: sharp and readable, so a reader sees what comes
 * next, quieter than the sung line (iOS blurs it like the rest, but its sung line is bolder).
 */
export const upcoming: LineLook = { opacity: 0.62, blur: 0 };
/**
 * How many lines after the sung one stay sharp, only dimmed step by step, so three or four
 * lines can be read ahead and the page reads full; the blur starts on the line after them.
 */
export const sharpAhead = 3;

/**
 * Every line but the sung one is drawn this much smaller (from its start edge, so it keeps its
 * wrapping and its place), which leaves the sung line the one at full size, as Apple Music does.
 */
export const unsungScale = 0.88;

/** Lines' opacity by how many lines they are after the sung one (the last entry for any farther). */
const ahead = [1, upcoming.opacity, 0.52, 0.45, 0.34, 0.28];
/**
 * And before it: the lines already sung fade a step sooner. The one just sung is only faded,
 * never blurred, as it goes up under the chips (a blurred sliver there reads as a glitch).
 */
const behind = [1, 0.24, 0.2, 0.16];
/** Blur in points by distance, ahead and behind, more each line out, lighter than iOS's (none on the lines kept sharp). */
const aheadBlur = [0, 0, 0, 0, 1.2, 2, 2.8];
const behindBlur = [0, 0, 1.2, 1.8, 2.8];

/**
 * How a line looks `distance` lines from the sung one while the page follows the song, on
 * Android: dimmer in steps, the next `sharpAhead` lines sharp so they read at a glance, and the
 * lines past them (and those already sung but the last) blurred more the farther they are.
 * Without `blur` the lines are only dimmed; beyond `reach` they are only dimmed too (they are off screen).
 */
export function followedLook(distance: number, { blur, reach }: { blur: boolean; reach: number }): LineLook {
  if (distance === 0) return { opacity: 1, blur: 0 };
  const away = Math.abs(distance);
  const steps = distance > 0 ? ahead : behind;
  const blurs = distance > 0 ? aheadBlur : behindBlur;
  const opacity = steps[Math.min(away, steps.length - 1)]!;
  if (distance > 0 && distance <= sharpAhead) return { opacity, blur: 0 };
  return { opacity, blur: blur && away <= reach ? blurs[Math.min(away, blurs.length - 1)]! : 0 };
}

export function lookTable(reach: number, { blur, timed }: { blur: boolean; timed: boolean }): LookTable {
  const opacity: number[] = [];
  const blurs: number[] = [];
  const browsedOpacity: number[] = [];
  const scale: number[] = [];
  for (let distance = -reach - 1; distance <= reach + 1; distance += 1) {
    const look: LineLook = timed ? followedLook(distance, { blur, reach }) : { opacity: 1, blur: 0 };
    opacity.push(look.opacity);
    blurs.push(look.blur);
    browsedOpacity.push(lineLook(timed ? distance : null, { browsing: true, blur, reach }).opacity);
    scale.push(timed && distance !== 0 ? unsungScale : 1);
  }
  return { reach, opacity, blur: blurs, browsedOpacity, scale };
}

/** Where a line `distance` lines from the sung one reads in a `LookTable`. */
export function lookIndex(table: LookTable, distance: number): number {
  'worklet';
  const edge = table.reach + 1;
  return Math.max(-edge, Math.min(edge, Math.round(distance))) + edge;
}
