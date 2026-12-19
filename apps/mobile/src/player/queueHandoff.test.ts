import { describe, expect, it } from 'vitest';
import { queueHandoff } from './queueHandoff';

const handoff = (shift: number, shown = 1, player = 1) => queueHandoff(shift, 500, 7, 54, shown, player);

describe('leaving the iPhone queue', () => {
  it('returns a visible row from its place in the list', () => {
    expect(handoff(0)).toEqual({ shift: 0, opacity: 1 });
    expect(handoff(150, 0.5)).toEqual({ shift: 75, opacity: 1 });
  });

  it('fades a partly clipped row at the same edge, even at the bottom of a long history', () => {
    expect(handoff(466)).toEqual({ shift: 439, opacity: 0.5 });
    expect(handoff(-34)).toEqual({ shift: -7, opacity: 0.5 });
  });

  it('keeps a row scrolled off either edge hidden over the list and brings the cover back to the mini-player', () => {
    for (const shift of [-700, -61, 493, 800]) {
      expect(handoff(shift)).toEqual({ shift: 0, opacity: 0 });
      expect(handoff(shift, 1, 0.5).opacity).toBe(0.5);
      expect(handoff(shift, 1, 0).opacity).toBe(1);
      expect(handoff(shift, 0).opacity).toBe(1);
    }
  });

  it('never draws the returning cover in the status bar or the transport', () => {
    for (let shift = -100; shift <= 500; shift++) {
      const row = handoff(shift);
      expect(row.shift).toBeGreaterThanOrEqual(-7);
      expect(row.shift + 7 + 54).toBeLessThanOrEqual(500);
    }
  });
});
