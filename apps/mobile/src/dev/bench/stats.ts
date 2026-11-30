/** Pure parts of bench mode: scenario names and the JavaScript thread's stall arithmetic. */

/** Conditions a scenario name can end with, after its `area.screen.action`. */
export const conditionNames = ['playing', 'nosong', 'warm', 'cold'] as const;
export type Condition = (typeof conditionNames)[number];

/**
 * `library.albums.fling.playing.warm` → the scenario `library.albums.fling` with the
 * conditions `playing` and `warm`. Conditions may come in any order; a name with none is
 * the scenario on its own.
 */
export function parseScenario(name: string): { base: string; conditions: Condition[] } {
  const parts = name.split('.');
  const conditions: Condition[] = [];
  while (parts.length > 1 && (conditionNames as readonly string[]).includes(parts[parts.length - 1]!)) {
    conditions.unshift(parts.pop() as Condition);
  }
  return { base: parts.join('.'), conditions };
}

export type GapStats = {
  /** Frames the JavaScript thread's animation-frame loop saw. */
  ticks: number;
  /** Gaps of 50 ms or more between two of them: the thread was busy with one long task. */
  longTasks: number;
  /** Time the thread was late for frames, summed over gaps longer than 1.5 frames. */
  stallMs: number;
  worstGapMs: number;
};

/** What a list of gaps between the JavaScript thread's animation frames says about its stalls. */
export function gapStats(gaps: readonly number[], frameMs: number): GapStats {
  let longTasks = 0;
  let stallMs = 0;
  let worst = 0;
  for (const gap of gaps) {
    if (gap >= 50) longTasks++;
    if (gap > frameMs * 1.5) stallMs += gap - frameMs;
    if (gap > worst) worst = gap;
  }
  return { ticks: gaps.length, longTasks, stallMs: round(stallMs), worstGapMs: round(worst) };
}

/** The `n` entries with the largest counts, largest first. */
export function topCounts(counts: Readonly<Record<string, number>>, n: number): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, n));
}

export function round(value: number, digits = 1): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

/**
 * When the main thread had settled after `afterMs`: the end of the second frame in a row that
 * came on time (at most 1.5 frame intervals after the one before), both after `afterMs`. Null
 * when the frames given do not reach that far yet.
 */
export function settledFrame(frames: readonly number[], afterMs: number, frameMs: number): number | null {
  let onTime = 0;
  for (let index = 1; index < frames.length; index++) {
    const at = frames[index]!;
    if (frames[index - 1]! < afterMs) continue;
    onTime = at - frames[index - 1]! <= frameMs * 1.5 ? onTime + 1 : 0;
    if (onTime === 2) return at;
  }
  return null;
}

/** The median of `values` (0 for none). */
export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
