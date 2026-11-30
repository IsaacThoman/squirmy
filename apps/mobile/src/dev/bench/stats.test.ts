import { describe, expect, it } from 'vitest';
import { catalogue } from './catalogue';
import { conditionNames, gapStats, median, parseScenario, settledFrame, topCounts } from './stats';

describe('parseScenario', () => {
  it('splits trailing conditions off the name', () => {
    expect(parseScenario('library.albums.fling')).toEqual({ base: 'library.albums.fling', conditions: [] });
    expect(parseScenario('library.albums.fling.playing.warm')).toEqual({ base: 'library.albums.fling', conditions: ['playing', 'warm'] });
    expect(parseScenario('launch.home.cold')).toEqual({ base: 'launch.home', conditions: ['cold'] });
  });

  it('keeps a name that is only a condition', () => {
    expect(parseScenario('playing')).toEqual({ base: 'playing', conditions: [] });
  });
});

describe('gapStats', () => {
  it('counts long tasks and the time late for frames', () => {
    const stats = gapStats([16.7, 16.7, 60, 16.7, 120, 20], 16.7);
    expect(stats).toEqual({ ticks: 6, longTasks: 2, stallMs: 146.6, worstGapMs: 120 });
  });

  it('is all zeros without gaps', () => {
    expect(gapStats([], 16.7)).toEqual({ ticks: 0, longTasks: 0, stallMs: 0, worstGapMs: 0 });
  });
});

describe('settledFrame', () => {
  const frame = 1000 / 60;

  it('ends on the second on-time frame after the given time', () => {
    // A 200 ms hitch after the commit at 100, then frames on time.
    const frames = [0, 16.7, 33.3, 50, 66.7, 83.3, 100, 300, 316.7, 333.3, 350];
    expect(settledFrame(frames, 100, frame)).toBe(333.3);
  });

  it('waits for frames that have not come yet', () => {
    expect(settledFrame([0, 16.7, 33.3], 30, frame)).toBeNull();
  });

  it('ignores on-time frames before the given time', () => {
    expect(settledFrame([0, 16.7, 33.3, 50, 250, 266.7, 283.3], 40, frame)).toBe(283.3);
  });
});

describe('helpers', () => {
  it('takes the median of odd and even counts', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
  });

  it('keeps the largest counts', () => {
    expect(topCounts({ a: 1, b: 5, c: 3 }, 2)).toEqual({ b: 5, c: 3 });
  });
});

describe('catalogue', () => {
  it('has unique area.screen.action names that no condition could be mistaken for', () => {
    const names = catalogue.map(entry => entry.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toMatch(/^[a-z]+\.[a-z0-9-]+(\.[a-z0-9-]+)?$/);
      expect(parseScenario(name).base).toBe(name);
    }
  });

  it('offers only known conditions', () => {
    for (const entry of catalogue) {
      for (const condition of entry.conditions ?? []) expect(conditionNames).toContain(condition);
    }
  });
});
