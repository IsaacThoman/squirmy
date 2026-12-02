import { describe, expect, it } from 'vitest';
import { clockPosition, clockToleranceMs, nextClock, stoppedClock, type Clock } from './clock';

const playing: Clock = { positionMs: 10_000, at: 1_000, rate: 1, durationMs: 60_000 };

describe('clockPosition', () => {
  it('moves at its rate from where it was', () => {
    expect(clockPosition(playing, 3_500)).toBe(12_500);
    expect(clockPosition({ ...playing, rate: 1.5 }, 3_000)).toBe(13_000);
  });

  it('stands still when stopped, and never runs backwards', () => {
    expect(clockPosition(stoppedClock(4_000, 60_000), 99_999)).toBe(4_000);
    expect(clockPosition(playing, 0)).toBe(10_000);
  });

  it('stops at the end when the length is known', () => {
    expect(clockPosition(playing, 200_000)).toBe(60_000);
    expect(clockPosition({ ...playing, durationMs: 0 }, 200_000)).toBe(209_000);
  });
});

describe('nextClock', () => {
  it('keeps the same clock while it agrees with playback', () => {
    const reading = { positionMs: 12_500 + clockToleranceMs, at: 3_500 };
    expect(nextClock(playing, reading, 1, 60_000)).toBe(playing);
  });

  it('sets the clock again from a reading that drifted', () => {
    const reading = { positionMs: 12_000, at: 3_500 };
    expect(nextClock(playing, reading, 1, 60_000)).toEqual({ positionMs: 12_000, at: 3_500, rate: 1, durationMs: 60_000 });
  });

  it('stops and starts with playback, and follows a new length', () => {
    expect(nextClock(playing, { positionMs: 12_500, at: 3_500 }, 0, 60_000)).toEqual({ positionMs: 12_500, at: 3_500, rate: 0, durationMs: 60_000 });
    const paused = stoppedClock(12_500, 60_000);
    expect(nextClock(paused, { positionMs: 12_500, at: 9_000 }, 1, 60_000)).toEqual({ positionMs: 12_500, at: 9_000, rate: 1, durationMs: 60_000 });
    expect(nextClock(playing, { positionMs: 12_500, at: 3_500 }, 1, 61_000).durationMs).toBe(61_000);
  });

  it('holds still while playback should move but has not since the last reading', () => {
    const before = { positionMs: 10_000, at: 1_000 };
    const stuck = nextClock(playing, { positionMs: 10_000, at: 2_000 }, 1, 60_000, before);
    expect(stuck).toEqual({ positionMs: 10_000, at: 2_000, rate: 0, durationMs: 60_000 });
    // Moving again, it runs from the next reading.
    const moving = nextClock(stuck, { positionMs: 10_900, at: 3_000 }, 1, 60_000, { positionMs: 10_000, at: 2_000 });
    expect(moving).toEqual({ positionMs: 10_900, at: 3_000, rate: 1, durationMs: 60_000 });
  });
});
