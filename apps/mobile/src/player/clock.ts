/**
 * A playback clock for a view that keeps time itself, such as the native scrubber: the position
 * `positionMs` at `at` (`Date.now()`), moving `rate` milliseconds per millisecond since then
 * (0 while paused or stalled), and never past `durationMs` when that is known (above 0). React
 * hands one over only when the clock moves (a seek, play or pause, a stall, a new song), not
 * as it ticks.
 */
export type Clock = {
  positionMs: number;
  at: number;
  rate: number;
  durationMs: number;
};

/**
 * How far the position read from playback may be from where the clock says before the clock is
 * set again. Engines start late and buffer without saying so; the time beside the scrubber
 * once ticked up to 250 ms late, polled four times a second.
 */
export const clockToleranceMs = 100;

/** The position on `clock` at `now`. */
export function clockPosition(clock: Clock, now: number): number {
  'worklet';
  const moved = clock.rate > 0 ? Math.max(0, now - clock.at) * clock.rate : 0;
  const position = Math.max(0, clock.positionMs + moved);
  return clock.durationMs > 0 ? Math.min(position, clock.durationMs) : position;
}

/** A clock that stands still at `positionMs`: a paused song, or where a finger left the scrubber. */
export function stoppedClock(positionMs: number, durationMs: number): Clock {
  return { positionMs, at: 0, rate: 0, durationMs };
}

/** A reading of the position from playback, at `at`. */
export type ClockReading = { positionMs: number; at: number };

/**
 * The clock to keep after reading the position again (`reading`), as playback should move at
 * `rate` (0 while it is paused or stalled). The same clock while it is within
 * `clockToleranceMs` of the reading and moves at that rate, so a check that finds it right
 * draws nothing. Otherwise a new one from the reading. It moves only when the position has
 * moved since the previous reading (`before`): a player still starting, or buffering when
 * the session has not said so, holds still rather than run ahead and jump back.
 */
export function nextClock(clock: Clock, reading: ClockReading, rate: number, durationMs: number, before?: ClockReading): Clock {
  const stuck = rate > 0 && before !== undefined && reading.at > before.at && reading.positionMs <= before.positionMs;
  const moving = stuck ? 0 : rate;
  const close = Math.abs(clockPosition(clock, reading.at) - reading.positionMs) <= clockToleranceMs;
  if (close && clock.rate === moving && clock.durationMs === durationMs) return clock;
  return { positionMs: reading.positionMs, at: reading.at, rate: moving, durationMs };
}
