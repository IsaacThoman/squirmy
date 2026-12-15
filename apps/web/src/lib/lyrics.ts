import { lyricsAnswer, type TimedLyric } from '@squirmy/client-core'
import type { Lyrics } from '@squirmy/contracts'

export { parseLrc, wordProgress } from '@squirmy/client-core'

/**
 * The current track's lyrics for the player, and where they stand. "No lyrics" (`none`) only once
 * the server said so, or offline without a downloaded copy: before the answer, while the server is
 * still looking (`pending`), or after a failure, they may exist. A retry after a failure shows as
 * loading again.
 *
 * @param hasLyrics the track's `hasLyrics`; undefined while its summary is not in.
 * @param answer the server's: null when it said there are none (a 404), undefined before it.
 * @param kept the downloaded copy's, if any.
 */
const hasLyricContent = (lyrics: Lyrics | null | undefined): lyrics is Lyrics =>
  Boolean(lyrics && !lyrics.pending && (lyrics.instrumental || Boolean(lyrics.plain) || lyrics.lines.length > 0))

export function playerLyrics({ hasLyrics, answer, kept, offline, failed }: {
  hasLyrics: boolean | null | undefined
  answer: Lyrics | null | undefined
  kept: Lyrics | null | undefined
  offline: boolean
  failed: boolean
}): { lyrics: Lyrics | null; status: 'none' | 'loading' | 'failed' | 'ready' } {
  const lyrics = hasLyricContent(answer) ? answer : hasLyricContent(kept) ? kept : null
  if (lyrics) return { lyrics, status: 'ready' }
  if (offline || (answer && !answer.pending) || lyricsAnswer(hasLyrics, answer) === 'none') return { lyrics: null, status: 'none' }
  return { lyrics: null, status: failed ? 'failed' : 'loading' }
}

/** The timed lines of a track's lyrics, as the server read them, with word times; none without synced lyrics. */
export function syncedLines(lyrics: Pick<Lyrics, 'lines'> | null | undefined): TimedLyric[] {
  return lyrics?.lines ?? []
}

/** Index of the line being sung in timestamp order, or -1 before the first. */
export function activeLine(lines: readonly TimedLyric[], positionMs: number): number {
  let first = 0
  let end = lines.length
  while (first < end) {
    const middle = first + Math.floor((end - first) / 2)
    if (lines[middle]!.startMs <= positionMs) first = middle + 1
    else end = middle
  }
  return first - 1
}

/** How a line is drawn: its opacity, and how blurred it is in px. */
export type LineLook = { opacity: number; blur: number }

const blurStep = 1.1
const blurMax = 5.5
const dimmed = 0.3
/** While a reader scrolls by hand, every line is readable, the sung one still a little brighter. */
const browsed = 0.62
/** After a reader stops scrolling, this long until the lyrics go back to the sung line, in ms. */
export const resumeFollowMs = 3000

/**
 * How a line looks `distance` lines from the one being sung, as the iOS app (and Apple Music)
 * draws lyrics: the sung line bright and sharp, the others dim and blurred more the farther they
 * are, up to a limit. No line is too far to blur: how many are on screen depends on the window,
 * so a distance past which they are taken to be out of view leaves sharp lines in a tall one.
 * While a reader scrolls (`browsing`) nothing is blurred. Before the first line is sung every
 * line waits dim, counted from just above the first.
 */
export function lineLook(distance: number, browsing: boolean): LineLook {
  if (distance === 0) return { opacity: 1, blur: 0 }
  if (browsing) return { opacity: browsed, blur: 0 }
  return { opacity: dimmed, blur: Math.min(blurMax, Math.abs(distance) * blurStep) }
}
