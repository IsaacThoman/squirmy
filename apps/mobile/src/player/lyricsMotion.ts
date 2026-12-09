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
 * next, quieter than the sung line. Every line past it is blurred, more the farther it is, as on
 * iOS, which gives the page its depth.
 */
export const upcoming: LineLook = { opacity: 0.62, blur: 0 };

/** Lines' opacity by how many lines they are after the sung one (the last entry for any farther). */
const ahead = [1, upcoming.opacity, 0.48, 0.38, 0.31, 0.26];
/**
 * And before it: the lines already sung fade a step sooner. The one just sung is only faded,
 * never blurred, as it goes up under the chips (a blurred sliver there reads as a glitch).
 */
const behind = [1, 0.24, 0.2, 0.16];
/**
 * Blur in points by distance, ahead and behind: none on the next line and the one just sung,
 * then about iOS's step (1.1 points a line), a little lighter so text two lines out still has a shape.
 */
const aheadBlur = [0, 0, 1.2, 2.2, 3.2, 4.2, 5];
const behindBlur = [0, 0, 1.4, 2.4, 3.4];
/**
 * Lines' size by distance, either way: the sung line full size and the others smaller the
 * farther they are (from their start edge, so each keeps its wrapping and its place), so the
 * page recedes from the sung line as Apple Music's does.
 */
const scales = [1, 0.92, 0.89, 0.87, 0.86];

/** The smallest a line is drawn: the scale of the lines farthest from the sung one. */
export const farthestScale = scales[scales.length - 1]!;

/**
 * In dark, light text at a given opacity reads brighter than dark text at the same opacity in
 * light: the lines around the sung one go this much dimmer, so the next line sits at about 45 %
 * and the sung one stands out as clearly as it does in light.
 */
export const darkDim = 0.73;

/**
 * How a line looks `distance` lines from the sung one while the page follows the song, on
 * Android: dimmer in steps (more in `dark`, `darkDim`), the next line sharp so it reads at a
 * glance, and every line past it (and those already sung but the last) blurred more the farther
 * it is. Without `blur` the lines are only dimmed; beyond `reach` they are only dimmed too (they
 * are off screen).
 */
export function followedLook(distance: number, { blur, reach, dark = false }: { blur: boolean; reach: number; dark?: boolean }): LineLook {
  if (distance === 0) return { opacity: 1, blur: 0 };
  const away = Math.abs(distance);
  const steps = distance > 0 ? ahead : behind;
  const blurs = distance > 0 ? aheadBlur : behindBlur;
  const opacity = steps[Math.min(away, steps.length - 1)]! * (dark ? darkDim : 1);
  return { opacity, blur: blur && away <= reach ? blurs[Math.min(away, blurs.length - 1)]! : 0 };
}

/** How large a line is drawn `distance` lines from the sung one, while the page follows the song. */
export function followedScale(distance: number): number {
  return scales[Math.min(Math.abs(distance), scales.length - 1)]!;
}

export function lookTable(reach: number, { blur, timed, dark = false }: { blur: boolean; timed: boolean; dark?: boolean }): LookTable {
  const opacity: number[] = [];
  const blurs: number[] = [];
  const browsedOpacity: number[] = [];
  const scale: number[] = [];
  for (let distance = -reach - 1; distance <= reach + 1; distance += 1) {
    const look: LineLook = timed ? followedLook(distance, { blur, reach, dark }) : { opacity: 1, blur: 0 };
    opacity.push(look.opacity);
    blurs.push(look.blur);
    browsedOpacity.push(lineLook(timed ? distance : null, { browsing: true, blur, reach }).opacity);
    scale.push(timed ? followedScale(distance) : 1);
  }
  return { reach, opacity, blur: blurs, browsedOpacity, scale };
}

/** Where a line `distance` lines from the sung one reads in a `LookTable`. */
export function lookIndex(table: LookTable, distance: number): number {
  'worklet';
  const edge = table.reach + 1;
  return Math.max(-edge, Math.min(edge, Math.round(distance))) + edge;
}

/**
 * Where the sung line's top sits on a phone's lyrics page, in points from the page's top: about
 * a third of the way down the screen (`sungLineAt` of `screen`, the page starting `pageTop` down
 * it), as iOS's sits, so the lines before it show above and the ones to come fill the page
 * below, whether the transport shows or not (it never moves when the transport comes and goes).
 * Never so high that the line before it has no room under the chrome over the page's top
 * (the song's row and the chips, `chrome` points), on a page `page` points tall.
 */
export const sungLineAt = 0.35;
export function sungLineAnchor({ page, chrome, fontScale, screen, pageTop }: { page: number; chrome: number; fontScale: number; screen: number; pageTop: number }): number {
  const underChrome = chrome + Math.min(40 + 26 * fontScale, page * 0.3 || Infinity);
  return Math.round(Math.max(underChrome, screen * sungLineAt - pageTop));
}
