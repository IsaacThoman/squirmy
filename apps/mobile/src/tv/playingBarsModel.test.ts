import { describe, expect, it } from 'vitest';
import { playingBars } from '../playingBars';
import { barHeight, barsFrame, barsMove, barTrack } from './playingBarsModel';

describe('the TV playing bars', () => {
  it('move only while playing and never under Reduce Motion', () => {
    expect(barsMove(true, false)).toBe(true);
    expect(barsMove(false, false)).toBe(false);
    expect(barsMove(true, true)).toBe(false);
    expect(barsMove(false, true)).toBe(false);
  });

  it('start and end each bounce at the bar’s own rest height, so the still bars stand uneven', () => {
    const rests = playingBars.map(bar => barHeight(bar, 0, 1));
    playingBars.forEach((bar, index) => {
      expect(rests[index]).toBeCloseTo(bar.rest, 6);
      expect(barHeight(bar, 1, 1)).toBeCloseTo(bar.rest, 6);
    });
    expect(new Set(rests.map(rest => Math.round(rest))).size).toBe(playingBars.length);
  });

  it('bounce between the phone’s low and high heights, scaled', () => {
    for (const bar of playingBars) {
      const { heights } = barTrack(bar, 2);
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(bar.low * 2 - 1e-6);
      expect(Math.max(...heights)).toBeLessThanOrEqual(bar.high * 2 + 1e-6);
      // The sampled curve reaches close to both ends.
      expect(Math.max(...heights)).toBeGreaterThan(bar.high * 2 - 0.5);
      expect(Math.min(...heights)).toBeLessThan(bar.low * 2 + 0.5);
    }
  });

  it('keep each bar’s own pace: one bounce up and down is twice its phone duration', () => {
    expect(playingBars.map(bar => barTrack(bar).seconds)).toEqual(playingBars.map(bar => bar.seconds * 2));
  });

  it('draw a bar of each height as a capsule standing on the bottom', () => {
    const { barWidth, height } = barsFrame(1);
    for (const bar of playingBars) {
      const track = barTrack(bar, 1);
      track.heights.forEach((h, index) => {
        // The body, scaled from its centre and moved down, keeps its bottom at the bottom cap's centre.
        const body = (height - barWidth) * track.bodyScale[index]!;
        const centre = barWidth / 2 + (height - barWidth) / 2 + track.bodyShift[index]!;
        expect(height - (centre + body / 2)).toBeCloseTo(barWidth / 2, 6);
        // The top cap's top is the bar's height.
        expect(height - track.capShift[index]!).toBeCloseTo(h, 6);
        expect(barWidth / 2 + body + barWidth / 2).toBeCloseTo(h, 6);
      });
    }
  });

  it('are as wide as four bars and three gaps', () => {
    expect(barsFrame(1)).toEqual({ barWidth: 3, gap: 2, height: 14, width: 18 });
  });
});
