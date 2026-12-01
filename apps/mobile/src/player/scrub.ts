/**
 * The arithmetic behind Now Playing's thumbless sliders, which a finger drags as Apple Music's:
 * by how far it moves, from wherever the value was, never jumping to where it touched down.
 * Worklets: the slider runs them on the UI thread as the finger moves.
 */

/** How far past an end the track can be pulled, in points, however far the finger goes. */
export const stretchLimit = 14;

/** The resistance at the start of a pull: the first points past an end move the track this much each. */
const resistance = 0.55;

/**
 * How far the track stretches for a finger `overshoot` points past an end: as far as the finger
 * at first, then less and less, never beyond `limit`. UIScrollView's rubber band, signed.
 */
export function rubberBand(overshoot: number, limit?: number): number {
  'worklet';
  // Not a default parameter: a worklet does not capture what one refers to.
  const most = limit ?? stretchLimit;
  if (!overshoot || most <= 0) return 0;
  const distance = Math.abs(overshoot);
  return Math.sign(overshoot) * most * (1 - 1 / (distance * resistance / most + 1));
}

export type ScrubPoint = {
  /** Between 0 and `maximum`. */
  value: number;
  /** How far the track is pulled past an end, in points on screen: negative to the left, positive to the right. */
  stretch: number;
};

/**
 * Where a drag that started at `start` has taken the value: a drag across the track's whole
 * `width` covers the whole range. Right to left, a drag to the left raises it.
 */
export function scrubPoint(start: number, translation: number, width: number, maximum: number, rtl = false): ScrubPoint {
  'worklet';
  if (width <= 0 || maximum <= 0) return { value: Math.min(Math.max(start, 0), Math.max(maximum, 0)), stretch: 0 };
  const direction = rtl ? -1 : 1;
  const raw = start + (translation * direction / width) * maximum;
  const value = Math.min(maximum, Math.max(0, raw));
  // The overshoot in points along the value's direction, turned back into screen direction.
  const overshoot = ((raw - value) / maximum) * width * direction;
  return { value, stretch: rubberBand(overshoot) };
}

/** Whether `next` has just arrived at an end that `previous` was not at. */
export function reachedEnd(previous: number, next: number, maximum: number): boolean {
  'worklet';
  if (maximum <= 0) return false;
  return (next <= 0 && previous > 0) || (next >= maximum && previous < maximum);
}

/** One drag across a slider, as plain data, so the UI thread can carry it from one move to the next. */
export type Scrub = {
  start: number;
  width: number;
  maximum: number;
  rtl: boolean;
  /** Where the drag has the value now. */
  current: number;
  /** The finger has moved: only movement changes the value, so a tap commits nothing. */
  moved: boolean;
};

/** A drag that starts at `start` across a slider `width` points wide, for values from 0 to `maximum`. */
export function startScrub(start: number, width: number, maximum: number, rtl = false): Scrub {
  'worklet';
  return { start, width, maximum, rtl, current: Math.min(Math.max(start, 0), Math.max(maximum, 0)), moved: false };
}

/** The finger has moved `translation` points from where the drag began. */
export function moveScrub(scrub: Scrub, translation: number): { scrub: Scrub; point: ScrubPoint & { reachedEnd: boolean } } {
  'worklet';
  const point = scrubPoint(scrub.start, translation, scrub.width, scrub.maximum, scrub.rtl);
  const ended = reachedEnd(scrub.current, point.value, scrub.maximum);
  return {
    scrub: { ...scrub, current: point.value, moved: scrub.moved || translation !== 0 },
    point: { ...point, reachedEnd: ended },
  };
}

/** The finger has lifted: the value to commit, or `null` for a drag that never moved or was cancelled. */
export function releaseScrub(scrub: Scrub, canceled = false): number | null {
  'worklet';
  return scrub.moved && !canceled ? scrub.current : null;
}

/**
 * After a seek, the scrubber keeps showing where it was let go until playback reports a
 * position this close to it, so it never flicks back to the old one while the seek lands.
 */
export const seekLandedWithinMs = 1500;

/**
 * Which step of `size` a value is on, counted from both ends: the times either side of a
 * scrubber change only when it does, so a drag need only tell them then.
 */
export function scrubStep(value: number, maximum: number, size: number): string {
  'worklet';
  return `${Math.floor(value / size)}:${Math.ceil(Math.max(0, maximum - value) / size)}`;
}

export function seekLanded(position: number, target: number): boolean {
  return Math.abs(position - target) <= seekLandedWithinMs;
}
