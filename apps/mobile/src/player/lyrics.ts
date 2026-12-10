import { LYRIC_GAP } from '@squirmy/client-core';
import type { Lyrics, LyricWord, TrackSummary } from '@squirmy/contracts';

/** A line to show: its words' times when the lyrics have them, and a translation to show under it. */
export type LyricLine = { text: string; startMs: number | null; words?: readonly LyricWord[]; translation?: string };

/**
 * Lines to show for a track's lyrics: timed lines in order when synced LRC exists (the
 * server's reading, `lines`, with word times and translations), the plain text otherwise.
 */
export function lyricLines(lyrics: Pick<Lyrics, 'plain' | 'lines'> | null | undefined): { lines: LyricLine[]; synced: boolean } {
  const timed = lyrics?.lines ?? [];
  // Empty timed lines mark instrumental gaps; lyrics that are nothing but gaps have no words to follow.
  if (timed.some(line => line.text)) return { lines: timed.map(line => line.text ? line : { ...line, text: LYRIC_GAP }), synced: true };
  const plain = (lyrics?.plain ?? '').split(/\r?\n/).map(text => text.trim()).filter(Boolean);
  return { lines: plain.map(text => ({ text, startMs: null })), synced: false };
}

/**
 * How many of a line's words have started at `positionMs`, and when the next one starts (null
 * once all have), so the sung line can light word by word without a clock ticking between them.
 */
export function wordsStarted(words: readonly Pick<LyricWord, 'startMs'>[], positionMs: number): { count: number; nextAt: number | null } {
  let count = 0;
  while (count < words.length && words[count]!.startMs <= positionMs) count += 1;
  return { count, nextAt: words[count]?.startMs ?? null };
}

/** A run of a lyric line's text, and whether it is drawn lit (`sung`) or still to come. */
export type LyricSpan = { text: string; sung: boolean };

/**
 * A line timed word by word as the runs of text the phone draws it in: word by word while it is
 * sung (the first `sung` lit), otherwise the whole line as one lit run. Always at least one run,
 * so such a line is always drawn the same way (one SwiftUI text of nested runs); a line without
 * word times is only ever its plain string. A line is never a plain string in one state and runs
 * in another: Expo UI's native text keeps a plain string it was given before it was given runs and
 * draws both, which printed a line twice ("鳥がさきに答えた鳥がさきに答えた") once its
 * romanization was turned on. The phonetics and the translation are never part of the line:
 * they are drawn under it apart.
 */
export function lyricSpans(line: string, words: readonly { text: string }[] | undefined, sung: number | null): LyricSpan[] {
  if (sung === null || !words?.length) return [{ text: line, sung: true }];
  return words.map((word, index) => ({ text: word.text, sung: index < sung }));
}

/** Where a line is drawn on a lyrics page: its top and height, in points. */
export type LineBox = { top: number; height: number };

/** The space under a line of lyrics on the phone and iPad, part of its row. */
export const lineSpacing = 20;

/**
 * Where the sung line's top sits on a page, in points from the page's top. Beside the cover
 * (iPad and TV, as on the web) the line is centred on `middle`, the cover's middle, though never
 * above `highest`. Without one (the phone, whose lyrics sit under the song's title) it is at `highest`.
 */
export function sungLineTop(height: number, highest: number, middle?: number): number {
  return middle === undefined ? highest : Math.max(highest, Math.round(middle - height / 2));
}

/** The index of the line sung at `positionMs`, or -1 before the first. */
export function activeLine(lines: readonly LyricLine[], positionMs: number): number {
  let active = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const start = lines[index]!.startMs;
    if (start === null || start > positionMs) break;
    active = index;
  }
  return active;
}

/**
 * Whether a line, by its center, is in the part of the lyrics a reader sees: scrolled to
 * `offset` with `viewport` points showing. A reader who scrolls back to the sung line has
 * returned to it, and the page follows the song again.
 */
export function lineInView(center: number | undefined, offset: number, viewport: number): boolean {
  return center !== undefined && viewport > 0 && center >= offset && center <= offset + viewport;
}

/**
 * Who wrote the song, from an LRC's `[au:…]` (author) or `[lr:…]` (lyricist) tag, for the
 * "Written By" line after the last lyric. Null when the lyrics name no one.
 */
export function lyricCredits(lyrics: Pick<Lyrics, 'synced'> | null | undefined): string | null {
  if (!lyrics?.synced) return null;
  const names = [/^\[au:([^\]]*)\]/im, /^\[lr:([^\]]*)\]/im]
    .map(tag => tag.exec(lyrics.synced!)?.[1]?.trim())
    .find(name => name);
  return names || null;
}

/** The credit line after the last lyric, on the phone and the TV alike. */
export function writtenBy(credits: string): string {
  return `Written By: ${credits}`;
}

/** How a line is drawn: its opacity, and how blurred it is in points. */
export type LineLook = { opacity: number; blur: number };

/** Lines at least this far from the sung one are blurred to the full, however tall the page. */
export const blurReach = 8;
/** The shortest a lyric line is drawn: one line of large title and the space under it. */
const shortestLine = 48;
const blurStep = 1.1;
const blurMax = 5.5;
const dimmed = 0.3;
/** While a reader scrolls by hand, every line is readable, the sung one still a little brighter. */
const browsed = 0.62;

/**
 * How a line looks `distance` lines from the one being sung, as Apple Music draws lyrics:
 * the sung line bright and sharp, the others dim and blurred more the farther they are.
 * While a reader scrolls (`browsing`) nothing is blurred; without `blur` (Reduce Transparency,
 * Reduce Motion, VoiceOver) the lines are only dimmed. Plain lyrics, with no sung line, are all bright.
 */
export function lineLook(distance: number | null, { browsing, blur, reach = blurReach, legible }: {
  browsing: boolean; blur: boolean; reach?: number;
  /**
   * The iPhone and iPad's look (`legibleLook`): the lines to come readable at a glance, as Apple
   * Music's are, where the TV's and Android's keep the deeper dim. `contrast` is Increase Contrast.
   */
  legible?: { contrast: boolean };
}): LineLook {
  if (distance === null || distance === 0) return { opacity: 1, blur: 0 };
  if (browsing) return { opacity: legible?.contrast ? legibleLook.contrastBrowsed : browsed, blur: 0 };
  const away = Math.abs(distance);
  if (legible) {
    const coming = distance > 0;
    const steps = legible.contrast ? (coming ? legibleLook.contrastComing : legibleLook.contrastGone) : coming ? legibleLook.coming : legibleLook.gone;
    // Dimmer step by step the farther a line is, the last step for any farther still.
    const opacity = steps[Math.min(away, steps.length) - 1]!;
    // The next line (and its translation and romanization, drawn with it) stays sharp, so it can be
    // read before it is sung; past it the blur grows a line at a time, half the TV's.
    const soft = blur && !legible.contrast && away <= reach && !(coming && away === 1);
    return { opacity, blur: soft ? Math.min(legibleLook.blurMax, (away - (coming ? 1 : 0)) * blurStep / 2 + 0.4) : 0 };
  }
  return { opacity: dimmed, blur: blur && away <= reach ? Math.min(blurMax, away * blurStep) : 0 };
}

/**
 * The iOS lyrics' dim, by how many lines from the sung one (the last entry for any farther): the
 * next line readable at a glance, the rest dimmer step by step; lines sung a step dimmer still.
 * Blur at most half the TV's. With Increase Contrast every line is sharp and brighter.
 */
export const legibleLook = {
  coming: [0.66, 0.48, 0.38, 0.32, 0.28],
  gone: [0.42, 0.32, 0.26],
  blurMax: 2.75,
  contrastComing: [0.82, 0.7, 0.62],
  contrastGone: [0.62],
  contrastBrowsed: 0.75,
} as const;

/**
 * How far from the sung line the blur reaches on a page `viewport` points tall: every line that
 * can be on screen with it, so none past the end shows sharp on an iPad or with the transport hidden.
 * Lines beyond are only dimmed, which costs nothing to draw while they are off screen.
 */
export function blurReachFor(viewport: number): number {
  return Math.max(blurReach, Math.ceil(viewport / shortestLine) + 1);
}

/** Timing of the lyrics page, in milliseconds. */
export const lyricTiming = {
  /** With nothing touched for this long, the transport fades away and the lyrics take the screen. */
  hideControls: 4000,
  /** After a reader stops scrolling, this long until the page goes back to the sung line. */
  resumeFollow: 3000,
  /**
   * On Apple TV, after the remote last moves through the lines. Longer than the phone's: a remote
   * reads line by line, a press at a time, where a finger takes in a page with one scroll.
   */
  tvResumeFollow: 4500,
};

/**
 * How a lyric line fades at the edges of a page that clips it, as the page scrolls: a line at
 * `top`, `height` tall, in a page `viewport` tall, is clear while it is `fade` or more inside both
 * edges and gone by the time it reaches one, so no line shows cut through. The ranges are for
 * the scroll offset, rising (an interpolation's input must). A page too short for both fades
 * shares what it has between them.
 */
export function edgeFade(top: number, height: number, viewport: number, fade: number): { inputRange: number[]; outputRange: number[] } {
  const enterAt = top + height - viewport;
  const leaveAt = top;
  const room = Math.max(0, Math.min(fade, (leaveAt - enterAt) / 2));
  if (room === 0) return { inputRange: [enterAt, enterAt + 1], outputRange: [0, 0] };
  return { inputRange: [enterAt, enterAt + room, leaveAt - room, leaveAt], outputRange: [0, 1, 1, 0] };
}

/**
 * What the lyrics page shows besides the lines: whether the transport is up, whether the page
 * follows the song, and when either changes on its own.
 */
export type LyricsChrome = {
  controls: boolean;
  following: boolean;
  hideAt: number | null;
  resumeAt: number | null;
};

/**
 * `canHide`: the transport may hide by itself. It may only for synced lyrics, while playing
 * and with VoiceOver off. `synced`: the page has a sung line to follow.
 */
export type ChromeRules = { canHide: boolean; synced: boolean };

export type ChromeEvent =
  /** The page came on screen. */
  | { type: 'show' }
  /** The page has gone off screen: stop its timers and return to following the sung line. */
  | { type: 'hide' }
  /** The rules changed: playback paused, VoiceOver turned on, lyrics loaded. */
  | { type: 'rules' }
  /** A tap on the lyrics, or on a line: the transport comes back and the page follows the song again. */
  | { type: 'tap' }
  /** A touch on the transport itself keeps it up. */
  | { type: 'touchControls' }
  /** A reader puts a finger on the lyrics to scroll them: the page stops following, and the transport stays as it is until they move. */
  | { type: 'grab' }
  /** A reader scrolls on through the lyrics: the transport gets out of the way. */
  | { type: 'scroll' }
  /** A reader scrolls back up the lyrics: the transport comes back, as in Apple Music. */
  | { type: 'scrollBack' }
  /** The scroll has come to rest. */
  | { type: 'rest' }
  /** Time has passed; see `chromeDeadline`. */
  | { type: 'tick' };

export const initialChrome: LyricsChrome = { controls: true, following: true, hideAt: null, resumeAt: null };

/**
 * The lyrics page's rules, as Apple Music's lyrics behave: the transport hides a few seconds
 * after the last touch and comes back on a tap. Scrolling on through the lyrics hides it too,
 * and scrolling back up brings it back. Either stops the page following the song until a few
 * seconds after the scroll rests, or a tap.
 */
export function lyricsChrome(state: LyricsChrome, event: ChromeEvent, now: number, rules: ChromeRules): LyricsChrome {
  const hideAt = rules.canHide ? now + lyricTiming.hideControls : null;
  switch (event.type) {
    case 'show':
      return { controls: true, following: true, hideAt, resumeAt: null };
    case 'hide':
      return initialChrome;
    case 'rules':
      if (!rules.canHide) return { ...state, controls: true, hideAt: null };
      return state.controls && state.hideAt === null ? { ...state, hideAt } : state;
    case 'tap':
      return { controls: true, following: true, hideAt, resumeAt: null };
    case 'touchControls':
      return { ...state, controls: true, hideAt };
    case 'grab':
      // The transport stays while the finger is down; `rest` starts its timer again.
      return { ...state, following: !rules.synced, hideAt: rules.canHide ? null : state.hideAt, resumeAt: null };
    case 'scroll':
      return {
        controls: rules.canHide ? false : state.controls,
        following: !rules.synced,
        hideAt: rules.canHide ? null : state.hideAt,
        resumeAt: null,
      };
    case 'scrollBack':
      return { controls: true, following: !rules.synced, hideAt: null, resumeAt: null };
    case 'rest': {
      const hide = state.controls && rules.canHide && state.hideAt === null ? { hideAt } : {};
      return state.following ? { ...state, ...hide } : { ...state, ...hide, resumeAt: now + lyricTiming.resumeFollow };
    }
    case 'tick': {
      let next = state;
      if (next.hideAt !== null && now >= next.hideAt) next = { ...next, controls: false, hideAt: null };
      if (next.resumeAt !== null && now >= next.resumeAt) next = { ...next, following: true, resumeAt: null };
      return next;
    }
  }
}

/** How far a scroll must carry the lyrics one way before it counts as turning that way, in points. */
export const scrollTurn = 12;

/**
 * The run of a scroll so far, after a step of `step` points (positive is on through the
 * lyrics): steps the same way add up, and a step the other way starts a new run. A run of
 * `scrollTurn` or more decides which way the reader is going, so a finger's wobble does not.
 */
export function scrollRun(run: number, step: number): number {
  'worklet';
  return run === 0 || Math.sign(step) === Math.sign(run) ? run + step : step;
}

/** When the chrome next changes by itself, or null if it waits for a touch. */
export function chromeDeadline(state: LyricsChrome): number | null {
  const times = [state.hideAt, state.resumeAt].filter((time): time is number => time !== null);
  return times.length ? Math.min(...times) : null;
}

const springResponse = 0.5;
const springDamping = 0.82;
/** Long enough for the lines' spring to settle. */
export const waveDuration = 900;

/**
 * The share of their starting offset the lines still have to travel `elapsedMs` into their spring,
 * 1 before it starts and settling to 0 with a slight overshoot: a damped spring released
 * from rest, as SwiftUI's `spring(response: 0.5, dampingFraction: 0.82)`.
 */
export function springRemaining(elapsedMs: number): number {
  'worklet';
  if (elapsedMs <= 0) return 1;
  const t = elapsedMs / 1000;
  const omega = (2 * Math.PI) / springResponse;
  const decay = springDamping * omega;
  const ringing = omega * Math.sqrt(1 - springDamping * springDamping);
  return Math.exp(-decay * t) * (Math.cos(ringing * t) + (decay / ringing) * Math.sin(ringing * t));
}

/** The state a lyrics page was last positioned for. */
export type LyricScrollState = { sung: number; following: boolean };

/**
 * Whether moving the lyrics to the sung line should animate rather than land straight in place.
 * Only a visible page moving to a new sung line, or returning from browsing, animates; initial
 * layout, resizing, catching up while hidden, and revealing the page all land directly in place.
 */
export function shouldAnimateLyricMove(previous: LyricScrollState | null, next: LyricScrollState, visible: boolean): boolean {
  return visible && previous !== null && (previous.sung !== next.sung || !previous.following);
}

/** The song a mounted lyrics page holds. */
export type HeldLyrics = { entryId: string | null; track: TrackSummary | undefined };

/** How long Now Playing stays on a new song before hidden lyrics switch to it (past skip swipes and panel fade-out). */
export const lyricsPrepareDelayMs = 350;

export type LyricsPreparePlan =
  | { kind: 'keep' }
  | { kind: 'now'; target: HeldLyrics | null }
  | { kind: 'delay'; target: HeldLyrics | null; ms: number };

/**
 * Decides when hidden lyrics should mount or switch to the playing song. Visible lyrics always
 * follow at once. Hidden lyrics mount as soon as Now Playing settles open so the first reveal
 * has no layout stall, and switch songs after a short pause so rapid skips do not lay out every
 * track passed over.
 */
export function planLyricsPrepare(
  held: HeldLyrics | null,
  current: HeldLyrics,
  { visible, selected, settled, shown }: { visible: boolean; selected: boolean; settled: boolean; shown: boolean },
): LyricsPreparePlan {
  const same = held !== null && held.entryId === current.entryId && held.track === current.track;
  if (visible) return same ? { kind: 'keep' } : { kind: 'now', target: current };
  const ready = settled || (selected && !shown);
  if (!ready) return { kind: 'keep' };
  if (current.entryId === null) {
    return held === null ? { kind: 'keep' } : { kind: 'delay', target: null, ms: lyricsPrepareDelayMs };
  }
  if (same) return { kind: 'keep' };
  // First mount once Now Playing settles, or a metadata update for the same entry (no remount), applies at once.
  if (held === null || held.entryId === current.entryId) return { kind: 'now', target: current };
  return { kind: 'delay', target: current, ms: lyricsPrepareDelayMs };
}

/** Milliseconds of wall-clock time until `nextAt` at playback speed `rate`, clamped to a frame. */
export function nextWordDelayMs(at: number, nextAt: number, rate: number): number {
  const speed = Number.isFinite(rate) && rate > 0 ? rate : 1;
  return Math.max(16, (nextAt - at) / speed);
}
