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
 * thread to read without calling `lineLook`: entry `i` is the look `i - reach - 1` lines away.
 * Lines farther away than `reach + 1` look like the last entry on their side. Without `timed`
 * (plain lyrics) every line is bright.
 */
export type LookTable = { reach: number; opacity: number[]; blur: number[]; browsedOpacity: number[] };

/**
 * The line after the sung one, on Android: sharp and half-bright, so a reader sees what comes
 * next, quieter than the sung line but readable (iOS blurs it like the rest).
 */
export const upcoming: LineLook = { opacity: 0.55, blur: 0 };

export function lookTable(reach: number, { blur, timed }: { blur: boolean; timed: boolean }): LookTable {
  const opacity: number[] = [];
  const blurs: number[] = [];
  const browsedOpacity: number[] = [];
  for (let distance = -reach - 1; distance <= reach + 1; distance += 1) {
    const look: LineLook = timed && distance === 1 ? upcoming : lineLook(timed ? distance : null, { browsing: false, blur, reach });
    opacity.push(look.opacity);
    blurs.push(look.blur);
    browsedOpacity.push(lineLook(timed ? distance : null, { browsing: true, blur, reach }).opacity);
  }
  return { reach, opacity, blur: blurs, browsedOpacity };
}

/** Where a line `distance` lines from the sung one reads in a `LookTable`. */
export function lookIndex(table: LookTable, distance: number): number {
  'worklet';
  const edge = table.reach + 1;
  return Math.max(-edge, Math.min(edge, Math.round(distance))) + edge;
}
