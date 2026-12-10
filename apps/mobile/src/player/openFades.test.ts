import { describe, expect, it } from 'vitest';
import { bubbleShown, playerShown } from './openFades';

const leads = Array.from({ length: 201 }, (_, index) => index / 200);

describe('Now Playing open and close fades', () => {
  it('starts in the mini-player and ends in the player', () => {
    expect([bubbleShown(0), playerShown(0)]).toEqual([1, 0]);
    expect([bubbleShown(1), playerShown(1)]).toEqual([0, 1]);
  });

  it('never leaves the card with nothing on it but the cover', () => {
    for (const lead of leads) expect(bubbleShown(lead) + playerShown(lead)).toBeGreaterThanOrEqual(0.15);
  });

  it('never shows both titles at once', () => {
    for (const lead of leads) expect(Math.min(bubbleShown(lead), playerShown(lead))).toBeLessThanOrEqual(1 / 3);
  });
});
